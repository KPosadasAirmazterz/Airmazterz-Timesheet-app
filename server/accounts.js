import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import { recordAdminAudit } from "./audit.js";
import { randomPin, sealPin } from "./pin-store.js";
import { isOfficeAdmin, SUPER_ADMIN_USERNAME } from "./roles.js";
import { isValidISODate } from "./time.js";
import { recomputeProjectTimeZone } from "./timezone.js";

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
  if (isOfficeAdmin(role)) {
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
  if (!row || !isOfficeAdmin(row.role) || row.active !== 1) {
    throw new Error("Owner must be an active admin.");
  }
  return row.id;
}

export function assertHourlyRate(value) {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0 || value > 500) {
    throw new Error("Pay rate must be a dollar amount greater than 0 and at most 500.");
  }
  const cents = Math.round(value * 100);
  if (Math.abs(value * 100 - cents) > 1e-6) {
    throw new Error("Pay rate must be a dollar amount greater than 0 and at most 500.");
  }
  return cents / 100;
}

function usernameBase(name) {
  const folded = String(name || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
  const parts = folded.split(/[^a-z0-9]+/).filter(Boolean);
  let base = parts.length >= 2 ? `${parts[0]}.${parts[parts.length - 1]}` : parts[0] || "worker";
  if (base.length < 3) base = `${base}xx`;
  if (base.length > 32) base = base.slice(0, 32).replace(/\.+$/g, "");
  if (!/^[a-z0-9]/.test(base)) base = `a${base}`;
  if (!/[a-z0-9]$/.test(base)) base = `${base}a`;
  if (!USERNAME_RE.test(base)) return "new.worker";
  return base;
}

/** A sign-in name from the person's name. Adds 2, 3, … when that name is taken. */
export function nextEmployeeUsername(db, name) {
  const base = usernameBase(name);
  const taken = db.prepare("SELECT 1 AS ok FROM employees WHERE username = ?");
  if (!taken.get(base)) return base;
  for (let n = 2; n < 1000; n += 1) {
    const suffix = String(n);
    let stem = base;
    if (stem.length + suffix.length > 40) stem = stem.slice(0, 40 - suffix.length).replace(/[._-]+$/g, "");
    const candidate = `${stem}${suffix}`;
    if (USERNAME_RE.test(candidate) && !taken.get(candidate)) return candidate;
  }
  throw new Error("Could not make a sign-in name for this person.");
}

export async function prepareNewEmployee(db, options = {}) {
  const { username, name, pin, actor } = options;
  const active = options.active !== false;
  const normalized = normalizeUsername(username);
  assertUsername(normalized);
  let role = options.role || "employee";
  if (normalized === SUPER_ADMIN_USERNAME && role === "admin") role = "superadmin";
  if (role !== "employee" && role !== "admin" && role !== "superadmin") {
    throw new Error("Role must be employee or admin.");
  }
  assertCredential(role, pin);
  const displayName = cleanName(name, "Name");
  const existing = db.prepare("SELECT id FROM employees WHERE username = ?").get(normalized);
  if (existing) throw new Error(`Username ${normalized} already exists.`);
  let company = null;
  if (options.companyId != null) {
    company = db.prepare("SELECT id, name FROM companies WHERE id = ?").get(options.companyId);
    if (!company) throw new Error("Company not found.");
  }
  let hourlyRate = null;
  let effectiveDate = null;
  if (options.hourlyRate != null) {
    hourlyRate = assertHourlyRate(options.hourlyRate);
    if (!isValidISODate(options.effectiveDate)) throw new Error("effectiveDate must be a YYYY-MM-DD date.");
    effectiveDate = options.effectiveDate;
  }
  const passwordHash = await bcrypt.hash(pin, BCRYPT_COST);
  const pinCiphertext = role === "employee" && active ? sealPin(pin) : null;
  const id = crypto.randomUUID();
  const createdAt = new Date().toISOString();
  const after = { id, username: normalized, name: displayName, role, active };
  if (company) after.companyId = company.id;
  if (hourlyRate != null) {
    after.hourlyRate = hourlyRate;
    after.effectiveDate = effectiveDate;
  }
  return {
    id,
    username: normalized,
    name: displayName,
    role,
    active,
    passwordHash,
    pinCiphertext,
    createdAt,
    companyId: company ? company.id : null,
    hourlyRate,
    effectiveDate,
    rateId: hourlyRate == null ? null : crypto.randomUUID(),
    actor,
    after,
  };
}

export function commitNewEmployee(db, prepared) {
  const write = () => {
    db.prepare(
      `INSERT INTO employees (
         id, username, display_name, password_hash, role, active, created_at, hired_at, company_id, pin_ciphertext
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      prepared.id,
      prepared.username,
      prepared.name,
      prepared.passwordHash,
      prepared.role,
      prepared.active ? 1 : 0,
      prepared.createdAt,
      prepared.role === "employee" ? prepared.createdAt : null,
      prepared.companyId,
      prepared.pinCiphertext,
    );
    if (prepared.hourlyRate != null) {
      db.prepare(
        "INSERT INTO pay_rates (id, employee_id, hourly_rate, effective_date, created_at) VALUES (?, ?, ?, ?, ?)",
      ).run(prepared.rateId, prepared.id, prepared.hourlyRate, prepared.effectiveDate, prepared.createdAt);
    }
    if (prepared.actor) {
      recordAdminAudit(db, {
        actor: prepared.actor,
        action: isOfficeAdmin(prepared.role) ? "admin.create" : "employee.create",
        targetType: "employee",
        targetId: prepared.id,
        before: null,
        after: prepared.after,
      });
    }
  };
  if (db.inTransaction) write();
  else db.transaction(write)();
  return { id: prepared.id, username: prepared.username, name: prepared.name, role: prepared.role };
}

export async function createEmployee(db, options = {}) {
  const prepared = await prepareNewEmployee(db, options);
  return commitNewEmployee(db, prepared);
}

function httpError(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function cleanAssignedForeman(value) {
  if (typeof value !== "string") throw httpError(400, "Foreman must be text.");
  const cleaned = value.replace(/\s+/g, " ").trim();
  if (cleaned.length > 80) throw httpError(400, "Foreman must be 80 characters or fewer.");
  return cleaned || null;
}

export function setWorkerAssignment(db, workerId, { projectId, foreman, inHouseForeman }, actor) {
  const employee = db
    .prepare(
      `SELECT id, username, display_name, role, active, assigned_project_id, assigned_foreman, in_house_foreman
       FROM employees WHERE id = ?`,
    )
    .get(workerId);
  if (!employee || employee.role !== "employee" || employee.active !== 1) {
    throw httpError(404, "Worker not found.");
  }

  let nextProject = null;
  if (projectId != null && projectId !== "") {
    if (typeof projectId !== "string") throw httpError(400, "projectId must be a project id or null.");
    nextProject = db.prepare("SELECT id, name, active FROM projects WHERE id = ?").get(projectId);
    if (!nextProject || nextProject.active !== 1) throw httpError(400, "Choose an active project.");
  }
  const nextForeman = cleanAssignedForeman(foreman);
  if (inHouseForeman != null && typeof inHouseForeman !== "boolean") {
    throw httpError(400, "inHouseForeman must be true or false.");
  }
  const nextInHouse = typeof inHouseForeman === "boolean" ? inHouseForeman : employee.in_house_foreman === 1;

  const beforeProject = employee.assigned_project_id
    ? db.prepare("SELECT id, name FROM projects WHERE id = ?").get(employee.assigned_project_id)
    : null;
  const before = {
    id: employee.id,
    name: employee.display_name,
    username: employee.username,
    projectName: beforeProject?.name ?? null,
    foreman: cleanForemanOrNull(employee.assigned_foreman),
    inHouseForeman: employee.in_house_foreman === 1,
  };
  const after = {
    ...before,
    projectName: nextProject?.name ?? null,
    foreman: nextForeman,
    inHouseForeman: nextInHouse,
  };
  if (JSON.stringify(before) === JSON.stringify(after)) return after;

  db.transaction(() => {
    db.prepare(
      "UPDATE employees SET assigned_project_id = ?, assigned_foreman = ?, in_house_foreman = ? WHERE id = ?",
    ).run(nextProject?.id ?? null, nextForeman, nextInHouse ? 1 : 0, employee.id);
    recordAdminAudit(db, {
      actor: actor || "cli",
      action: "employee.assign",
      targetType: "employee",
      targetId: employee.id,
      before,
      after,
    });
  })();
  return after;
}

function cleanForemanOrNull(value) {
  if (typeof value !== "string") return null;
  const cleaned = value.replace(/\s+/g, " ").trim();
  return cleaned || null;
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
    recomputeProjectTimeZone(db, id);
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
    db.prepare(
      `UPDATE employees SET
         active = 0,
         deactivated_at = COALESCE(deactivated_at, ?),
         pin_ciphertext = CASE WHEN role = 'employee' THEN NULL ELSE pin_ciphertext END
       WHERE id = ?`,
    ).run(now, employee.id);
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

/**
 * Turns a deactivated account back on. Sessions stay cancelled; the person signs in again.
 * Passkeys and API keys were not revoked by deactivate, so they work again once active is on.
 * This matches employee.update when active is set back to true.
 */
export async function issueWorkerPin() {
  const pin = randomPin();
  return {
    pin,
    passwordHash: await bcrypt.hash(pin, BCRYPT_COST),
    pinCiphertext: sealPin(pin),
  };
}

export async function reactivateEmployee(db, username, actor) {
  const normalized = normalizeUsername(username);
  const employee = db
    .prepare("SELECT id, username, display_name, role, active FROM employees WHERE username = ?")
    .get(normalized);
  if (!employee) throw new Error(`No employee with username ${normalized}.`);
  const before = employeeSnapshot(employee);
  const issued = employee.role === "employee" ? await issueWorkerPin() : null;
  db.transaction(() => {
    if (issued) {
      db.prepare(
        "UPDATE employees SET active = 1, deactivated_at = NULL, password_hash = ?, pin_ciphertext = ? WHERE id = ?",
      ).run(issued.passwordHash, issued.pinCiphertext, employee.id);
    } else {
      db.prepare("UPDATE employees SET active = 1, deactivated_at = NULL WHERE id = ?").run(employee.id);
    }
    if (actor) {
      recordAdminAudit(db, {
        actor,
        action: "employee.reactivate",
        targetType: "employee",
        targetId: employee.id,
        before,
        after: { ...before, active: true },
      });
    }
  })();
  const result = { username: normalized, active: true };
  if (issued) result.pin = issued.pin;
  return result;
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
