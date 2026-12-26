import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import { assertUsername, BCRYPT_COST, cleanName, normalizeUsername } from "./accounts.js";
import { recordAdminAudit } from "./audit.js";
import { addMailboxItem } from "./mailbox.js";
import {
  dummyPasswordHash,
  hashToken,
  lockoutResult,
  noteCredentialAttempt,
  rejectIfLocked,
  SESSION_HOURS,
  verifyStoredSecret,
} from "./auth.js";
import { decryptString } from "./field-crypto.js";
import { siteCheck } from "./geofence.js";
import { emptyDays, round2 } from "./hours.js";
import { applyLunchToPunches, summarizeWithLunch } from "./lunch.js";
import { randomPin, sealPin } from "./pin-store.js";
import { addDays, dateInWeek, weekEndingForInstant, weekStartForEnding } from "./time.js";
import { attachTimeZones, punchLocalDate, timeZoneForProject } from "./timezone.js";

const PIN_RE = /^\d{6,8}$/;
const NOTE_MAX = 500;
export const PORTAL_SCOPE = "portal";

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

function cleanForemanName(name) {
  try {
    return cleanName(name, "Name", 80);
  } catch (error) {
    throw fail(400, error.message);
  }
}

function loginForemanName(value) {
  if (value == null || value === "") return "";
  if (typeof value !== "string") return null;
  const cleaned = value.replace(/\s+/g, " ").trim();
  if (!cleaned) return "";
  if (cleaned.length > 80) return null;
  return cleaned;
}

export function foremanAccountKey(username, name) {
  return `foreman:${username}:${name.toLowerCase()}`;
}

function revokeForemanSessions(db, foremanId, now) {
  db.prepare("UPDATE company_sessions SET revoked_at = ? WHERE foreman_id = ? AND revoked_at IS NULL").run(
    now.toISOString(),
    foremanId,
  );
}

