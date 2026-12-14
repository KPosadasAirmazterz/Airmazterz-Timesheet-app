import path from "node:path";
import { fileURLToPath } from "node:url";
import JSZip from "jszip";
import { adminActor, recordAdminAudit } from "./audit.js";

export const PROPOSAL_MAX_BYTES = 15 * 1024 * 1024;
const DOCX_XML_MAX_BYTES = 20 * 1024 * 1024;
const DOCX_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

const COMPANY_LABELS = ["company name", "client company", "customer", "client", "company"];
const CONTACT_LABELS = ["contact name", "primary contact", "attention", "attn", "contact"];
const PHONE_LABELS = ["phone number", "telephone", "cell phone", "contact phone", "mobile", "phone", "tel", "cell"];
const OVERTIME_LABELS = ["overtime terms", "ot terms", "overtime", "ot"];
const RATE_HEADINGS = new Set([
  "bill rates",
  "bill rate",
  "labor rates",
  "labor rate",
  "hourly rates",
  "hourly rate",
  "rate schedule",
  "position rates",
  "trade rates",
]);
const STOP_HEADINGS = new Set([
  ...RATE_HEADINGS,
  ...OVERTIME_LABELS,
  "scope of work",
  "scope",
  "notes",
  "terms",
  "payment terms",
  "signature",
  "acceptance",
  "total",
]);
const KNOWN_LABELS = new Set([...COMPANY_LABELS, ...CONTACT_LABELS, ...PHONE_LABELS, ...OVERTIME_LABELS]);
const RATE_DENY = new Set([
  "total",
  "subtotal",
  "tax",
  "taxes",
  "amount",
  "deposit",
  "balance",
  "grand total",
  "sum",
  "due",
  "price",
  "hours",
  "hour",
  "rate",
  "bill rate",
  "labor rate",
]);

const MONEY = String.raw`\$(\d{1,5}(?:,\d{3})*(?:\.\d{1,2})?)`;
const UNIT = String.raw`(?:\s*(?:\/|per)\s*(?:hr|hour)\.?)?`;
const RATE_LINE = new RegExp(String.raw`^(.+?)\s*[:\-–—]?\s+${MONEY}${UNIT}\s*$`, "i");
const EXPLICIT_RATE = new RegExp(
  String.raw`^(?:bill|labor)\s+rate(?:\s+for)?\s*[:\-–—]?\s+(.+?)\s*[:\-–—]\s*${MONEY}${UNIT}\s*$`,
  "i",
);
const EXPLICIT_SUFFIX = new RegExp(
  String.raw`^(.+?)\s+(?:bill|labor)\s+rate\s*[:\-–—]\s*${MONEY}${UNIT}\s*$`,
  "i",
);

function fail(status, message) {
  const error = new Error(message);
  error.status = status;
  throw error;
}

