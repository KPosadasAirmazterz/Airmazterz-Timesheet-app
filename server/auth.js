import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import { assertCredential, BCRYPT_COST, normalizeUsername } from "./accounts.js";
import { adminActor, recordAdminAudit } from "./audit.js";
import { isOfficeAdmin } from "./roles.js";

export const SESSION_HOURS = 16;
export const LOCKOUT_MS = 15 * 60 * 1000;
export const MAX_FAILURES = 5;

const dummyHashReady = bcrypt.hash("not-a-real-pin", BCRYPT_COST);
const BCRYPT_RE = /^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/;

export function dummyPasswordHash() {
  return dummyHashReady;
}

export function hashToken(token) {
  return crypto.createHash("sha256").update(token).digest("hex");
}

export function isBcryptHash(stored) {
  return typeof stored === "string" && BCRYPT_RE.test(stored);
}

function secretsEqual(left, right) {
  const a = crypto.createHash("sha256").update(String(left), "utf8").digest();
  const b = crypto.createHash("sha256").update(String(right), "utf8").digest();
  return crypto.timingSafeEqual(a, b);
}

/**
 * Check a PIN or password. Bcrypt hashes stay as they are.
 * A legacy plaintext value is compared in constant time and, on a match of
 * 72 bytes or fewer, replaced by the caller with a bcrypt hash. Longer
 * legacy values still match and are left unchanged, because bcrypt would
 * truncate them and the next login would fail.
 */
export async function verifyStoredSecret(plain, stored) {
  if (typeof plain !== "string" || plain.length === 0 || plain.length > 200 || typeof stored !== "string") {
    return { ok: false, upgradeHash: null };
  }
  if (isBcryptHash(stored)) {
    if (plain.length > 72) return { ok: false, upgradeHash: null };
    try {
      return { ok: await bcrypt.compare(plain, stored), upgradeHash: null };
    } catch {
      return { ok: false, upgradeHash: null };
    }
  }
  const ok = secretsEqual(plain, stored);
  if (!ok || plain.length > 72) return { ok, upgradeHash: null };
  return { ok: true, upgradeHash: await bcrypt.hash(plain, BCRYPT_COST) };
}

export function clientKeyFromRequest(req) {
  // req.ip follows the app's trust-proxy hop count. The left-most
  // X-Forwarded-For value is client-supplied and must not decide a lockout.
  const raw = req.ip || req.socket?.remoteAddress || "unknown";
  return String(raw).replace(/^::ffff:/, "");
}

export function bearerToken(req) {
  const header = req.get("authorization") || "";
  const match = /^Bearer\s+(\S+)\s*$/i.exec(header);
  return match ? match[1] : null;
}

function lockoutRow(db, type, key) {
  return db
    .prepare("SELECT locked_until FROM lockouts WHERE subject_type = ? AND subject_key = ?")
    .get(type, key);
}

function scopeKey(value, scope) {
  return scope ? `${scope}:${value}` : value;
}

export function activeLockout(db, username, clientKey, now = new Date(), scope = null) {
  const rows = [
    lockoutRow(db, "account", scopeKey(username, scope)),
    lockoutRow(db, "client", scopeKey(clientKey, scope)),
  ].filter(Boolean);
  let until = null;
  for (const row of rows) {
    const time = new Date(row.locked_until).getTime();
    if (time > now.getTime() && (until == null || time > until)) until = time;
  }
  return until == null ? null : new Date(until).toISOString();
}

export function lockoutMessage(untilIso, now = new Date()) {
  const minutes = Math.max(1, Math.ceil((new Date(untilIso).getTime() - now.getTime()) / 60_000));
  return `Too many attempts. Try again in ${minutes} minute${minutes === 1 ? "" : "s"}.`;
}

function failureCount(db, columnSql, lockType, value, nowIso) {
  const windowStart = new Date(Date.parse(nowIso) - LOCKOUT_MS).toISOString();
  const lock = lockoutRow(db, lockType, value);
  const lastSuccess = db
    .prepare(`SELECT MAX(created_at) AS t FROM login_attempts WHERE ${columnSql} AND success = 1`)
    .get(value)?.t;
  const cutoff = [windowStart, lock?.locked_until, lastSuccess].filter(Boolean).sort().at(-1);
  return db
    .prepare(
      `SELECT COUNT(*) AS n FROM login_attempts
       WHERE ${columnSql} AND success = 0 AND created_at > ?`,
    )
    .get(value, cutoff).n;
}

function setLock(db, type, key, untilIso) {
  db.prepare(
    `INSERT INTO lockouts (subject_type, subject_key, locked_until)
     VALUES (?, ?, ?)
     ON CONFLICT (subject_type, subject_key) DO UPDATE SET locked_until = excluded.locked_until`,
  ).run(type, key, untilIso);
}

