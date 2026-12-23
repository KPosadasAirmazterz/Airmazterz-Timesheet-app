import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import { BCRYPT_COST, assertUsername, cleanName, normalizeUsername } from "./accounts.js";
import { normalizePhone } from "./applicants.js";
import { resolveTrade } from "./trades.js";
import { adminActor, recordAdminAudit } from "./audit.js";
import { lockoutResult, noteCredentialAttempt, rejectIfLocked } from "./auth.js";
import { decryptString, encryptString } from "./field-crypto.js";
import { addSignupNotice } from "./mailbox.js";
import { HIRE_LINK_MS, MAX_SIGNATURE_BYTES } from "./new-hire.js";
import { newPinError, sealPin } from "./pin-store.js";
import { isOfficeAdmin } from "./roles.js";
import { chicagoDate } from "./time.js";

/** Separate from crew login so a signup storm cannot lock a real username. */
export const SIGNUP_SCOPE = "signup";

const DRAFT_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FIELDS = ["draftId", "username", "pin", "confirmPin", "last4", "phone", "firstName", "lastName", "trade", "tradeOther"];
const W9_FIELDS = [
  "token",
  "legalName",
  "businessName",
  "taxClass",
  "address1",
  "address2",
  "city",
  "state",
  "zip",
  "tin",
  "certified",
  "signaturePng",
];
const TAX_CLASSES = new Set(["individual", "llc", "c_corp", "s_corp", "partnership"]);
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const STATES = new Set([
  "AL", "AK", "AZ", "AR", "CA", "CO", "CT", "DE", "DC", "FL",
  "GA", "HI", "ID", "IL", "IN", "IA", "KS", "KY", "LA", "ME",
  "MD", "MA", "MI", "MN", "MS", "MO", "MT", "NE", "NV", "NH",
  "NJ", "NM", "NY", "NC", "ND", "OH", "OK", "OR", "PA", "RI",
  "SC", "SD", "TN", "TX", "UT", "VT", "VA", "WA", "WV", "WI",
  "WY",
]);

