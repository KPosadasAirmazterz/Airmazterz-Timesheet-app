import crypto from "node:crypto";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import { COSEALG, decodeClientDataJSON } from "@simplewebauthn/server/helpers";
import { adminActor, recordAdminAudit } from "./audit.js";
import {
  SESSION_HOURS,
  clientKeyFromRequest,
  hashToken,
  lockoutResult,
  noteCredentialAttempt,
  recordAttempt,
  rejectIfLocked,
} from "./auth.js";

const CHALLENGE_MS = 5 * 60 * 1000;
const MAX_ACTIVE_PASSKEYS = 10;
const FAIL = "Fingerprint or face login failed. Use your name and PIN or password.";
const ENROLL_FAIL = "Could not turn on fingerprint or face login.";
const SITE_FAIL = "Fingerprint login is not available on this site.";
const TRANSPORTS = new Set(["internal", "hybrid", "usb", "nfc", "ble"]);

export function deviceLabelFromAgent(userAgent, now = new Date()) {
  const ua = String(userAgent || "");
  let kind = "This phone";
  if (/iPhone/i.test(ua)) kind = "iPhone";
  else if (/iPad/i.test(ua)) kind = "iPad";
  else if (/Android/i.test(ua)) kind = "Android phone";
  else if (/Macintosh|Mac OS X/i.test(ua)) kind = "Mac";
  else if (/Windows/i.test(ua)) kind = "Windows PC";
  else if (/Linux/i.test(ua) && !/Android/i.test(ua)) kind = "Computer";
  const date = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Chicago",
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(now);
  return `${kind} · ${date}`;
}

function splitList(value) {
  if (Array.isArray(value)) return value.map((item) => String(item).trim()).filter(Boolean);
  if (typeof value !== "string") return [];
  return value.split(",").map((item) => item.trim()).filter(Boolean);
}

function isOrigin(value) {
  try {
    const url = new URL(value);
    return (url.protocol === "https:" || url.protocol === "http:") && url.origin === value;
  } catch {
    return false;
  }
}

function isRpId(value) {
  if (!value || value.length > 253 || value.includes("..")) return false;
  if (value === "localhost") return true;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(value)) return true;
  return /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/.test(value);
}

/**
 * RP ID comes from WEBAUTHN_RP_ID when set, otherwise the request host.
 * localhost and a configured Railway hostname both work. Origins come from
 * WEBAUTHN_ORIGINS, then APP_ORIGIN, then the request's own origin.
 */
export function resolveWebAuthn(req, options = {}) {
  const configuredRp = String(options.rpID ?? process.env.WEBAUTHN_RP_ID ?? "").trim().toLowerCase();
  const rpID = configuredRp || String(req.hostname || "").trim().toLowerCase();
  if (!isRpId(rpID)) return null;
  const configured = splitList(options.origins ?? process.env.WEBAUTHN_ORIGINS ?? process.env.APP_ORIGIN ?? "");
  const requestOrigin = `${req.protocol}://${req.get("host")}`;
  const expectedOrigins = (configured.length ? configured : [requestOrigin]).filter(isOrigin);
  if (!expectedOrigins.length) return null;
  const rpName = String(options.rpName || process.env.WEBAUTHN_RP_NAME || "Airmazterz").trim() || "Airmazterz";
  return { rpID, rpName: rpName.slice(0, 64), expectedOrigins };
}

function userAgentOf(req) {
  const ua = req.get("user-agent");
  return ua ? ua.slice(0, 200) : null;
}

function result(status, body) {
  return { status, body };
}

function unavailable() {
  return result(400, { error: SITE_FAIL });
}

function sweepChallenges(db, now) {
  db.prepare("DELETE FROM webauthn_challenges WHERE expires_at <= ? OR consumed_at IS NOT NULL").run(now.toISOString());
}

function claimChallenge(db, challenge, kind, now) {
  const nowIso = now.toISOString();
  const row = db
    .prepare(
      `SELECT id, employee_id, challenge, expires_at, consumed_at
       FROM webauthn_challenges
       WHERE challenge = ? AND kind = ?`,
    )
    .get(challenge, kind);
  if (!row || row.consumed_at || new Date(row.expires_at).getTime() <= now.getTime()) return null;
  const claimed = db
    .prepare("UPDATE webauthn_challenges SET consumed_at = ? WHERE id = ? AND consumed_at IS NULL")
    .run(nowIso, row.id);
  if (claimed.changes !== 1) return null;
  return row;
}

function cleanTransports(list) {
  if (!Array.isArray(list)) return [];
  return list.filter((item) => TRANSPORTS.has(item)).slice(0, 5);
}

