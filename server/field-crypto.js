import crypto from "node:crypto";

/**
 * AES-256-GCM for Social Security numbers, bank account numbers, and ID numbers.
 * The key is FIELD_ENCRYPTION_KEY: 32 bytes as 64 hex characters or standard base64.
 * The value never includes the key, and callers must not log plaintext.
 */

const VERSION = "v1";

function fail(status, message) {
  const error = new Error(message);
  error.status = status;
  throw error;
}

export function encryptionKey() {
  const raw = process.env.FIELD_ENCRYPTION_KEY;
  if (typeof raw !== "string" || !raw.trim()) {
    fail(503, "The office cannot open this paperwork yet.");
  }
  const trimmed = raw.trim();
  const key = /^[0-9a-fA-F]{64}$/.test(trimmed)
    ? Buffer.from(trimmed, "hex")
    : Buffer.from(trimmed, "base64");
  if (key.length !== 32) fail(503, "The office cannot open this paperwork yet.");
  return key;
}

export function encryptString(plaintext) {
  const key = encryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(String(plaintext), "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [VERSION, iv.toString("base64"), tag.toString("base64"), ciphertext.toString("base64")].join(":");
}

export function decryptString(payload) {
  if (typeof payload !== "string" || !payload) fail(422, "This paperwork could not be opened.");
  const parts = payload.split(":");
  if (parts.length !== 4 || parts[0] !== VERSION) fail(422, "This paperwork could not be opened.");
  const iv = Buffer.from(parts[1], "base64");
  const tag = Buffer.from(parts[2], "base64");
  const data = Buffer.from(parts[3], "base64");
  if (iv.length !== 12 || tag.length !== 16 || data.length === 0) {
    fail(422, "This paperwork could not be opened.");
  }
  try {
    const decipher = crypto.createDecipheriv("aes-256-gcm", encryptionKey(), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
  } catch (error) {
    if (error?.status) throw error;
    fail(422, "This paperwork could not be opened.");
  }
}

export function maskSsn(digits) {
  const tail = String(digits).replace(/\D/g, "").slice(-4);
  return `***-**-${tail}`;
}

export function maskTail(value, keep = 4) {
  const raw = String(value);
  if (raw.length <= keep) return "•".repeat(Math.max(raw.length, 4));
  return `${"•".repeat(raw.length - keep)}${raw.slice(-keep)}`;
}

export const MASKED_DATE = "**/**/****";

export function formatSsn(digits) {
  const d = String(digits);
  return `${d.slice(0, 3)}-${d.slice(3, 5)}-${d.slice(5)}`;
}

/** ABA routing checksum. 000000000 passes the arithmetic and is still rejected. */
export function routingChecksumOk(digits) {
  if (!/^\d{9}$/.test(digits) || digits === "000000000") return false;
  const d = digits.split("").map(Number);
  const sum = 3 * (d[0] + d[3] + d[6]) + 7 * (d[1] + d[4] + d[7]) + (d[2] + d[5] + d[8]);
  return sum % 10 === 0;
}