function fail(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function hashToken(token) {
  return crypto.createHash("sha256").update(String(token)).digest("hex");
}

function signupKey(username) {
  const normalized = normalizeUsername(typeof username === "string" ? username : "");
  return (normalized || "signup").slice(0, 40);
}

function originOk(origin) {
  return typeof origin === "string" && /^https?:\/\/[^/]+$/.test(origin);
}

function readDraftId(body) {
  const draftId = typeof body?.draftId === "string" ? body.draftId.trim() : "";
  if (!DRAFT_RE.test(draftId)) throw fail(400, "Refresh the page and try again.");
  return draftId;
}

function issueHireLink(db, applicationId, origin, actor, now) {
  const token = crypto.randomBytes(32).toString("base64url");
  const expiresAt = new Date(now.getTime() + HIRE_LINK_MS).toISOString();
  db.prepare(
    `UPDATE new_hire_links
     SET superseded_at = ?
     WHERE application_id = ? AND used_at IS NULL AND superseded_at IS NULL`,
  ).run(now.toISOString(), applicationId);
  db.prepare(
    `INSERT INTO new_hire_links (
       id, application_id, token_hash, created_at, expires_at, used_at, superseded_at, created_by
     ) VALUES (?, ?, ?, ?, ?, NULL, NULL, ?)`,
  ).run(crypto.randomUUID(), applicationId, hashToken(token), now.toISOString(), expiresAt, String(actor).slice(0, 200));
  return `${origin}/hire/${token}`;
}

function freshStatusToken(db, employeeId) {
  const statusToken = crypto.randomBytes(32).toString("base64url");
  db.prepare("UPDATE employees SET status_token_hash = ? WHERE id = ?").run(hashToken(statusToken), employeeId);
  return statusToken;
}

function resumeExisting(db, employee, origin, now) {
  const application = db
    .prepare("SELECT id, full_name FROM applications WHERE pending_employee_id = ?")
    .get(employee.id);
  if (!application) throw fail(409, "Call the office.");
  const packet = db.prepare("SELECT id FROM new_hire_packets WHERE application_id = ?").get(application.id);
  const statusToken = freshStatusToken(db, employee.id);
  if (Number(employee.pending_approval) !== 1) {
    return { submitted: true, approved: employee.active === 1, statusToken };
  }
  if (packet) return { submitted: true, approved: false, statusToken, employeeId: employee.id };
  const hireUrl = issueHireLink(db, application.id, origin, application.full_name, now);
  return { submitted: false, approved: false, hireUrl, statusToken, employeeId: employee.id };
}

function readSignup(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw fail(400, "Invalid request.");
  for (const key of Object.keys(body)) {
    if (!FIELDS.includes(key)) throw fail(400, `Unknown field: ${String(key).slice(0, 40)}`);
  }
  const draftId = readDraftId(body);
  const username = normalizeUsername(body.username);
  try {
    assertUsername(username);
  } catch (error) {
    throw fail(400, error.message);
  }
  const pin = body.pin;
  const confirmPin = body.confirmPin;
  if (typeof pin !== "string" || typeof confirmPin !== "string" || pin !== confirmPin) {
    throw fail(400, "PIN and confirmation do not match.");
  }
  const pinError = newPinError(pin);
  if (pinError) throw fail(400, pinError);
  let last4 = "";
  if (body.last4 != null && body.last4 !== "") {
    if (typeof body.last4 !== "string") throw fail(400, "Last 4 must be 4 numbers.");
    last4 = body.last4.trim();
    if (last4 && !/^\d{4}$/.test(last4)) throw fail(400, "Last 4 must be 4 numbers.");
  }
  let phone = "";
  if (typeof body.phone === "string" && body.phone.trim()) phone = normalizePhone(body.phone, "Phone");
  else if (body.phone != null && typeof body.phone !== "string") throw fail(400, "Phone is invalid.");
  let firstName = "";
  let lastName = "";
  if (typeof body.firstName === "string" && body.firstName.trim()) firstName = cleanName(body.firstName, "First name", 40);
  else if (body.firstName != null && typeof body.firstName !== "string") throw fail(400, "First name is invalid.");
  if (typeof body.lastName === "string" && body.lastName.trim()) lastName = cleanName(body.lastName, "Last name", 40);
  else if (body.lastName != null && typeof body.lastName !== "string") throw fail(400, "Last name is invalid.");
  const displayName = [firstName, lastName].filter(Boolean).join(" ") || username;
  let trade = { position: "", positionOther: "", label: "" };
  if (body.trade != null && body.trade !== "") {
    if (typeof body.trade !== "string") throw fail(400, "Trade is invalid.");
    trade = resolveTrade(body.trade, body.tradeOther);
  } else if (body.tradeOther != null && body.tradeOther !== "") {
    if (typeof body.tradeOther !== "string") throw fail(400, "Trade is invalid.");
  }
  return { draftId, username, pin, last4, phone, firstName, lastName, displayName, trade };
}

async function createPending(db, body, origin, now) {
  if (!originOk(origin)) throw fail(400, "The office cannot build that link.");
  const draftId = typeof body?.draftId === "string" ? body.draftId.trim() : "";
  if (DRAFT_RE.test(draftId)) {
    const existing = db.prepare("SELECT * FROM employees WHERE draft_id = ?").get(draftId);
    if (existing) {
      if (existing.role !== "employee") throw fail(409, "Call the office.");
      return resumeExisting(db, existing, origin, now);
    }
  }
  const signup = readSignup(body);
  const taken = db.prepare("SELECT id FROM employees WHERE username = ?").get(signup.username);
  if (taken) throw fail(409, "Username is taken, try another.");
  const passwordHash = await bcrypt.hash(signup.pin, BCRYPT_COST);
  const pinCiphertext = sealPin(signup.pin);
  const last4Cipher = signup.last4 ? encryptString(signup.last4) : null;
  const statusToken = crypto.randomBytes(32).toString("base64url");
  const employeeId = crypto.randomUUID();
  const applicationId = crypto.randomUUID();
  const createdAt = now.toISOString();
  const hireToken = crypto.randomBytes(32).toString("base64url");
  const expiresAt = new Date(now.getTime() + HIRE_LINK_MS).toISOString();
  const write = db.transaction(() => {
    const again = db.prepare("SELECT id FROM employees WHERE username = ? OR draft_id = ?").get(signup.username, signup.draftId);
    if (again) throw fail(409, "Username is taken, try another.");
    db.prepare(
      `INSERT INTO employees (
         id, username, display_name, password_hash, role, active, created_at, hired_at,
         pin_ciphertext, pending_approval, ssn_last4_ciphertext, first_name, last_name,
         draft_id, status_token_hash, trade
       ) VALUES (?, ?, ?, ?, 'employee', 0, ?, NULL, ?, 1, ?, ?, ?, ?, ?, ?)`,
    ).run(
      employeeId,
      signup.username,
      signup.displayName,
      passwordHash,
      createdAt,
      pinCiphertext,
      last4Cipher,
      signup.firstName || null,
      signup.lastName || null,
      signup.draftId,
      hashToken(statusToken),
      signup.trade.label,
    );
    db.prepare(
      `INSERT INTO applications (
         id, created_at, position, position_other, years_experience, own_tools, drivers_license,
         certifications, willing_to_travel, preferred_language, full_name, phone, email, city, state,
         availability_start, work_history_json, references_json, consent,
         address1, address2, postal_zip, emergency_name, emergency_relationship, emergency_phone,
         source, pending_employee_id
       ) VALUES (
         ?, ?, ?, ?, 0, 'no', 'no',
         '', 'no', 'english', ?, ?, '', '', '',
         ?, '[]', '[]', 1,
         '', '', '', '', '', '',
         'existing', ?
       )`,
    ).run(
      applicationId,
      createdAt,
      signup.trade.position,
      signup.trade.positionOther,
      signup.displayName,
      signup.phone,
      chicagoDate(now),
      employeeId,
    );
    db.prepare(
      `INSERT INTO new_hire_links (
         id, application_id, token_hash, created_at, expires_at, used_at, superseded_at, created_by
       ) VALUES (?, ?, ?, ?, ?, NULL, NULL, ?)`,
    ).run(
      crypto.randomUUID(),
      applicationId,
      hashToken(hireToken),
      createdAt,
      expiresAt,
      signup.displayName.slice(0, 200),
    );
    addSignupNotice(db, {
      name: signup.displayName,
      phone: signup.phone || "",
      username: signup.username,
      employeeId,
      applicationId,
      createdAt,
      stage: "signup",
    });
    recordAdminAudit(db, {
      actor: signup.displayName,
      action: "employee.signup",
      targetType: "employee",
      targetId: employeeId,
      before: null,
      after: { name: signup.displayName, username: signup.username, phone: signup.phone || "" },
      now,
    });
  });
  try {
    write();
  } catch (error) {
    if (error?.status) throw error;
    if (String(error?.code || "").startsWith("SQLITE_CONSTRAINT")) {
      const existing = db
        .prepare("SELECT * FROM employees WHERE draft_id = ?")
        .get(signup.draftId);
      if (existing) return resumeExisting(db, existing, origin, now);
      throw fail(409, "Username is taken, try another.");
    }
    throw error;
  }
  return {
    submitted: false,
    approved: false,
    hireUrl: `${origin}/hire/${hireToken}`,
    statusToken,
    employeeId,
  };
}

/**
 * Public existing-employee signup. The PIN and last 4 are stored encrypted
 * and are never written to logs or to the audit row.
 */
export async function registerExistingEmployee(db, req, body, origin, now = new Date()) {
  const usernameKey = signupKey(body?.username);
  const locked = rejectIfLocked(db, req, usernameKey, now, SIGNUP_SCOPE);
  if (locked) return locked;
  try {
    const created = await createPending(db, body, origin, now);
    noteCredentialAttempt(db, req, {
      username: usernameKey,
      employeeId: created.employeeId || null,
      success: true,
      now,
      scope: SIGNUP_SCOPE,
    });
    return {
      status: created.submitted ? 200 : 201,
      body: {
        ok: true,
        submitted: Boolean(created.submitted),
        approved: Boolean(created.approved),
        hireUrl: created.hireUrl,
        statusToken: created.statusToken,
      },
    };
  } catch (error) {
    const lockedUntil = noteCredentialAttempt(db, req, {
      username: usernameKey,
      success: false,
      now,
      scope: SIGNUP_SCOPE,
    });
    if (lockedUntil) return lockoutResult(lockedUntil, now);
    if (error?.status) return { status: error.status, body: { error: error.message } };
    throw error;
  }
}

export function existingEmployeeStatus(db, token) {
  if (typeof token !== "string" || token.length < 20 || token.length > 200) {
    throw fail(404, "This check is not valid.");
  }
  const row = db
    .prepare("SELECT id, active, pending_approval FROM employees WHERE status_token_hash = ?")
    .get(hashToken(token));
  if (!row) throw fail(404, "This check is not valid.");
  const packet = db
    .prepare(
      `SELECT p.first_name, p.middle_initial, p.last_name, p.address1, p.address2, p.postal_city, p.postal_state, p.postal_zip
       FROM new_hire_packets p
       JOIN applications a ON a.id = p.application_id
       WHERE a.pending_employee_id = ? OR a.hired_employee_id = ? OR p.employee_id = ?`,
    )
    .get(row.id, row.id, row.id);
  const w9 = db.prepare("SELECT id FROM contractor_w9 WHERE employee_id = ?").get(row.id);
  const packetW9 = db
    .prepare(
      `SELECT p.tax_form
       FROM new_hire_packets p
       JOIN applications a ON a.id = p.application_id
       WHERE a.pending_employee_id = ? OR a.hired_employee_id = ? OR p.employee_id = ?`,
    )
    .get(row.id, row.id, row.id);
  const progress = {
    packetComplete: Boolean(packet),
    w9Complete: Boolean(w9) || packetW9?.tax_form === "w9",
    prefill: packet
      ? {
          legalName: [packet.first_name, packet.middle_initial, packet.last_name].filter(Boolean).join(" "),
          address1: packet.address1,
          address2: packet.address2 || "",
          city: packet.postal_city,
          state: packet.postal_state,
          zip: packet.postal_zip,
        }
      : null,
  };
  if (Number(row.pending_approval) === 1) return { state: "pending", ...progress };
  if (row.active === 1) return { state: "approved", ...progress };
  return { state: "inactive", ...progress };
}

function employeeForToken(db, token) {
  if (typeof token !== "string" || token.length < 20 || token.length > 200) {
    throw fail(404, "This check is not valid.");
  }
  const row = db.prepare("SELECT id, display_name, role FROM employees WHERE status_token_hash = ?").get(hashToken(token));
  if (!row || row.role !== "employee") throw fail(404, "This check is not valid.");
  return row;
}

function cleanLine(value, label, max, { required = true } = {}) {
  if (value == null || value === "") {
    if (!required) return "";
    throw fail(400, `${label} is required.`);
  }
  if (typeof value !== "string") throw fail(400, `${label} is invalid.`);
  const cleaned = value.replace(/\s+/g, " ").trim();
  if (!cleaned) {
    if (!required) return "";
    throw fail(400, `${label} is required.`);
  }
  if (cleaned.length > max) throw fail(400, `${label} must be ${max} characters or fewer.`);
  return cleaned;
}

function readTin(value) {
  if (value == null || value === "") return "";
  if (typeof value !== "string") throw fail(400, "TIN must be 9 numbers.");
  const digits = value.replace(/\D/g, "");
  if (!digits) return "";
  if (!/^\d{9}$/.test(digits) || /^0+$/.test(digits)) throw fail(400, "TIN must be 9 numbers.");
  return digits;
}

function readW9Signature(value) {
  if (typeof value !== "string" || !value.startsWith("data:image/png;base64,")) {
    throw fail(400, "Signature is required.");
  }
  const encoded = value.slice("data:image/png;base64,".length);
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded) || encoded.length % 4 !== 0) {
    throw fail(400, "The signature must be a PNG image.");
  }
  const bytes = Buffer.from(encoded, "base64");
  if (bytes.length < PNG_MAGIC.length || !bytes.subarray(0, PNG_MAGIC.length).equals(PNG_MAGIC)) {
    throw fail(400, "The signature must be a PNG image.");
  }
  if (bytes.length > MAX_SIGNATURE_BYTES) throw fail(400, "The signature image must be a PNG under 200 KB.");
  return `data:image/png;base64,${bytes.toString("base64")}`;
}

