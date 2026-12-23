import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import JSZip from "jszip";
import { createEmployee } from "../server/accounts.js";
import { createApp } from "../server/app.js";
import { createCompany } from "../server/companies.js";
import { openDatabase } from "../server/db.js";
import { projectLabel } from "../server/labels.js";
import { parseProposalText, PROPOSAL_MAX_BYTES, readProposal } from "../server/proposal.js";
import { fillBlankCompanyFields } from "../public/shared/proposal-fill.js";
import { activitySummary } from "../public/activity-text.js";

const SAMPLE = [
  "Signed Proposal",
  "Company: ZZ TEST Mechanical",
  "Contact: Pat Example",
  "Phone: 214-555-0148",
  "PO: 99112",
  "Prepared for: Someone Else",
  "Bill rates",
  "Journeyman Mechanic $85.00/hr",
  "Apprentice $42.50/hr",
  "Overtime: Time and a half after 40 hours in a week.",
];

function placedPdf(placements) {
  const escape = (value) => value.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
  const commands = ["BT", "/F1 12 Tf"];
  for (const item of placements) {
    commands.push(`1 0 0 1 ${item.x} ${item.y} Tm (${escape(item.text)}) Tj`);
  }
  commands.push("ET");
  const stream = commands.join("\n");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let body = "%PDF-1.4\n";
  const offsets = [0];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(body));
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = Buffer.byteLength(body);
  body += `xref\n0 ${objects.length + 1}\n`;
  body += "0000000000 65535 f \n";
  for (let index = 1; index < offsets.length; index += 1) {
    body += `${String(offsets[index]).padStart(10, "0")} 00000 n \n`;
  }
  body += `trailer << /Root 1 0 R /Size ${objects.length + 1} >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body);
}

function simplePdf(lines) {
  let y = 740;
  const placements = [];
  for (const line of lines) {
    placements.push({ x: 72, y, text: line });
    y -= 18;
  }
  return placedPdf(placements);
}

function escapeXml(value) {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function paragraphXml(line) {
  const pieces = Array.isArray(line) ? line : [line];
  const runs = pieces
    .map((piece) =>
      piece === "\t"
        ? "<w:r><w:tab/></w:r>"
        : `<w:r><w:t xml:space="preserve">${escapeXml(piece)}</w:t></w:r>`,
    )
    .join("");
  return `<w:p>${runs}</w:p>`;
}

async function simpleDocx(lines) {
  const zip = new JSZip();
  const paragraphs = lines.map((line) => paragraphXml(line)).join("");
  zip.file(
    "[Content_Types].xml",
    `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`,
  );
  zip.file(
    "_rels/.rels",
    `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`,
  );
  zip.file(
    "word/document.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraphs}</w:body></w:document>`,
  );
  return zip.generateAsync({ type: "nodebuffer" });
}

function assertSample(fields) {
  assert.equal(fields.name.value, "ZZ TEST Mechanical");
  assert.match(fields.name.snippet, /Company: ZZ TEST Mechanical/);
  assert.equal(fields.contactName.value, "Pat Example");
  assert.equal(fields.phone.value, "214-555-0148");
  assert.equal(fields.overtimeTerms.value, "Time and a half after 40 hours in a week.");
  assert.equal(fields.email.value, "");
  assert.equal(fields.address.value, "");
  assert.equal(fields.city.value, "");
  assert.deepEqual(
    fields.billRates.map((rate) => [rate.trade, rate.rate]),
    [
      ["Journeyman Mechanic", 85],
      ["Apprentice", 42.5],
    ],
  );
  const packed = JSON.stringify(fields);
  assert.equal(packed.includes("99112"), false);
  assert.equal(packed.includes("Someone Else"), false);
}

test("proposal text fills labeled fields and leaves everything else blank", () => {
  assertSample(parseProposalText(SAMPLE.join("\n")));
  const blank = parseProposalText("Hello there.\nThe scope is welding.\nCall 214-555-0199 tomorrow.\nPO: 99112\nTotal: $500");
  assert.equal(blank.name.value, "");
  assert.equal(blank.contactName.value, "");
  assert.equal(blank.phone.value, "");
  assert.equal(blank.email.value, "");
  assert.equal(blank.address.value, "");
  assert.equal(blank.city.value, "");
  assert.equal(blank.overtimeTerms.value, "");
  assert.deepEqual(blank.billRates, []);
  assert.deepEqual(parseProposalText("   ").billRates, []);

  const conflict = parseProposalText("Bill rates\nJourneyman $85/hr\nJourneyman $90/hr\nHelper $30/hr");
  assert.deepEqual(
    conflict.billRates.map((rate) => rate.trade),
    ["Helper"],
  );

  const label = projectLabel({
    name: "North Lot",
    companyName: "ZZ TEST Mechanical",
    companyAddress: "100 Main St",
    companyCity: "Dallas",
  });
  assert.equal(label, "ZZ TEST Mechanical, 100 Main St, Dallas — North Lot");
  assert.equal(label.includes("PO"), false);
});

test("PDF and DOCX text are read locally, and a scan with no text stays blank", async () => {
  const pdf = await readProposal("zz-test.pdf", simplePdf(SAMPLE));
  assert.equal(pdf.textFound, true);
  assertSample(pdf.fields);

  const docx = await readProposal("zz-test.docx", await simpleDocx(SAMPLE));
  assert.equal(docx.textFound, true);
  assertSample(docx.fields);

  const scan = await readProposal("scan.pdf", simplePdf([]));
  assert.equal(scan.textFound, false);
  assert.equal(scan.fields.name.value, "");
  assert.deepEqual(scan.fields.billRates, []);

  await assert.rejects(readProposal("notes.txt", Buffer.from("Company: ZZ TEST Mechanical")), /PDF or Word/);
  await assert.rejects(readProposal("notes.pdf", Buffer.from("%PDF-1.4\ngarbage")), /could not be read/);
});

