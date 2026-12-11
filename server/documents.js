import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { adminActor, centralStamp, recordAdminAudit } from "./audit.js";

export const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;
const RAW_OVERHEAD_BYTES = 64 * 1024;

const OLE = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);

const DOCUMENT_TYPES = new Map([
  ["drivers_license", "Driver's license / State ID"],
  ["other_id", "Other ID"],
  ["certification", "Certification / License"],
  ["other", "Other"],
]);

const ALLOWED = [
  {
    type: "application/pdf",
    exts: [".pdf"],
    ext: ".pdf",
    sniff: (buf) => buf.length >= 5 && buf.subarray(0, 5).toString("ascii") === "%PDF-",
  },
  {
    type: "image/jpeg",
    exts: [".jpg"],
    ext: ".jpg",
    sniff: (buf) => buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff,
  },
  {
    type: "image/png",
    exts: [".png"],
    ext: ".png",
    sniff: (buf) =>
      buf.length >= 8 &&
      buf[0] === 0x89 &&
      buf[1] === 0x50 &&
      buf[2] === 0x4e &&
      buf[3] === 0x47 &&
      buf[4] === 0x0d &&
      buf[5] === 0x0a &&
      buf[6] === 0x1a &&
      buf[7] === 0x0a,
  },
  {
    type: "image/gif",
    exts: [".gif"],
    ext: ".gif",
    sniff: (buf) => {
      const head = buf.subarray(0, 6).toString("ascii");
      return head === "GIF87a" || head === "GIF89a";
    },
  },
  {
    type: "image/webp",
    exts: [".webp"],
    ext: ".webp",
    sniff: (buf) =>
      buf.length >= 12 && buf.subarray(0, 4).toString("ascii") === "RIFF" && buf.subarray(8, 12).toString("ascii") === "WEBP",
  },
  {
    type: "application/msword",
    exts: [".doc"],
    ext: ".doc",
    sniff: (buf) => buf.length >= OLE.length && buf.subarray(0, OLE.length).equals(OLE),
  },
  {
    type: "application/vnd.ms-excel",
    exts: [".xls"],
    ext: ".xls",
    sniff: (buf) => buf.length >= OLE.length && buf.subarray(0, OLE.length).equals(OLE),
  },
  {
    type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    exts: [".docx"],
    ext: ".docx",
    sniff: (buf) => zipOffice(buf, "word/"),
  },
  {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    exts: [".xlsx"],
    ext: ".xlsx",
    sniff: (buf) => zipOffice(buf, "xl/"),
  },
];

const TYPES = new Map(ALLOWED.map((kind) => [kind.type, kind]));

const STORED_NAME =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(docx|xlsx|pdf|jpg|png|gif|webp|doc|xls)$/;

function fail(status, message) {
  const error = new Error(message);
  error.status = status;
  throw error;
}

function zipOffice(buf, marker) {
  return buf.length > 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04 && buf.includes(Buffer.from(marker));
}

function normalizeType(contentType) {
  const base = String(contentType || "")
    .split(";")[0]
    .trim()
    .toLowerCase();
  if (base === "image/jpg" || base === "image/pjpeg") return "image/jpeg";
  if (base === "image/x-png") return "image/png";
  return base;
}

function normalizeExt(filename) {
  const ext = path.extname(String(filename || "")).toLowerCase();
  if (ext === ".jpeg") return ".jpg";
  return ext;
}

export function uploadByteLimit(requested) {
  const value = Number(requested);
  if (!Number.isInteger(value) || value < 1) return MAX_UPLOAD_BYTES;
  return Math.min(value, MAX_UPLOAD_BYTES);
}

export function resolveUploadDir(dbPath, env = process.env) {
  const configured = env.UPLOAD_DIR;
  if (typeof configured === "string" && configured.trim()) return path.resolve(configured.trim());
  if (dbPath && dbPath !== ":memory:") return path.join(path.dirname(path.resolve(dbPath)), "uploads");
  return path.resolve("data", "uploads");
}

export function classifyUpload(filename, contentType, body) {
  const kind = TYPES.get(normalizeType(contentType));
  if (!kind) return null;
  if (!kind.exts.includes(normalizeExt(filename))) return null;
  if (!body || body.length === 0 || !kind.sniff(body)) return null;
  return { type: kind.type, ext: kind.ext };
}

export function safeOriginalName(filename, ext) {
  let leaf = String(filename || "")
    .replace(/\\/g, "/")
    .split("/")
    .pop()
    .replace(/[\u0000-\u001f]/g, "")
    .replace(/[^\p{L}\p{N}.\- ()[\]]+/gu, "_")
    .replace(/^\.+/, "");
  if (leaf.toLowerCase().endsWith(ext)) leaf = leaf.slice(0, -ext.length);
  leaf = leaf.replace(/[. ]+$/g, "").slice(0, 120);
  if (!leaf) leaf = "document";
  return `${leaf}${ext}`;
}