export function recordAttempt(db, { username, employeeId, clientKey, userAgent, success, now, scope = null }) {
  const accountKey = scopeKey(username, scope);
  const clientLockKey = scopeKey(clientKey, scope);
  const nowIso = now.toISOString();
  db.prepare(
    `INSERT INTO login_attempts (username, employee_id, client_key, success, user_agent, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(accountKey, employeeId, clientLockKey, success ? 1 : 0, userAgent, nowIso);

  if (success) return null;

  const until = new Date(now.getTime() + LOCKOUT_MS).toISOString();
  let lockedUntil = null;

  const accountRow = lockoutRow(db, "account", accountKey);
  const accountLocked = accountRow && new Date(accountRow.locked_until) > now;
  if (!accountLocked && failureCount(db, "username = ?", "account", accountKey, nowIso) >= MAX_FAILURES) {
    setLock(db, "account", accountKey, until);
    lockedUntil = until;
  }

  const clientRow = lockoutRow(db, "client", clientLockKey);
  const clientLocked = clientRow && new Date(clientRow.locked_until) > now;
  if (!clientLocked && failureCount(db, "client_key = ?", "client", clientLockKey, nowIso) >= MAX_FAILURES) {
    setLock(db, "client", clientLockKey, until);
    lockedUntil = until;
  }

  return lockedUntil || activeLockout(db, username, clientKey, now, scope);
}

export function noteCredentialAttempt(db, req, { username, employeeId = null, success, now, scope = null }) {
  return recordAttempt(db, {
    username,
    employeeId,
    clientKey: clientKeyFromRequest(req),
    userAgent: userAgentOf(req),
    success,
    now,
    scope,
  });
}

function userAgentOf(req) {
  const ua = req.get("user-agent");
  return ua ? ua.slice(0, 200) : null;
}

export async function login(db, req, body, now = new Date()) {
  const username = normalizeUsername(body?.username);
  const pin = body?.pin;
  if (!username || typeof pin !== "string" || pin.length === 0) {
    return { status: 400, body: { error: "Enter a username and PIN." } };
  }
  if (username.length > 40 || pin.length > 200) {
    return { status: 401, body: { error: "Invalid username or PIN." } };
  }

  const locked = rejectIfLocked(db, req, username, now);
  if (locked) return locked;

  const clientKey = clientKeyFromRequest(req);
  const employee = db.prepare("SELECT * FROM employees WHERE username = ?").get(username);
  const stored = employee?.password_hash || (await dummyHashReady);
  const verdict = await verifyStoredSecret(pin, stored);
  if (employee && employee.pending_approval === 1 && verdict.ok) {
    recordAttempt(db, {
      username,
      employeeId: employee.id,
      clientKey,
      userAgent: userAgentOf(req),
      success: true,
      now,
    });
    return {
      status: 403,
      body: { error: "Your account is waiting for office approval.", pending: true },
    };
  }
  const ok = Boolean(employee && employee.active === 1 && verdict.ok);

  if (!ok) {
    const lockedUntil = recordAttempt(db, {
      username,
      employeeId: employee?.id ?? null,
      clientKey,
      userAgent: userAgentOf(req),
      success: false,
      now,
    });
    if (lockedUntil) return lockoutResult(lockedUntil, now);
    return { status: 401, body: { error: "Invalid username or PIN." } };
  }

  const token = crypto.randomBytes(32).toString("base64url");
  const createdAt = now.toISOString();
  const expiresAt = new Date(now.getTime() + SESSION_HOURS * 60 * 60 * 1000).toISOString();
  db.transaction(() => {
    recordAttempt(db, {
      username,
      employeeId: employee.id,
      clientKey,
      userAgent: userAgentOf(req),
      success: true,
      now,
    });
    if (verdict.upgradeHash) {
      db.prepare("UPDATE employees SET password_hash = ? WHERE id = ? AND password_hash = ?").run(
        verdict.upgradeHash,
        employee.id,
        employee.password_hash,
      );
    }
    db.prepare("UPDATE sessions SET revoked_at = ? WHERE employee_id = ? AND revoked_at IS NULL").run(
      createdAt,
      employee.id,
    );
    db.prepare(
      `INSERT INTO sessions (id, token_hash, employee_id, created_at, expires_at, revoked_at)
       VALUES (?, ?, ?, ?, ?, NULL)`,
    ).run(crypto.randomUUID(), hashToken(token), employee.id, createdAt, expiresAt);
  })();

  return {
    status: 200,
    body: {
      token,
      expiresAt,
      employee: {
        id: employee.id,
        username: employee.username,
        name: employee.display_name,
        role: employee.role,
      },
    },
  };
}

export function readSession(db, token, now = new Date()) {
  if (typeof token !== "string" || token.length < 20 || token.length > 200) {
    return { error: "Login required." };
  }
  const row = db
    .prepare(
      `SELECT s.id, s.expires_at, s.revoked_at,
              e.id AS employee_id, e.username, e.display_name, e.role, e.active
       FROM sessions s
       JOIN employees e ON e.id = s.employee_id
       WHERE s.token_hash = ?`,
    )
    .get(hashToken(token));
  if (!row || row.revoked_at || row.active !== 1) return { error: "Login required." };
  if (new Date(row.expires_at).getTime() <= now.getTime()) {
    return { error: "Session expired. Log in again." };
  }
  return {
    sessionId: row.id,
    employee: {
      id: row.employee_id,
      username: row.username,
      name: row.display_name,
      role: row.role,
    },
  };
}

export function revokeSession(db, sessionId, now = new Date()) {
  db.prepare("UPDATE sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL").run(
    now.toISOString(),
    sessionId,
  );
}

export function lockoutResult(untilIso, now) {
  return {
    status: 429,
    retryAfter: Math.max(1, Math.ceil((new Date(untilIso).getTime() - now.getTime()) / 1000)),
    body: { error: lockoutMessage(untilIso, now) },
  };
}

export function rejectIfLocked(db, req, username, now = new Date(), scope = null) {
  const clientKey = clientKeyFromRequest(req);
  const until = activeLockout(db, username, clientKey, now, scope);
  if (!until) return null;
  recordAttempt(db, {
    username,
    employeeId: null,
    clientKey,
    userAgent: userAgentOf(req),
    success: false,
    now,
    scope,
  });
  const fresh = activeLockout(db, username, clientKey, now, scope) || until;
  return lockoutResult(fresh, now);
}

/**
 * Change the signed-in admin's password.
 * A wrong current password is a failed login attempt and can lock the account.
 * The current session stays valid. Every other session for this admin is revoked.
 * The audit row records who changed it and never stores the password.
 */
export async function changeAdminPassword(db, req, body, now = new Date()) {
  const sessionEmployee = req.employee;
  const row = db
    .prepare("SELECT id, username, display_name, password_hash, role, active FROM employees WHERE id = ?")
    .get(sessionEmployee?.id);
  if (!row || !isOfficeAdmin(row.role) || row.active !== 1) {
    return { status: 403, body: { error: "Administrator login required." } };
  }

  const clientKey = clientKeyFromRequest(req);
  const username = row.username;
  const already = activeLockout(db, username, clientKey, now);
  if (already) {
    recordAttempt(db, {
      username,
      employeeId: row.id,
      clientKey,
      userAgent: userAgentOf(req),
      success: false,
      now,
    });
    return lockoutResult(activeLockout(db, username, clientKey, now) || already, now);
  }

  const current = typeof body?.currentPassword === "string" ? body.currentPassword : "";
  const verdict = await verifyStoredSecret(current, row.password_hash);
  if (!verdict.ok) {
    const lockedUntil = recordAttempt(db, {
      username,
      employeeId: row.id,
      clientKey,
      userAgent: userAgentOf(req),
      success: false,
      now,
    });
    if (lockedUntil) return lockoutResult(lockedUntil, now);
    return { status: 400, body: { error: "Current password is wrong." } };
  }

  const newPassword = body?.newPassword;
  const confirmPassword = body?.confirmPassword;
  if (typeof newPassword !== "string" || typeof confirmPassword !== "string" || newPassword !== confirmPassword) {
    return { status: 400, body: { error: "New password and confirmation do not match." } };
  }
  try {
    assertCredential("admin", newPassword);
  } catch (error) {
    return { status: 400, body: { error: error.message } };
  }
  if (newPassword === current) {
    return { status: 400, body: { error: "Choose a new password that is different from the current one." } };
  }

  const passwordHash = await bcrypt.hash(newPassword, BCRYPT_COST);
  db.transaction(() => {
    const changed = db
      .prepare("UPDATE employees SET password_hash = ? WHERE id = ? AND role IN ('admin', 'superadmin') AND active = 1")
      .run(passwordHash, row.id);
    if (changed.changes !== 1) throw new Error("Could not change the password.");
    db.prepare(
      "UPDATE sessions SET revoked_at = ? WHERE employee_id = ? AND id != ? AND revoked_at IS NULL",
    ).run(now.toISOString(), row.id, req.sessionId);
    recordAdminAudit(db, {
      actor: adminActor({ name: row.display_name, username: row.username }),
      action: "admin.password",
      targetType: "employee",
      targetId: row.id,
      before: { username: row.username, name: row.display_name },
      after: { username: row.username, name: row.display_name },
      now,
    });
    recordAttempt(db, {
      username,
      employeeId: row.id,
      clientKey,
      userAgent: userAgentOf(req),
      success: true,
      now,
    });
  })();

  return {
    status: 200,
    body: {
      ok: true,
      message: "Password changed. This browser stays signed in. Other sessions were signed out.",
    },
  };
}