function uniqueLabel(db, employeeId, base) {
  const taken = new Set(
    db.prepare("SELECT device_label FROM passkeys WHERE employee_id = ?").all(employeeId).map((row) => row.device_label),
  );
  if (!taken.has(base)) return base;
  for (let n = 2; n < 50; n += 1) {
    const next = `${base} (${n})`.slice(0, 80);
    if (!taken.has(next)) return next;
  }
  return `${base} ${crypto.randomBytes(2).toString("hex")}`.slice(0, 80);
}

function activeCredentials(db, employeeId) {
  return db
    .prepare(
      `SELECT credential_id, transports
       FROM passkeys
       WHERE employee_id = ? AND revoked_at IS NULL
       ORDER BY created_at`,
    )
    .all(employeeId);
}

function publicDevice(row) {
  return {
    id: row.id,
    label: row.device_label,
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at,
  };
}

export async function registrationOptions(db, req, webauthn, now = new Date()) {
  const settings = resolveWebAuthn(req, webauthn);
  if (!settings) return unavailable();
  const employee = req.employee;
  const existing = activeCredentials(db, employee.id);
  if (existing.length >= MAX_ACTIVE_PASSKEYS) {
    return result(400, { error: "Too many phones are set up. Ask the office to revoke one." });
  }
  const options = await generateRegistrationOptions({
    rpName: settings.rpName,
    rpID: settings.rpID,
    userName: employee.username,
    userID: new TextEncoder().encode(employee.id),
    userDisplayName: employee.name,
    timeout: 60_000,
    attestationType: "none",
    authenticatorSelection: {
      authenticatorAttachment: "platform",
      residentKey: "required",
      userVerification: "required",
    },
    preferredAuthenticatorType: "localDevice",
    supportedAlgorithmIDs: [COSEALG.ES256, COSEALG.RS256],
    excludeCredentials: existing.map((row) => ({
      id: row.credential_id,
      transports: cleanTransports(JSON.parse(row.transports || "[]")),
    })),
  });
  const nowIso = now.toISOString();
  const expiresAt = new Date(now.getTime() + CHALLENGE_MS).toISOString();
  db.transaction(() => {
    sweepChallenges(db, now);
    db.prepare("DELETE FROM webauthn_challenges WHERE employee_id = ? AND kind = 'registration'").run(employee.id);
    db.prepare(
      `INSERT INTO webauthn_challenges (id, employee_id, challenge, kind, created_at, expires_at, consumed_at)
       VALUES (?, ?, ?, 'registration', ?, ?, NULL)`,
    ).run(crypto.randomUUID(), employee.id, options.challenge, nowIso, expiresAt);
  })();
  return result(200, options);
}

function registrationBody(body) {
  const response = body?.response;
  if (!response || typeof response !== "object") return null;
  if (typeof body.id !== "string" || body.id.length < 8 || body.id.length > 512) return null;
  if (typeof response.clientDataJSON !== "string" || response.clientDataJSON.length > 8192) return null;
  if (typeof response.attestationObject !== "string" || response.attestationObject.length > 20000) return null;
  return body;
}

export async function registrationVerify(db, req, webauthn, body, now = new Date()) {
  const settings = resolveWebAuthn(req, webauthn);
  if (!settings) return unavailable();
  const parsed = registrationBody(body);
  if (!parsed) return result(400, { error: ENROLL_FAIL });
  let clientData;
  try {
    clientData = decodeClientDataJSON(parsed.response.clientDataJSON);
  } catch {
    return result(400, { error: ENROLL_FAIL });
  }
  const challenge = claimChallenge(db, clientData.challenge, "registration", now);
  if (!challenge || challenge.employee_id !== req.employee.id) return result(400, { error: ENROLL_FAIL });

  let verification;
  try {
    verification = await verifyRegistrationResponse({
      response: parsed,
      expectedChallenge: challenge.challenge,
      expectedOrigin: settings.expectedOrigins,
      expectedRPID: settings.rpID,
      requireUserVerification: true,
      supportedAlgorithmIDs: [COSEALG.ES256, COSEALG.RS256],
    });
  } catch {
    return result(400, { error: ENROLL_FAIL });
  }
  if (!verification.verified || !verification.registrationInfo) return result(400, { error: ENROLL_FAIL });

  const credential = verification.registrationInfo.credential;
  const active = db
    .prepare("SELECT COUNT(*) AS n FROM passkeys WHERE employee_id = ? AND revoked_at IS NULL")
    .get(req.employee.id).n;
  if (active >= MAX_ACTIVE_PASSKEYS) {
    return result(400, { error: "Too many phones are set up. Ask the office to revoke one." });
  }
  const nowIso = now.toISOString();
  const id = crypto.randomUUID();
  const label = uniqueLabel(db, req.employee.id, deviceLabelFromAgent(userAgentOf(req), now));
  try {
    db.prepare(
      `INSERT INTO passkeys (
         id, employee_id, credential_id, public_key, sign_count, device_label, transports, created_at, last_used_at, revoked_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL)`,
    ).run(
      id,
      req.employee.id,
      credential.id,
      Buffer.from(credential.publicKey),
      credential.counter || 0,
      label,
      JSON.stringify(cleanTransports(credential.transports)),
      nowIso,
    );
  } catch (error) {
    if (String(error?.message || error).includes("UNIQUE")) {
      return result(400, { error: "This phone is already set up for fingerprint or face login." });
    }
    throw error;
  }
  return result(200, { ok: true, device: { id, label, createdAt: nowIso, lastUsedAt: null } });
}

