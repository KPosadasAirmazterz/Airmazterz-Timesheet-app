import crypto from "node:crypto";
import { cleanName, createEmployee, issueWorkerPin, normalizeUsername } from "./accounts.js";
import { adminActor, recordAdminAudit } from "./audit.js";
import { bearerToken, clientKeyFromRequest, hashToken } from "./auth.js";
import { hoursBetween } from "./hours.js";
import { summarizeWithLunch } from "./lunch.js";
import { denyUnlessSuperAdmin, isOfficeAdmin } from "./roles.js";
import { isValidISODate, weekEndingForDate } from "./time.js";
import { attachTimeZones, punchLocalDate, timeZoneForProject } from "./timezone.js";

export const AGENT_LIMIT = 60;
export const AGENT_WINDOW_MS = 60_000;

const buckets = new Map();

export function allowAgentCall(key, now = Date.now()) {
  const recent = (buckets.get(key) || []).filter((time) => now - time < AGENT_WINDOW_MS);
  if (recent.length >= AGENT_LIMIT) {
    buckets.set(key, recent);
    return false;
  }
  recent.push(now);
  buckets.set(key, recent);
  return true;
}

const COMMANDS = {
  "employee.create": ["username", "name", "pin"],
  "employee.update": ["id", "username", "name", "active"],
  "employee.set_pay_rate": ["employee", "hourlyRate", "effectiveDate"],
  "punch.correct": ["punchId", "clockInAt", "clockOutAt", "reason"],
};

function httpError(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function centralStamp(date) {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Chicago",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  const parts = {};
  for (const part of fmt.formatToParts(date)) {
    if (part.type !== "literal") parts[part.type] = part.value;
  }
  if (parts.hour === "24") parts.hour = "00";
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second} CT`;
}

function findAgentToken(db, raw) {
  if (typeof raw !== "string" || raw.length < 20 || raw.length > 200) return null;
  return db.prepare("SELECT * FROM agent_tokens WHERE token_hash = ?").get(hashToken(raw)) || null;
}

function findEmployee(db, value) {
  if (typeof value !== "string" || !value.trim()) return null;
  return (
    db.prepare("SELECT * FROM employees WHERE id = ?").get(value.trim()) ||
    db.prepare("SELECT * FROM employees WHERE username = ?").get(normalizeUsername(value)) ||
    null
  );
}

export function sanitizeArgs(args) {
  if (!args || typeof args !== "object" || Array.isArray(args)) return null;
  const clean = {};
  for (const [key, value] of Object.entries(args)) {
    if (key === "pin" || key === "password") clean[key] = "[redacted]";
    else if (value == null || ["string", "number", "boolean"].includes(typeof value)) clean[key] = value;
    else clean[key] = "[unsupported]";
  }
  const json = JSON.stringify(clean);
  return json.length > 2000 ? `${json.slice(0, 2000)}…` : json;
}

function writeAudit(db, { now, token, command, args, result, message }) {
  db.prepare(
    `INSERT INTO agent_audit (
       created_at, central_time, token_id, token_label, command, args_json, result, message
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    now.toISOString(),
    centralStamp(now),
    token?.id || null,
    token?.label || null,
    command ? String(command).slice(0, 80) : null,
    sanitizeArgs(args),
    result,
    message ? String(message).slice(0, 500) : null,
  );
}

function requireFields(args, allowed, required) {
  const keys = Object.keys(args);
  const extra = keys.filter((key) => !allowed.includes(key));
  if (extra.length) throw httpError(400, `Unknown field: ${extra[0]}`);
  for (const key of required) {
    if (args[key] == null || args[key] === "") throw httpError(400, `${key} is required.`);
  }
}

function parseInstant(value, label) {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) {
    throw httpError(400, `${label} must be a time.`);
  }
  return new Date(value).toISOString();
}

async function employeeCreate(db, args) {
  requireFields(args, COMMANDS["employee.create"], COMMANDS["employee.create"]);
  const employee = await createEmployee(db, { username: args.username, name: args.name, pin: args.pin, role: "employee" });
  return { id: employee.id, username: employee.username, name: employee.name };
}

