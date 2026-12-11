import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import { recordAdminAudit } from "./audit.js";
import { isValidISODate } from "./time.js";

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

function employeeSnapshot(row) {
  return {
    id: row.id,
    username: row.username,
    name: row.display_name,
    role: row.role,
    active: row.active === 1,
  };
}

function projectSnapshot(row) {
  return {
    id: row.id,
    name: row.name,
    active: row.active === 1,
    companyId: row.company_id ?? null,
    ownerId: row.owner_id ?? null,
  };
}

function assertAdminId(db, ownerId) {
  if (!ownerId) return null;
  const row = db.prepare("SELECT id, role, active FROM employees WHERE id = ?").get(ownerId);
  if (!row || row.role !== "admin" || row.active !== 1) {
    throw new Error("Owner must be an active admin.");
  }
  return row.id;
}

export function assertHourlyRate(hourlyRate) {
  if (typeof hourlyRate !== "number" || !Number.isFinite(hourlyRate)) {
    throw new Error("Pay rate must be a dollar amount greater than 0 and at most 500.");
  }
  const cents = Math.round(hourlyRate * 100);
  if (Math.abs(hourlyRate * 100 - cents) > 1e-6) {
    throw new Error("Pay rate can have at most two decimal places.");
  }
  if (cents <= 0 || cents > 50000) {
    throw new Error("Pay rate must be a dollar amount greater than 0 and at most 500.");
  }
  return cents / 100;
}

function resolveAssignment(db, { role, projectId, hourlyRate, effectiveDate }) {
  if (projectId == null && hourlyRate == null && effectiveDate == null) return null;
  if (role !== "employee") throw new Error("Only a worker can be assigned a job site and pay rate.");
  if (typeof projectId !== "string" || !projectId.trim()) throw new Error("Job site is required.");
  if (!isValidISODate(effectiveDate)) throw new Error("Effective date must be YYYY-MM-DD.");
  const rate = assertHourlyRate(hourlyRate);
  const project = db
    .prepare(
      `SELECT p.id, p.name, p.active, p.company_id, c.name AS company_name
       FROM projects p
       LEFT JOIN companies c ON c.id = p.company_id
       WHERE p.id = ?`,
    )
    .get(projectId.trim());
  if (!project || project.active !== 1) throw new Error("Job site must be an active project.");
  return {
    projectId: project.id,
    projectName: project.name,
    companyId: project.company_id ?? null,
    companyName: project.company_name ?? null,
    hourlyRate: rate,
    effectiveDate,
  };
}

export async function createEmployee(db, { username, name, pin, role = "employee", actor, projectId = null, hourlyRate = null, effectiveDate = null } = {}) {
  const normalized = normalizeUsername(username);
  assertUsername(normalized);
  if (role !== "employee" && role !== "admin") throw new Error("Role must be employee or admin.");
  assertCredential(role, pin);
  const displayName = cleanName(name, "Name");
  const assignment = resolveAssignment(db, { role, projectId, hourlyRate, effectiveDate });
  const existing = db.prepare("SELECT id FROM employees WHERE username = ?").get(normalized);
  if (existing) throw new Error(`Username ${normalized} already exists.`);
  const passwordHash = await bcrypt.hash(pin, BCRYPT_COST);
  const id = crypto.randomUUID();
  const createdAt = new Date().toISOString();
  const after = { id, username: normalized, name: displayName, role, active: true };
  if (assignment) {
    after.jobSite = assignment.projectName;
    after.companyName = assignment.companyName || "Unassigned";
    after.hourlyRate = assignment.hourlyRate;
    after.effectiveDate = assignment.effectiveDate;
  }
  db.transaction(() => {
    db.prepare(
      `INSERT INTO employees (id, username, display_name, password_hash, role, active, created_at)
       VALUES (?, ?, ?, ?, ?, 1, ?)`,
    ).run(id, normalized, displayName, passwordHash, role, createdAt);
    if (assignment) {
      db.prepare("UPDATE employees SET project_id = ? WHERE id = ?").run(assignment.projectId, id);
      db.prepare(
        "INSERT INTO pay_rates (id, employee_id, hourly_rate, effective_date, created_at) VALUES (?, ?, ?, ?, ?)",
      ).run(crypto.randomUUID(), id, assignment.hourlyRate, assignment.effectiveDate, createdAt);
    }
    if (actor) {
      recordAdminAudit(db, {
        actor,
        action: role === "admin" ? "admin.create" : "employee.create",
        targetType: "employee",
        targetId: id,
        before: null,
        after,
      });
    }
  })();
  const created = { id, username: normalized, name: displayName, role };
  if (!assignment) return created;
  return {
    ...created,
    projectId: assignment.projectId,
    projectName: assignment.projectName,
    companyId: assignment.companyId,
    companyName: assignment.companyName,
    hourlyRate: assignment.hourlyRate,
    effectiveDate: assignment.effectiveDate,
  };
}