export function listOwnPasskeys(db, employeeId) {
  const devices = db
    .prepare(
      `SELECT id, device_label, created_at, last_used_at
       FROM passkeys
       WHERE employee_id = ? AND revoked_at IS NULL
       ORDER BY created_at DESC`,
    )
    .all(employeeId)
    .map(publicDevice);
  return { devices };
}

export async function authenticationOptions(db, req, webauthn, now = new Date()) {
  const locked = rejectIfLocked(db, req, "", now);
  if (locked) return locked;
  const settings = resolveWebAuthn(req, webauthn);
  if (!settings) return unavailable();
  const options = await generateAuthenticationOptions({
    rpID: settings.rpID,
    timeout: 60_000,
    userVerification: "required",
  });
  const nowIso = now.toISOString();
  const expiresAt = new Date(now.getTime() + CHALLENGE_MS).toISOString();
  db.transaction(() => {
    sweepChallenges(db, now);
    db.prepare(
      `INSERT INTO webauthn_challenges (id, employee_id, challenge, kind, created_at, expires_at, consumed_at)
       VALUES (?, NULL, ?, 'authentication', ?, ?, NULL)`,
    ).run(crypto.randomUUID(), options.challenge, nowIso, expiresAt);
  })();
  return result(200, options);
}

function assertionBody(body) {
  const response = body?.response;
  if (!response || typeof response !== "object") return null;
  if (typeof body.id !== "string" || body.id.length < 8 || body.id.length > 512) return null;
  if (typeof response.clientDataJSON !== "string" || response.clientDataJSON.length > 8192) return null;
  if (typeof response.authenticatorData !== "string" || response.authenticatorData.length > 8192) return null;
  if (typeof response.signature !== "string" || response.signature.length > 4096) return null;
  return body;
}

function failLogin(db, req, { username, employeeId = null, now }) {
  const lockedUntil = noteCredentialAttempt(db, req, { username, employeeId, success: false, now });
  if (lockedUntil) return lockoutResult(lockedUntil, now);
  return result(401, { error: FAIL });
}

function writeSession(db, req, employee, now) {
  const token = crypto.randomBytes(32).toString("base64url");
  const createdAt = now.toISOString();
  const expiresAt = new Date(now.getTime() + SESSION_HOURS * 60 * 60 * 1000).toISOString();
  recordAttempt(db, {
    username: employee.username,
    employeeId: employee.id,
    clientKey: clientKeyFromRequest(req),
    userAgent: userAgentOf(req),
    success: true,
    now,
  });
  db.prepare("UPDATE sessions SET revoked_at = ? WHERE employee_id = ? AND revoked_at IS NULL").run(
    createdAt,
    employee.id,
  );
  db.prepare(
    `INSERT INTO sessions (id, token_hash, employee_id, created_at, expires_at, revoked_at)
     VALUES (?, ?, ?, ?, ?, NULL)`,
  ).run(crypto.randomUUID(), hashToken(token), employee.id, createdAt, expiresAt);
  return {
    token,
    expiresAt,
    employee: {
      id: employee.id,
      username: employee.username,
      name: employee.display_name,
      role: employee.role,
    },
  };
}