function assertNoSender(fields) {
  const packed = JSON.stringify(fields);
  assert.equal(packed.includes("Kevin"), false);
  assert.equal(packed.includes("Posadas"), false);
  assert.equal(packed.includes("Airmazterz"), false);
  assert.equal(packed.includes("North Yard"), false);
  assert.equal(packed.includes("Scheduling"), false);
}

const WELL_FORMED = [
  ...SAMPLE,
  "Prepared by: Kevin Posadas, Owner",
  "From: Airmazterz LLC",
];

test("a normal proposal still fills labeled fields when the signature is below", async () => {
  assertSample(parseProposalText(WELL_FORMED.join("\n")));
  assertNoSender(parseProposalText(WELL_FORMED.join("\n")));

  const pdf = await readProposal("well-formed.pdf", simplePdf(WELL_FORMED));
  assert.equal(pdf.textFound, true);
  assertSample(pdf.fields);
  assertNoSender(pdf.fields);

  const docx = await readProposal("well-formed.docx", await simpleDocx(WELL_FORMED));
  assert.equal(docx.textFound, true);
  assertSample(docx.fields);
  assertNoSender(docx.fields);
});

test("a column gap or a tab stops the client value before the next column", async () => {
  const pdf = await readProposal(
    "two-column.pdf",
    placedPdf([
      { x: 72, y: 740, text: "Company: ZZ TEST Mechanical" },
      { x: 400, y: 740, text: "Kevin Posadas" },
      { x: 72, y: 722, text: "Contact: Pat Example" },
      { x: 400, y: 722, text: "Owner" },
      { x: 72, y: 704, text: "Phone: 214-555-0148" },
      { x: 400, y: 704, text: "North Yard" },
      { x: 72, y: 668, text: "Bill rates" },
      { x: 72, y: 650, text: "Journeyman Mechanic $85.00/hr" },
      { x: 72, y: 632, text: "Apprentice $42.50/hr" },
      { x: 72, y: 614, text: "Overtime: Time and a half after 40 hours in a week." },
      { x: 72, y: 560, text: "Prepared by: Kevin Posadas, Owner" },
      { x: 72, y: 542, text: "From: Airmazterz LLC" },
    ]),
  );
  assertSample(pdf.fields);
  assertNoSender(pdf.fields);

  const docx = await readProposal(
    "two-column.docx",
    await simpleDocx([
      ["Company: ZZ TEST Mechanical", "\t", "Kevin Posadas, Owner"],
      ["Contact: Pat Example", "\t", "Owner"],
      ["Phone: 214-555-0148", "\t", "North Yard"],
      "Bill rates",
      "Journeyman Mechanic $85.00/hr",
      "Apprentice $42.50/hr",
      "Overtime: Time and a half after 40 hours in a week.",
      "Prepared by: Kevin Posadas, Owner",
      "From: Airmazterz LLC",
    ]),
  );
  assertSample(docx.fields);
  assertNoSender(docx.fields);

  const otherColumn = parseProposalText("Company: ZZ TEST Mechanical\tNorth Yard\nContact: Pat Example\tScheduling");
  assert.equal(otherColumn.name.value, "ZZ TEST Mechanical");
  assert.equal(otherColumn.contactName.value, "Pat Example");
  assertNoSender(otherColumn);

  const glued = parseProposalText(
    "Company: ZZ TEST Mechanical Kevin Posadas, Owner\nContact: Pat Example, Owner\nPhone: 214-555-0148 Kevin Posadas",
  );
  assert.equal(glued.name.value, "ZZ TEST Mechanical");
  assert.equal(glued.contactName.value, "Pat Example");
  assert.equal(glued.phone.value, "214-555-0148");
  assertNoSender(glued);

  const title = parseProposalText("Company: ZZ TEST Mechanical Owner\nContact: Pat Example");
  assert.equal(title.name.value, "ZZ TEST Mechanical");
  assert.equal(title.contactName.value, "Pat Example");
});

test("table labels, a value on the next line, Prepared for, and To fill the client", async () => {
  const pdf = await readProposal(
    "table.pdf",
    placedPdf([
      { x: 72, y: 740, text: "Prepared for:" },
      { x: 72, y: 722, text: "ZZ TEST Mechanical" },
      { x: 400, y: 722, text: "Kevin Posadas, Owner" },
      { x: 72, y: 690, text: "Contact" },
      { x: 220, y: 690, text: "Pat Example" },
      { x: 400, y: 690, text: "Scheduling" },
      { x: 72, y: 660, text: "Phone" },
      { x: 72, y: 642, text: "214-555-0148" },
    ]),
  );
  assert.equal(pdf.fields.name.value, "ZZ TEST Mechanical");
  assert.match(pdf.fields.name.snippet, /Prepared for: ZZ TEST Mechanical/);
  assert.equal(pdf.fields.contactName.value, "Pat Example");
  assert.equal(pdf.fields.phone.value, "214-555-0148");
  assertNoSender(pdf.fields);

  const docx = await readProposal(
    "table.docx",
    await simpleDocx([
      "Prepared for:",
      "ZZ TEST Mechanical",
      ["Contact", "\t", "Pat Example"],
      "Phone",
      "214-555-0148",
      "From: Airmazterz LLC",
      "Prepared by: Kevin Posadas, Owner",
    ]),
  );
  assert.equal(docx.fields.name.value, "ZZ TEST Mechanical");
  assert.equal(docx.fields.contactName.value, "Pat Example");
  assert.equal(docx.fields.phone.value, "214-555-0148");
  assertNoSender(docx.fields);

  const spaced = parseProposalText("Company    ZZ TEST Mechanical    Kevin Posadas, Owner\nPhone    214-555-0148");
  assert.equal(spaced.name.value, "ZZ TEST Mechanical");
  assert.equal(spaced.phone.value, "214-555-0148");
  assertNoSender(spaced);

  const toClient = parseProposalText("To: ZZ TEST Mechanical\nAttn: Pat Example\nPhone: 214-555-0148");
  assert.equal(toClient.name.value, "ZZ TEST Mechanical");
  assert.match(toClient.name.snippet, /To: ZZ TEST Mechanical/);
  assert.equal(toClient.contactName.value, "Pat Example");

  const specific = parseProposalText("To: Someone Else\nPrepared for: Other Co\nCompany: ZZ TEST Mechanical\nContact: Pat Example");
  assert.equal(specific.name.value, "ZZ TEST Mechanical");
  assert.equal(specific.contactName.value, "Pat Example");
  assert.equal(JSON.stringify(specific).includes("Someone Else"), false);
  assert.equal(JSON.stringify(specific).includes("Other Co"), false);

  const prose = parseProposalText("Company will provide the lift.\nTo complete the work, call the office.\nFrom the yard, bring the tools.");
  assert.equal(prose.name.value, "");
  assert.equal(prose.contactName.value, "");
  assert.equal(prose.phone.value, "");

  const skipped = parseProposalText("Company:\nPhone: 214-555-0148\nContact:\nPat Example");
  assert.equal(skipped.name.value, "");
  assert.equal(skipped.phone.value, "214-555-0148");
  assert.equal(skipped.contactName.value, "Pat Example");
});