export function safeFilename(name, fallback) {
  const base = path
    .basename(String(name || ""))
    .replace(/[/\\?%*:|"<>\u0000-\u001f]/g, "_")
    .trim()
    .slice(0, 120);
  if (!base || base === "." || base === "..") return fallback;
  return base;
}

export function contentDisposition(filename) {
  const ascii = filename.replace(/[^\x20-\x7E]/g, "_").replace(/"/g, "");
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

function zipEntry(buffer, wanted) {
  const sig = Buffer.from([0x50, 0x4b, 0x05, 0x06]);
  const eocd = buffer.lastIndexOf(sig);
  if (eocd < 0 || eocd + 22 > buffer.length) return null;
  const count = buffer.readUInt16LE(eocd + 10);
  const cdOffset = buffer.readUInt32LE(eocd + 16);
  if (count > 200 || cdOffset === 0xffffffff || cdOffset >= buffer.length) return null;
  let offset = cdOffset;
  for (let i = 0; i < count; i += 1) {
    if (offset + 46 > buffer.length || buffer.readUInt32LE(offset) !== 0x02014b50) return null;
    const compressed = buffer.readUInt32LE(offset + 20);
    const uncompressed = buffer.readUInt32LE(offset + 24);
    const nameLen = buffer.readUInt16LE(offset + 28);
    const extraLen = buffer.readUInt16LE(offset + 30);
    const commentLen = buffer.readUInt16LE(offset + 32);
    const filename = buffer.toString("utf8", offset + 46, offset + 46 + nameLen);
    if (filename === wanted) return { compressed, uncompressed };
    offset += 46 + nameLen + extraLen + commentLen;
  }
  return null;
}

/**
 * PDF or DOCX only, 15 MB or smaller. A file that is neither is not a proposal.
 * DOCX must contain word/document.xml and must not expand past 20 MB.
 */
export function inspectProposal(filename, buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    return { ok: false, error: "Choose a PDF or Word file (.docx)." };
  }
  if (buffer.length > PROPOSAL_MAX_BYTES) {
    return { ok: false, error: "The proposal must be 15 MB or smaller." };
  }
  const lower = String(filename || "").toLowerCase();
  if (lower.endsWith(".pdf")) {
    if (buffer.subarray(0, 5).toString("latin1") !== "%PDF-") {
      return { ok: false, error: "Choose a PDF or Word file (.docx)." };
    }
    return { ok: true, kind: "pdf", contentType: "application/pdf" };
  }
  if (lower.endsWith(".docx")) {
    if (buffer.subarray(0, 2).toString("latin1") !== "PK") {
      return { ok: false, error: "Choose a PDF or Word file (.docx)." };
    }
    const entry = zipEntry(buffer, "word/document.xml");
    if (!entry || entry.uncompressed === 0 || entry.uncompressed > DOCX_XML_MAX_BYTES || entry.compressed > buffer.length) {
      return { ok: false, error: "The proposal could not be read." };
    }
    return { ok: true, kind: "docx", contentType: DOCX_TYPE };
  }
  return { ok: false, error: "Choose a PDF or Word file (.docx)." };
}

function linesFromItems(items) {
  const rows = [];
  for (const item of items) {
    if (!item.str || !item.str.trim()) continue;
    const y = item.transform[5];
    const x = item.transform[4];
    let row = rows.find((candidate) => Math.abs(candidate.y - y) < 2);
    if (!row) {
      row = { y, parts: [] };
      rows.push(row);
    }
    row.parts.push({ x, str: item.str });
  }
  rows.sort((a, b) => b.y - a.y);
  return rows
    .map((row) => {
      row.parts.sort((a, b) => a.x - b.x);
      return row.parts
        .map((part) => part.str)
        .join(" ")
        .replace(/\s+/g, " ")
        .trim();
    })
    .filter(Boolean)
    .join("\n");
}

async function pdfText(buffer) {
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const pdfjsRoot = path.dirname(fileURLToPath(import.meta.resolve("pdfjs-dist/package.json")));
  const standardFontDataUrl = path.join(pdfjsRoot, "standard_fonts") + path.sep;
  const doc = await getDocument({
    data: new Uint8Array(buffer),
    disableWorker: true,
    isEvalSupported: false,
    useSystemFonts: false,
    useWasm: false,
    verbosity: 0,
    standardFontDataUrl,
  }).promise;
  try {
    const pages = [];
    for (let number = 1; number <= doc.numPages; number += 1) {
      const page = await doc.getPage(number);
      const content = await page.getTextContent();
      pages.push(linesFromItems(content.items));
    }
    return pages.filter(Boolean).join("\n");
  } finally {
    await doc.destroy();
  }
}

function decodeXml(text) {
  return text
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, num) => String.fromCodePoint(Number(num)));
}

async function docxText(buffer) {
  const zip = await JSZip.loadAsync(buffer);
  const file = zip.file("word/document.xml");
  if (!file) throw new Error("Missing word/document.xml");
  const xml = await file.async("string");
  if (xml.length > DOCX_XML_MAX_BYTES) throw new Error("DOCX text is too large.");
  return decodeXml(
    xml
      .replace(/<w:tab\/>/g, "\t")
      .replace(/<w:br\/>/g, "\n")
      .replace(/<\/w:p>/g, "\n")
      .replace(/<[^>]+>/g, ""),
  );
}

export async function readProposal(filename, buffer) {
  const inspected = inspectProposal(filename, buffer);
  if (!inspected.ok) fail(400, inspected.error);
  try {
    const text = inspected.kind === "pdf" ? await pdfText(buffer) : await docxText(buffer);
    const trimmed = text && text.trim() ? text : "";
    return {
      kind: inspected.kind,
      contentType: inspected.contentType,
      textFound: Boolean(trimmed),
      fields: parseProposalText(trimmed),
    };
  } catch (cause) {
    if (cause?.status) throw cause;
    console.error(cause?.message || cause);
    fail(400, "The proposal could not be read.");
  }
}

function labeledLine(line) {
  const match = /^([A-Za-z][A-Za-z .'/]{0,40}?)\s*[:\-–—]\s*(.*)$/.exec(line);
  if (!match) return null;
  return { label: match[1].trim().toLowerCase().replace(/\s+/g, " "), value: match[2].trim() };
}

function bareHeading(line) {
  return line.replace(/[:\-–—]\s*$/, "").trim().toLowerCase().replace(/\s+/g, " ");
}

function isSectionBreak(line) {
  const heading = bareHeading(line);
  if (STOP_HEADINGS.has(heading) && heading === line.replace(/[:\-–—]\s*$/, "").trim().toLowerCase()) return true;
  const labeled = labeledLine(line);
  return Boolean(labeled && KNOWN_LABELS.has(labeled.label));
}

function usablePhone(value) {
  const cleaned = value.trim();
  if (!cleaned || cleaned.length > 40) return "";
  const digits = cleaned.replace(/\D/g, "");
  if (digits.length < 7 || digits.length > 15) return "";
  if (!/(?:\+?1[\s.\-]?)?(?:\(\d{3}\)|\d{3})[\s.\-]?\d{3}[\s.\-]?\d{4}/.test(cleaned)) return "";
  return cleaned;
}

function usableName(value, max) {
  const cleaned = value.replace(/\s+/g, " ").trim();
  if (!cleaned || cleaned.length > max || !/[A-Za-z]/.test(cleaned)) return "";
  if (usablePhone(cleaned)) return "";
  return cleaned;
}

function capText(value, max) {
  const cleaned = value.replace(/\s+/g, " ").trim();
  if (cleaned.length <= max) return cleaned;
  const cut = cleaned.slice(0, max);
  const space = cut.lastIndexOf(" ");
  if (space >= max - 40) return cut.slice(0, space).trim();
  return cut.trim();
}

function parseMoney(raw) {
  const cleaned = String(raw).replace(/,/g, "");
  if (!/^\d{1,5}(\.\d{1,2})?$/.test(cleaned)) return null;
  const rate = Number(cleaned);
  if (!(rate > 0) || rate > 10000) return null;
  return rate;
}

function emptyFields() {
  return {
    name: { value: "", snippet: "" },
    contactName: { value: "", snippet: "" },
    phone: { value: "", snippet: "" },
    overtimeTerms: { value: "", snippet: "" },
    billRates: [],
  };
}

/**
 * Fill only labeled values. A missing label stays blank. The same trade with
 * two different dollar amounts is left out, because the text does not say which rate.
 */
export function parseProposalText(text) {
  const fields = emptyFields();
  if (typeof text !== "string" || !text.trim()) return fields;
  const lines = text
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trim());
  const found = { name: null, contact: null, phone: null, overtime: null };
  const rates = new Map();

  const pushRate = (rawTrade, rawMoney, snippet) => {
    let trade = rawTrade.replace(/\s+/g, " ").trim().replace(/[:\-–—]\s*$/, "").trim();
    if (trade.length < 2 || trade.length > 80 || !/[A-Za-z]/.test(trade)) return false;
    if (RATE_DENY.has(trade.toLowerCase())) return false;
    const rate = parseMoney(rawMoney);
    if (rate == null) return false;
    const key = trade.toLowerCase();
    const existing = rates.get(key);
    if (!existing) {
      rates.set(key, { trade, rate, snippet, omit: false });
      return true;
    }
    if (existing.rate !== rate) existing.omit = true;
    return true;
  };

  const addExplicit = (line) => {
    const prefixed = EXPLICIT_RATE.exec(line);
    if (prefixed) return pushRate(prefixed[1], prefixed[2], line);
    const suffixed = EXPLICIT_SUFFIX.exec(line);
    if (suffixed) return pushRate(suffixed[1], suffixed[2], line);
    return false;
  };

  const addSectionRate = (line) => {
    if (addExplicit(line)) return;
    const match = RATE_LINE.exec(line);
    if (match) pushRate(match[1], match[2], line);
  };

  const readOvertime = (index, firstValue) => {
    const parts = [];
    if (firstValue) parts.push(firstValue);
    for (let cursor = index + 1; cursor < lines.length; cursor += 1) {
      const line = lines[cursor];
      if (!line || isSectionBreak(line)) break;
      parts.push(line);
    }
    const value = capText(parts.join(" "), 500);
    if (!value || !/[A-Za-z]/.test(value)) return { value: "", snippet: "" };
    return { value, snippet: value };
  };

  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (!line) {
      index += 1;
      continue;
    }
    const heading = bareHeading(line);
    if (OVERTIME_LABELS.includes(heading) && !labeledLine(line) && !found.overtime) {
      const paragraph = readOvertime(index, "");
      if (paragraph.value) found.overtime = paragraph;
      index += 1;
      continue;
    }
    if (RATE_HEADINGS.has(heading)) {
      index += 1;
      let blanks = 0;
      while (index < lines.length) {
        const next = lines[index];
        if (!next) {
          blanks += 1;
          if (blanks >= 2) {
            index += 1;
            break;
          }
          index += 1;
          continue;
        }
        blanks = 0;
        if (isSectionBreak(next)) break;
        addSectionRate(next);
        index += 1;
      }
      continue;
    }
    const labeled = labeledLine(line);
    if (labeled && COMPANY_LABELS.includes(labeled.label) && !found.name) {
      const value = usableName(labeled.value, 80);
      if (value) found.name = { value, snippet: line };
    } else if (labeled && CONTACT_LABELS.includes(labeled.label) && !found.contact) {
      const value = usableName(labeled.value, 80);
      if (value) found.contact = { value, snippet: line };
    } else if (labeled && PHONE_LABELS.includes(labeled.label) && !found.phone) {
      const value = usablePhone(labeled.value);
      if (value) found.phone = { value, snippet: line };
    } else if (labeled && OVERTIME_LABELS.includes(labeled.label) && !found.overtime) {
      const paragraph = readOvertime(index, labeled.value);
      if (paragraph.value) found.overtime = paragraph;
    }
    if (!RATE_HEADINGS.has(heading)) addExplicit(line);
    index += 1;
  }

  fields.name = found.name || fields.name;
  fields.contactName = found.contact || fields.contactName;
  fields.phone = found.phone || fields.phone;
  fields.overtimeTerms = found.overtime || fields.overtimeTerms;
  fields.billRates = [...rates.values()]
    .filter((rate) => !rate.omit)
    .map(({ trade, rate, snippet }) => ({ trade, rate, snippet }));
  return fields;
}

export function billRatesText(rates) {
  if (!rates?.length) return "";
  return rates.map((rate) => `${rate.trade} $${Number(rate.rate).toFixed(2)}`).join(", ");
}

function logUpload(db, actor, after) {
  recordAdminAudit(db, {
    actor,
    action: "proposal.upload",
    targetType: "proposal",
    targetId: null,
    before: null,
    after,
  });
}

/**
 * Read the proposal and write an activity row. Does not create a company or store the file.
 */
export async function previewProposal(db, employee, file) {
  const actor = adminActor(employee);
  const filename = safeFilename(file?.filename, "proposal");
  const sizeBytes = Buffer.isBuffer(file?.buffer) ? file.buffer.length : 0;
  if (!file?.tooBig && (!Buffer.isBuffer(file?.buffer) || file.buffer.length === 0)) {
    fail(400, "Choose a PDF or Word file (.docx).");
  }
  if (file.tooBig || sizeBytes > PROPOSAL_MAX_BYTES) {
    logUpload(db, actor, { filename, error: "The proposal must be 15 MB or smaller." });
    fail(400, "The proposal must be 15 MB or smaller.");
  }
  try {
    const read = await readProposal(file.filename, file.buffer);
    logUpload(db, actor, {
      filename,
      sizeBytes,
      textFound: read.textFound,
      name: read.fields.name.value,
      contactName: read.fields.contactName.value,
      phone: read.fields.phone.value,
      overtimeTerms: read.fields.overtimeTerms.value,
      billRates: billRatesText(read.fields.billRates),
    });
    return { filename, textFound: read.textFound, fields: read.fields };
  } catch (error) {
    logUpload(db, actor, {
      filename,
      sizeBytes,
      error: error?.message || "The proposal could not be read.",
    });
    if (error?.status) throw error;
    fail(400, "The proposal could not be read.");
  }
}