export function readCompanySession(db, token, now = new Date()) {
  if (typeof token !== "string" || token.length < 20 || token.length > 200) return null;
  const row = db
    .prepare(
      `SELECT s.id AS session_id, s.expires_at, s.revoked_at, s.foreman_id,
              c.id, c.name, c.portal_active, c.archived,
              f.name AS foreman_name, f.active AS foreman_active
       FROM company_sessions s
       JOIN companies c ON c.id = s.company_id
       LEFT JOIN company_foremen f ON f.id = s.foreman_id
       WHERE s.token_hash = ?`,
    )
    .get(hashToken(token));
  if (!row || row.revoked_at || row.portal_active !== 1 || row.archived === 1) return null;
  if (new Date(row.expires_at).getTime() <= now.getTime()) return null;
  if (row.foreman_id && row.foreman_active !== 1) return null;
  return {
    sessionId: row.session_id,
    id: row.id,
    name: row.name,
    foreman: row.foreman_id ? { id: row.foreman_id, name: row.foreman_name } : null,
  };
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
  if (!active && pinProvided) throw fail(400, "Login is off; turn Login on to save this PIN.");
  if (pinProvided) assertPin(pin);
  if (nextUsername) {
    const clash = db
      .prepare("SELECT id FROM companies WHERE portal_username = ? AND id != ?")
      .get(nextUsername, company.id);
    if (clash) throw fail(400, `Username ${nextUsername} is already used.`);
  }
  const now = new Date();
  let nextPin = null;
  let generated = false;
  let pinHash = company.portal_pin_hash;
  let pinCiphertext = company.portal_pin_ciphertext ?? null;
  if (!active) {
    pinCiphertext = null;
  } else if (pinProvided) {
    nextPin = pin;
    pinHash = await bcrypt.hash(pin, BCRYPT_COST);
    pinCiphertext = sealPin(pin);
  } else if (company.portal_active !== 1 || !hadHash) {
    nextPin = randomPin();
    generated = true;
    pinHash = await bcrypt.hash(nextPin, BCRYPT_COST);
    pinCiphertext = sealPin(nextPin);
  }
  const wrotePin = Boolean(nextPin);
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
    credential: credentialLabel(hadHash, wrotePin),
  };
  db.transaction(() => {
    db.prepare(
      `UPDATE companies
       SET portal_username = ?, portal_pin_hash = ?, portal_pin_ciphertext = ?, portal_active = ?, updated_at = ?
       WHERE id = ?`,
    ).run(nextUsername, pinHash, pinCiphertext, active ? 1 : 0, now.toISOString(), company.id);
    if (!active || wrotePin || nextUsername !== company.portal_username) {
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
  const result = { id: company.id, name: company.name, username: nextUsername, active };
  if (active && generated) result.pin = nextPin;
  return result;
}

export function activeForemenByCompany(db) {
  const rows = db
    .prepare(
      `SELECT id, company_id, name
       FROM company_foremen
       WHERE active = 1
       ORDER BY name COLLATE NOCASE`,
    )
    .all();
  const byCompany = new Map();
  for (const row of rows) {
    const list = byCompany.get(row.company_id) || [];
    list.push({ id: row.id, name: row.name });
    byCompany.set(row.company_id, list);
  }
  return byCompany;
}

export function inactiveForemenByCompany(db) {
  const rows = db
    .prepare(
      `SELECT id, company_id, name
       FROM company_foremen
       WHERE active = 0
       ORDER BY name COLLATE NOCASE`,
    )
    .all();
  const byCompany = new Map();
  for (const row of rows) {
    const list = byCompany.get(row.company_id) || [];
    list.push({ id: row.id, name: row.name });
    byCompany.set(row.company_id, list);
  }
  return byCompany;
}

export async function addCompanyForeman(db, companyId, { name, pin }, actor) {
  const company = db.prepare("SELECT id, name FROM companies WHERE id = ?").get(companyId);
  if (!company) throw fail(404, "Company not found.");
  const cleaned = cleanForemanName(name);
  assertPin(pin);
  const clash = db
    .prepare(
      `SELECT id FROM company_foremen
       WHERE company_id = ? AND name = ? COLLATE NOCASE AND active = 1`,
    )
    .get(company.id, cleaned);
  if (clash) throw fail(400, "That name is already used for this company.");
  const now = new Date();
  const id = crypto.randomUUID();
  const pinHash = await bcrypt.hash(pin, BCRYPT_COST);
  const pinCiphertext = sealPin(pin);
  const stamp = now.toISOString();
  db.transaction(() => {
    db.prepare(
      `INSERT INTO company_foremen (id, company_id, name, pin_hash, pin_ciphertext, active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 1, ?, ?)`,
    ).run(id, company.id, cleaned, pinHash, pinCiphertext, stamp, stamp);
    recordAdminAudit(db, {
      actor: actor || "cli",
      action: "company.foreman_add",
      targetType: "company",
      targetId: company.id,
      before: null,
      after: { name: cleaned, credential: "set" },
      now,
    });
  })();
  return { id, companyId: company.id, name: cleaned };
}

export function removeCompanyForeman(db, companyId, foremanId, actor) {
  const company = db.prepare("SELECT id, name FROM companies WHERE id = ?").get(companyId);
  if (!company) throw fail(404, "Company not found.");
  const foreman = db
    .prepare("SELECT id, name, active FROM company_foremen WHERE id = ? AND company_id = ?")
    .get(foremanId, company.id);
  if (!foreman || foreman.active !== 1) throw fail(404, "Foreman not found.");
  const now = new Date();
  db.transaction(() => {
    db.prepare("UPDATE company_foremen SET active = 0, pin_ciphertext = NULL, updated_at = ? WHERE id = ?").run(
      now.toISOString(),
      foreman.id,
    );
    revokeForemanSessions(db, foreman.id, now);
    recordAdminAudit(db, {
      actor: actor || "cli",
      action: "company.foreman_remove",
      targetType: "company",
      targetId: company.id,
      before: { name: foreman.name },
      after: { name: foreman.name, status: "removed" },
      now,
    });
  })();
  return { id: foreman.id, companyId: company.id, name: foreman.name };
}

export async function reactivateCompanyForeman(db, companyId, foremanId, actor) {
  const company = db.prepare("SELECT id, name FROM companies WHERE id = ?").get(companyId);
  if (!company) throw fail(404, "Company not found.");
  const foreman = db
    .prepare("SELECT id, name, active FROM company_foremen WHERE id = ? AND company_id = ?")
    .get(foremanId, company.id);
  if (!foreman || foreman.active !== 0) throw fail(404, "Foreman not found.");
  const clash = db
    .prepare(
      `SELECT id FROM company_foremen
       WHERE company_id = ? AND name = ? COLLATE NOCASE AND active = 1`,
    )
    .get(company.id, foreman.name);
  if (clash) throw fail(400, "That name is already used for this company.");
  const pin = randomPin();
  const pinHash = await bcrypt.hash(pin, BCRYPT_COST);
  const pinCiphertext = sealPin(pin);
  const now = new Date();
  db.transaction(() => {
    db.prepare(
      "UPDATE company_foremen SET active = 1, pin_hash = ?, pin_ciphertext = ?, updated_at = ? WHERE id = ?",
    ).run(pinHash, pinCiphertext, now.toISOString(), foreman.id);
    recordAdminAudit(db, {
      actor: actor || "cli",
      action: "company.foreman_reactivate",
      targetType: "company",
      targetId: company.id,
      before: { name: foreman.name, status: "removed" },
      after: { name: foreman.name, credential: "set" },
      now,
    });
  })();
  return { id: foreman.id, companyId: company.id, name: foreman.name, pin, active: true };
}

export async function setForemanPin(db, companyId, foremanId, pin, actor) {
  const company = db.prepare("SELECT id, name FROM companies WHERE id = ?").get(companyId);
  if (!company) throw fail(404, "Company not found.");
  const foreman = db
    .prepare("SELECT id, name, active FROM company_foremen WHERE id = ? AND company_id = ?")
    .get(foremanId, company.id);
  if (!foreman || foreman.active !== 1) throw fail(404, "Foreman not found.");
  assertPin(pin);
  const pinHash = await bcrypt.hash(pin, BCRYPT_COST);
  const pinCiphertext = sealPin(pin);
  const now = new Date();
  db.transaction(() => {
    db.prepare("UPDATE company_foremen SET pin_hash = ?, pin_ciphertext = ?, updated_at = ? WHERE id = ?").run(
      pinHash,
      pinCiphertext,
      now.toISOString(),
      foreman.id,
    );
    recordAdminAudit(db, {
      actor: actor || "cli",
      action: "company.foreman_pin",
      targetType: "company",
      targetId: company.id,
      before: null,
      after: { name: foreman.name, credential: "updated" },
      now,
    });
  })();
  return { id: foreman.id, companyId: company.id, name: foreman.name, pin };
}

async function foremanPortalLogin(db, req, { username, pin, foremanName, now }) {
  const account = foremanAccountKey(username, foremanName);
  const locked = rejectIfLocked(db, req, account, now, PORTAL_SCOPE);
  if (locked) return locked;
  const company = db
    .prepare("SELECT id, name, portal_active, archived FROM companies WHERE portal_username = ?")
    .get(username);
  const foreman = company
    ? db
        .prepare(
          `SELECT id, name, pin_hash, active
           FROM company_foremen
           WHERE company_id = ? AND name = ? COLLATE NOCASE AND active = 1`,
        )
        .get(company.id, foremanName)
    : null;
  const stored = foreman?.pin_hash || (await dummyPasswordHash());
  const verdict = await verifyStoredSecret(pin, stored);
  const ok = Boolean(company && company.portal_active === 1 && foreman && foreman.pin_hash && verdict.ok);
  if (!ok) {
    const lockedUntil = noteCredentialAttempt(db, req, {
      username: account,
      success: false,
      now,
      scope: PORTAL_SCOPE,
    });
    if (lockedUntil) return lockoutResult(lockedUntil, now);
    return { status: 401, body: { error: "Invalid username or PIN." } };
  }
  if (company.archived === 1) {
    return { status: 403, body: { error: "This company is archived. Contact the office." } };
  }
  const token = crypto.randomBytes(32).toString("base64url");
  const createdAt = now.toISOString();
  const expiresAt = new Date(now.getTime() + SESSION_HOURS * 60 * 60 * 1000).toISOString();
  db.transaction(() => {
    noteCredentialAttempt(db, req, {
      username: account,
      success: true,
      now,
      scope: PORTAL_SCOPE,
    });
    if (verdict.upgradeHash) {
      db.prepare("UPDATE company_foremen SET pin_hash = ? WHERE id = ? AND pin_hash = ?").run(
        verdict.upgradeHash,
        foreman.id,
        foreman.pin_hash,
      );
    }
    db.prepare(
      `INSERT INTO company_sessions (id, token_hash, company_id, foreman_id, created_at, expires_at, revoked_at)
       VALUES (?, ?, ?, ?, ?, ?, NULL)`,
    ).run(crypto.randomUUID(), hashToken(token), company.id, foreman.id, createdAt, expiresAt);
  })();
  return {
    status: 200,
    body: {
      token,
      expiresAt,
      company: { id: company.id, name: company.name },
      foreman: { id: foreman.id, name: foreman.name },
    },
  };
}

export async function portalLogin(db, req, now = new Date()) {
  const body = req.body;
  const username = normalizeUsername(body?.username);
  const pin = body?.pin;
  const foremanName = loginForemanName(body?.foreman);
  if (!username || typeof pin !== "string" || !pin) {
    return { status: 400, body: { error: "Enter a username and PIN." } };
  }
  if (foremanName == null || username.length > 40 || pin.length > 200) {
    return { status: 401, body: { error: "Invalid username or PIN." } };
  }
  if (foremanName) return foremanPortalLogin(db, req, { username, pin, foremanName, now });
  const locked = rejectIfLocked(db, req, username, now, PORTAL_SCOPE);
  if (locked) return locked;
  const company = db
    .prepare(
      `SELECT id, name, portal_pin_hash, portal_active, archived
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
  if (company.archived === 1) {
    return { status: 403, body: { error: "This company is archived. Contact the office." } };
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
    // A company PIN is shared, so a new login leaves the other phones signed in.
    db.prepare(
      `INSERT INTO company_sessions (id, token_hash, company_id, created_at, expires_at, revoked_at)
       VALUES (?, ?, ?, ?, ?, NULL)`,
    ).run(crypto.randomUUID(), hashToken(token), company.id, createdAt, expiresAt);
  })();
  return {
    status: 200,
    body: { token, expiresAt, company: { id: company.id, name: company.name }, foreman: null },
  };
}

function loadSheet(db, timesheetId) {
  return (
    db
      .prepare(
        `SELECT t.*, pr.company_id AS project_company_id, pr.name AS project_name,
                e.display_name AS worker_name, e.in_house_foreman, e.assigned_project_id,
                e.assigned_foreman, assigned.company_id AS assigned_company_id
         FROM timesheets t
         JOIN projects pr ON pr.id = t.project_id
         JOIN employees e ON e.id = t.employee_id
         LEFT JOIN projects assigned ON assigned.id = e.assigned_project_id
         WHERE t.id = ?`,
      )
      .get(timesheetId) || null
  );
}

function crewName(value) {
  return String(value || "").trim().toLowerCase();
}

function onThisForemanCrew(company, row) {
  if (!company?.foreman) return true;
  const name = crewName(company.foreman.name);
  return crewName(row.assigned_foreman) === name || crewName(row.foreman) === name;
}

function assertCompanySheet(company, sheet) {
  if (!sheet) throw fail(404, "Timesheet not found.");
  if (sheet.in_house_foreman === 1) throw fail(403, "The office approves that timesheet.");
  if (sheet.project_company_id !== company.id || sheet.assigned_company_id !== company.id) {
    throw fail(403, "That timesheet is not for your company.");
  }
  if (!onThisForemanCrew(company, sheet)) throw fail(403, "That timesheet is not for your crew.");
}

function lockoutError(result) {
  const error = fail(result.status, result.body.error);
  error.retryAfter = result.retryAfter;
  return error;
}

async function assertForemanPin(db, company, pin, now, req) {
  const row = db
    .prepare(
      `SELECT f.id, f.name, f.pin_hash, f.active, c.portal_username, c.portal_active
       FROM company_foremen f
       JOIN companies c ON c.id = f.company_id
       WHERE f.id = ? AND f.company_id = ?`,
    )
    .get(company.foreman.id, company.id);
  if (!row || row.active !== 1 || row.portal_active !== 1 || !row.portal_username) {
    throw fail(403, "Company login required.");
  }
  const account = foremanAccountKey(row.portal_username, row.name);
  const locked = rejectIfLocked(db, req, account, now, PORTAL_SCOPE);
  if (locked) throw lockoutError(locked);
  const supplied = typeof pin === "string" ? pin : "";
  const stored = row.pin_hash || (await dummyPasswordHash());
  const verdict = await verifyStoredSecret(supplied, stored);
  const ok = Boolean(row.pin_hash && verdict.ok);
  if (!ok) {
    const lockedUntil = noteCredentialAttempt(db, req, {
      username: account,
      success: false,
      now,
      scope: PORTAL_SCOPE,
    });
    if (lockedUntil) throw lockoutError(lockoutResult(lockedUntil, now));
    throw fail(400, "PIN is wrong.");
  }
  noteCredentialAttempt(db, req, {
    username: account,
    success: true,
    now,
    scope: PORTAL_SCOPE,
  });
  if (verdict.upgradeHash) {
    db.prepare("UPDATE company_foremen SET pin_hash = ? WHERE id = ? AND pin_hash = ?").run(
      verdict.upgradeHash,
      row.id,
      row.pin_hash,
    );
  }
}

function companySignerName(company) {
  const name = String(company?.name || "")
    .replace(/\s+/g, " ")
    .trim();
  return name || "Company admin";
}

function approvalSigner(db, company, sheet) {
  if (!company?.foreman) return companySignerName(company);
  const row = db
    .prepare("SELECT name FROM company_foremen WHERE id = ? AND company_id = ? AND active = 1")
    .get(company.foreman.id, company.id);
  if (!row) throw fail(403, "Company login required.");
  return row.name;
}

async function assertCompanyPin(db, company, pin, now, req) {
  const row = db
    .prepare(
      `SELECT id, name, portal_username, portal_pin_hash, portal_active
       FROM companies WHERE id = ?`,
    )
    .get(company.id);
  if (!row || row.portal_active !== 1 || !row.portal_username) {
    throw fail(403, "Company login required.");
  }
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

async function assertActionPin(db, company, pin, now, req) {
  if (company?.foreman) return assertForemanPin(db, company, pin, now, req);
  return assertCompanyPin(db, company, pin, now, req);
}

function hourEditReasons(db, employeeId, projectId, weekEnding) {
  const weekStart = weekStartForEnding(weekEnding);
  const rangeStart = `${addDays(weekEnding, -8)}T00:00:00.000Z`;
  const rangeEnd = `${addDays(weekEnding, 2)}T00:00:00.000Z`;
  const rows = db
    .prepare(
      `SELECT clock_in_at, correction_reason, project_id
       FROM punches
       WHERE employee_id = ? AND project_id = ? AND clock_out_at IS NOT NULL
         AND correction_reason IS NOT NULL AND correction_reason != ''
         AND clock_in_at >= ? AND clock_in_at < ?
       ORDER BY clock_in_at, id`,
    )
    .all(employeeId, projectId, rangeStart, rangeEnd);
  const reasons = [];
  for (const row of attachTimeZones(db, rows)) {
    const date = punchLocalDate(row);
    if (!dateInWeek(date, weekEnding)) continue;
    const reason = String(row.correction_reason).replace(/\s+/g, " ").trim();
    if (reason && !reasons.includes(reason)) reasons.push(reason);
  }
  return reasons.map((reason) => ({ reason }));
}

function priorFlags(db, companyId, employeeId, projectId, weekEnding) {
  return db
    .prepare(
      `SELECT m.note, m.created_at, m.foreman_name, m.actor_name
       FROM mailbox_items m
       JOIN projects pr ON pr.id = m.project_id
       WHERE m.kind = 'flag'
         AND m.employee_id = ?
         AND m.project_id = ?
         AND m.week_ending = ?
         AND pr.company_id = ?
       ORDER BY m.created_at DESC, m.rowid DESC`,
    )
    .all(employeeId, projectId, weekEnding, companyId)
    .map((flag) => ({
      note: flag.note,
      flaggedAt: flag.created_at,
      foremanName: String(flag.foreman_name || flag.actor_name || "").trim(),
    }));
}

function streetAddress(value) {
  const text = String(value || "").trim();
  if (!text) return "";
  // Reverse geocode stores "lat, lng" when lookup fails. Partners see a street address only.
  if (/^-?\d+(?:\.\d+)?,\s*-?\d+(?:\.\d+)?$/.test(text)) return "";
  return text;
}

function workSiteAddress(db, siteId) {
  const project = db.prepare("SELECT site_address FROM projects WHERE id = ?").get(siteId);
  const stored = streetAddress(project?.site_address);
  if (stored) return stored;
  const punches = db
    .prepare(
      `SELECT in_address
       FROM punches
       WHERE project_id = ? AND in_address != ''
       ORDER BY clock_in_at DESC, id DESC`,
    )
    .all(siteId);
  for (const punch of punches) {
    const address = streetAddress(punch.in_address);
    if (address) return address;
  }
  return "";
}

function tradeLabel(value) {
  const cleaned = String(value || "").replace(/\s+/g, " ").trim();
  return cleaned || "Unspecified";
}

function workerVisibleToCompany(company, row) {
  if (row.in_house_foreman === 1) return false;
  if (!company?.foreman) return true;
  return crewName(row.assigned_foreman) === crewName(company.foreman.name);
}

export function portalDashboard(db, company) {
  const companyRow = db
    .prepare("SELECT id, name, address, city FROM companies WHERE id = ?")
    .get(company.id);
  if (!companyRow) throw fail(404, "Company not found.");

  const sites = db
    .prepare(
      `SELECT id, name
       FROM projects
       WHERE company_id = ? AND active = 1
       ORDER BY name COLLATE NOCASE`,
    )
    .all(company.id);

  const workers = db
    .prepare(
      `SELECT e.id, e.display_name AS name, e.trade, e.assigned_project_id, e.assigned_foreman,
              e.in_house_foreman, e.company_id
       FROM employees e
       WHERE e.role = 'employee' AND e.active = 1
         AND (
           e.company_id = ?
           OR e.assigned_project_id IN (SELECT id FROM projects WHERE company_id = ?)
         )
       ORDER BY e.display_name COLLATE NOCASE`,
    )
    .all(company.id, company.id)
    .filter((row) => workerVisibleToCompany(company, row));

  const openPunches = db
    .prepare(
      `SELECT p.employee_id, p.project_id, p.clock_in_at, pr.time_zone AS time_zone
       FROM punches p
       JOIN projects pr ON pr.id = p.project_id
       WHERE p.clock_out_at IS NULL AND pr.company_id = ?`,
    )
    .all(company.id);
  const openByWorker = new Map();
  for (const punch of openPunches) {
    if (!openByWorker.has(punch.employee_id)) openByWorker.set(punch.employee_id, punch);
  }

  const clockedIn = db
    .prepare(
      `SELECT e.id, e.display_name AS name, e.trade, e.assigned_project_id, e.assigned_foreman,
              e.in_house_foreman, e.company_id
       FROM punches p
       JOIN employees e ON e.id = p.employee_id
       JOIN projects pr ON pr.id = p.project_id
       WHERE p.clock_out_at IS NULL AND pr.company_id = ? AND e.role = 'employee' AND e.active = 1`,
    )
    .all(company.id)
    .filter((row) => workerVisibleToCompany(company, row));

  const workersById = new Map(workers.map((worker) => [worker.id, worker]));
  for (const worker of clockedIn) workersById.set(worker.id, worker);
  const onSite = [];
  for (const punch of openPunches) {
    const worker = workersById.get(punch.employee_id);
    if (!worker) continue;
    const site = sites.find((row) => row.id === punch.project_id);
    onSite.push({
      id: worker.id,
      name: worker.name,
      trade: tradeLabel(worker.trade),
      siteName: site?.name || "",
      clockInAt: punch.clock_in_at,
      timeZone: punch.time_zone || timeZoneForProject(db, punch.project_id),
      status: "on_site",
    });
  }

  const siteCards = sites.map((site) => {
    const address = workSiteAddress(db, site.id);
    const assigned = workers.filter((worker) => worker.assigned_project_id === site.id);
    const groups = new Map();
    for (const worker of assigned) {
      const trade = tradeLabel(worker.trade);
      if (!groups.has(trade)) groups.set(trade, []);
      const open = openByWorker.get(worker.id);
      const onThisSite = Boolean(open && open.project_id === site.id);
      groups.get(trade).push({
        id: worker.id,
        name: worker.name,
        trade,
        onSite: onThisSite,
        clockInAt: onThisSite ? open.clock_in_at : null,
        timeZone: timeZoneForProject(db, site.id),
        status: onThisSite ? "on_site" : "assigned",
      });
    }
    return {
      id: site.id,
      name: site.name,
      address,
      timeZone: timeZoneForProject(db, site.id),
      trades: [...groups.entries()]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([trade, people]) => ({ trade, workers: people })),
    };
  });

  return {
    company: {
      id: companyRow.id,
      name: companyRow.name,
      address: companyRow.address || "",
      city: companyRow.city || "",
    },
    foreman: company.foreman || null,
    onSite,
    sites: siteCards,
  };
}

function companyProjectIds(db, companyId) {
  return db
    .prepare("SELECT id FROM projects WHERE company_id = ?")
    .all(companyId)
    .map((row) => row.id);
}

function partnerLocation(status, reason, latitude, longitude) {
  if (!status) return null;
  const captured = status === "captured" && latitude != null && longitude != null;
  return {
    status,
    reason: reason || null,
    latitude: captured ? Number(latitude) : null,
    longitude: captured ? Number(longitude) : null,
  };
}

function weekPunchesFor(db, employeeId, weekEnding) {
  const rangeStart = `${addDays(weekEnding, -8)}T00:00:00.000Z`;
  const rangeEnd = `${addDays(weekEnding, 2)}T00:00:00.000Z`;
  return db
    .prepare(
      `SELECT p.id, p.project_id, p.clock_in_at, p.clock_out_at, p.hours,
              p.correction_reason, p.corrected_at, p.corrected_by,
              p.in_status, p.in_reason, p.in_lat, p.in_lng,
              p.out_status, p.out_reason, p.out_lat, p.out_lng,
              c.site_lat, c.site_lng, c.geofence_radius_ft
       FROM punches p
       JOIN projects pr ON pr.id = p.project_id
       LEFT JOIN companies c ON c.id = pr.company_id
       WHERE p.employee_id = ?
         AND p.clock_in_at >= ?
         AND p.clock_in_at < ?
       ORDER BY p.clock_in_at, p.id`,
    )
    .all(employeeId, rangeStart, rangeEnd);
}

function punchEditMark(punch) {
  const note = String(punch.correction_reason || "").replace(/\s+/g, " ").trim();
  if (!note) return null;
  return {
    editNote: note,
    editedBy: punch.corrected_by || "",
    editedAt: punch.corrected_at || null,
  };
}

function companyWeekHours(db, employeeId, companyId, now, { includeEdits = false } = {}) {
  const weekEnding = weekEndingForInstant(now);
  const weekStart = weekStartForEnding(weekEnding);
  const rawPunches = attachTimeZones(db, weekPunchesFor(db, employeeId, weekEnding));
  const adjusted = applyLunchToPunches(db, employeeId, rawPunches);
  const punches = adjusted.punches;
  const companyIds = new Set(companyProjectIds(db, companyId));
  const days = emptyDays(weekStart, weekEnding).map((day) => ({ ...day, punches: [], lunchMinutes: 0 }));
  let regular = 0;
  let overtime = 0;
  let total = 0;
  for (const projectId of companyIds) {
    const summary = summarizeWithLunch(db, employeeId, rawPunches, weekEnding, projectId);
    regular = round2(regular + summary.regular);
    overtime = round2(overtime + summary.overtime);
    total = round2(total + summary.total);
    for (const day of summary.days) {
      const slot = days.find((row) => row.date === day.date);
      if (slot) slot.hours = round2(slot.hours + day.hours);
    }
  }
  for (const day of days) {
    const raw = rawPunches
      .filter((punch) => companyIds.has(punch.project_id) && punchLocalDate(punch) === day.date && punch.clock_out_at)
      .reduce((sum, punch) => sum + Math.max(0, Number(punch.hours) || 0), 0);
    const taken = Math.round((raw - day.hours) * 60);
    day.lunchMinutes = taken > 0 ? taken : 0;
  }
  for (const punch of punches) {
    if (!companyIds.has(punch.project_id)) continue;
    const date = punchLocalDate(punch);
    if (!dateInWeek(date, weekEnding)) continue;
    const slot = days.find((row) => row.date === date);
    if (!slot) continue;
    const clockInLocation = partnerLocation(punch.in_status, punch.in_reason, punch.in_lat, punch.in_lng);
    const clockOutLocation = punch.clock_out_at
      ? partnerLocation(punch.out_status, punch.out_reason, punch.out_lat, punch.out_lng)
      : null;
    const mapped = {
      clockInAt: punch.clock_in_at,
      clockOutAt: punch.clock_out_at,
      hours: punch.clock_out_at ? punch.hours : null,
      timeZone: punch.time_zone,
      clockInLocation,
      clockOutLocation,
      clockInSite: siteCheck(clockInLocation, punch),
      clockOutSite: siteCheck(clockOutLocation, punch),
    };
    if (includeEdits) {
      const mark = punchEditMark(punch);
      if (mark) Object.assign(mapped, mark);
    }
    slot.punches.push(mapped);
  }
  return { weekStart, weekEnding, days, regular, overtime, total };
}

function readablePhone(value) {
  const raw = String(value || "").trim();
  if (!raw) return "";
  if (!raw.startsWith("v1:")) return raw;
  try {
    return String(decryptString(raw) || "").trim();
  } catch {
    return "";
  }
}

function workerPhone(db, employeeId) {
  const row = db
    .prepare(
      `SELECT COALESCE(NULLIF(e.phone, ''), (
         SELECT a.phone FROM applications a
         WHERE a.hired_employee_id = e.id OR a.pending_employee_id = e.id
         ORDER BY a.created_at DESC
         LIMIT 1
       )) AS phone
       FROM employees e
       WHERE e.id = ?`,
    )
    .get(employeeId);
  return readablePhone(row?.phone);
}

function recentCompanyTimesheets(db, employeeId, companyId) {
  return db
    .prepare(
      `SELECT t.week_ending, t.regular_hours, t.overtime_hours, t.total_hours, t.approved_at,
              pr.name AS project_name
       FROM timesheets t
       JOIN projects pr ON pr.id = t.project_id
       WHERE t.employee_id = ? AND pr.company_id = ?
       ORDER BY t.week_ending DESC, t.submitted_at DESC
       LIMIT 4`,
    )
    .all(employeeId, companyId)
    .map((row) => ({
      weekEnding: row.week_ending,
      weekStart: weekStartForEnding(row.week_ending),
      projectName: row.project_name,
      regular: row.regular_hours,
      overtime: row.overtime_hours,
      total: row.total_hours,
      approved: Boolean(row.approved_at),
    }));
}

function openCompanyPunch(db, employeeId, companyId) {
  return (
    db
      .prepare(
        `SELECT p.clock_in_at, pr.id AS project_id, pr.time_zone AS time_zone
         FROM punches p
         JOIN projects pr ON pr.id = p.project_id
         WHERE p.employee_id = ? AND p.clock_out_at IS NULL AND pr.company_id = ?
         ORDER BY p.clock_in_at DESC, p.id DESC
         LIMIT 1`,
      )
      .get(employeeId, companyId) || null
  );
}

/**
 * Partner quick view for one roster name. Same people the dashboard already lists:
 * active crew on this company, or clocked in on one of its sites. Foremen stay
 * limited to their own crew. Phone is included. Pay rates, other contact fields,
 * notes, and tax numbers stay off.
 */
export function portalWorkerQuickView(db, company, employeeId, now = new Date()) {
  if (typeof employeeId !== "string" || !employeeId.trim()) throw fail(404, "Worker not found.");
  const worker = db
    .prepare(
      `SELECT e.id, e.display_name AS name, e.trade, e.assigned_project_id, e.assigned_foreman,
              e.in_house_foreman, e.company_id, e.active, e.role,
              p.company_id AS assigned_company_id
       FROM employees e
       LEFT JOIN projects p ON p.id = e.assigned_project_id
       WHERE e.id = ?`,
    )
    .get(employeeId);
  if (!worker || worker.role !== "employee" || worker.active !== 1) throw fail(404, "Worker not found.");
  if (!workerVisibleToCompany(company, worker)) throw fail(404, "Worker not found.");

  const open = openCompanyPunch(db, worker.id, company.id);
  const onCompany =
    worker.company_id === company.id || worker.assigned_company_id === company.id;
  if (!onCompany && !open) throw fail(404, "Worker not found.");

  return {
    id: worker.id,
    name: worker.name,
    trade: tradeLabel(worker.trade),
    assignedForeman: worker.assigned_foreman || "",
    phone: workerPhone(db, worker.id),
    onSite: Boolean(open),
    clockInAt: open?.clock_in_at || null,
    timeZone: open?.time_zone || timeZoneForProject(db, worker.assigned_project_id),
    thisWeek: companyWeekHours(db, worker.id, company.id, now, { includeEdits: !company.foreman }),
    recentTimesheets: recentCompanyTimesheets(db, worker.id, company.id),
  };
}

export function portalQueue(db, company) {
  const rows = db
    .prepare(
      `SELECT t.id, t.employee_id, t.project_id, t.week_ending, t.foreman, t.days_json, t.submitted_at,
              t.regular_hours, t.overtime_hours, t.total_hours,
              e.display_name AS worker_name, e.assigned_foreman, pr.name AS project_name,
              pr.site_address AS site_address, c.name AS company_name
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
    .all(company.id, company.id)
    .filter((row) => onThisForemanCrew(company, row));
  return {
    company: { id: company.id, name: company.name },
    foreman: company.foreman || null,
    timesheets: rows.map((row) => ({
      id: row.id,
      workerName: row.worker_name,
      projectName: [row.company_name, row.project_name]
        .map((part) => (typeof part === "string" ? part.trim() : ""))
        .filter(Boolean)
        .join(" — ") || row.project_name,
      foreman: row.foreman,
      weekEnding: row.week_ending,
      weekStart: weekStartForEnding(row.week_ending),
      days: daysOf(row.days_json),
      regular: row.regular_hours,
      overtime: row.overtime_hours,
      total: row.total_hours,
      submittedAt: row.submitted_at,
      hourEdits: hourEditReasons(db, row.employee_id, row.project_id, row.week_ending),
      priorFlags: priorFlags(db, company.id, row.employee_id, row.project_id, row.week_ending),
    })),
  };
}

export async function approveTimesheet(db, company, timesheetId, pin, now = new Date(), req = null) {
  const sheet = loadSheet(db, timesheetId);
  assertCompanySheet(company, sheet);
  if (sheet.approved_at) throw fail(409, "This timesheet is already approved.");
  await assertActionPin(db, company, pin, now, req);
  const signer = approvalSigner(db, company, sheet);
  const approvedAt = now.toISOString();
  const changed = db
    .prepare(
      `UPDATE timesheets
       SET approved_at = ?, approved_company_id = ?, approved_company_name = ?, approved_foreman_name = ?
       WHERE id = ? AND approved_at IS NULL`,
    )
    .run(approvedAt, company.id, company.name, signer, sheet.id);
  if (changed.changes !== 1) throw fail(409, "This timesheet is already approved.");
  return {
    id: sheet.id,
    workerName: sheet.worker_name,
    projectName: sheet.project_name,
    foremanName: signer,
    companyName: company.name,
    approvedAt,
  };
}

export async function flagTimesheet(db, company, timesheetId, { pin, note }, now = new Date(), req = null) {
  const sheet = loadSheet(db, timesheetId);
  assertCompanySheet(company, sheet);
  if (sheet.approved_at) throw fail(409, "This timesheet is already approved.");
  const cleaned = cleanNote(note);
  await assertActionPin(db, company, pin, now, req);
  const signer = approvalSigner(db, company, sheet);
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
    const mailboxId = addMailboxItem(db, {
      kind: "flag",
      employeeId: sheet.employee_id,
      projectId: sheet.project_id,
      weekEnding: sheet.week_ending,
      actorName: company.name,
      foremanName: signer,
      note: cleaned,
      createdAt: flaggedAt,
    });
    recordAdminAudit(db, {
      actor: company.name,
      action: "mailbox.flag",
      targetType: "mailbox",
      targetId: mailboxId,
      before: null,
      after: { name: sheet.worker_name, note: cleaned, weekEnding: sheet.week_ending, status: "open" },
      now,
    });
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
