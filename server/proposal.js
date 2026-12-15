import path from "node:path";
import { fileURLToPath } from "node:url";
import JSZip from "jszip";
import { adminActor, recordAdminAudit } from "./audit.js";

export const PROPOSAL_MAX_BYTES = 15 * 1024 * 1024;
const DOCX_XML_MAX_BYTES = 20 * 1024 * 1024;
const DOCX_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

const COMPANY_LABELS = ["company name", "client company", "prepared for", "customer", "client", "company", "to"];
const COMPANY_RANK = new Map([
  ["company name", 0],
  ["client company", 0],
  ["company", 0],
  ["customer", 1],
  ["client", 1],
  ["prepared for", 2],
  ["to", 2],
]);
const CONTACT_LABELS = [
  "contact name",
  "company contact",
  "primary contact",
  "client signature",
  "accepted by",
  "authorized signature",
  "authorized by",
  "attention",
  "attn",
  "contact",
];
// Airmazterz is the sender. These labels belong to that signature block, not the client.
const SENDER_LABELS = new Set([
  "prepared by",
  "from",
  "signed by",
  "submitted by",
  "contractor",
  "contractor signature",
  "owner signature",
]);
const PHONE_LABELS = [
  "phone number",
  "company number",
  "company phone",
  "contact phone",
  "office phone",
  "office number",
  "telephone",
  "cell phone",
  "mobile",
  "phone",
  "tel",
  "cell",
];
const EMAIL_LABELS = ["contact email", "email address", "e-mail", "email"];
const ADDRESS_LABELS = ["street address", "mailing address", "company address", "address", "street"];
const CITY_LABELS = ["city and state", "city/state", "city"];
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
const KNOWN_LABELS = new Set([
  ...COMPANY_LABELS,
  ...CONTACT_LABELS,
  ...PHONE_LABELS,
  ...EMAIL_LABELS,
  ...ADDRESS_LABELS,
  ...CITY_LABELS,
  ...OVERTIME_LABELS,
]);
const STATES = new Set(
  "AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY".split(
    " ",
  ),
);
const STATE_NAMES = new Set([
  "alabama",
  "alaska",
  "arizona",
  "arkansas",
  "california",
  "colorado",
  "connecticut",
  "delaware",
  "florida",
  "georgia",
  "hawaii",
  "idaho",
  "illinois",
  "indiana",
  "iowa",
  "kansas",
  "kentucky",
  "louisiana",
  "maine",
  "maryland",
  "massachusetts",
  "michigan",
  "minnesota",
  "mississippi",
  "missouri",
  "montana",
  "nebraska",
  "nevada",
  "new hampshire",
  "new jersey",
  "new mexico",
  "new york",
  "north carolina",
  "north dakota",
  "ohio",
  "oklahoma",
  "oregon",
  "pennsylvania",
  "rhode island",
  "south carolina",
  "south dakota",
  "tennessee",
  "texas",
  "utah",
  "vermont",
  "virginia",
  "washington",
  "west virginia",
  "wisconsin",
  "wyoming",
  "district of columbia",
]);
const NOT_A_PERSON = new Set([
  "the",
  "this",
  "dear",
  "please",
  "proposal",
  "hourly",
  "rate",
  "rates",
  "agreement",
  "service",
  "master",
  "page",
  "date",
  "attention",
  "attn",
  "phone",
  "email",
  "address",
  "from",
  "to",
  "bill",
  "labor",
  "overtime",
  "signature",
  "accepted",
  "respectfully",
  "submitted",
  "sincerely",
  "regards",
]);
const COMPANY_WORD =
  /\b(llc|l\.l\.c\.|inc|incorporated|corp|corporation|company|co\.|ltd|llp|plc|mechanical|services|service|construction|fabrication|fabricators|industrial|industries|group|partners|enterprises|solutions)\b/i;
