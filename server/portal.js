import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import { assertCredential, assertUsername, BCRYPT_COST, cleanName, normalizeUsername } from "./accounts.js";
import { recordAdminAudit } from "./audit.js";
import { companyByName } from "./companies.js";
import { checkLogin, hashToken, SESSION_HOURS } from "./auth.js";
import { round2, summarizePunches } from "./hours.js";
import { addDays, chicagoDate, isSunday, weekEndingForInstant, weekStartMonday } from "./time.js";

/**
 * Client company accounts are their own table, not a role on employees.
 * Crew and admin sessions stay on `sessions`. A client token is stored in
 * `client_sessions` and never satisfies requireSession or requireAdmin.
 * The company id is taken from this account, never from the request.
 */

function httpError(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

export function clientProfile(row) {
  return {
    id: row.id,
    username: row.username,
    name: row.display_name ?? row.name,
    company: {
      id: row.company_id ?? row.companyId,
      name: row.company_name ?? row.companyName,
    },
  };
}

export async function createClientAccount(db, { company, username, name, password, actor } = {}) {
  const companyRow = companyByName(db, company);
  const normalized = normalizeUsername(username);
  assertUsername(normalized);
  assertCredential("client", password);
  const displayName = name == null || name === "" ? companyRow.name : cleanName(name, "Name");
  const employeeClash = db.prepare("SELECT id FROM employees WHERE username = ?").get(normalized);
  const clientClash = db.prepare("SELECT id FROM client_accounts WHERE username = ?").get(normalized);
  if (employeeClash || clientClash) throw new Error(`Username ${normalized} already exists.`);
  const passwordHash = await bcrypt.hash(password, BCRYPT_COST);
  const id = crypto.randomUUID();
  const createdAt = new Date().toISOString();
  const after = {
    id,
    username: normalized,
    name: displayName,
    companyId: companyRow.id,
    companyName: companyRow.name,
    active: true,
  };
  db.transaction(() => {
    db.prepare(
      `INSERT INTO client_accounts (id, company_id, username, display_name, password_hash, active, created_at)
       VALUES (?, ?, ?, ?, ?, 1, ?)`,
    ).run(id, companyRow.id, normalized, displayName, passwordHash, createdAt);
    if (actor) {
      recordAdminAudit(db, {
        actor,
        action: "client.create",
        targetType: "client_account",
        targetId: id,
        before: null,
        after,
      });
    }
  })();
  return after;
}

export function listClientAccounts(db) {
  return db
    .prepare(
      `SELECT a.id, a.username, a.display_name AS name, a.active, a.created_at,
              c.id AS company_id, c.name AS company_name
       FROM client_accounts a
       JOIN companies c ON c.id = a.company_id
       ORDER BY c.name COLLATE NOCASE, a.username`,
    )
    .all();
}

function findClient(db, username) {
  return db
    .prepare(
      `SELECT a.id, a.username, a.display_name, a.password_hash, a.active, a.company_id,
              c.name AS company_name
       FROM client_accounts a
       JOIN companies c ON c.id = a.company_id
       WHERE a.username = ?`,
    )
    .get(username);
}

export async function loginClient(db, req, body, now = new Date()) {
  const result = await checkLogin(db, req, {
    username: body?.username,
    secret: body?.password,
    findAccount: (username) => findClient(db, username),
    missingMessage: "Enter a username and password.",
    invalidMessage: "Invalid username or password.",
    recordAccountId: false,
    now,
  });
  if (!result.ok) {
    return { status: result.status, retryAfter: result.retryAfter, body: result.body };
  }

  const account = result.account;
  const token = crypto.randomBytes(32).toString("base64url");
  const createdAt = now.toISOString();
  const expiresAt = new Date(now.getTime() + SESSION_HOURS * 60 * 60 * 1000).toISOString();
  db.prepare(
    `INSERT INTO client_sessions (id, token_hash, client_account_id, created_at, expires_at, revoked_at)
     VALUES (?, ?, ?, ?, ?, NULL)`,
  ).run(crypto.randomUUID(), hashToken(token), account.id, createdAt, expiresAt);

  return {
    status: 200,
    body: {
      token,
      expiresAt,
      client: clientProfile(account),
    },
  };
}

export function readClientSession(db, token, now = new Date()) {
  if (typeof token !== "string" || token.length < 20 || token.length > 200) {
    return { error: "Login required." };
  }
  const row = db
    .prepare(
      `SELECT s.id, s.expires_at, s.revoked_at,
              a.id AS client_id, a.username, a.display_name, a.active, a.company_id,
              c.name AS company_name
       FROM client_sessions s
       JOIN client_accounts a ON a.id = s.client_account_id
       JOIN companies c ON c.id = a.company_id
       WHERE s.token_hash = ?`,
    )
    .get(hashToken(token));
  if (!row || row.revoked_at || row.active !== 1) return { error: "Login required." };
  if (new Date(row.expires_at).getTime() <= now.getTime()) {
    return { error: "Session expired. Log in again." };
  }
  return {
    sessionId: row.id,
    client: {
      id: row.client_id,
      username: row.username,
      name: row.display_name,
      companyId: row.company_id,
      companyName: row.company_name,
    },
  };
}

export function revokeClientSession(db, sessionId, now = new Date()) {
  db.prepare("UPDATE client_sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL").run(
    now.toISOString(),
    sessionId,
  );
}

function inWeek(row, weekStart, weekEnding) {
  const date = chicagoDate(row.clock_in_at);
  return date >= weekStart && date <= weekEnding;
}

/**
 * Hours for one client company. companyId comes from the session.
 * Overtime still uses the crew rule (after 40 hours that person, every project,
 * clock-in order). Punches on other companies are used only for that split and
 * are not included in the response.
 */
export function portalWeek(db, companyId, weekEndingInput) {
  if (!companyId) throw httpError(403, "This account is not linked to a company.");
  const ending = weekEndingInput || weekEndingForInstant(new Date());
  if (!isSunday(ending)) throw httpError(400, "Week ending must be the Sunday that ends the week.");
  const company = db.prepare("SELECT id, name FROM companies WHERE id = ?").get(companyId);
  if (!company) throw httpError(403, "This account is not linked to a company.");

  const weekStart = weekStartMonday(ending);
  const projects = db
    .prepare(
      `SELECT id, name, active
       FROM projects
       WHERE company_id = ?
       ORDER BY name COLLATE NOCASE`,
    )
    .all(companyId);

  const rangeStart = `${addDays(ending, -8)}T00:00:00.000Z`;
  const rangeEnd = `${addDays(ending, 2)}T00:00:00.000Z`;
  const companyPunches = db
    .prepare(
      `SELECT p.id, p.employee_id, p.project_id, p.clock_in_at, p.clock_out_at, p.hours,
              e.display_name AS employee_name
       FROM punches p
       JOIN projects pr ON pr.id = p.project_id
       JOIN employees e ON e.id = p.employee_id
       WHERE pr.company_id = ?
         AND p.clock_out_at IS NOT NULL
         AND p.clock_in_at >= ?
         AND p.clock_in_at < ?`,
    )
    .all(companyId, rangeStart, rangeEnd)
    .filter((row) => inWeek(row, weekStart, ending));

  const names = new Map();
  const employeeIds = [];
  for (const punch of companyPunches) {
    if (!names.has(punch.employee_id)) employeeIds.push(punch.employee_id);
    names.set(punch.employee_id, punch.employee_name);
  }

  const byEmployee = new Map();
  if (employeeIds.length > 0) {
    const placeholders = employeeIds.map(() => "?").join(", ");
    const allPunches = db
      .prepare(
        `SELECT id, employee_id, project_id, clock_in_at, clock_out_at, hours
         FROM punches
         WHERE employee_id IN (${placeholders})
           AND clock_out_at IS NOT NULL
           AND clock_in_at >= ?
           AND clock_in_at < ?`,
      )
      .all(...employeeIds, rangeStart, rangeEnd)
      .filter((row) => inWeek(row, weekStart, ending));
    for (const punch of allPunches) {
      if (!byEmployee.has(punch.employee_id)) byEmployee.set(punch.employee_id, []);
      byEmployee.get(punch.employee_id).push(punch);
    }
  }

  const projectRows = [];
  for (const project of projects) {
    const workers = [];
    for (const employeeId of employeeIds) {
      const summary = summarizePunches(byEmployee.get(employeeId) || [], ending, project.id);
      if (summary.punchIds.length === 0) continue;
      workers.push({
        name: names.get(employeeId) || "Worker",
        regular: summary.regular,
        overtime: summary.overtime,
        total: summary.total,
      });
    }
    workers.sort((a, b) => a.name.localeCompare(b.name, "en", { sensitivity: "base" }));
    const regular = round2(workers.reduce((sum, worker) => sum + worker.regular, 0));
    const overtime = round2(workers.reduce((sum, worker) => sum + worker.overtime, 0));
    const total = round2(workers.reduce((sum, worker) => sum + worker.total, 0));
    if (project.active !== 1 && total <= 0) continue;
    projectRows.push({
      name: project.name,
      regular,
      overtime,
      total,
      workers,
    });
  }

  return {
    company: { id: company.id, name: company.name },
    weekEnding: ending,
    weekStart,
    timeZone: "America/Chicago",
    projects: projectRows,
  };
}
