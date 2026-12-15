import crypto from "node:crypto";
import { adminActor, recordAdminAudit } from "./audit.js";
import { projectLabel } from "./labels.js";
import { addDays, chicagoDate, weekStartMonday, zonedParts } from "./time.js";

const FALLBACK_USERNAMES = ["p.mireles", "k.posadas"];

function httpError(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function wallClock(iso) {
  if (!iso) return "";
  const parts = zonedParts(iso);
  const month = String(parts.month).padStart(2, "0");
  const day = String(parts.day).padStart(2, "0");
  const hour = String(parts.hour).padStart(2, "0");
  const minute = String(parts.minute).padStart(2, "0");
  return `${parts.year}-${month}-${day}T${hour}:${minute}`;
}

/**
 * Job label for the mailbox: company name and site address, plus the site name.
 * A project name that is a purchase order is left off. There is no PO field.
 */
export function mailboxJobLabel({ name, companyName, companyAddress, companyCity }) {
  const raw = typeof name === "string" ? name.trim() : "";
  const site = /^(?:po\b|p\.o\b|purchase order\b)/i.test(raw) ? "" : raw;
  const address = [companyAddress, companyCity]
    .map((part) => (typeof part === "string" ? part.trim() : ""))
    .filter(Boolean)
    .join(", ");
  const company = typeof companyName === "string" ? companyName.trim() : "";
  if (!site) {
    if (company && address) return `${company}, ${address}`;
    return company || address;
  }
  return projectLabel({ name: site, companyName: company, companyAddress, companyCity });
}

function fallbackAdmin(db) {
  for (const username of FALLBACK_USERNAMES) {
    const row = db
      .prepare(
        `SELECT display_name, username FROM employees
         WHERE username = ? COLLATE NOCASE AND role = 'admin' AND active = 1`,
      )
      .get(username);
    if (row) return { name: row.display_name, username: row.username };
  }
  return null;
}

function responsibleAdmin(row, fallback) {
  if (row.owner_id) {
    if (!row.owner_name) return null;
    return { name: row.owner_name, username: row.owner_username };
  }
  return fallback;
}

function weekPunches(db, employeeId, projectId, weekEnding) {
  const weekStart = weekStartMonday(weekEnding);
  const rangeStart = `${addDays(weekEnding, -8)}T00:00:00.000Z`;
  const rangeEnd = `${addDays(weekEnding, 2)}T00:00:00.000Z`;
  const rows = db
    .prepare(
      `SELECT id, clock_in_at, clock_out_at, hours
       FROM punches
       WHERE employee_id = ? AND project_id = ? AND clock_out_at IS NOT NULL
         AND clock_in_at >= ? AND clock_in_at < ?
       ORDER BY clock_in_at, id`,
    )
    .all(employeeId, projectId, rangeStart, rangeEnd);
  return rows
    .filter((row) => {
      const date = chicagoDate(row.clock_in_at);
      return date >= weekStart && date <= weekEnding;
    })
    .map((row) => ({
      id: row.id,
      clockInAt: row.clock_in_at,
      clockOutAt: row.clock_out_at,
      clockInWall: wallClock(row.clock_in_at),
      clockOutWall: wallClock(row.clock_out_at),
      hours: row.hours,
    }));
}

export function addMailboxItem(
  db,
  { kind, employeeId, projectId, weekEnding, actorName, note, createdAt, foremanName },
) {
  const id = crypto.randomUUID();
  const foreman = typeof foremanName === "string" ? foremanName.replace(/\s+/g, " ").trim().slice(0, 80) : "";
  db.prepare(
    `INSERT INTO mailbox_items (
       id, kind, status, employee_id, project_id, week_ending, actor_name, note, created_at, foreman_name
     ) VALUES (?, ?, 'open', ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    kind,
    employeeId,
    projectId,
    weekEnding,
    String(actorName || "").slice(0, 200),
    note,
    createdAt,
    foreman || null,
  );
  return id;
}

function loadItem(db, id) {
  return (
    db
      .prepare(
        `SELECT m.*, e.display_name AS worker_name
         FROM mailbox_items m
         JOIN employees e ON e.id = m.employee_id
         WHERE m.id = ?`,
      )
      .get(id) || null
  );
}

export function listMailbox(db) {
  const fallback = fallbackAdmin(db);
  const rows = db
    .prepare(
      `SELECT m.id, m.kind, m.status, m.week_ending, m.actor_name, m.note, m.created_at,
              m.employee_id, m.project_id,
              e.display_name AS worker_name,
              pr.name AS project_name, pr.owner_id,
              owner.display_name AS owner_name, owner.username AS owner_username,
              c.name AS company_name, c.address AS company_address, c.city AS company_city
       FROM mailbox_items m
       JOIN employees e ON e.id = m.employee_id
       JOIN projects pr ON pr.id = m.project_id
       LEFT JOIN employees owner ON owner.id = pr.owner_id
       LEFT JOIN companies c ON c.id = pr.company_id
       ORDER BY m.created_at DESC, m.id DESC`,
    )
    .all();
  return {
    items: rows.map((row) => {
      const responsible = responsibleAdmin(row, fallback);
      return {
        id: row.id,
        kind: row.kind,
        status: row.status,
        workerName: row.worker_name,
        projectName: mailboxJobLabel({
          name: row.project_name,
          companyName: row.company_name,
          companyAddress: row.company_address,
          companyCity: row.company_city,
        }),
        weekEnding: row.week_ending,
        weekStart: weekStartMonday(row.week_ending),
        actorName: row.actor_name,
        note: row.note,
        createdAt: row.created_at,
        responsible,
        punches: weekPunches(db, row.employee_id, row.project_id, row.week_ending),
      };
    }),
  };
}

export function openMailboxItem(db, admin, id, now = new Date()) {
  const item = loadItem(db, id);
  if (!item) throw httpError(404, "Mailbox item not found.");
  recordAdminAudit(db, {
    actor: adminActor(admin),
    action: "mailbox.open",
    targetType: "mailbox",
    targetId: item.id,
    before: null,
    after: { name: item.worker_name, weekEnding: item.week_ending, status: item.status },
    now,
  });
  return { id: item.id, weekEnding: item.week_ending };
}

export function handleMailboxItem(db, admin, id, now = new Date()) {
  const item = loadItem(db, id);
  if (!item) throw httpError(404, "Mailbox item not found.");
  if (item.status === "handled") throw httpError(409, "This item is already handled.");
  const handledAt = now.toISOString();
  const handledBy = admin?.name || admin?.username || "cli";
  const actor = adminActor(admin);
  db.transaction(() => {
    const changed = db
      .prepare(
        `UPDATE mailbox_items
         SET status = 'handled', handled_at = ?, handled_by = ?
         WHERE id = ? AND status = 'open'`,
      )
      .run(handledAt, handledBy, item.id);
    if (changed.changes !== 1) throw httpError(409, "This item is already handled.");
    recordAdminAudit(db, {
      actor,
      action: "mailbox.handle",
      targetType: "mailbox",
      targetId: item.id,
      before: { name: item.worker_name, status: "open" },
      after: { name: item.worker_name, status: "handled" },
      now,
    });
  })();
  return { id: item.id, status: "handled", handledAt };
}