const EMAIL_RE = /\b([a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,})\b/i;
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
    const transform = item.transform || [];
    const x = transform[4] || 0;
    const y = transform[5] || 0;
    const fontSize = Math.abs(transform[0]) || Math.abs(transform[3]) || item.height || 12;
    let row = rows.find((candidate) => Math.abs(candidate.y - y) < 2);
    if (!row) {
      row = { y, parts: [] };
      rows.push(row);
    }
    const text = item.str.trim();
    const width = item.width > 0 ? item.width : text.length * fontSize * 0.5;
    row.parts.push({ x, str: text, width, fontSize });
  }
  rows.sort((a, b) => b.y - a.y);
  return rows
    .map((row) => joinRow(row.parts))
    .filter(Boolean)
    .join("\n");
}

// Pieces on one baseline are one line, but a wide gap is the next column.
// The signature block often sits on the same baseline as the client name.
function joinRow(parts) {
  parts.sort((a, b) => a.x - b.x);
  let text = "";
  let endX = null;
  let size = 12;
  for (const part of parts) {
    if (endX == null) {
      text = part.str;
    } else {
      const gap = part.x - endX;
      const limit = Math.max(Math.max(size, part.fontSize || size) * 2, 18);
      if (gap >= limit) text += `\t${part.str}`;
      else if (gap > 0.15 && !text.endsWith(" ") && !part.str.startsWith(" ")) text += ` ${part.str}`;
      else text += part.str;
    }
    endX = part.x + part.width;
    size = part.fontSize || size;
  }
  return text.replace(/[ ]+/g, " ").replace(/ *\t */g, "\t").trim();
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
      .replace(/<w:tab\s*\/>/g, "\t")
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
  return { label: match[1].trim().toLowerCase().replace(/\s+/g, " ").replace(/\.$/, ""), value: match[2].trim() };
}

function bareHeading(line) {
  return String(line).replace(/[:\-–—]\s*$/, "").trim().toLowerCase().replace(/\s+/g, " ").replace(/\.$/, "");
}

function isSenderParty(value) {
  const text = String(value || "").replace(/\s+/g, " ").trim();
  if (!text) return false;
  if (/\bairmazterz\b/i.test(text)) return true;
  if (/\bkevin(?:\s+[a-z]\.?)?\s+posadas\b/i.test(text)) return true;
  if (/^owner$/i.test(text)) return true;
  return false;
}

// Stop a value at a glued signature. Column gaps are removed before this runs.
function clipClientValue(value) {
  let text = String(value || "").replace(/\s+/g, " ").trim();
  if (!text) return "";
  const cuts = [
    /\s+kevin(?:\s+[a-z]\.?)?\s+posadas\b/i,
    /\s+airmazterz\b/i,
    /\s+prepared\s+by\b/i,
    /\s+from\s*:/i,
    /,\s*owner\b/i,
    /\s+owner\s*$/i,
  ];
  let end = text.length;
  for (const pattern of cuts) {
    const match = pattern.exec(text);
    if (match && match.index > 0 && match.index < end) end = match.index;
  }
  return text.slice(0, end).replace(/[\s,;:\-–—]+$/, "").trim();
}

function isBareLabel(text) {
  const label = bareHeading(text);
  const exact = String(text).trim().toLowerCase().replace(/\s+/g, " ");
  return label === exact && (KNOWN_LABELS.has(label) || SENDER_LABELS.has(label));
}

function columnsOf(line) {
  const raw = String(line);
  const clean = (part) => part.replace(/[ ]+/g, " ").trim();
  if (raw.includes("\t")) return raw.split(/\t+/).map(clean).filter(Boolean);
  const spaced = raw.split(/ {2,}/).map(clean).filter(Boolean);
  if (spaced.length > 1 && isBareLabel(spaced[0])) return spaced;
  const one = clean(raw);
  return one ? [one] : [];
}

function firstColumn(line) {
  return columnsOf(line)[0] || "";
}

function isSignatureText(value) {
  const text = String(value || "").replace(/\s+/g, " ").trim();
  if (!text) return false;
  if (isSenderParty(text)) return true;
  if (/^(?:prepared\s+by|signed\s+by|submitted\s+by|from)\b/i.test(text)) return true;
  return false;
}

