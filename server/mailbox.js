import crypto from "node:crypto";
import { adminActor, recordAdminAudit } from "./audit.js";
import { siteCheck } from "./geofence.js";
import { projectLabel } from "./labels.js";
import { mapPunch } from "./timesheet.js";
import { openPin } from "./pin-store.js";
import { addDays, chicagoDate, dateInWeek, weekStartForEnding, zonedParts } from "./time.js";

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
         WHERE username = ? COLLATE NOCASE AND role IN ('admin', 'superadmin') AND active = 1`,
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
  const weekStart = weekStartForEnding(weekEnding);
  const rangeStart = `${addDays(weekEnding, -8)}T00:00:00.000Z`;
  const rangeEnd = `${addDays(weekEnding, 2)}T00:00:00.000Z`;
  const rows = db
    .prepare(
      `SELECT p.id, p.employee_id, p.project_id, p.clock_in_at, p.clock_out_at, p.hours,
              p.in_status, p.in_reason, p.in_lat, p.in_lng, p.in_accuracy, p.in_captured_at,
              p.out_status, p.out_reason, p.out_lat, p.out_lng, p.out_accuracy, p.out_captured_at,
              p.in_address,
              pr.name AS project_name,
              c.site_lat, c.site_lng, c.geofence_radius_ft
       FROM punches p
       JOIN projects pr ON pr.id = p.project_id
       LEFT JOIN companies c ON c.id = pr.company_id
       WHERE p.employee_id = ? AND p.project_id = ? AND p.clock_out_at IS NOT NULL
         AND p.clock_in_at >= ? AND p.clock_in_at < ?
       ORDER BY p.clock_in_at, p.id`,
    )
    .all(employeeId, projectId, rangeStart, rangeEnd);
  return rows
    .filter((row) => {
      const date = chicagoDate(row.clock_in_at);
      return dateInWeek(date, weekEnding);
    })
    .map((row) => {
      const mapped = mapPunch(row);
      return {
        id: row.id,
        clockInAt: row.clock_in_at,
        clockOutAt: row.clock_out_at,
        clockInWall: wallClock(row.clock_in_at),
        clockOutWall: wallClock(row.clock_out_at),
        hours: row.hours,
        clockInLocation: mapped.clockInLocation,
        clockOutLocation: mapped.clockOutLocation,
        clockInAddress: mapped.clockInAddress,
        clockInSite: siteCheck(mapped.clockInLocation, row),
        clockOutSite: siteCheck(mapped.clockOutLocation, row),
      };
    });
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

export function addSignupNotice(db, { name, phone, username, employeeId, applicationId, createdAt, stage = "packet" }) {
  const id = crypto.randomUUID();
  const kind = stage === "signup" || stage === "w9" ? stage : "packet";
  db.prepare(
    `INSERT INTO signup_notices (
       id, status, employee_id, application_id, subject_name, phone, username, created_at, stage
     ) VALUES (?, 'open', ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    employeeId,
    applicationId,
    String(name || "").slice(0, 200),
    String(phone || "").slice(0, 40),
    String(username || "").slice(0, 40),
    createdAt,
    kind,
  );
  return id;
}

export function pendingApprovals(db) {
  const rows = db
    .prepare(
      `SELECT a.id AS application_id, e.display_name AS name, e.username
       FROM employees e
       JOIN applications a ON a.pending_employee_id = e.id
       WHERE e.role = 'employee' AND e.pending_approval = 1
       ORDER BY e.created_at ASC, e.id ASC`,
    )
    .all();
  return {
    count: rows.length,
    applicants: rows.map((row) => ({
      applicationId: row.application_id,
      name: row.name,
      username: row.username,
    })),
  };
}

export function closeSignupNotices(db, employeeId, handledBy, now = new Date()) {
  db.prepare(
    `UPDATE signup_notices
     SET status = 'handled', handled_at = ?, handled_by = ?
     WHERE employee_id = ? AND status = 'open'`,
  ).run(now.toISOString(), String(handledBy || "").slice(0, 80), employeeId);
}

export function addPinNotice(db, { name, role, companyName, pinCiphertext, createdAt }) {
  const id = crypto.randomUUID();
  db.prepare(
    `INSERT INTO pin_notices (
       id, status, subject_name, role_label, company_name, pin_ciphertext, created_at
     ) VALUES (?, 'open', ?, ?, ?, ?, ?)`,
  ).run(
    id,
    String(name || "").slice(0, 200),
    String(role || "").slice(0, 40),
    String(companyName || "No company").slice(0, 200),
    pinCiphertext,
    createdAt,
  );
  return id;
}