async function employeeUpdate(db, args) {
  requireFields(args, COMMANDS["employee.update"], []);
  const hasId = args.id != null && args.id !== "";
  const hasUsername = args.username != null && args.username !== "";
  if (hasId === hasUsername) throw httpError(400, "Provide either id or username.");
  if (args.name == null && args.active == null) throw httpError(400, "Provide a name or an active flag.");
  if (args.active != null && typeof args.active !== "boolean") throw httpError(400, "active must be true or false.");
  const employee = hasId ? db.prepare("SELECT * FROM employees WHERE id = ?").get(args.id) : findEmployee(db, args.username);
  if (!employee || (hasId && employee.id !== args.id)) throw httpError(400, "Employee not found.");
  const name = args.name == null ? employee.display_name : cleanName(args.name, "Name");
  const active = args.active == null ? employee.active === 1 : args.active;
  const now = new Date().toISOString();
  let deactivatedAt = employee.deactivated_at ?? null;
  if (args.active === true) deactivatedAt = null;
  if (args.active === false) deactivatedAt = employee.deactivated_at || now;
  const wasActive = employee.active === 1;
  let passwordHash = employee.password_hash;
  let pinCiphertext = employee.pin_ciphertext ?? null;
  let pin = null;
  if (employee.role === "employee" && args.active === false) pinCiphertext = null;
  if (employee.role === "employee" && args.active === true && !wasActive) {
    const issued = await issueWorkerPin();
    pin = issued.pin;
    passwordHash = issued.passwordHash;
    pinCiphertext = issued.pinCiphertext;
  }
  db.transaction(() => {
    db.prepare(
      "UPDATE employees SET display_name = ?, active = ?, deactivated_at = ?, password_hash = ?, pin_ciphertext = ? WHERE id = ?",
    ).run(name, active ? 1 : 0, deactivatedAt, passwordHash, pinCiphertext, employee.id);
    if (!active) {
      db.prepare("UPDATE sessions SET revoked_at = ? WHERE employee_id = ? AND revoked_at IS NULL").run(now, employee.id);
    }
  })();
  const result = { id: employee.id, username: employee.username, name, active };
  if (pin) result.pin = pin;
  return result;
}

export function setPayRate(db, args) {
  requireFields(args, COMMANDS["employee.set_pay_rate"], COMMANDS["employee.set_pay_rate"]);
  const employee = findEmployee(db, args.employee);
  if (!employee) throw httpError(400, "Employee not found.");
  const hourlyRate = args.hourlyRate;
  if (typeof hourlyRate !== "number" || !Number.isFinite(hourlyRate) || hourlyRate <= 0 || hourlyRate > 500) {
    throw httpError(400, "hourlyRate must be a dollar amount greater than 0 and at most 500.");
  }
  if (!isValidISODate(args.effectiveDate)) throw httpError(400, "effectiveDate must be a YYYY-MM-DD date.");
  const id = crypto.randomUUID();
  const rate = Math.round(hourlyRate * 100) / 100;
  db.prepare(
    "INSERT INTO pay_rates (id, employee_id, hourly_rate, effective_date, created_at) VALUES (?, ?, ?, ?, ?)",
  ).run(id, employee.id, rate, args.effectiveDate, new Date().toISOString());
  return { id, employeeId: employee.id, hourlyRate: rate, effectiveDate: args.effectiveDate };
}

function punchCorrect(db, args) {
  requireFields(args, COMMANDS["punch.correct"], ["punchId", "reason"]);
  if (args.clockInAt == null && args.clockOutAt == null) {
    throw httpError(400, "Provide a new clockInAt or clockOutAt.");
  }
  if (typeof args.reason !== "string" || !args.reason.trim() || args.reason.trim().length > 500) {
    throw httpError(400, "reason is required and must be 500 characters or fewer.");
  }
  const punch = db.prepare("SELECT * FROM punches WHERE id = ?").get(args.punchId);
  if (!punch) throw httpError(400, "Punch not found.");
  const clockInAt = args.clockInAt == null ? punch.clock_in_at : parseInstant(args.clockInAt, "clockInAt");
  const clockOutAt = args.clockOutAt == null ? punch.clock_out_at : parseInstant(args.clockOutAt, "clockOutAt");
  if (clockOutAt && Date.parse(clockOutAt) <= Date.parse(clockInAt)) {
    throw httpError(400, "clockOutAt must be after clockInAt.");
  }
  const hours = clockOutAt ? hoursBetween(clockInAt, clockOutAt) : null;
  const reason = args.reason.trim();
  const correctedAt = new Date().toISOString();
  db.prepare(
    `UPDATE punches SET
       clock_in_at = ?,
       clock_out_at = ?,
       hours = ?,
       original_clock_in_at = COALESCE(original_clock_in_at, ?),
       original_clock_out_at = COALESCE(original_clock_out_at, ?),
       correction_reason = ?,
       corrected_at = ?,
       corrected_by = ?
     WHERE id = ?`,
  ).run(
    clockInAt,
    clockOutAt,
    hours,
    punch.clock_in_at,
    punch.clock_out_at,
    reason,
    correctedAt,
    "cli",
    punch.id,
  );
  if (!punch.clock_out_at && clockOutAt) {
    db.prepare(
      `UPDATE punches
       SET out_status = COALESCE(out_status, 'no_location'),
           out_reason = COALESCE(out_reason, 'Clocked out by the office.')
       WHERE id = ?`,
    ).run(punch.id);
  }
  const weekEnding = weekEndingForDate(punchLocalDate({ clock_in_at: clockInAt, time_zone: timeZoneForProject(db, punch.project_id) }));
  const punches = attachTimeZones(db, db.prepare("SELECT * FROM punches WHERE employee_id = ?").all(punch.employee_id));
  const summary = summarizeWithLunch(db, punch.employee_id, punches, weekEnding);
  return {
    punchId: punch.id,
    hours,
    weekEnding,
    weeklyRegular: summary.regular,
    weeklyOvertime: summary.overtime,
    weeklyTotal: summary.total,
  };
}