function packetForEmployee(db, employeeId) {
  return db
    .prepare(
      `SELECT p.application_id, p.first_name, p.middle_initial, p.last_name,
              p.address1, p.address2, p.postal_city, p.postal_state, p.postal_zip
       FROM new_hire_packets p
       JOIN applications a ON a.id = p.application_id
       WHERE a.pending_employee_id = ? OR a.hired_employee_id = ? OR p.employee_id = ?`,
    )
    .get(employeeId, employeeId, employeeId);
}

export function readW9ForToken(db, token) {
  const employee = employeeForToken(db, token);
  const packet = packetForEmployee(db, employee.id);
  if (!packet) throw fail(409, "Finish the new-hire packet first.");
  const existing = db.prepare("SELECT id FROM contractor_w9 WHERE employee_id = ?").get(employee.id);
  return {
    complete: Boolean(existing),
    prefill: {
      legalName: [packet.first_name, packet.middle_initial, packet.last_name].filter(Boolean).join(" "),
      address1: packet.address1,
      address2: packet.address2 || "",
      city: packet.postal_city,
      state: packet.postal_state,
      zip: packet.postal_zip,
    },
  };
}

/** Saves the contractor W-9. The TIN is encrypted and is never written to logs or the audit row. */
export function saveW9(db, body, now = new Date()) {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw fail(400, "Invalid request.");
  for (const key of Object.keys(body)) {
    if (!W9_FIELDS.includes(key)) throw fail(400, `Unknown field: ${String(key).slice(0, 40)}`);
  }
  const employee = employeeForToken(db, body.token);
  const packet = packetForEmployee(db, employee.id);
  if (!packet) throw fail(409, "Finish the new-hire packet first.");
  if (db.prepare("SELECT id FROM contractor_w9 WHERE employee_id = ?").get(employee.id)) {
    throw fail(409, "This 1099 form was already sent.");
  }
  const legalName = cleanLine(body.legalName, "Legal name", 80);
  const businessName = cleanLine(body.businessName ?? "", "Business name", 80, { required: false });
  if (typeof body.taxClass !== "string" || !TAX_CLASSES.has(body.taxClass)) {
    throw fail(400, "Choose a tax classification.");
  }
  const address1 = cleanLine(body.address1, "Street address", 80);
  const address2 = cleanLine(body.address2 ?? "", "Apartment", 40, { required: false });
  const city = cleanLine(body.city, "City", 60);
  const state = typeof body.state === "string" ? body.state.trim().toUpperCase() : "";
  if (!STATES.has(state)) throw fail(400, "Choose a state.");
  const zip = cleanLine(body.zip, "ZIP code", 10);
  if (!/^\d{5}(-\d{4})?$/.test(zip)) throw fail(400, "ZIP code must be a 5-digit ZIP code.");
  const tin = readTin(body.tin);
  const certified = body.certified === true ? 1 : 0;
  const signature = readW9Signature(body.signaturePng);
  const signedAt = now.toISOString();
  const signedDate = chicagoDate(now);
  db.prepare(
    `INSERT INTO contractor_w9 (
       id, employee_id, application_id, legal_name, business_name, tax_class,
       address1, address2, city, state, postal_zip, tin_ciphertext, signature_png_ciphertext,
       certified, signed_at, signed_date
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    crypto.randomUUID(),
    employee.id,
    packet.application_id,
    legalName,
    businessName,
    body.taxClass,
    address1,
    address2,
    city,
    state,
    zip,
    tin ? encryptString(tin) : null,
    encryptString(signature),
    certified,
    signedAt,
    signedDate,
  );
  const application = db.prepare("SELECT phone FROM applications WHERE id = ?").get(packet.application_id);
  addSignupNotice(db, {
    name: legalName,
    phone: application?.phone || "",
    username: db.prepare("SELECT username FROM employees WHERE id = ?").get(employee.id)?.username || "",
    employeeId: employee.id,
    applicationId: packet.application_id,
    createdAt: signedAt,
    stage: "w9",
  });
  return { ok: true, signedDate };
}

const TAX_LABELS = {
  individual: "Individual / sole proprietor",
  llc: "LLC",
  c_corp: "C Corporation",
  s_corp: "S Corporation",
  partnership: "Partnership",
};

function tinOnFile(ciphertext) {
  if (!ciphertext) return false;
  try {
    return /^\d{9}$/.test(decryptString(ciphertext) || "");
  } catch {
    return false;
  }
}

export function viewW9(db, employeeId) {
  const row = db.prepare("SELECT * FROM contractor_w9 WHERE employee_id = ?").get(employeeId);
  if (row) {
    return {
      legalName: row.legal_name,
      businessName: row.business_name,
      taxClass: row.tax_class,
      taxClassLabel: TAX_LABELS[row.tax_class] || row.tax_class,
      address1: row.address1,
      address2: row.address2,
      city: row.city,
      state: row.state,
      zip: row.postal_zip,
      signedDate: row.signed_date,
      signedAt: row.signed_at,
      tinHidden: true,
      tinOnFile: tinOnFile(row.tin_ciphertext),
    };
  }
  const worker = db
    .prepare(
      `SELECT display_name, address1, address2, city, state, postal_zip,
              tin_ciphertext, w9_business_name, w9_tax_class
       FROM employees WHERE id = ?`,
    )
    .get(employeeId);
  if (!worker) return null;
  if (!worker.tin_ciphertext && !worker.w9_business_name && !worker.w9_tax_class) return null;
  return {
    legalName: worker.display_name,
    businessName: worker.w9_business_name || "",
    taxClass: worker.w9_tax_class || "",
    taxClassLabel: TAX_LABELS[worker.w9_tax_class] || worker.w9_tax_class || "",
    address1: worker.address1 || "",
    address2: worker.address2 || "",
    city: worker.city || "",
    state: worker.state || "",
    zip: worker.postal_zip || "",
    signedDate: "",
    signedAt: "",
    tinHidden: true,
    tinOnFile: tinOnFile(worker.tin_ciphertext),
  };
}

export function revealW9Tin(db, viewer, employeeId, now = new Date()) {
  if (!viewer || !isOfficeAdmin(viewer.role)) throw fail(403, "Administrator login required.");
  const worker = db.prepare("SELECT id, display_name, role FROM employees WHERE id = ?").get(employeeId);
  if (!worker || worker.role !== "employee") throw fail(404, "Worker not found.");
  const row = db.prepare("SELECT tin_ciphertext FROM contractor_w9 WHERE employee_id = ?").get(employeeId);
  const stored = db
    .prepare("SELECT tin_ciphertext, w9_business_name, w9_tax_class FROM employees WHERE id = ?")
    .get(employeeId);
  if (!row && !stored?.tin_ciphertext && !stored?.w9_business_name && !stored?.w9_tax_class) {
    throw fail(404, "No 1099 form is on file.");
  }
  const ciphertext = row?.tin_ciphertext || stored?.tin_ciphertext || null;
  if (!ciphertext) {
    recordAdminAudit(db, {
      actor: adminActor(viewer),
      action: "w9.reveal",
      targetType: "employee",
      targetId: worker.id,
      before: null,
      after: { name: worker.display_name, viewable: false },
      now,
    });
    return { viewable: false, message: "No TIN is on file." };
  }
  let tin = null;
  try {
    tin = decryptString(ciphertext);
  } catch {
    tin = null;
  }
  recordAdminAudit(db, {
    actor: adminActor(viewer),
    action: "w9.reveal",
    targetType: "employee",
    targetId: worker.id,
    before: null,
    after: { name: worker.display_name, viewable: Boolean(tin) },
    now,
  });
  if (!tin) return { viewable: false, message: "No TIN is on file." };
  if (!/^\d{9}$/.test(tin)) return { viewable: false, message: "This TIN could not be opened." };
  return { viewable: true, tin: `${tin.slice(0, 3)}-${tin.slice(3, 5)}-${tin.slice(5)}` };
}

export function revealEmployeeLast4(db, viewer, employeeId, now = new Date()) {
  if (!viewer || !isOfficeAdmin(viewer.role)) throw fail(403, "Administrator login required.");
  const row = db
    .prepare("SELECT id, display_name, role, ssn_last4_ciphertext FROM employees WHERE id = ?")
    .get(employeeId);
  if (!row || row.role !== "employee") throw fail(404, "Worker not found.");
  let last4 = null;
  if (row.ssn_last4_ciphertext) {
    try {
      last4 = decryptString(row.ssn_last4_ciphertext);
    } catch {
      last4 = null;
    }
  }
  recordAdminAudit(db, {
    actor: adminActor(viewer),
    action: "ssn.reveal",
    targetType: "employee",
    targetId: row.id,
    before: null,
    after: { name: row.display_name, viewable: Boolean(last4) },
    now,
  });
  if (!last4 || !/^\d{4}$/.test(last4)) return { viewable: false, message: "No last 4 is on file." };
  return { viewable: true, last4 };
}
