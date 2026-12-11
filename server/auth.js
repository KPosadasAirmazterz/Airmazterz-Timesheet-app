import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import { assertCredential, BCRYPT_COST, normalizeUsername } from "./accounts.js";
import { adminActor, recordAdminAudit } from "./audit.js";

export const SESSION_HOURS = 16;
export const LOCKOUT_MS = 15 * 60 * 1000;
export const MAX_FAILURES = 5;

const dummyHashReady = bcrypt.hash("not-a-real-pin", BCRYPT_COST);

export function hashToken(token) {
  return crypto.createHash("sha256").update(token).digest("hex");
}

export function clientKeyFromRequest(req) {
  const trustProxy = Boolean(req.app?.get("trust proxy"));
  if (trustProxy) {
    const forwarded = req.get("x-forwarded-for");
    if (forwarded) {
      const first = forwarded.split(",")[0].trim();
      if (first) return first.replace(/^::ffff:/, "");
    }
  }
  const raw = req.socket?.remoteAddress || req.ip || "unknown";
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

export function activeLockout(db, username, clientKey, now = new Date()) {
  const rows = [lockoutRow(db, "account", username), lockoutRow(db, "client", clientKey)].filter(Boolean);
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

function recordAttempt(db, { username, employeeId, clientKey, userAgent, success, now }) {
  const nowIso = now.toISOString();
  db.prepare(
    `INSERT INTO login_attempts (username, employee_id, client_key, success, user_agent, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(username, employeeId, clientKey, success ? 1 : 0, userAgent, nowIso);

  if (success) return null;

  const until = new Date(now.getTime() + LOCKOUT_MS).toISOString();
  let lockedUntil = null;

  const accountRow = lockoutRow(db, "account", username);
  const accountLocked = accountRow && new Date(accountRow.locked_until) > now;
  if (!accountLocked && failureCount(db, "username = ?", "account", username, nowIso) >= MAX_FAILURES) {
    setLock(db, "account", username, until);
    lockedUntil = until;
  }

  const clientRow = lockoutRow(db, "client", clientKey);
  const clientLocked = clientRow && new Date(clientRow.locked_until) > now;
  if (!clientLocked && failureCount(db, "client_key = ?", "client", clientKey, nowIso) >= MAX_FAILURES) {
    setLock(db, "client", clientKey, until);
    lockedUntil = until;
  }

  return lockedUntil || activeLockout(db, username, clientKey, now);
}

function userAgentOf(req) {
  const ua = req.get("user-agent");
  return ua ? ua.slice(0, 200) : null;
}

/**
 * Shared username and secret check. Crew login and the client portal both use it,
 * including the 5-failure / 15-minute account and address lockout.
 * findAccount(username) returns a row with id, active, and password_hash, or null.
 * On success, result.ok is true and result.account is that row.
 */
export async function checkLogin(db, req, {
  username,
  secret,
  findAccount,
  missingMessage,
  invalidMessage,
  recordAccountId = true,
  now = new Date(),
}) {
  const normalized = normalizeUsername(username);
  if (!normalized || typeof secret !== "string" || secret.length === 0) {
    return { ok: false, status: 400, body: { error: missingMessage } };
  }
  if (normalized.length > 40 || secret.length > 200) {
    return { ok: false, status: 401, body: { error: invalidMessage } };
  }

  const clientKey = clientKeyFromRequest(req);
  const already = activeLockout(db, normalized, clientKey, now);
  if (already) {
    recordAttempt(db, {
      username: normalized,
      employeeId: null,
      clientKey,
      userAgent: userAgentOf(req),
      success: false,
      now,
    });
    const until = activeLockout(db, normalized, clientKey, now) || already;
    return {
      ok: false,
      status: 429,
      retryAfter: Math.max(1, Math.ceil((new Date(until).getTime() - now.getTime()) / 1000)),
      body: { error: lockoutMessage(until, now) },
    };
  }

  const account = findAccount(normalized);
  const hash = account?.password_hash || (await dummyHashReady);
  let match = false;
  if (secret.length <= 72) {
    match = await bcrypt.compare(secret, hash);
  }
  const ok = Boolean(account && account.active === 1 && match);
  const attemptId = recordAccountId ? account?.id ?? null : null;

  if (!ok) {
    const lockedUntil = recordAttempt(db, {
      username: normalized,
      employeeId: attemptId,
      clientKey,
      userAgent: userAgentOf(req),
      success: false,
      now,
    });
    if (lockedUntil) {
      return {
        ok: false,
        status: 429,
        retryAfter: Math.max(1, Math.ceil((new Date(lockedUntil).getTime() - now.getTime()) / 1000)),
        body: { error: lockoutMessage(lockedUntil, now) },
      };
    }
    return { ok: false, status: 401, body: { error: invalidMessage } };
  }

  recordAttempt(db, {
    username: normalized,
    employeeId: attemptId,
    clientKey,
    userAgent: userAgentOf(req),
    success: true,
    now,
  });

  return { ok: true, status: 200, account };
}

export async function login(db, req, body, now = new Date()) {
  const result = await checkLogin(db, req, {
    username: body?.username,
    secret: body?.pin,
    findAccount: (username) => db.prepare("SELECT * FROM employees WHERE username = ?").get(username),
    missingMessage: "Enter a username and PIN.",
    invalidMessage: "Invalid username or PIN.",
    now,
  });
  if (!result.ok) {
    return { status: result.status, retryAfter: result.retryAfter, body: result.body };
  }

  const employee = result.account;
  const token = crypto.randomBytes(32).toString("base64url");
  const createdAt = now.toISOString();
  const expiresAt = new Date(now.getTime() + SESSION_HOURS * 60 * 60 * 1000).toISOString();
  db.prepare(
    `INSERT INTO sessions (id, token_hash, employee_id, created_at, expires_at, revoked_at)
     VALUES (?, ?, ?, ?, ?, NULL)`,
  ).run(crypto.randomUUID(), hashToken(token), employee.id, createdAt, expiresAt);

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

function lockoutResult(untilIso, now) {
  return {
    status: 429,
    retryAfter: Math.max(1, Math.ceil((new Date(untilIso).getTime() - now.getTime()) / 1000)),
    body: { error: lockoutMessage(untilIso, now) },
  };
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
  if (!row || row.role !== "admin" || row.active !== 1) {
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
  let match = false;
  if (current.length > 0 && current.length <= 72) {
    match = await bcrypt.compare(current, row.password_hash);
  }
  if (!match) {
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
      .prepare("UPDATE employees SET password_hash = ? WHERE id = ? AND role = 'admin' AND active = 1")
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