export function correctPunch(db, args) {
  return punchCorrect(db, args);
}

async function runCommand(db, command, args) {
  if (command === "employee.create") return employeeCreate(db, args);
  if (command === "employee.update") return employeeUpdate(db, args);
  if (command === "employee.set_pay_rate") return setPayRate(db, args);
  if (command === "punch.correct") return punchCorrect(db, args);
  throw httpError(400, "Unknown command.");
}

export async function handleAgentCommand(db, req) {
  const now = new Date();
  const body = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : null;
  const command = body && typeof body.command === "string" ? body.command : null;
  const args = body && body.args && typeof body.args === "object" && !Array.isArray(body.args) ? body.args : null;
  const tokenRow = findAgentToken(db, bearerToken(req));
  const acceptedAuth = acceptAgentToken(db, tokenRow);
  const accepted = acceptedAuth?.row || null;
  const rateKey = accepted ? `token:${accepted.id}` : `ip:${clientKeyFromRequest(req)}`;

  const finish = (status, message, payload) => {
    writeAudit(db, {
      now,
      token: tokenRow,
      command,
      args: body ? body.args : null,
      result: status >= 400 ? "error" : "ok",
      message: status >= 400 ? message : payload?.id || payload?.punchId || payload?.employeeId || "ok",
    });
    if (status === 429) return { status, retryAfter: 60, body: { error: message } };
    if (status >= 400) return { status, body: { error: message } };
    return { status, body: { ok: true, ...payload } };
  };

  if (!allowAgentCall(rateKey, now.getTime())) {
    return finish(429, "Too many agent requests. Try again in a minute.");
  }
  if (!accepted) return finish(401, "Agent token required.");
  db.prepare("UPDATE agent_tokens SET last_used_at = ? WHERE id = ?").run(now.toISOString(), accepted.id);

  if (!body || Object.keys(body).some((key) => key !== "command" && key !== "args")) {
    return finish(400, "Body must be command and args.");
  }
  if (!Object.hasOwn(COMMANDS, command)) return finish(400, "Unknown command.");
  if (!args) return finish(400, "args must be an object.");

  try {
    if (command === "employee.set_pay_rate") {
      const creator = acceptedAuth?.creator;
      if (creator) denyUnlessSuperAdmin(creator);
    }
    const payload = await runCommand(db, command, args);
    return finish(200, null, payload);
  } catch (error) {
    if (error.status) return finish(error.status, error.message);
    if (error instanceof Error && !error.code) return finish(400, error.message);
    throw error;
  }
}

function labelOrReject(label) {
  try {
    return cleanName(label, "Label");
  } catch (error) {
    throw httpError(400, error.message);
  }
}

function tokenActor(options) {
  if (options.actor) return options.actor;
  if (options.employee) return adminActor(options.employee);
  return "cli";
}

function employeeId(options, field) {
  const fromEmployee = options.employee?.id;
  if (typeof fromEmployee === "string" && fromEmployee) return fromEmployee;
  const direct = options[field];
  return typeof direct === "string" && direct ? direct : null;
}

