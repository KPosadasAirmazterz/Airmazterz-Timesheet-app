import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import { BCRYPT_COST, assertUsername, cleanName, normalizeUsername } from "./accounts.js";
import { normalizePhone } from "./applicants.js";
import { adminActor, recordAdminAudit } from "./audit.js";
import { lockoutResult, noteCredentialAttempt, rejectIfLocked } from "./auth.js";
import { decryptString, encryptString } from "./field-crypto.js";
import { HIRE_LINK_MS } from "./new-hire.js";
import { newPinError, sealPin } from "./pin-store.js";
import { chicagoDate } from "./time.js";

/** Separate from crew login so a signup storm cannot lock a real username. */
export const SIGNUP_SCOPE = "signup";

const DRAFT_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FIELDS = ["draftId", "username", "pin", "confirmPin", "last4", "phone", "firstName", "lastName"];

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
  const last4 = typeof body.last4 === "string" ? body.last4.trim() : "";
  if (!/^\d{4}$/.test(last4)) throw fail(400, "Last 4 must be 4 numbers.");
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
  return { draftId, username, pin, last4, phone, firstName, lastName, displayName };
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
  const last4Cipher = encryptString(signup.last4);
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
         draft_id, status_token_hash
       ) VALUES (?, ?, ?, ?, 'employee', 0, ?, NULL, ?, 1, ?, ?, ?, ?, ?)`,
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
    );
    db.prepare(
      `INSERT INTO applications (
         id, created_at, position, position_other, years_experience, own_tools, drivers_license,
         certifications, willing_to_travel, preferred_language, full_name, phone, email, city, state,
         availability_start, work_history_json, references_json, consent,
         address1, address2, postal_zip, emergency_name, emergency_relationship, emergency_phone,
         source, pending_employee_id
       ) VALUES (
         ?, ?, 'General Labor', '', 0, 'no', 'no',
         '', 'no', 'english', ?, ?, '', '', '',
         ?, '[]', '[]', 1,
         '', '', '', '', '', '',
         'existing', ?
       )`,
    ).run(applicationId, createdAt, signup.displayName, signup.phone, chicagoDate(now), employeeId);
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
  if (Number(row.pending_approval) === 1) return { state: "pending" };
  if (row.active === 1) return { state: "approved" };
  return { state: "inactive" };
}

export function revealEmployeeLast4(db, viewer, employeeId, now = new Date()) {
  if (!viewer || viewer.role !== "admin") throw fail(403, "Administrator login required.");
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