function flatLine(line) {
  const kept = [];
  for (const col of columnsOf(line)) {
    if (kept.length && isSignatureText(col)) break;
    kept.push(col);
  }
  return clipClientValue(kept.join(" "));
}

function isSectionBreak(line) {
  const column = firstColumn(line);
  if (!column) return false;
  const heading = bareHeading(column);
  if (STOP_HEADINGS.has(heading) || KNOWN_LABELS.has(heading) || SENDER_LABELS.has(heading)) return true;
  const labeled = labeledLine(column);
  return Boolean(labeled && (KNOWN_LABELS.has(labeled.label) || SENDER_LABELS.has(labeled.label)));
}

function labelText(source) {
  const trimmed = String(source || "").trim();
  const match = /^([A-Za-z][A-Za-z .'/]{0,40}?)(?:\s*[:\-–—]|$)/.exec(trimmed);
  return (match ? match[1] : trimmed).replace(/\s+/g, " ").trim();
}

function usablePhone(value) {
  const cleaned = String(value || "").trim();
  if (!cleaned || cleaned.length > 40) return "";
  const digits = cleaned.replace(/\D/g, "");
  if (digits.length < 7 || digits.length > 15) return "";
  if (!/(?:\+?1[\s.\-]?)?(?:\(\d{3}\)|\d{3})[\s.\-]?\d{3}[\s.\-]?\d{4}/.test(cleaned)) return "";
  return cleaned;
}

function usableEmail(value) {
  const match = EMAIL_RE.exec(String(value || ""));
  if (!match) return "";
  const email = match[1];
  if (email.length > 120) return "";
  if (/airmazterz/i.test(email)) return "";
  const local = email.split("@")[0].toLowerCase();
  if (local === "kevin" || local === "kevin.posadas" || local === "kposadas" || local.startsWith("kevin.posadas")) return "";
  return email;
}

function validState(value) {
  const text = String(value || "").trim();
  if (/^[A-Za-z]{2}$/.test(text)) return STATES.has(text.toUpperCase());
  return STATE_NAMES.has(text.toLowerCase());
}

function formatState(value) {
  const text = String(value || "").trim();
  if (/^[A-Za-z]{2}$/.test(text)) return text.toUpperCase();
  return text;
}

function cityFromLine(line) {
  const text = String(line || "").replace(/\s+/g, " ").trim();
  if (!text || /^\d/.test(text) || text.length > 80) return "";
  const zipped = /^([A-Za-z][A-Za-z .'-]{1,40}?),\s*([A-Za-z]{2}|[A-Za-z][a-z]+(?:\s+[A-Za-z][a-z]+){0,3})\s+(\d{5}(?:-\d{4})?)$/.exec(text);
  if (zipped && validState(zipped[2])) return `${zipped[1].trim()}, ${formatState(zipped[2])} ${zipped[3]}`;
  const short = /^([A-Za-z][A-Za-z .'-]{1,40}?),\s*([A-Za-z]{2})$/.exec(text);
  if (short && validState(short[2])) return `${short[1].trim()}, ${formatState(short[2])}`;
  return "";
}

function looksLikeStreet(line) {
  const text = String(line || "").replace(/\s+/g, " ").trim();
  if (!text || text.length > 200) return false;
  if (usablePhone(text)) return false;
  if (/^P\.?\s*O\.?\s*Box\s+\d+\b/i.test(text)) return true;
  if (!/^\d{1,6}\s+.+$/.test(text)) return false;
  return /[A-Za-z]/.test(text);
}

function looksLikeSuite(line) {
  return /^(?:suite|ste\.?|apt\.?|apartment|unit|bldg\.?|building|#)\s*[A-Za-z0-9-]+$/i.test(String(line || "").trim());
}

function splitAddress(line) {
  const text = String(line || "").replace(/\s+/g, " ").trim();
  if (!text || isSenderParty(text)) return null;
  const combined = /^(.+?),\s*([A-Za-z][A-Za-z .'-]+?),\s*([A-Za-z]{2}|[A-Za-z][a-z]+(?:\s+[A-Za-z][a-z]+){0,3})\s+(\d{5}(?:-\d{4})?)$/.exec(text);
  if (combined && validState(combined[3]) && (looksLikeStreet(combined[1]) || /\d/.test(combined[1]))) {
    const city = cityFromLine(`${combined[2].trim()}, ${formatState(combined[3])} ${combined[4]}`);
    if (city) return { address: combined[1].trim(), city };
  }
  const city = cityFromLine(text);
  if (city && !looksLikeStreet(text)) return { address: "", city };
  if (looksLikeStreet(text)) return { address: text, city: "" };
  return null;
}

function looksLikePerson(value) {
  const text = String(value || "").replace(/\s+/g, " ").trim();
  if (!text || text.length > 80 || isSenderParty(text)) return false;
  if (COMPANY_WORD.test(text) || usablePhone(text) || usableEmail(text) || splitAddress(text)) return false;
  if (!/^[A-Z][A-Za-z.'-]+(?:\s+[A-Z][A-Za-z.'-]+){1,3}$/.test(text)) return false;
  const words = text.split(/\s+/);
  if (words.some((word) => NOT_A_PERSON.has(word.toLowerCase().replace(/\.$/, "")))) return false;
  return true;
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
    email: { value: "", snippet: "" },
    address: { value: "", snippet: "" },
    city: { value: "", snippet: "" },
    overtimeTerms: { value: "", snippet: "" },
    billRates: [],
  };
}

function fieldOnLine(line) {
  const cols = columnsOf(line);
  if (!cols.length) return null;
  const head = cols[0];
  const extras = cols.slice(1);
  const beside = extras.map((col) => clipClientValue(col)).find((col) => col && !isSenderParty(col)) || "";
  const labeled = labeledLine(head);
  if (labeled && (KNOWN_LABELS.has(labeled.label) || SENDER_LABELS.has(labeled.label))) {
    const inline = clipClientValue(labeled.value);
    return {
      label: labeled.label,
      value: inline || beside,
      hasExtras: extras.length > 0,
      source: head,
    };
  }
  if (isBareLabel(head)) {
    return { label: bareHeading(head), value: beside, hasExtras: extras.length > 0, source: head };
  }
  return null;
}

function blankSlot() {
  return { value: "", snippet: "" };
}

function presentSlot(slot) {
  if (!slot?.value) return blankSlot();
  return { value: slot.value, snippet: slot.snippet || slot.value };
}

function nextValueIndex(lines, index) {
  let cursor = index + 1;
  if (cursor < lines.length && !lines[cursor]) cursor += 1;
  return cursor;
}

/**
 * Read the client company block. A missing label stays blank. The same trade
 * with two different dollar amounts is left out. A value stops at a column
 * gap or tab, and at the sender's signature. Airmazterz's own name, address,
 * phone, and email are not the client.
 */
export function parseProposalText(text) {
  const fields = emptyFields();
  if (typeof text !== "string" || !text.trim()) return fields;
  const lines = text
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .replace(/\u00a0/g, " ")
    .split("\n")
    .map((line) => line.trim().replace(/\b[Ee][-–—][Mm]ail\b/g, (match) => (match[0] === "E" ? "Email" : "email")));
  const found = {
    name: null,
    contact: null,
    phone: null,
    email: null,
    address: null,
    city: null,
    overtime: null,
  };
  const pending = { contact: null, phone: null, email: null, address: null, city: null };
  let nameRank = Infinity;
  let region = "unknown";
  let loose = false;
  let holdLine = -1;
  let looseBlanks = 0;
  const rates = new Map();

  const discardPending = () => {
    pending.contact = null;
    pending.phone = null;
    pending.email = null;
    pending.address = null;
    pending.city = null;
  };

  const commitPending = () => {
    for (const key of ["contact", "phone", "email", "address", "city"]) {
      if (!found[key]?.value && pending[key]?.value) found[key] = pending[key];
    }
    discardPending();
  };

  const noteRegion = (label, raw) => {
    if (SENDER_LABELS.has(label) || isSenderParty(raw)) {
      discardPending();
      region = "sender";
      loose = false;
      return;
    }
    if (COMPANY_RANK.has(label) || CONTACT_LABELS.includes(label)) {
      if (region !== "client") commitPending();
      region = "client";
      loose = true;
    }
  };

  const putSlot = (key, value, snippet, max) => {
    const cleaned = max ? capText(String(value || ""), max) : String(value || "").trim();
    if (!cleaned || isSenderParty(cleaned)) return;
    const slot = { value: cleaned, snippet: snippet || cleaned, region };
    if (region === "sender") return;
    if (region === "unknown") {
      if (!pending[key]?.value) pending[key] = slot;
      return;
    }
    const current = found[key];
    if (!current?.value || current.region !== "client") found[key] = slot;
  };

  const saveAddress = (textValue, snippet) => {
    const split = splitAddress(textValue);
    if (split) {
      if (split.address) putSlot("address", split.address, snippet, 200);
      if (split.city) putSlot("city", split.city, snippet, 80);
      return true;
    }
    if (!textValue || isSenderParty(textValue) || usablePhone(textValue) || usableEmail(textValue)) return false;
    if (!/[A-Za-z]/.test(textValue)) return false;
    putSlot("address", textValue, snippet, 200);
    return true;
  };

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
      const raw = lines[cursor];
      if (!raw || isSectionBreak(raw)) break;
      const line = flatLine(raw);
      if (line) parts.push(line);
    }
    const value = capText(clipClientValue(parts.join(" ")), 500);
    if (!value || !/[A-Za-z]/.test(value) || isSenderParty(value)) return { value: "", snippet: "" };
    return { value, snippet: value };
  };

  const peekRaw = (field, index) => {
    if (field.value) return field.value;
    if (field.hasExtras) return "";
    const cursor = nextValueIndex(lines, index);
    if (cursor >= lines.length || !lines[cursor]) return "";
    const next = lines[cursor];
    if (isSectionBreak(next)) return "";
    const flat = firstColumn(next);
    if (!flat || RATE_LINE.test(flat) || EXPLICIT_RATE.test(flat) || EXPLICIT_SUFFIX.test(flat)) return "";
    return clipClientValue(flat);
  };

  const snippetFor = (source, value) => `${labelText(source)}: ${value}`;

  const clientText = (line) => clipClientValue(firstColumn(line));

  const absorbLoose = (line) => {
    const flat = clientText(line);
    if (!flat || /^[_\-–—. ]+$/.test(flat)) return "keep";
    if (isSenderParty(flat)) return "sender";
    if (RATE_LINE.test(flat) || EXPLICIT_RATE.test(flat) || EXPLICIT_SUFFIX.test(flat)) return "close";
    const email = usableEmail(flat);
    if (email) {
      putSlot("email", email, flat, 120);
      const phone = usablePhone(flat);
      if (phone) putSlot("phone", phone, flat);
      return "keep";
    }
    if (EMAIL_RE.test(flat) && /airmazterz|kevin/i.test(flat)) return "sender";
    const phone = usablePhone(flat);
    if (phone && flat.length <= 40) {
      putSlot("phone", phone, flat);
      return "keep";
    }
    if (looksLikeSuite(flat)) {
      if (found.address?.value) {
        const value = capText(`${found.address.value}, ${flat}`, 200);
        found.address = { value, snippet: value, region: "client" };
      }
      return "keep";
    }
    if (splitAddress(flat)) {
      saveAddress(flat, flat);
      return "keep";
    }
    const person = flat.replace(/,\s*[A-Z][A-Za-z]+(?:\s+[A-Z][A-Za-z]+){0,2}$/, "").trim();
    if (looksLikePerson(person) && person.toLowerCase() !== String(found.name?.value || "").toLowerCase()) {
      putSlot("contact", person, flat, 80);
      return "keep";
    }
    return "close";
  };

  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (!line) {
      if (loose) {
        looseBlanks += 1;
        if (looseBlanks >= 2) loose = false;
      }
      index += 1;
      continue;
    }
    looseBlanks = 0;
    const column = firstColumn(line);
    const heading = bareHeading(column);
    if (STOP_HEADINGS.has(heading)) loose = false;
    if (OVERTIME_LABELS.includes(heading) && !labeledLine(column)?.value && !found.overtime && region !== "sender") {
      loose = false;
      const paragraph = readOvertime(index, "");
      if (paragraph.value) found.overtime = paragraph;
      index += 1;
      continue;
    }
    if (RATE_HEADINGS.has(heading)) {
      loose = false;
      index += 1;
      let rateBlanks = 0;
      while (index < lines.length) {
        const next = lines[index];
        if (!next) {
          rateBlanks += 1;
          if (rateBlanks >= 2) {
            index += 1;
            break;
          }
          index += 1;
          continue;
        }
        rateBlanks = 0;
        if (isSectionBreak(next)) break;
        addSectionRate(flatLine(next));
        index += 1;
      }
      continue;
    }
    const field = fieldOnLine(line);
    if (field) {
      const raw = peekRaw(field, index);
      noteRegion(field.label, raw);
      const value = raw && !isSenderParty(raw) ? raw : "";
      if (
        region === "client" &&
        !field.value &&
        !field.hasExtras &&
        raw &&
        (COMPANY_RANK.has(field.label) || CONTACT_LABELS.includes(field.label))
      ) {
        holdLine = nextValueIndex(lines, index);
      }
      if (region !== "sender") {
        if (COMPANY_RANK.has(field.label) && COMPANY_RANK.get(field.label) < nameRank) {
          const name = usableName(value, 80);
          if (name && !isSenderParty(name)) {
            found.name = { value: name, snippet: snippetFor(field.source, name) };
            nameRank = COMPANY_RANK.get(field.label);
          }
        } else if (CONTACT_LABELS.includes(field.label)) {
          const contact = usableName(value, 80);
          if (contact) putSlot("contact", contact, snippetFor(field.source, contact), 80);
        } else if (PHONE_LABELS.includes(field.label)) {
          const phone = usablePhone(value);
          if (phone) putSlot("phone", phone, snippetFor(field.source, phone));
        } else if (EMAIL_LABELS.includes(field.label)) {
          const email = usableEmail(value);
          if (email) putSlot("email", email, snippetFor(field.source, email), 120);
        } else if (ADDRESS_LABELS.includes(field.label) && value) {
          saveAddress(value, snippetFor(field.source, value));
        } else if (CITY_LABELS.includes(field.label) && value && !isSenderParty(value)) {
          const city = cityFromLine(value) || capText(value, 80);
          if (city && !usablePhone(city) && !usableEmail(city)) putSlot("city", city, snippetFor(field.source, city), 80);
        } else if (OVERTIME_LABELS.includes(field.label) && !found.overtime) {
          const paragraph = readOvertime(index, clipClientValue(field.value));
          if (paragraph.value) found.overtime = paragraph;
          loose = false;
        }
      }
    } else if (isSenderParty(clientText(line))) {
      discardPending();
      region = "sender";
      loose = false;
    } else if (index === holdLine) {
      // The company or contact value already read from this line.
    } else if (loose) {
      const action = absorbLoose(line);
      if (action === "sender") {
        discardPending();
        region = "sender";
        loose = false;
      } else if (action === "close") loose = false;
    }
    if (!RATE_HEADINGS.has(heading)) addExplicit(flatLine(line));
    index += 1;
  }

  if (region !== "sender") commitPending();
  fields.name = found.name || fields.name;
  fields.contactName = presentSlot(found.contact);
  fields.phone = presentSlot(found.phone);
  fields.email = presentSlot(found.email);
  fields.address = presentSlot(found.address);
  fields.city = presentSlot(found.city);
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
      email: read.fields.email.value,
      address: read.fields.address.value,
      city: read.fields.city.value,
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