export function createAgentToken(db, label, options = {}) {
  const cleaned = labelOrReject(label);
  const id = crypto.randomUUID();
  const token = crypto.randomBytes(32).toString("base64url");
  const createdAt = new Date().toISOString();
  const createdBy = employeeId(options, "createdBy");
  db.transaction(() => {
    db.prepare(
      `INSERT INTO agent_tokens (id, label, token_hash, created_at, last_used_at, revoked_at, created_by)
       VALUES (?, ?, ?, ?, NULL, NULL, ?)`,
    ).run(id, cleaned, hashToken(token), createdAt, createdBy);
    recordAdminAudit(db, {
      actor: tokenActor(options),
      action: "api_key.create",
      targetType: "api_key",
      targetId: id,
      after: { label: cleaned },
    });
  })();
  return { id, label: cleaned, token, createdAt };
}

export function revokeAgentToken(db, id, options = {}) {
  if (typeof id !== "string" || !id.trim()) throw httpError(400, "Provide --id.");
  const row = db.prepare("SELECT id, label, revoked_at FROM agent_tokens WHERE id = ?").get(id.trim());
  if (!row) throw httpError(404, "No agent token with that id.");
  if (row.revoked_at) return { id: row.id, label: row.label, revokedAt: row.revoked_at, already: true };
  const revokedAt = new Date().toISOString();
  const revokedBy = employeeId(options, "revokedBy");
  db.transaction(() => {
    db.prepare("UPDATE agent_tokens SET revoked_at = ?, revoked_by = ? WHERE id = ?").run(revokedAt, revokedBy, row.id);
    recordAdminAudit(db, {
      actor: tokenActor(options),
      action: "api_key.revoke",
      targetType: "api_key",
      targetId: row.id,
      before: { label: row.label, status: "active" },
      after: { label: row.label, status: "revoked" },
    });
  })();
  return { id: row.id, label: row.label, revokedAt, already: false };
}

function creatorText(name, username) {
  if (!name) return null;
  return username ? `${name} (${username})` : name;
}

export function listApiKeys(db) {
  return db
    .prepare(
      `SELECT t.id, t.label, t.created_at, t.last_used_at, t.revoked_at,
              c.display_name AS created_by_name, c.username AS created_by_username
       FROM agent_tokens t
       LEFT JOIN employees c ON c.id = t.created_by
       ORDER BY t.created_at DESC`,
    )
    .all()
    .map((row) => ({
      id: row.id,
      label: row.label,
      createdBy: creatorText(row.created_by_name, row.created_by_username),
      createdAt: row.created_at,
      lastUsedAt: row.last_used_at,
      status: row.revoked_at ? "revoked" : "active",
    }));
}

/**
 * A revoked key is rejected. A key with a creator is also rejected while that
 * admin is deactivated, and accepted again when they are active. The row is
 * not revoked. A key with no creator stays accepted.
 */
function acceptAgentToken(db, row) {
  if (!row || row.revoked_at) return null;
  if (!row.created_by) return { row, creator: null };
  const creator = db
    .prepare("SELECT id, username, display_name, role, active FROM employees WHERE id = ?")
    .get(row.created_by);
  if (!creator || !isOfficeAdmin(creator.role) || creator.active !== 1) return null;
  return { row, creator };
}

/**
 * A live API key acts as the admin who created it.
 * The audit actor for that request is "API key: <label>".
 * Revoked, unknown, and paused keys return null. The raw key is never returned.
 */
export function adminFromAgentToken(db, raw) {
  const accepted = acceptAgentToken(db, findAgentToken(db, raw));
  if (!accepted) return null;
  const { row, creator } = accepted;
  db.prepare("UPDATE agent_tokens SET last_used_at = ? WHERE id = ?").run(new Date().toISOString(), row.id);
  return {
    id: row.id,
    label: row.label,
    employee: {
      id: creator ? creator.id : null,
      username: creator ? creator.username : "",
      name: creator ? creator.display_name : `API key: ${row.label}`,
      role: creator ? creator.role : "superadmin",
      apiKeyLabel: row.label,
    },
  };
}

export function listAgentTokens(db) {
  return db
    .prepare(
      `SELECT id, label, created_at, last_used_at, revoked_at
       FROM agent_tokens ORDER BY created_at DESC`,
    )
    .all();
}

export function listAgentAudit(db, limit = 50) {
  const capped = Math.min(Math.max(Number(limit) || 50, 1), 500);
  return db
    .prepare(
      `SELECT created_at, central_time, token_label, command, result, message, args_json
       FROM agent_audit ORDER BY id DESC LIMIT ?`,
    )
    .all(capped);
}
