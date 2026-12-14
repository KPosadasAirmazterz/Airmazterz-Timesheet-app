import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import JSZip from "jszip";
import { createEmployee } from "../server/accounts.js";
import { createApp } from "../server/app.js";
import { openDatabase } from "../server/db.js";
import { projectLabel } from "../server/labels.js";
import { parseProposalText, PROPOSAL_MAX_BYTES, readProposal } from "../server/proposal.js";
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

function simplePdf(lines) {
  const escape = (value) => value.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
  let y = 740;
  const commands = ["BT", "/F1 12 Tf"];
  for (const line of lines) {
    commands.push(`1 0 0 1 72 ${y} Tm (${escape(line)}) Tj`);
    y -= 18;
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

function escapeXml(value) {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

async function simpleDocx(lines) {
  const zip = new JSZip();
  const paragraphs = lines
    .map((line) => `<w:p><w:r><w:t xml:space="preserve">${escapeXml(line)}</w:t></w:r></w:p>`)
    .join("");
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
    role: "admin",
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
    const stored = db.prepare("SELECT body, filename FROM company_proposals").get();
    assert.equal(stored.filename, "zz-test.pdf");
    assert.equal(Buffer.compare(stored.body, pdf), 0);

    const page = await fetch(`${base}/api/admin/companies?scope=all`, { headers: { Authorization: `Bearer ${admin}` } });
    const listed = await page.json();
    const company = listed.companies.find((item) => item.name === "ZZ TEST Mechanical");
    assert.equal(company.contactName, "Edited Example");
    assert.equal(company.city, "Dallas");
    assert.equal(company.overtimeTerms, "Time and a half after 40 hours in a week.");
    assert.equal(company.proposal.filename, "zz-test.pdf");
    assert.deepEqual(
      company.billRates.map((rate) => [rate.trade, rate.rate]),
      [
        ["Journeyman Mechanic", 85],
        ["Apprentice", 44],
      ],
    );

    const download = await fetch(`${base}/api/admin/companies/${company.id}/proposal`, {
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