test("Airmazterz and Kevin Posadas are never the client", () => {
  const fields = parseProposalText(
    [
      "From: Airmazterz LLC",
      "Prepared by: Kevin Posadas, Owner",
      "Company: Airmazterz LLC",
      "Contact: Kevin Posadas",
      "To: ZZ TEST Mechanical",
      "Attention: Pat Example",
      "Phone: 214-555-0148",
    ].join("\n"),
  );
  assert.equal(fields.name.value, "ZZ TEST Mechanical");
  assert.equal(fields.contactName.value, "Pat Example");
  assert.equal(fields.phone.value, "214-555-0148");
  assertNoSender(fields);

  const onlySender = parseProposalText("Company: Airmazterz LLC\nContact: Kevin Posadas, Owner\nFrom: Airmazterz LLC");
  assert.equal(onlySender.name.value, "");
  assert.equal(onlySender.contactName.value, "");
  assertNoSender(onlySender);
});

const LETTER = [
  "Airmazterz LLC",
  "500 Workshop Lane",
  "Arlington, TX 76010",
  "(682) 555-0166",
  "kevin.posadas@airmazterz.com",
  "",
  "Hourly Bill Rate Proposal",
  "",
  "Prepared for:",
  "ZZ TEST Mechanical",
  "Pat Example",
  "4100 Commerce Street",
  "Suite 200",
  "Dallas, TX 75201",
  "(972) 555-0100",
  "pat.example@zztest.example",
  "",
  "Bill rates",
  "Journeyman Mechanic $85.00/hr",
  "Apprentice $42.50/hr",
  "",
  "Overtime: Time and a half after 40 hours in a week.",
  "",
  "Prepared by: Kevin Posadas, Owner",
  "From: Airmazterz LLC",
  "Phone: (214) 555-0199",
  "Email: office@airmazterz.com",
  "Address: 1400 Sender Road, Fort Worth, TX 76102",
];

const ATTN = [
  "To: ZZ TEST Mechanical",
  "Attn: Maria Lopez",
  "900 Industrial Blvd",
  "Houston, TX 77002",
  "972.555.0188",
  "maria.lopez@zztest.example",
  "",
  "From: Kevin Posadas, Airmazterz LLC",
  "office@airmazterz.com",
  "(214) 555-0142",
  "1400 Sender Road",
  "Fort Worth, TX 76102",
  "",
  "Labor rates",
  "Welder - $78.00 per hour",
  "Helper - $36.00/hr",
  "",
  "Accepted by: Maria Lopez",
  "Contractor signature: Kevin Posadas, Owner",
];

const LABELED = [
  "Company name: ZZ TEST Mechanical",
  "Company contact: Dana Ruiz",
  "Company number: (817) 555-0133",
  "Contact email: dana.ruiz@zztest.example",
  "Street address: 12 Rail Yard Rd",
  "City: Fort Worth, TX 76102",
  "",
  "Prepared by: Kevin Posadas",
  "Phone: (214) 555-0101",
  "E-mail: kevin@airmazterz.com",
  "Address: 500 Workshop Lane, Arlington, TX 76010",
];

const SIGNATURES = [
  "Company: ZZ TEST Mechanical",
  "Address: 4100 Commerce Street, Dallas, TX 75201",
  "",
  "Bill rate for Journeyman: $85/hr",
  "",
  "Client signature:",
  "Pat Example",
  "pat.example@zztest.example",
  "(972) 555-0100",
  "",
  "Signature:",
  "Kevin Posadas",
  "Owner",
  "Airmazterz LLC",
  "Phone: (682) 555-0166",
  "Email: kevin.posadas@airmazterz.com",
  "Address: 500 Workshop Lane, Arlington, TX 76010",
];

function assertNoAirmazterzContact(fields) {
  assertNoSender(fields);
  const packed = JSON.stringify(fields);
  for (const leaked of ["555-0166", "555-0199", "555-0142", "555-0101", "500 Workshop", "1400 Sender", "Arlington", "kevin.posadas", "office@airmazterz", "kevin@airmazterz"]) {
    assert.equal(packed.includes(leaked), false, leaked);
  }
}

