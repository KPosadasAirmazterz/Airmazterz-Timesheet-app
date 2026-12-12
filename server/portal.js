import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import { assertUsername, BCRYPT_COST, normalizeUsername } from "./accounts.js";
import { recordAdminAudit } from "./audit.js";
import {
  dummyPasswordHash,
  hashToken,
  lockoutResult,
  noteCredentialAttempt,
  rejectIfLocked,
  SESSION_HOURS,
  verifyStoredSecret,
} from "./auth.js";
import { projectLabel } from "./labels.js";
import { weekStartMonday } from "./time.js";

const PIN_RE = /^\d{6,8}$/;
const NOTE_MAX = 500;
const PORTAL_SCOPE = "portal";

function fail(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function assertPin(pin) {
  if (typeof pin !== "string" || !PIN_RE.test(pin)) {
    throw fail(400, "PIN must be 6 to 8 digits.");
  }
}

function cleanNote(note) {
  if (typeof note !== "string") throw fail(400, "A note is required.");
  const cleaned = note.replace(/\s+/g, " ").trim();
  if (!cleaned) throw fail(400, "A note is required.");
  if (cleaned.length > NOTE_MAX) throw fail(400, `Note must be ${NOTE_MAX} characters or fewer.`);
  return cleaned;
}

function daysOf(json) {
  try {
    const parsed = JSON.parse(json);
    return Array.isArray(parsed?.days) ? parsed.days : [];
  } catch {
    return [];
  }
}

function credentialLabel(hadHash, pinProvided) {
  if (!hadHash) return pinProvided ? "set" : "not set";
  return pinProvided ? "updated" : "set";
}

export function readCompanySession(db, token, now = new Date()) {
  if (typeof token !== "string" || token.length < 20 || token.length > 200) return null;
  const row = db
    .prepare(
      `SELECT s.id AS session_id, s.expires_at, s.revoked_at, c.id, c.name, c.portal_active
       FROM company_sessions s
       JOIN companies c ON c.id = s.company_id
       WHERE s.token_hash = ?`,
    )
    .get(hashToken(token));
  if (!row || row.revoked_at || row.portal_active !== 1) return null;
  if (new Date(row.expires_at).getTime() <= now.getTime()) return null;
  return { sessionId: row.session_id, id: row.id, name: row.name };
}

export function revokeCompanySession(db, sessionId, now = new Date()) {
  db.prepare("UPDATE company_sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL").run(
    now.toISOString(),
    sessionId,
  );
}

function revokeCompanySessions(db, companyId, now) {
  db.prepare("UPDATE company_sessions SET revoked_at = ? WHERE company_id = ? AND revoked_at IS NULL").run(
    now.toISOString(),
    companyId,
  );
}

export async function setCompanyPortal(db, companyId, { username, pin, active }, actor) {
  const company = db.prepare("SELECT * FROM companies WHERE id = ?").get(companyId);
  if (!company) throw fail(404, "Company not found.");
  if (typeof active !== "boolean") throw fail(400, "active must be true or false.");
  const hadHash = Boolean(company.portal_pin_hash);
  const pinProvided = typeof pin === "string" && pin.length > 0;
  let nextUsername = company.portal_username || null;
  if (username != null && username !== "") {
    nextUsername = normalizeUsername(username);
    try {
      assertUsername(nextUsername);
    } catch (error) {
      throw fail(400, error.message);
    }
  } else if (!active) {
    nextUsername = null;
  }
  if (active && !nextUsername) throw fail(400, "Username is required.");
  if (active && !hadHash && !pinProvided) throw fail(400, "PIN must be 6 to 8 digits.");
  if (pinProvided) assertPin(pin);
  if (nextUsername) {
    const clash = db
      .prepare("SELECT id FROM companies WHERE portal_username = ? AND id != ?")
      .get(nextUsername, company.id);
    if (clash) throw fail(400, `Username ${nextUsername} is already used.`);
  }
  const before = {
    id: company.id,
    name: company.name,
    username: company.portal_username || null,
    login: company.portal_active === 1 ? "on" : "off",
    credential: hadHash ? "set" : "not set",
  };
  const after = {
    ...before,
    username: nextUsername,
    login: active ? "on" : "off",
    credential: credentialLabel(hadHash, pinProvided),
  };
  const now = new Date();
  const pinHash = pinProvided ? await bcrypt.hash(pin, BCRYPT_COST) : company.portal_pin_hash;
  db.transaction(() => {
    db.prepare(
      `UPDATE companies
       SET portal_username = ?, portal_pin_hash = ?, portal_active = ?, updated_at = ?
       WHERE id = ?`,
    ).run(nextUsername, pinHash, active ? 1 : 0, now.toISOString(), company.id);
    if (!active || pinProvided || nextUsername !== company.portal_username) {
      revokeCompanySessions(db, company.id, now);
    }
    recordAdminAudit(db, {
      actor: actor || "cli",
      action: "company.portal",
      targetType: "company",
      targetId: company.id,
      before,
      after,
      now,
    });
  })();
  return { id: company.id, name: company.name, username: nextUsername, active };
}

export async function portalLogin(db, req, now = new Date()) {
  const body = req.body;
  const username = normalizeUsername(body?.username);
  const pin = body?.pin;
  if (!username || typeof pin !== "string" || !pin) {
    return { status: 400, body: { error: "Enter a username and PIN." } };
  }
  if (username.length > 40 || pin.length > 200) {
    return { status: 401, body: { error: "Invalid username or PIN." } };
  }
  const locked = rejectIfLocked(db, req, username, now, PORTAL_SCOPE);
  if (locked) return locked;
  const company = db
    .prepare(
      `SELECT id, name, portal_pin_hash, portal_active
       FROM companies WHERE portal_username = ?`,
    )
    .get(username);
  const stored = company?.portal_pin_hash || (await dummyPasswordHash());
  const verdict = await verifyStoredSecret(pin, stored);
  const ok = Boolean(company && company.portal_active === 1 && company.portal_pin_hash && verdict.ok);
  if (!ok) {
    const lockedUntil = noteCredentialAttempt(db, req, {
      username,
      success: false,
      now,
      scope: PORTAL_SCOPE,
    });
    if (lockedUntil) return lockoutResult(lockedUntil, now);
    return { status: 401, body: { error: "Invalid username or PIN." } };
  }
  const token = crypto.randomBytes(32).toString("base64url");
  const createdAt = now.toISOString();
  const expiresAt = new Date(now.getTime() + SESSION_HOURS * 60 * 60 * 1000).toISOString();
  db.transaction(() => {
    noteCredentialAttempt(db, req, {
      username,
      success: true,
      now,
      scope: PORTAL_SCOPE,
    });
    if (verdict.upgradeHash) {
      db.prepare("UPDATE companies SET portal_pin_hash = ? WHERE id = ? AND portal_pin_hash = ?").run(
        verdict.upgradeHash,
        company.id,
        company.portal_pin_hash,
      );
    }
    // Several foremen share one company PIN, so a new login leaves the other phones signed in.
    db.prepare(
      `INSERT INTO company_sessions (id, token_hash, company_id, created_at, expires_at, revoked_at)
       VALUES (?, ?, ?, ?, ?, NULL)`,
    ).run(crypto.randomUUID(), hashToken(token), company.id, createdAt, expiresAt);
  })();
  return {
    status: 200,
    body: { token, expiresAt, company: { id: company.id, name: company.name } },
  };
}

function loadSheet(db, timesheetId) {
  return (
    db
      .prepare(
        `SELECT t.*, pr.company_id AS project_company_id, pr.name AS project_name,
                e.display_name AS worker_name, e.in_house_foreman, e.assigned_project_id,
                assigned.company_id AS assigned_company_id
         FROM timesheets t
         JOIN projects pr ON pr.id = t.project_id
         JOIN employees e ON e.id = t.employee_id
         LEFT JOIN projects assigned ON assigned.id = e.assigned_project_id
         WHERE t.id = ?`,
      )
      .get(timesheetId) || null
  );
}

function assertCompanySheet(company, sheet) {
  if (!sheet) throw fail(404, "Timesheet not found.");
  if (sheet.in_house_foreman === 1) throw fail(403, "The office approves that timesheet.");
  if (sheet.project_company_id !== company.id || sheet.assigned_company_id !== company.id) {
    throw fail(403, "That timesheet is not for your company.");
  }
}

function lockoutError(result) {
  const error = fail(result.status, result.body.error);
  error.retryAfter = result.retryAfter;
  return error;
}

async function assertActionPin(db, company, pin, now, req) {
  const row = db.prepare("SELECT id, portal_pin_hash, portal_active, portal_username FROM companies WHERE id = ?").get(company.id);
  if (!row || row.portal_active !== 1 || !row.portal_username) throw fail(403, "Company login required.");
  const locked = rejectIfLocked(db, req, row.portal_username, now, PORTAL_SCOPE);
  if (locked) throw lockoutError(locked);
  const supplied = typeof pin === "string" ? pin : "";
  const stored = row.portal_pin_hash || (await dummyPasswordHash());
  const verdict = await verifyStoredSecret(supplied, stored);
  const ok = Boolean(row.portal_pin_hash && verdict.ok);
  if (!ok) {
    const lockedUntil = noteCredentialAttempt(db, req, {
      username: row.portal_username,
      success: false,
      now,
      scope: PORTAL_SCOPE,
    });
    if (lockedUntil) throw lockoutError(lockoutResult(lockedUntil, now));
    throw fail(400, "PIN is wrong.");
  }
  noteCredentialAttempt(db, req, {
    username: row.portal_username,
    success: true,
    now,
    scope: PORTAL_SCOPE,
  });
  if (verdict.upgradeHash) {
    db.prepare("UPDATE companies SET portal_pin_hash = ? WHERE id = ? AND portal_pin_hash = ?").run(
      verdict.upgradeHash,
      row.id,
      row.portal_pin_hash,
    );
  }
}

export function portalQueue(db, company) {
  const rows = db
    .prepare(
      `SELECT t.id, t.week_ending, t.foreman, t.days_json, t.submitted_at,
              t.regular_hours, t.overtime_hours, t.total_hours,
              e.display_name AS worker_name, pr.name AS project_name,
              c.name AS company_name, c.address AS company_address, c.city AS company_city
       FROM timesheets t
       JOIN employees e ON e.id = t.employee_id
       JOIN projects pr ON pr.id = t.project_id
       JOIN projects assigned ON assigned.id = e.assigned_project_id
       LEFT JOIN companies c ON c.id = pr.company_id
       WHERE t.approved_at IS NULL
         AND e.in_house_foreman = 0
         AND pr.company_id = ?
         AND assigned.company_id = ?
       ORDER BY t.submitted_at, e.display_name COLLATE NOCASE`,
    )
    .all(company.id, company.id);
  return {
    company: { id: company.id, name: company.name },
    timesheets: rows.map((row) => ({
      id: row.id,
      workerName: row.worker_name,
      projectName: projectLabel({
        name: row.project_name,
        companyName: row.company_name,
        companyAddress: row.company_address,
        companyCity: row.company_city,
      }),
      foreman: row.foreman,
      weekEnding: row.week_ending,
      weekStart: weekStartMonday(row.week_ending),
      days: daysOf(row.days_json),
      regular: row.regular_hours,
      overtime: row.overtime_hours,
      total: row.total_hours,
      submittedAt: row.submitted_at,
    })),
  };
}

export async function approveTimesheet(db, company, timesheetId, pin, now = new Date(), req = null) {
  const sheet = loadSheet(db, timesheetId);
  assertCompanySheet(company, sheet);
  if (sheet.approved_at) throw fail(409, "This timesheet is already approved.");
  await assertActionPin(db, company, pin, now, req);
  const approvedAt = now.toISOString();
  const changed = db
    .prepare(
      `UPDATE timesheets
       SET approved_at = ?, approved_company_id = ?, approved_company_name = ?, approved_foreman_name = ?
       WHERE id = ? AND approved_at IS NULL`,
    )
    .run(approvedAt, company.id, company.name, sheet.foreman, sheet.id);
  if (changed.changes !== 1) throw fail(409, "This timesheet is already approved.");
  return {
    id: sheet.id,
    workerName: sheet.worker_name,
    projectName: sheet.project_name,
    foremanName: sheet.foreman,
    companyName: company.name,
    approvedAt,
  };
}

export async function flagTimesheet(db, company, timesheetId, { pin, note }, now = new Date(), req = null) {
  const cleaned = cleanNote(note);
  const sheet = loadSheet(db, timesheetId);
  assertCompanySheet(company, sheet);
  if (sheet.approved_at) throw fail(409, "This timesheet is already approved.");
  await assertActionPin(db, company, pin, now, req);
  const flaggedAt = now.toISOString();
  const flagId = crypto.randomUUID();
  db.transaction(() => {
    db.prepare(
      `INSERT INTO timesheet_flags (
         id, employee_id, project_id, week_ending, company_id, company_name, note, flagged_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (employee_id, project_id, week_ending) DO UPDATE SET
         id = excluded.id,
         company_id = excluded.company_id,
         company_name = excluded.company_name,
         note = excluded.note,
         flagged_at = excluded.flagged_at`,
    ).run(flagId, sheet.employee_id, sheet.project_id, sheet.week_ending, company.id, company.name, cleaned, flaggedAt);
    const removed = db.prepare("DELETE FROM timesheets WHERE id = ? AND approved_at IS NULL").run(sheet.id);
    if (removed.changes !== 1) throw fail(409, "This timesheet is already approved.");
  })();
  return {
    id: sheet.id,
    workerName: sheet.worker_name,
    projectName: sheet.project_name,
    companyName: company.name,
    note: cleaned,
    flaggedAt,
  };
}
