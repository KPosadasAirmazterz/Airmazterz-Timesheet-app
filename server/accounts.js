import crypto from "node:crypto";
import bcrypt from "bcryptjs";

export const BCRYPT_COST = 12;

const USERNAME_RE = /^[a-z0-9][a-z0-9._-]{1,38}[a-z0-9]$/;

export function normalizeUsername(value) {
  if (typeof value !== "string") return "";
  return value.trim().toLowerCase();
}

export function assertUsername(username) {
  if (!USERNAME_RE.test(username)) {
    throw new Error(
      "Usernames must be 3 to 40 characters: letters, numbers, dots, underscores, or hyphens, and must start and end with a letter or number.",
    );
  }
}

export function assertCredential(role, secret) {
  if (role === "admin") {
    if (typeof secret !== "string" || secret.length < 10 || !/[A-Za-z]/.test(secret)) {
      throw new Error("Admin passwords must be at least 10 characters and include a letter.");
    }
    return;
  }
  if (role !== "employee") throw new Error("Role must be employee or admin.");
  if (typeof secret !== "string" || !/^\d{6,8}$/.test(secret)) {
    throw new Error("Employee PINs must be 6 to 8 digits.");
  }
}

export function cleanName(value, label, max = 80) {
  if (typeof value !== "string") throw new Error(`${label} is required.`);
  const cleaned = value.replace(/\s+/g, " ").trim();
  if (!cleaned) throw new Error(`${label} is required.`);
  if (cleaned.length > max) throw new Error(`${label} must be ${max} characters or fewer.`);
  return cleaned;
}

export async function createEmployee(db, { username, name, pin, role = "employee" }) {
  const normalized = normalizeUsername(username);
  assertUsername(normalized);
  if (role !== "employee" && role !== "admin") throw new Error("Role must be employee or admin.");
  assertCredential(role, pin);
  const displayName = cleanName(name, "Name");
  const existing = db.prepare("SELECT id FROM employees WHERE username = ?").get(normalized);
  if (existing) throw new Error(`Username ${normalized} already exists.`);
  const passwordHash = await bcrypt.hash(pin, BCRYPT_COST);
  const id = crypto.randomUUID();
  const createdAt = new Date().toISOString();
  db.prepare(
    `INSERT INTO employees (id, username, display_name, password_hash, role, active, created_at)
     VALUES (?, ?, ?, ?, ?, 1, ?)`,
  ).run(id, normalized, displayName, passwordHash, role, createdAt);
  return { id, username: normalized, name: displayName, role };
}

export function createProject(db, { name }) {
  const cleaned = cleanName(name, "Project name");
  const existing = db.prepare("SELECT id FROM projects WHERE name = ?").get(cleaned);
  if (existing) throw new Error(`Project "${cleaned}" already exists.`);
  const id = crypto.randomUUID();
  const createdAt = new Date().toISOString();
  db.prepare("INSERT INTO projects (id, name, active, created_at) VALUES (?, ?, 1, ?)").run(
    id,
    cleaned,
    createdAt,
  );
  return { id, name: cleaned };
}

export function listEmployees(db) {
  return db
    .prepare(
      `SELECT id, username, display_name AS name, role, active, created_at
       FROM employees
       ORDER BY display_name COLLATE NOCASE, username`,
    )
    .all();
}

export function listProjects(db) {
  return db
    .prepare("SELECT id, name, active, created_at FROM projects ORDER BY name COLLATE NOCASE")
    .all();
}

export function deactivateEmployee(db, username) {
  const normalized = normalizeUsername(username);
  const employee = db.prepare("SELECT id FROM employees WHERE username = ?").get(normalized);
  if (!employee) throw new Error(`No employee with username ${normalized}.`);
  const now = new Date().toISOString();
  db.transaction(() => {
    db.prepare("UPDATE employees SET active = 0 WHERE id = ?").run(employee.id);
    db.prepare("UPDATE sessions SET revoked_at = ? WHERE employee_id = ? AND revoked_at IS NULL").run(
      now,
      employee.id,
    );
  })();
  return { username: normalized, active: false };
}

export function deleteEmployee(db, username) {
  const normalized = normalizeUsername(username);
  const employee = db.prepare("SELECT id FROM employees WHERE username = ?").get(normalized);
  if (!employee) throw new Error(`No employee with username ${normalized}.`);
  const removed = db.transaction(() => {
    const punches = db.prepare("DELETE FROM punches WHERE employee_id = ?").run(employee.id).changes;
    db.prepare("DELETE FROM pay_rates WHERE employee_id = ?").run(employee.id);
    const timesheets = db.prepare("DELETE FROM timesheets WHERE employee_id = ?").run(employee.id).changes;
    const sessions = db.prepare("DELETE FROM sessions WHERE employee_id = ?").run(employee.id).changes;
    const attempts = db
      .prepare("DELETE FROM login_attempts WHERE username = ? OR employee_id = ?")
      .run(normalized, employee.id).changes;
    db.prepare("DELETE FROM lockouts WHERE subject_type = 'account' AND subject_key = ?").run(normalized);
    db.prepare("DELETE FROM employees WHERE id = ?").run(employee.id);
    return { punches, timesheets, sessions, attempts };
  })();
  return { username: normalized, ...removed };
}

export function deleteProject(db, name) {
  const cleaned = cleanName(name, "Project name");
  const project = db.prepare("SELECT id FROM projects WHERE name = ?").get(cleaned);
  if (!project) throw new Error(`No project named "${cleaned}".`);
  const removed = db.transaction(() => {
    const punches = db.prepare("DELETE FROM punches WHERE project_id = ?").run(project.id).changes;
    const timesheets = db.prepare("DELETE FROM timesheets WHERE project_id = ?").run(project.id).changes;
    db.prepare("DELETE FROM projects WHERE id = ?").run(project.id);
    return { punches, timesheets };
  })();
  return { name: cleaned, ...removed };
}

export function listLoginAttempts(db, limit = 50) {
  const capped = Math.min(Math.max(Number(limit) || 50, 1), 500);
  return db
    .prepare(
      `SELECT created_at, username, client_key, success, user_agent
       FROM login_attempts
       ORDER BY id DESC
       LIMIT ?`,
    )
    .all(capped);
}