function assertLetter(fields) {
  assert.equal(fields.name.value, "ZZ TEST Mechanical");
  assert.equal(fields.contactName.value, "Pat Example");
  assert.equal(fields.phone.value, "(972) 555-0100");
  assert.equal(fields.email.value, "pat.example@zztest.example");
  assert.equal(fields.address.value, "4100 Commerce Street, Suite 200");
  assert.equal(fields.city.value, "Dallas, TX 75201");
  assert.equal(fields.overtimeTerms.value, "Time and a half after 40 hours in a week.");
  assert.deepEqual(
    fields.billRates.map((rate) => [rate.trade, rate.rate]),
    [
      ["Journeyman Mechanic", 85],
      ["Apprentice", 42.5],
    ],
  );
  assertNoAirmazterzContact(fields);
}

test("realistic proposals fill the client contact block and skip Airmazterz", async () => {
  assertLetter(parseProposalText(LETTER.join("\n")));
  const letterPdf = await readProposal("zz-letter.pdf", simplePdf(LETTER));
  assert.equal(letterPdf.textFound, true);
  assertLetter(letterPdf.fields);
  const letterDocx = await readProposal("zz-letter.docx", await simpleDocx(LETTER));
  assert.equal(letterDocx.textFound, true);
  assertLetter(letterDocx.fields);

  const attn = parseProposalText(ATTN.join("\n"));
  assert.equal(attn.name.value, "ZZ TEST Mechanical");
  assert.equal(attn.contactName.value, "Maria Lopez");
  assert.equal(attn.phone.value, "972.555.0188");
  assert.equal(attn.email.value, "maria.lopez@zztest.example");
  assert.equal(attn.address.value, "900 Industrial Blvd");
  assert.equal(attn.city.value, "Houston, TX 77002");
  assert.deepEqual(
    attn.billRates.map((rate) => [rate.trade, rate.rate]),
    [
      ["Welder", 78],
      ["Helper", 36],
    ],
  );
  assertNoAirmazterzContact(attn);
  const attnPdf = await readProposal("zz-attn.pdf", simplePdf(ATTN));
  assert.equal(attnPdf.fields.contactName.value, "Maria Lopez");
  assert.equal(attnPdf.fields.phone.value, "972.555.0188");
  assert.equal(attnPdf.fields.email.value, "maria.lopez@zztest.example");
  assertNoAirmazterzContact(attnPdf.fields);
  const attnDocx = await readProposal("zz-attn.docx", await simpleDocx(ATTN));
  assert.equal(attnDocx.fields.address.value, "900 Industrial Blvd");
  assert.equal(attnDocx.fields.city.value, "Houston, TX 77002");
  assertNoAirmazterzContact(attnDocx.fields);

  const labeled = parseProposalText(LABELED.join("\n"));
  assert.equal(labeled.contactName.value, "Dana Ruiz");
  assert.equal(labeled.phone.value, "(817) 555-0133");
  assert.equal(labeled.email.value, "dana.ruiz@zztest.example");
  assert.equal(labeled.address.value, "12 Rail Yard Rd");
  assert.equal(labeled.city.value, "Fort Worth, TX 76102");
  assertNoAirmazterzContact(labeled);
  const labeledPdf = await readProposal("zz-labeled.pdf", simplePdf(LABELED));
  assert.equal(labeledPdf.fields.phone.value, "(817) 555-0133");
  assert.equal(labeledPdf.fields.email.value, "dana.ruiz@zztest.example");
  assertNoAirmazterzContact(labeledPdf.fields);
  const labeledDocx = await readProposal(
    "zz-labeled.docx",
    await simpleDocx([
      ["Company name: ZZ TEST Mechanical", "\t", "Kevin Posadas, Owner"],
      "Company contact: Dana Ruiz",
      "Company number: (817) 555-0133",
      "Contact email: dana.ruiz@zztest.example",
      ["Street address: 12 Rail Yard Rd", "\t", "500 Workshop Lane"],
      "City: Fort Worth, TX 76102",
      "Prepared by: Kevin Posadas",
      "Phone: (214) 555-0101",
      "Email: kevin@airmazterz.com",
    ]),
  );
  assert.equal(labeledDocx.fields.contactName.value, "Dana Ruiz");
  assert.equal(labeledDocx.fields.address.value, "12 Rail Yard Rd");
  assert.equal(labeledDocx.fields.city.value, "Fort Worth, TX 76102");
  assertNoAirmazterzContact(labeledDocx.fields);

  const signed = parseProposalText(SIGNATURES.join("\n"));
  assert.equal(signed.name.value, "ZZ TEST Mechanical");
  assert.equal(signed.contactName.value, "Pat Example");
  assert.equal(signed.phone.value, "(972) 555-0100");
  assert.equal(signed.email.value, "pat.example@zztest.example");
  assert.equal(signed.address.value, "4100 Commerce Street");
  assert.equal(signed.city.value, "Dallas, TX 75201");
  assert.deepEqual(
    signed.billRates.map((rate) => [rate.trade, rate.rate]),
    [["Journeyman", 85]],
  );
  assertNoAirmazterzContact(signed);
  const signedPdf = await readProposal(
    "zz-signed.pdf",
    placedPdf([
      { x: 72, y: 740, text: "Company: ZZ TEST Mechanical" },
      { x: 400, y: 740, text: "Kevin Posadas, Owner" },
      { x: 72, y: 722, text: "Address: 4100 Commerce Street, Dallas, TX 75201" },
      { x: 400, y: 722, text: "500 Workshop Lane, Arlington, TX 76010" },
      { x: 72, y: 690, text: "Client signature:" },
      { x: 72, y: 672, text: "Pat Example" },
      { x: 72, y: 654, text: "(972) 555-0100" },
      { x: 72, y: 636, text: "pat.example@zztest.example" },
      { x: 72, y: 600, text: "Signature:" },
      { x: 72, y: 582, text: "Kevin Posadas" },
      { x: 72, y: 564, text: "Airmazterz LLC" },
      { x: 72, y: 546, text: "Phone: (682) 555-0166" },
      { x: 72, y: 528, text: "Email: kevin.posadas@airmazterz.com" },
    ]),
  );
  assert.equal(signedPdf.fields.contactName.value, "Pat Example");
  assert.equal(signedPdf.fields.phone.value, "(972) 555-0100");
  assert.equal(signedPdf.fields.email.value, "pat.example@zztest.example");
  assert.equal(signedPdf.fields.address.value, "4100 Commerce Street");
  assert.equal(signedPdf.fields.city.value, "Dallas, TX 75201");
  assertNoAirmazterzContact(signedPdf.fields);

  const buried = parseProposalText("Company: ZZ TEST Mechanical\nScope of work\nCall (972) 555-0198 to schedule.\nPO: 99112");
  assert.equal(buried.phone.value, "");
  assert.equal(buried.email.value, "");
  assert.equal(buried.address.value, "");
});

