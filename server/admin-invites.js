import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import {
  assertCredential,
  assertUsername,
  BCRYPT_COST,
  cleanName,
  normalizeUsername,
} from "./accounts.js";
import { adminActor, centralStamp, recordAdminAudit } from "./audit.js";
import { hashToken } from "./auth.js";
import { isOfficeAdmin, SUPER_ADMIN_USERNAME } from "./roles.js";

export const ADMIN_INVITE_MS = 72 * 60 * 60 * 1000;

function fail(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function tokenShapeOk(token) {
  return typeof token === "string" && /^[A-Za-z0-9_-]{43,128}$/.test(token);
}

function originOk(origin) {
  return typeof origin === "string" && /^https?:\/\/[^/]+$/.test(origin);
}

function publicAdmin(row) {
  return {
    id: row.id,
    name: row.display_name,
    username: row.username,
    active: row.active === 1,
  };
}

function loadActiveAdmin(db, employeeId) {
  if (typeof employeeId !== "string" || !employeeId) return null;
  const row = db
    .prepare("SELECT id, username, display_name, role, active FROM employees WHERE id = ?")
    .get(employeeId);
  if (!row || !isOfficeAdmin(row.role) || row.active !== 1) return null;
  return row;
}

function findInvite(db, token, now) {
  if (!tokenShapeOk(token)) throw fail(404, "This link is not valid.");
  const invite = db.prepare("SELECT * FROM admin_invites WHERE token_hash = ?").get(hashToken(token));
  if (!invite || invite.superseded_at) throw fail(404, "This link is not valid.");
  if (invite.used_at) throw fail(410, "This link was already used.");
  if (invite.expires_at <= now.toISOString()) throw fail(410, "This link has expired.");
  const admin = loadActiveAdmin(db, invite.employee_id);
  if (!admin) throw fail(404, "This link is not valid.");
  return { invite, admin };
}

export function listActiveAdmins(db) {
  return db
    .prepare(
      `SELECT id, username, display_name, active
       FROM employees
       WHERE role IN ('admin', 'superadmin') AND active = 1
       ORDER BY display_name COLLATE NOCASE, username`,
    )
    .all()
    .map(publicAdmin);
}

function issueInvite(db, admin, actor, origin, now) {
  if (!originOk(origin)) throw fail(400, "The office cannot build that link.");
  const token = crypto.randomBytes(32).toString("base64url");
  const expiresAt = new Date(now.getTime() + ADMIN_INVITE_MS).toISOString();
  const createdAt = now.toISOString();
  db.prepare(
    `UPDATE admin_invites
     SET superseded_at = ?
     WHERE employee_id = ? AND used_at IS NULL AND superseded_at IS NULL`,
  ).run(createdAt, admin.id);
  db.prepare(
    `INSERT INTO admin_invites (
       id, employee_id, token_hash, created_at, expires_at, used_at, superseded_at, created_by
     ) VALUES (?, ?, ?, ?, ?, NULL, NULL, ?)`,
  ).run(crypto.randomUUID(), admin.id, hashToken(token), createdAt, expiresAt, String(actor).slice(0, 200));
  recordAdminAudit(db, {
    actor,
    action: "admin.invite",
    targetType: "employee",
    targetId: admin.id,
    after: { name: admin.display_name, username: admin.username, expires: centralStamp(new Date(expiresAt)) },
    now,
  });
  return {
    url: `${origin}/admin/setup/${token}`,
    expiresAt,
    expiresCentral: centralStamp(new Date(expiresAt)),
    admin: publicAdmin(admin),
  };
}

export function createAdminInvite(db, employeeId, viewer, origin, now = new Date()) {
  const admin = loadActiveAdmin(db, employeeId);
  if (!admin) throw fail(404, "Admin not found.");
  const actor = typeof viewer === "string" ? viewer : adminActor(viewer);
  return db.transaction(() => issueInvite(db, admin, actor, origin, now))();
}

export function createAdminInviteByUsername(db, username, origin, now = new Date()) {
  const normalized = normalizeUsername(username);
  const row = db
    .prepare("SELECT id, role, active FROM employees WHERE username = ?")
    .get(normalized);
  if (!row || !isOfficeAdmin(row.role)) throw new Error(`No admin with username ${normalized}.`);
  if (row.active !== 1) throw new Error(`Admin ${normalized} is inactive.`);
  return createAdminInvite(db, row.id, "cli", origin, now);
}

export async function createAdminWithInvite(db, body, viewer, origin, now = new Date()) {
  let username;
  let displayName;
  try {
    username = normalizeUsername(body?.username);
    assertUsername(username);
    displayName = cleanName(body?.name, "Name");
  } catch (error) {
    throw fail(400, error.message);
  }
  const existing = db.prepare("SELECT id FROM employees WHERE username = ?").get(username);
  if (existing) throw fail(400, `Username ${username} already exists.`);
  if (!originOk(origin)) throw fail(400, "The office cannot build that link.");

  const passwordHash = await bcrypt.hash(crypto.randomBytes(32).toString("hex"), BCRYPT_COST);
  const id = crypto.randomUUID();
  const createdAt = now.toISOString();
  const actor = typeof viewer === "string" ? viewer : adminActor(viewer);
  const role = username === SUPER_ADMIN_USERNAME ? "superadmin" : "admin";
  const admin = { id, username, display_name: displayName, role, active: 1 };

  return db.transaction(() => {
    db.prepare(
      `INSERT INTO employees (
         id, username, display_name, password_hash, role, active, created_at
       ) VALUES (?, ?, ?, ?, ?, 1, ?)`,
    ).run(id, username, displayName, passwordHash, role, createdAt);
    recordAdminAudit(db, {
      actor,
      action: "admin.create",
      targetType: "employee",
      targetId: id,
      after: { id, username, name: displayName, role, active: true },
      now,
    });
    return issueInvite(db, admin, actor, origin, now);
  })();
}

export function openAdminInvite(db, token, now = new Date()) {
  const { invite, admin } = findInvite(db, token, now);
  return {
    name: admin.display_name,
    username: admin.username,
    expiresAt: invite.expires_at,
    expiresCentral: centralStamp(new Date(invite.expires_at)),
  };
}

export async function completeAdminInvite(db, token, body, now = new Date()) {
  const { invite, admin } = findInvite(db, token, now);
  const newPassword = body?.password;
  const confirmPassword = body?.confirmPassword;
  if (typeof newPassword !== "string" || typeof confirmPassword !== "string" || newPassword !== confirmPassword) {
    throw fail(400, "New password and confirmation do not match.");
  }
  try {
    assertCredential("admin", newPassword);
  } catch (error) {
    throw fail(400, error.message);
  }

  const passwordHash = await bcrypt.hash(newPassword, BCRYPT_COST);
  const usedAt = now.toISOString();
  db.transaction(() => {
    const marked = db
      .prepare(
        `UPDATE admin_invites
         SET used_at = ?
         WHERE id = ? AND used_at IS NULL AND superseded_at IS NULL`,
      )
      .run(usedAt, invite.id);
    if (marked.changes !== 1) throw fail(410, "This link was already used.");
    const changed = db
      .prepare("UPDATE employees SET password_hash = ? WHERE id = ? AND role IN ('admin', 'superadmin') AND active = 1")
      .run(passwordHash, admin.id);
    if (changed.changes !== 1) throw fail(404, "This link is not valid.");
    db.prepare("UPDATE sessions SET revoked_at = ? WHERE employee_id = ? AND revoked_at IS NULL").run(
      usedAt,
      admin.id,
    );
    db.prepare(
      `UPDATE admin_invites
       SET superseded_at = ?
       WHERE employee_id = ? AND id != ? AND used_at IS NULL AND superseded_at IS NULL`,
    ).run(usedAt, admin.id, invite.id);
    recordAdminAudit(db, {
      actor: adminActor({ name: admin.display_name, username: admin.username }),
      action: "admin.setup",
      targetType: "employee",
      targetId: admin.id,
      after: { name: admin.display_name, username: admin.username },
      now,
    });
  })();

  return {
    ok: true,
    message: "Password saved. Sign in with your username and new password.",
    username: admin.username,
    name: admin.display_name,
  };
}