export function createProject(db, { name, ownerId = null, companyId = null, actor } = {}) {
  const cleaned = cleanName(name, "Project name");
  const existing = db.prepare("SELECT id FROM projects WHERE name = ?").get(cleaned);
  if (existing) throw new Error(`Project "${cleaned}" already exists.`);
  const owner = assertAdminId(db, ownerId);
  if (companyId) {
    const company = db.prepare("SELECT id FROM companies WHERE id = ?").get(companyId);
    if (!company) throw new Error("Company not found.");
  }
  const id = crypto.randomUUID();
  const createdAt = new Date().toISOString();
  const after = {
    id,
    name: cleaned,
    active: true,
    companyId: companyId || null,
    ownerId: owner,
  };
  db.transaction(() => {
    db.prepare(
      "INSERT INTO projects (id, name, active, created_at, company_id, owner_id) VALUES (?, ?, 1, ?, ?, ?)",
    ).run(id, cleaned, createdAt, companyId || null, owner);
    if (actor) {
      recordAdminAudit(db, {
        actor,
        action: "project.create",
        targetType: "project",
        targetId: id,
        before: null,
        after,
      });
    }
  })();
  return { id, name: cleaned, companyId: companyId || null, ownerId: owner };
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
    .prepare(
      `SELECT p.id, p.name, p.active, p.created_at, p.company_id, p.owner_id,
              c.name AS company_name, e.username AS owner_username
       FROM projects p
       LEFT JOIN companies c ON c.id = p.company_id
       LEFT JOIN employees e ON e.id = p.owner_id
       ORDER BY p.name COLLATE NOCASE`,
    )
    .all();
}

export function deactivateEmployee(db, username, actor) {
  const normalized = normalizeUsername(username);
  const employee = db
    .prepare("SELECT id, username, display_name, role, active FROM employees WHERE username = ?")
    .get(normalized);
  if (!employee) throw new Error(`No employee with username ${normalized}.`);
  const now = new Date().toISOString();
  const before = employeeSnapshot(employee);
  db.transaction(() => {
    db.prepare("UPDATE employees SET active = 0 WHERE id = ?").run(employee.id);
    db.prepare("UPDATE sessions SET revoked_at = ? WHERE employee_id = ? AND revoked_at IS NULL").run(
      now,
      employee.id,
    );
    if (actor) {
      recordAdminAudit(db, {
        actor,
        action: "employee.deactivate",
        targetType: "employee",
        targetId: employee.id,
        before,
        after: { ...before, active: false },
      });
    }
  })();
  return { username: normalized, active: false };
}

/** Keeps every punch and timesheet. Cancels sessions and marks the account inactive. */
export function deleteEmployee(db, username, actor) {
  return deactivateEmployee(db, username, actor);
}

export function deactivateProject(db, name, actor) {
  const cleaned = cleanName(name, "Project name");
  const project = db
    .prepare("SELECT id, name, active, company_id, owner_id FROM projects WHERE name = ?")
    .get(cleaned);
  if (!project) throw new Error(`No project named "${cleaned}".`);
  const before = projectSnapshot(project);
  const after = { ...before, active: false };
  db.transaction(() => {
    db.prepare("UPDATE projects SET active = 0 WHERE id = ?").run(project.id);
    if (actor) {
      recordAdminAudit(db, {
        actor,
        action: "project.deactivate",
        targetType: "project",
        targetId: project.id,
        before,
        after,
      });
    }
  })();
  return { name: cleaned, id: project.id, active: false };
}

/** Keeps every punch and timesheet. The job site leaves the crew picker and stays in history. */
export function deleteProject(db, name, actor) {
  return deactivateProject(db, name, actor);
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