test("upload fills blank company boxes and leaves values an admin already entered", () => {
  const parsed = parseProposalText(LETTER.join("\n"));
  const blank = fillBlankCompanyFields(
    { name: "ZZ TEST Mechanical", contactName: "", phone: "", email: "", address: "", city: "", overtimeTerms: "", billRates: [] },
    parsed,
  );
  assert.equal(blank.fill.name, null);
  assert.equal(blank.fill.contactName.value, "Pat Example");
  assert.equal(blank.fill.phone.value, "(972) 555-0100");
  assert.equal(blank.fill.email.value, "pat.example@zztest.example");
  assert.equal(blank.fill.address.value, "4100 Commerce Street, Suite 200");
  assert.equal(blank.fill.city.value, "Dallas, TX 75201");
  assert.equal(blank.fill.overtimeTerms.value, "Time and a half after 40 hours in a week.");
  assert.deepEqual(
    blank.billRates.map((rate) => [rate.trade, rate.rate]),
    [
      ["Journeyman Mechanic", 85],
      ["Apprentice", 42.5],
    ],
  );
  assert.deepEqual(blank.skipped, []);

  const kept = fillBlankCompanyFields(
    {
      name: "ZZ Kept Mechanical",
      contactName: "Ada Kept",
      phone: "214-555-0000",
      email: "ada.kept@zztest.example",
      address: "",
      city: "Dallas",
      overtimeTerms: "Double time on Sunday.",
      billRates: [{ trade: "Journeyman Mechanic", rate: "90.00" }],
    },
    parsed,
  );
  assert.equal(kept.fill.name, null);
  assert.equal(kept.fill.contactName, null);
  assert.equal(kept.fill.phone, null);
  assert.equal(kept.fill.email, null);
  assert.equal(kept.fill.city, null);
  assert.equal(kept.fill.overtimeTerms, null);
  assert.equal(kept.fill.address.value, "4100 Commerce Street, Suite 200");
  assert.deepEqual(
    kept.billRates.map((rate) => rate.trade),
    ["Apprentice"],
  );
  assert.deepEqual(
    kept.skipped.map((item) => item.label),
    ["Company name", "Contact name", "Phone", "Email", "City", "Overtime terms", "Journeyman Mechanic"],
  );

  const samePhone = fillBlankCompanyFields({ name: "ZZ TEST Mechanical", phone: "214.555.0000", billRates: [] }, {
    ...parsed,
    phone: { value: "(214) 555-0000", snippet: "Phone: (214) 555-0000" },
  });
  assert.equal(samePhone.fill.phone, null);
  assert.equal(samePhone.skipped.some((item) => item.field === "phone"), false);
});

async function start() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "airmaz-proposal-"));
  const db = openDatabase(path.join(dir, "app.sqlite"));
  const app = createApp(db);
  const server = await new Promise((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });
  const { port } = server.address();
  return {
    db,
    base: `http://127.0.0.1:${port}`,
    async close() {
      await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

async function login(base, db) {
  await createEmployee(db, {
    username: "test.admin",
    name: "Test Admin",
    pin: "correct-horse",
    role: "superadmin",
  });
  await createEmployee(db, { username: "test.worker", name: "Test Worker", pin: "246810" });
  const admin = await fetch(`${base}/api/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "test.admin", pin: "correct-horse" }),
  });
  const crew = await fetch(`${base}/api/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "test.worker", pin: "246810" }),
  });
  return { admin: (await admin.json()).token, crew: (await crew.json()).token };
}

async function postFile(base, token, urlPath, filename, buffer, fields) {
  const body = new FormData();
  if (fields) {
    for (const [key, value] of Object.entries(fields)) body.append(key, value);
  }
  body.append("proposal", new Blob([buffer]), filename);
  const response = await fetch(base + urlPath, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
    body,
  });
  const type = response.headers.get("content-type") || "";
  const data = type.includes("json") ? await response.json() : await response.text();
  return { response, data };
}