export async function authenticationVerify(db, req, webauthn, body, now = new Date()) {
  const locked = rejectIfLocked(db, req, "", now);
  if (locked) return locked;
  const settings = resolveWebAuthn(req, webauthn);
  if (!settings) return unavailable();
  const parsed = assertionBody(body);
  if (!parsed) return failLogin(db, req, { username: "passkey:unknown", now });

  let clientData;
  try {
    clientData = decodeClientDataJSON(parsed.response.clientDataJSON);
  } catch {
    return failLogin(db, req, { username: "passkey:unknown", now });
  }
  const challenge = claimChallenge(db, clientData.challenge, "authentication", now);
  if (!challenge) return failLogin(db, req, { username: "passkey:unknown", now });

  const stored = db
    .prepare(
      `SELECT p.id, p.employee_id, p.credential_id, p.public_key, p.sign_count, p.transports, p.revoked_at,
              e.username, e.display_name, e.role, e.active
       FROM passkeys p
       JOIN employees e ON e.id = p.employee_id
       WHERE p.credential_id = ?`,
    )
    .get(parsed.id);
  if (!stored) {
    return failLogin(db, req, { username: `passkey:${parsed.id.slice(0, 80)}`, now });
  }

  const accountLocked = rejectIfLocked(db, req, stored.username, now);
  if (accountLocked) return accountLocked;

  let verification;
  try {
    verification = await verifyAuthenticationResponse({
      response: parsed,
      expectedChallenge: challenge.challenge,
      expectedOrigin: settings.expectedOrigins,
      expectedRPID: settings.rpID,
      requireUserVerification: true,
      credential: {
        id: stored.credential_id,
        publicKey: new Uint8Array(stored.public_key),
        counter: stored.sign_count,
        transports: cleanTransports(JSON.parse(stored.transports || "[]")),
      },
    });
  } catch {
    return failLogin(db, req, { username: stored.username, employeeId: stored.employee_id, now });
  }
  if (!verification.verified) {
    return failLogin(db, req, { username: stored.username, employeeId: stored.employee_id, now });
  }
  if (stored.revoked_at || stored.active !== 1) {
    return failLogin(db, req, { username: stored.username, employeeId: stored.employee_id, now });
  }

  const nowIso = now.toISOString();
  const nextCount = verification.authenticationInfo.newCounter;
  let session;
  try {
    db.transaction(() => {
      const fresh = db
        .prepare("SELECT id, username, display_name, role, active FROM employees WHERE id = ?")
        .get(stored.employee_id);
      const key = db.prepare("SELECT revoked_at FROM passkeys WHERE id = ?").get(stored.id);
      if (!fresh || fresh.active !== 1 || !key || key.revoked_at) {
        throw Object.assign(new Error("inactive"), { code: "INACTIVE" });
      }
      db.prepare("UPDATE passkeys SET sign_count = ?, last_used_at = ? WHERE id = ? AND revoked_at IS NULL").run(
        nextCount,
        nowIso,
        stored.id,
      );
      session = writeSession(db, req, fresh, now);
    })();
  } catch (error) {
    if (error?.code === "INACTIVE") {
      return failLogin(db, req, { username: stored.username, employeeId: stored.employee_id, now });
    }
    throw error;
  }
  return result(200, session);
}

export function listPasskeysForAdmin(db) {
  const devices = db
    .prepare(
      `SELECT p.id, p.device_label, p.created_at, p.last_used_at, p.revoked_at,
              e.id AS employee_id, e.username, e.display_name, e.role, e.active
       FROM passkeys p
       JOIN employees e ON e.id = p.employee_id
       ORDER BY e.display_name COLLATE NOCASE, e.username, p.created_at DESC`,
    )
    .all()
    .map((row) => ({
      id: row.id,
      label: row.device_label,
      createdAt: row.created_at,
      lastUsedAt: row.last_used_at,
      revokedAt: row.revoked_at,
      employeeId: row.employee_id,
      name: row.display_name,
      username: row.username,
      role: row.role,
      active: row.active === 1,
    }));
  return { devices };
}

export function revokePasskey(db, passkeyId, admin, now = new Date()) {
  const row = db
    .prepare(
      `SELECT p.id, p.device_label, p.revoked_at, e.id AS employee_id, e.username, e.display_name, e.role
       FROM passkeys p
       JOIN employees e ON e.id = p.employee_id
       WHERE p.id = ?`,
    )
    .get(passkeyId);
  if (!row) return result(404, { error: "No phone with that id." });
  if (row.revoked_at) return result(400, { error: "That phone is already revoked." });
  const nowIso = now.toISOString();
  const before = {
    name: row.display_name,
    username: row.username,
    role: row.role,
    label: row.device_label,
    status: "active",
  };
  const after = { ...before, status: "revoked" };
  db.transaction(() => {
    const changed = db
      .prepare("UPDATE passkeys SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL")
      .run(nowIso, row.id);
    if (changed.changes !== 1) throw new Error("That phone is already revoked.");
    recordAdminAudit(db, {
      actor: adminActor(admin),
      action: "passkey.revoke",
      targetType: "passkey",
      targetId: row.id,
      before,
      after,
      now,
    });
  })();
  return result(200, { ok: true, id: row.id, label: row.device_label, revokedAt: nowIso });
}