export function contentDispositionAttachment(filename) {
  const value = String(filename || "document").replace(/[\r\n]/g, "");
  const ascii = value.replace(/[^\x20-\x7E]/g, "_").replace(/["\\]/g, "_");
  const encoded = encodeURIComponent(value).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

export function documentTypeLabel(documentType) {
  return DOCUMENT_TYPES.get(documentType) || "";
}

function boundaryOf(header) {
  const match = /boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(String(header || ""));
  return match ? match[1] || match[2] : "";
}

function headerMap(text) {
  const map = new Map();
  for (const line of String(text || "").split("\r\n")) {
    const index = line.indexOf(":");
    if (index === -1) continue;
    map.set(line.slice(0, index).trim().toLowerCase(), line.slice(index + 1).trim());
  }
  return map;
}

function filenameFromDisposition(value) {
  const star = /filename\*\s*=\s*("([^"]*)"|[^;]+)/i.exec(value || "");
  if (star) {
    const raw = (star[2] || star[1] || "").trim().replace(/^"|"$/g, "");
    const encoded = raw.replace(/^UTF-8''/i, "");
    try {
      return decodeURIComponent(encoded);
    } catch {
      return encoded;
    }
  }
  const quoted = /filename\s*=\s*"([^"]*)"/i.exec(value || "");
  if (quoted) return quoted[1];
  const plain = /filename\s*=\s*([^;]+)/i.exec(value || "");
  return plain ? plain[1].trim() : "";
}

function fieldName(value) {
  const quoted = /(?:^|;)\s*name\s*=\s*"([^"]*)"/i.exec(value || "");
  if (quoted) return quoted[1];
  const plain = /(?:^|;)\s*name\s*=\s*([^;]+)/i.exec(value || "");
  return plain ? plain[1].trim().replace(/^"|"$/g, "") : "";
}

function indexOfBoundary(buffer, token, from) {
  const marker = Buffer.concat([Buffer.from("\r\n"), token]);
  let pos = from;
  while (pos < buffer.length) {
    const found = buffer.indexOf(marker, pos);
    if (found === -1) return -1;
    const after = found + marker.length;
    const next = buffer.subarray(after, after + 2).toString("latin1");
    if (next === "\r\n" || next === "--" || after >= buffer.length) return found;
    pos = found + 1;
  }
  return -1;
}

function multipartParts(buffer, boundary) {
  const token = Buffer.from(`--${boundary}`);
  const start = buffer.indexOf(token);
  if (start === -1) return [];
  let cursor = start + token.length;
  if (buffer.subarray(cursor, cursor + 2).toString("latin1") === "--") return [];
  if (buffer.subarray(cursor, cursor + 2).toString("latin1") === "\r\n") cursor += 2;
  const parts = [];
  while (cursor < buffer.length) {
    const headerEnd = buffer.indexOf(Buffer.from("\r\n\r\n"), cursor);
    if (headerEnd === -1) break;
    const headers = headerMap(buffer.subarray(cursor, headerEnd).toString("utf8"));
    const bodyStart = headerEnd + 4;
    const next = indexOfBoundary(buffer, token, bodyStart);
    if (next === -1) break;
    parts.push({ headers, body: buffer.subarray(bodyStart, next) });
    cursor = next + 2 + token.length;
    const mark = buffer.subarray(cursor, cursor + 2).toString("latin1");
    if (mark === "--") break;
    if (mark === "\r\n") cursor += 2;
    else break;
  }
  return parts;
}

function readLimited(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;
    const finish = (fn) => {
      if (settled) return;
      settled = true;
      fn();
    };
    const tooLarge = () => {
      const error = new Error("File must be 15 MB or smaller.");
      error.status = 413;
      finish(() => reject(error));
    };
    req.on("data", (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBytes) {
        tooLarge();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => finish(() => resolve(Buffer.concat(chunks))));
    req.on("error", (error) => finish(() => reject(error)));
  });
}

async function readMultipart(req, maxBytes) {
  const boundary = boundaryOf(req.headers["content-type"]);
  if (!boundary || !String(req.headers["content-type"] || "").toLowerCase().includes("multipart/form-data")) {
    fail(400, "Upload a file.");
  }
  const raw = await readLimited(req, maxBytes + RAW_OVERHEAD_BYTES);
  const files = [];
  const fields = new Map();
  for (const part of multipartParts(raw, boundary)) {
    const disposition = part.headers.get("content-disposition") || "";
    const name = fieldName(disposition);
    const filename = filenameFromDisposition(disposition);
    if (name === "file") {
      if (!filename) continue;
      files.push({
        filename,
        contentType: part.headers.get("content-type") || "application/octet-stream",
        body: part.body,
      });
      continue;
    }
    if (!name || filename) continue;
    if (!fields.has(name)) fields.set(name, part.body.toString("utf8").replace(/\0/g, "").trim().slice(0, 80));
  }
  if (files.length === 0) fail(400, "Choose a file to upload.");
  if (files.length > 1) fail(400, "Upload one file at a time.");
  return { file: files[0], documentType: fields.get("documentType") || "" };
}