test("upload previews without saving, then Save stores the edited company and the file", async () => {
  const harness = await start();
  const { db, base } = harness;
  try {
    const { admin, crew } = await login(base, db);
    const pdf = simplePdf(SAMPLE);
    const denied = await postFile(base, crew, "/api/admin/proposals/extract", "zz-test.pdf", pdf);
    assert.equal(denied.response.status, 403);

    const preview = await postFile(base, admin, "/api/admin/proposals/extract", "zz-test.pdf", pdf);
    assert.equal(preview.response.status, 200);
    assertSample(preview.data.fields);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM companies").get().n, 0);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM company_proposals").get().n, 0);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM company_proposal_files").get().n, 0);
    const uploaded = db.prepare("SELECT action, after_json FROM admin_audit WHERE action = 'proposal.upload'").get();
    assert.equal(uploaded.action, "proposal.upload");
    assert.equal(uploaded.after_json.includes("%PDF"), false);
    assert.equal(activitySummary({ action: "proposal.upload", after: JSON.parse(uploaded.after_json) }).label, "Uploaded proposal");

    const empty = await postFile(base, admin, "/api/admin/proposals/extract", "scan.pdf", simplePdf([]));
    assert.equal(empty.response.status, 200);
    assert.equal(empty.data.textFound, false);
    assert.equal(empty.data.fields.name.value, "");

    const notes = await postFile(base, admin, "/api/admin/proposals/extract", "notes.txt", Buffer.from("Company: ZZ TEST Mechanical"));
    assert.equal(notes.response.status, 400);
    assert.match(notes.data.error, /PDF or Word/);

    const huge = Buffer.alloc(PROPOSAL_MAX_BYTES + 1);
    huge.write("%PDF-");
    const tooBig = await postFile(base, admin, "/api/admin/proposals/extract", "big.pdf", huge);
    assert.equal(tooBig.response.status, 400);
    assert.match(tooBig.data.error, /15 MB/);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM companies").get().n, 0);

    const ownerId = db.prepare("SELECT id FROM employees WHERE username = 'test.admin'").get().id;
    const rates = preview.data.fields.billRates.map((rate) =>
      rate.trade === "Apprentice" ? { trade: rate.trade, rate: "44.00" } : { trade: rate.trade, rate: rate.rate },
    );
    const saved = await postFile(base, admin, "/api/admin/companies", "zz-test.pdf", pdf, {
      name: preview.data.fields.name.value,
      contactName: "Edited Example",
      phone: preview.data.fields.phone.value,
      city: "Dallas",
      address: "100 Main St",
      ownerId,
      active: "yes",
      overtimeTerms: preview.data.fields.overtimeTerms.value,
      billRates: JSON.stringify(rates),
    });
    assert.equal(saved.response.status, 201, JSON.stringify(saved.data));
    assert.equal(saved.data.name, "ZZ TEST Mechanical");
    assert.equal(saved.data.contactName, "Edited Example");
    assert.equal(saved.data.proposalFile, "zz-test.pdf");
    assert.match(saved.data.billRates, /Apprentice \$44\.00/);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM companies").get().n, 1);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM company_proposals").get().n, 0);
    const stored = db.prepare("SELECT body, filename FROM company_proposal_files").get();
    assert.equal(stored.filename, "zz-test.pdf");
    assert.equal(Buffer.compare(stored.body, pdf), 0);

    const page = await fetch(`${base}/api/admin/companies?scope=all`, { headers: { Authorization: `Bearer ${admin}` } });
    const listed = await page.json();
    const company = listed.companies.find((item) => item.name === "ZZ TEST Mechanical");
    assert.equal(company.contactName, "Edited Example");
    assert.equal(company.city, "Dallas");
    assert.equal(company.overtimeTerms, "Time and a half after 40 hours in a week.");
    assert.equal(company.proposals.length, 1);
    assert.equal(company.proposals[0].filename, "zz-test.pdf");
    assert.match(company.proposals[0].centralTime, / CT$/);
    assert.deepEqual(
      company.billRates.map((rate) => [rate.trade, rate.rate]),
      [
        ["Journeyman Mechanic", 85],
        ["Apprentice", 44],
      ],
    );

    const download = await fetch(`${base}/api/admin/companies/${company.id}/proposals/${company.proposals[0].id}`, {
      headers: { Authorization: `Bearer ${admin}` },
    });
    assert.equal(download.status, 200);
    assert.equal(download.headers.get("content-type"), "application/pdf");
    assert.equal(Buffer.compare(Buffer.from(await download.arrayBuffer()), pdf), 0);

    const created = db.prepare("SELECT after_json FROM admin_audit WHERE action = 'company.create'").get();
    const after = JSON.parse(created.after_json);
    assert.equal(after.contactName, "Edited Example");
    assert.equal(after.proposalFile, "zz-test.pdf");
    assert.equal(JSON.stringify(after).includes("%PDF"), false);
    assert.equal(activitySummary({ action: "company.create", after }).lines.some((line) => line.startsWith("Proposal:")), true);

    const docxPreview = await postFile(base, admin, "/api/admin/proposals/extract", "zz-test.docx", await simpleDocx(SAMPLE));
    assert.equal(docxPreview.response.status, 200);
    assert.equal(docxPreview.data.fields.name.value, "ZZ TEST Mechanical");
  } finally {
    await harness.close();
  }
});

async function request(base, urlPath, { method = "GET", token, body } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const response = await fetch(base + urlPath, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let data = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = {};
  }
  return { response, data, text };
}