function listSignupNotices(db) {
  const rows = db
    .prepare(
      `SELECT id, status, subject_name, phone, username, application_id, created_at, stage
       FROM signup_notices
       ORDER BY created_at DESC, id DESC`,
    )
    .all();
  return rows.map((row) => ({
    id: row.id,
    kind: "signup",
    status: row.status,
    name: row.subject_name,
    phone: row.phone,
    username: row.username,
    applicationId: row.application_id,
    stage: row.stage || "packet",
    createdAt: row.created_at,
    actorName: row.subject_name,
  }));
}

function listPinNotices(db) {
  const rows = db
    .prepare(
      `SELECT id, status, subject_name, role_label, company_name, pin_ciphertext, created_at
       FROM pin_notices
       ORDER BY created_at DESC, id DESC`,
    )
    .all();
  return rows.map((row) => {
    let pin = "";
    try {
      pin = openPin(row.pin_ciphertext) || "";
    } catch {
      pin = "";
    }
    return {
      id: row.id,
      kind: "pin",
      status: row.status,
      name: row.subject_name,
      role: row.role_label,
      companyName: row.company_name,
      pin,
      createdAt: row.created_at,
      actorName: row.subject_name,
    };
  });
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
  const items = rows.map((row) => {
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
        weekStart: weekStartForEnding(row.week_ending),
        actorName: row.actor_name,
        note: row.note,
        createdAt: row.created_at,
        responsible,
        punches: weekPunches(db, row.employee_id, row.project_id, row.week_ending),
      };
    });
  items.push(...listPinNotices(db), ...listSignupNotices(db));
  items.sort((left, right) => {
    if (left.createdAt === right.createdAt) return String(right.id).localeCompare(String(left.id));
    return left.createdAt < right.createdAt ? 1 : -1;
  });
  return { items };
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

function handleSignupNotice(db, admin, notice, now) {
  if (notice.status === "handled") throw httpError(409, "This item is already handled.");
  const handledAt = now.toISOString();
  const handledBy = admin?.name || admin?.username || "cli";
  const actor = adminActor(admin);
  db.transaction(() => {
    const changed = db
      .prepare(
        `UPDATE signup_notices
         SET status = 'handled', handled_at = ?, handled_by = ?
         WHERE id = ? AND status = 'open'`,
      )
      .run(handledAt, handledBy, notice.id);
    if (changed.changes !== 1) throw httpError(409, "This item is already handled.");
    recordAdminAudit(db, {
      actor,
      action: "mailbox.handle",
      targetType: "mailbox",
      targetId: notice.id,
      before: { name: notice.subject_name, status: "open" },
      after: { name: notice.subject_name, status: "handled" },
      now,
    });
  })();
  return { id: notice.id, status: "handled", handledAt };
}

function handlePinNotice(db, admin, notice, now) {
  if (notice.status === "handled") throw httpError(409, "This item is already handled.");
  const handledAt = now.toISOString();
  const handledBy = admin?.name || admin?.username || "cli";
  const actor = adminActor(admin);
  db.transaction(() => {
    const changed = db
      .prepare(
        `UPDATE pin_notices
         SET status = 'handled', handled_at = ?, handled_by = ?
         WHERE id = ? AND status = 'open'`,
      )
      .run(handledAt, handledBy, notice.id);
    if (changed.changes !== 1) throw httpError(409, "This item is already handled.");
    recordAdminAudit(db, {
      actor,
      action: "mailbox.handle",
      targetType: "mailbox",
      targetId: notice.id,
      before: { name: notice.subject_name, status: "open" },
      after: { name: notice.subject_name, status: "handled" },
      now,
    });
  })();
  return { id: notice.id, status: "handled", handledAt };
}

export function handleMailboxItem(db, admin, id, now = new Date()) {
  const item = loadItem(db, id);
  if (!item) {
    const notice = db.prepare("SELECT id, status, subject_name FROM pin_notices WHERE id = ?").get(id);
    if (notice) return handlePinNotice(db, admin, notice, now);
    const signup = db.prepare("SELECT id, status, subject_name FROM signup_notices WHERE id = ?").get(id);
    if (!signup) throw httpError(404, "Mailbox item not found.");
    return handleSignupNotice(db, admin, signup, now);
  }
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