function storedPath(uploadDir, storedName) {
  if (!STORED_NAME.test(storedName)) fail(404, "File not found.");
  const root = path.resolve(uploadDir);
  const full = path.resolve(root, storedName);
  if (path.dirname(full) !== root) fail(404, "File not found.");
  return full;
}

function publicDocument(row) {
  return {
    id: row.id,
    documentType: row.document_type,
    typeLabel: documentTypeLabel(row.document_type),
    filename: row.original_name,
    contentType: row.content_type,
    sizeBytes: row.size_bytes,
    uploadedAt: row.uploaded_at,
    centralTime: row.central_time,
  };
}

export function listWorkerDocuments(db, employeeId) {
  if (typeof employeeId !== "string" || !employeeId) return [];
  return db
    .prepare(
      `SELECT id, document_type, original_name, content_type, size_bytes, uploaded_at, central_time
       FROM worker_documents
       WHERE employee_id = ?
       ORDER BY uploaded_at DESC, id DESC`,
    )
    .all(employeeId)
    .map(publicDocument);
}

export async function saveWorkerDocument(db, { uploadDir, employee, req, maxBytes }) {
  if (!employee || employee.role !== "employee" || typeof employee.id !== "string") {
    fail(403, "Worker login required.");
  }
  const worker = db.prepare("SELECT id, display_name, role, active FROM employees WHERE id = ?").get(employee.id);
  if (!worker || worker.role !== "employee" || worker.active !== 1) fail(403, "Worker login required.");
  const limit = uploadByteLimit(maxBytes);
  const { file, documentType } = await readMultipart(req, limit);
  const typeLabel = DOCUMENT_TYPES.get(documentType);
  if (!typeLabel) fail(400, "Choose a document type.");
  if (file.body.length > limit) fail(413, "File must be 15 MB or smaller.");
  const kind = classifyUpload(file.filename, file.contentType, file.body);
  if (!kind) fail(400, "Upload a PDF, image, Word, or Excel file.");
  const original = safeOriginalName(file.filename, kind.ext);
  const id = crypto.randomUUID();
  const storedName = `${id}${kind.ext}`;
  const full = storedPath(uploadDir, storedName);
  await fs.promises.mkdir(path.dirname(full), { recursive: true });
  await fs.promises.writeFile(full, file.body, { flag: "wx" });
  const now = new Date();
  const actor = adminActor(employee);
  try {
    db.transaction(() => {
      db.prepare(
        `INSERT INTO worker_documents (
           id, employee_id, document_type, stored_name, original_name, content_type, size_bytes, uploaded_by, uploaded_at, central_time
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(id, worker.id, documentType, storedName, original, kind.type, file.body.length, actor, now.toISOString(), centralStamp(now));
      recordAdminAudit(db, {
        actor,
        action: "employee.document",
        targetType: "employee",
        targetId: worker.id,
        before: null,
        after: {
          name: worker.display_name,
          documentType: typeLabel,
          filename: original,
          contentType: kind.type,
          sizeBytes: file.body.length,
          uploadedBy: actor,
          documentId: id,
        },
        now,
      });
    })();
  } catch (error) {
    await fs.promises.unlink(full).catch(() => {});
    throw error;
  }
  return {
    id,
    documentType,
    typeLabel,
    filename: original,
    contentType: kind.type,
    sizeBytes: file.body.length,
    uploadedAt: now.toISOString(),
    centralTime: centralStamp(now),
  };
}

export async function readWorkerDocument(db, uploadDir, employeeId, documentId) {
  if (typeof employeeId !== "string" || typeof documentId !== "string") fail(404, "File not found.");
  const worker = db.prepare("SELECT id, role FROM employees WHERE id = ?").get(employeeId);
  if (!worker || worker.role !== "employee") fail(404, "Worker not found.");
  const row = db
    .prepare(
      `SELECT id, stored_name, original_name, content_type, size_bytes
       FROM worker_documents
       WHERE id = ? AND employee_id = ?`,
    )
    .get(documentId, employeeId);
  if (!row || !TYPES.has(row.content_type)) fail(404, "File not found.");
  const full = storedPath(uploadDir, row.stored_name);
  let stat;
  try {
    stat = await fs.promises.stat(full);
  } catch {
    fail(404, "File not found.");
  }
  if (!stat.isFile() || stat.size !== row.size_bytes) fail(404, "File not found.");
  return {
    path: full,
    contentType: row.content_type,
    disposition: contentDispositionAttachment(row.original_name),
    size: stat.size,
  };
}