test("uploading proposals adds each file, newest first, and remove deletes only that one", async () => {
  const harness = await start();
  const { db, base } = harness;
  try {
    const { admin } = await login(base, db);
    const ownerId = db.prepare("SELECT id FROM employees WHERE username = 'test.admin'").get().id;
    const created = await request(base, "/api/admin/companies", {
      method: "POST",
      token: admin,
      body: { name: "ZZ Multi Mechanical", ownerId },
    });
    assert.equal(created.response.status, 201, created.text);
    const companyId = created.data.id;
    const older = simplePdf(["Older ZZ proposal"]);
    const newer = simplePdf(["Newer ZZ proposal"]);
    const first = await postFile(base, admin, `/api/admin/companies/${companyId}/proposals`, "older.pdf", older);
    const second = await postFile(base, admin, `/api/admin/companies/${companyId}/proposals`, "newer.pdf", newer);
    assert.equal(first.response.status, 201, JSON.stringify(first.data));
    assert.equal(second.response.status, 201, JSON.stringify(second.data));
    assert.notEqual(first.data.id, second.data.id);
    assert.match(first.data.centralTime, / CT$/);
    assert.equal(first.data.uploadedBy, "Test Admin (test.admin)");

    const stored = db.prepare("SELECT id, filename, body FROM company_proposal_files").all();
    assert.equal(stored.length, 2);
    const olderRow = stored.find((row) => row.filename === "older.pdf");
    const newerRow = stored.find((row) => row.filename === "newer.pdf");
    assert.equal(Buffer.compare(olderRow.body, older), 0);
    assert.equal(Buffer.compare(newerRow.body, newer), 0);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM admin_audit WHERE action = 'proposal.add'").get().n, 2);

    db.prepare("UPDATE company_proposal_files SET created_at = ? WHERE id = ?").run("2024-08-02T18:00:00.000Z", first.data.id);
    db.prepare("UPDATE company_proposal_files SET created_at = ? WHERE id = ?").run("2024-01-02T18:00:00.000Z", second.data.id);
    const page = await request(base, "/api/admin/companies?scope=all", { token: admin });
    const company = page.data.companies.find((item) => item.id === companyId);
    assert.deepEqual(
      company.proposals.map((file) => file.filename),
      ["older.pdf", "newer.pdf"],
    );
    assert.equal(JSON.stringify(company.proposals).includes("%PDF"), false);

    const other = await request(base, "/api/admin/companies", {
      method: "POST",
      token: admin,
      body: { name: "ZZ Other Mechanical", ownerId },
    });
    const wrong = await request(base, `/api/admin/companies/${other.data.id}/proposals/${second.data.id}/remove`, {
      method: "POST",
      token: admin,
      body: {},
    });
    assert.equal(wrong.response.status, 404);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM company_proposal_files WHERE id = ?").get(second.data.id).n, 1);

    const removed = await request(base, `/api/admin/companies/${companyId}/proposals/${second.data.id}/remove`, {
      method: "POST",
      token: admin,
      body: {},
    });
    assert.equal(removed.response.status, 200, removed.text);
    assert.equal(removed.data.filename, "newer.pdf");
    const left = db.prepare("SELECT filename, body FROM company_proposal_files WHERE company_id = ?").all(companyId);
    assert.equal(left.length, 1);
    assert.equal(left[0].filename, "older.pdf");
    assert.equal(Buffer.compare(left[0].body, older), 0);

    const audit = db.prepare("SELECT actor, before_json, after_json FROM admin_audit WHERE action = 'proposal.remove'").get();
    assert.equal(audit.actor, "Test Admin (test.admin)");
    const before = JSON.parse(audit.before_json);
    const after = JSON.parse(audit.after_json);
    assert.equal(before.filename, "newer.pdf");
    assert.equal(after.filename, "newer.pdf");
    assert.equal(after.status, "removed");
    assert.equal(`${audit.before_json}${audit.after_json}`.includes("%PDF"), false);
    assert.equal(activitySummary({ action: "proposal.remove", before, after }).label, "Removed proposal");

    const afterRemove = await request(base, "/api/admin/companies?scope=all", { token: admin });
    const remaining = afterRemove.data.companies.find((item) => item.id === companyId);
    assert.deepEqual(
      remaining.proposals.map((file) => file.filename),
      ["older.pdf"],
    );
    const download = await fetch(`${base}/api/admin/companies/${companyId}/proposals/${first.data.id}`, {
      headers: { Authorization: `Bearer ${admin}` },
    });
    assert.equal(download.status, 200);
    assert.equal(Buffer.compare(Buffer.from(await download.arrayBuffer()), older), 0);
    const gone = await fetch(`${base}/api/admin/companies/${companyId}/proposals/${second.data.id}`, {
      headers: { Authorization: `Bearer ${admin}` },
    });
    assert.equal(gone.status, 404);
    assert.equal((await gone.text()).includes("%PDF"), false);
  } finally {
    await harness.close();
  }
});

test("an existing company proposal is copied once and the original row stays", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "airmaz-proposal-migrate-"));
  const dbPath = path.join(dir, "app.sqlite");
  const pdf = simplePdf(["Legacy signed proposal"]);
  const createdAt = "2024-03-01T15:00:00.000Z";
  let companyId;
  const first = openDatabase(dbPath);
  try {
    const admin = await createEmployee(first, {
      username: "zz.admin",
      name: "ZZ Admin",
      pin: "correct-horse",
      role: "admin",
    });
    const company = createCompany(first, { name: "ZZ Legacy Mechanical", ownerId: admin.id }, "ZZ Admin (zz.admin)");
    companyId = company.id;
    first
      .prepare(
        `INSERT INTO company_proposals (company_id, filename, content_type, size_bytes, body, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(companyId, "legacy.pdf", "application/pdf", pdf.length, pdf, createdAt);
    assert.equal(first.prepare("SELECT COUNT(*) AS n FROM company_proposal_files").get().n, 0);
  } finally {
    first.close();
  }

  const second = openDatabase(dbPath);
  let server;
  try {
    const copied = second.prepare("SELECT * FROM company_proposal_files").all();
    assert.equal(copied.length, 1);
    assert.equal(copied[0].company_id, companyId);
    assert.equal(copied[0].filename, "legacy.pdf");
    assert.equal(copied[0].content_type, "application/pdf");
    assert.equal(copied[0].size_bytes, pdf.length);
    assert.equal(copied[0].uploaded_by, "ZZ Admin (zz.admin)");
    assert.equal(copied[0].created_at, createdAt);
    assert.equal(copied[0].central_time, "2024-03-01 09:00:00 CT");
    assert.equal(Buffer.compare(copied[0].body, pdf), 0);
    const legacy = second.prepare("SELECT filename, body, created_at FROM company_proposals").get();
    assert.equal(legacy.filename, "legacy.pdf");
    assert.equal(legacy.created_at, createdAt);
    assert.equal(Buffer.compare(legacy.body, pdf), 0);

    const app = createApp(second);
    server = await new Promise((resolve) => {
      const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
    });
    const base = `http://127.0.0.1:${server.address().port}`;
    const adminLogin = await request(base, "/api/login", {
      method: "POST",
      body: { username: "zz.admin", pin: "correct-horse" },
    });
    assert.equal(adminLogin.response.status, 200);
    const page = await request(base, "/api/admin/companies?scope=all", { token: adminLogin.data.token });
    const company = page.data.companies.find((item) => item.id === companyId);
    assert.equal(company.proposals.length, 1);
    assert.equal(company.proposals[0].id, copied[0].id);
    assert.equal(company.proposals[0].filename, "legacy.pdf");
    assert.equal(company.proposals[0].centralTime, "2024-03-01 09:00:00 CT");
    const proposalId = copied[0].id;
    await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    server = null;
    second.close();

    const third = openDatabase(dbPath);
    try {
      const again = third.prepare("SELECT id, body FROM company_proposal_files").all();
      assert.equal(again.length, 1);
      assert.equal(again[0].id, proposalId);
      assert.equal(Buffer.compare(again[0].body, pdf), 0);
      const legacyStill = third.prepare("SELECT body FROM company_proposals").get();
      assert.equal(Buffer.compare(legacyStill.body, pdf), 0);
    } finally {
      third.close();
    }
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));
    try {
      second.close();
    } catch {
      // already closed after the first copy check
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("company and foreman sessions cannot read proposals", async () => {
  const harness = await start();
  const { db, base } = harness;
  try {
    const { admin, crew } = await login(base, db);
    const ownerId = db.prepare("SELECT id FROM employees WHERE username = 'test.admin'").get().id;
    const created = await request(base, "/api/admin/companies", {
      method: "POST",
      token: admin,
      body: { name: "ZZ Portal Mechanical", ownerId },
    });
    assert.equal(created.response.status, 201, created.text);
    const companyId = created.data.id;
    const pdf = simplePdf(["Secret proposal body"]);
    const uploaded = await postFile(base, admin, `/api/admin/companies/${companyId}/proposals`, "zz-secret-proposal.pdf", pdf);
    assert.equal(uploaded.response.status, 201, JSON.stringify(uploaded.data));
    const fileUrl = `/api/admin/companies/${companyId}/proposals/${uploaded.data.id}`;

    const anon = await request(base, fileUrl);
    assert.equal(anon.response.status, 401);
    assert.equal(anon.text.includes("%PDF"), false);
    assert.equal(anon.text.includes("zz-secret-proposal"), false);

    const crewGet = await request(base, fileUrl, { token: crew });
    assert.equal(crewGet.response.status, 403);
    assert.equal(crewGet.data.error, "Administrator login required.");
    assert.equal(crewGet.text.includes("%PDF"), false);
    assert.equal(crewGet.text.includes("zz-secret-proposal"), false);

    const crewAdd = await postFile(base, crew, `/api/admin/companies/${companyId}/proposals`, "extra.pdf", pdf);
    assert.equal(crewAdd.response.status, 403);
    const crewRemove = await request(base, `${fileUrl}/remove`, { method: "POST", token: crew, body: {} });
    assert.equal(crewRemove.response.status, 403);
    assert.equal(crewRemove.text.includes("%PDF"), false);

    const portal = await request(base, `/api/admin/companies/${companyId}/portal`, {
      method: "POST",
      token: admin,
      body: { username: "zz.portal", pin: "135790", active: true },
    });
    assert.equal(portal.response.status, 200, portal.text);
    const foreman = await request(base, `/api/admin/companies/${companyId}/foremen`, {
      method: "POST",
      token: admin,
      body: { name: "Luis Mora", pin: "222333" },
    });
    assert.equal(foreman.response.status, 201, foreman.text);

    const companyLogin = await request(base, "/api/portal/login", {
      method: "POST",
      body: { username: "zz.portal", pin: "135790" },
    });
    assert.equal(companyLogin.response.status, 200, companyLogin.text);
    const foremanLogin = await request(base, "/api/portal/login", {
      method: "POST",
      body: { username: "zz.portal", foreman: "Luis Mora", pin: "222333" },
    });
    assert.equal(foremanLogin.response.status, 200, foremanLogin.text);

    for (const token of [companyLogin.data.token, foremanLogin.data.token]) {
      const file = await request(base, fileUrl, { token });
      assert.notEqual(file.response.status, 200);
      assert.equal(file.text.includes("%PDF"), false);
      assert.equal(file.text.includes("zz-secret-proposal"), false);
      const remove = await request(base, `${fileUrl}/remove`, { method: "POST", token, body: {} });
      assert.notEqual(remove.response.status, 200);
      assert.equal(remove.text.includes("%PDF"), false);
      const list = await request(base, "/api/admin/companies?scope=all", { token });
      assert.notEqual(list.response.status, 200);
      assert.equal(list.text.includes("zz-secret-proposal"), false);
      assert.equal(list.text.includes("%PDF"), false);
      const queue = await request(base, "/api/portal/timesheets", { token });
      assert.equal(queue.response.status, 200, queue.text);
      assert.equal(queue.text.includes("zz-secret-proposal"), false);
      assert.equal(queue.text.includes("%PDF"), false);
      assert.equal(queue.text.toLowerCase().includes("proposal"), false);
    }
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM company_proposal_files").get().n, 1);
    assert.equal(Buffer.compare(db.prepare("SELECT body FROM company_proposal_files").get().body, pdf), 0);
  } finally {
    await harness.close();
  }
});
