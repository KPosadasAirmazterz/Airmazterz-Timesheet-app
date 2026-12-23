import crypto from "node:crypto";
import { correctWorkerPunch } from "./admin.js";
import { adminActor, recordAdminAudit } from "./audit.js";
import { hoursBetween, summarizePunches } from "./hours.js";
import { snapToSunday } from "./time.js";
import { mapPunch } from "./timesheet.js";
import { attachTimeZones, punchLocalDate, timeZoneForProject } from "./timezone.js";

function httpError(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function officeNote(value) {
  if (value == null || value === "") return "Office time adjustment";
  if (typeof value !== "string") throw httpError(400, "Note must be 500 characters or fewer.");
  const cleaned = value.replace(/\s+/g, " ").trim();
  if (cleaned.length > 500) throw httpError(400, "Note must be 500 characters or fewer.");
  return cleaned || "Office time adjustment";
}

function parseInstant(value, label) {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) {
    throw httpError(400, `${label} must be a date and time.`);
  }
  return new Date(value).toISOString();
}

function punchRow(db, id) {
  return db
    .prepare(
      `SELECT p.*, pr.name AS project_name, e.display_name AS worker_name
       FROM punches p
       JOIN projects pr ON pr.id = p.project_id
       JOIN employees e ON e.id = p.employee_id
       WHERE p.id = ?`,
    )
    .get(id);
}

function overlappingPunch(db, employeeId, clockInAt, clockOutAt, ignoreId) {
  return db
    .prepare(
      `SELECT id FROM punches
       WHERE employee_id = ?
         AND id != ?
         AND clock_in_at < ?
         AND (clock_out_at IS NULL OR clock_out_at > ?)
       LIMIT 1`,
    )
    .get(employeeId, ignoreId || "", clockOutAt || "9999-12-31T23:59:59.999Z", clockInAt);
}

function markOfficeClockOut(db, punchId) {
  db.prepare(
    `UPDATE punches
     SET out_status = COALESCE(out_status, 'no_location'),
         out_reason = COALESCE(out_reason, 'Clocked out by the office.')
     WHERE id = ? AND clock_out_at IS NOT NULL`,
  ).run(punchId);
}

export function editWorkerPunch(db, admin, punchId, body, now = new Date()) {
  const punch = punchRow(db, punchId);
  if (!punch) throw httpError(404, "Punch not found.");
  const note = officeNote(body?.note ?? body?.reason);
  const clockInAt = body?.clockInAt == null || body?.clockInAt === "" ? punch.clock_in_at : parseInstant(body.clockInAt, "Clock in");
  let clockOutAt = punch.clock_out_at;
  if (body?.clockOutAt != null && body.clockOutAt !== "") {
    clockOutAt = parseInstant(body.clockOutAt, "Clock out");
  }
  if (clockOutAt && Date.parse(clockOutAt) <= Date.parse(clockInAt)) {
    throw httpError(400, "Clock out must be after clock in.");
  }
  if (overlappingPunch(db, punch.employee_id, clockInAt, clockOutAt, punch.id)) {
    throw httpError(400, "Those times overlap another punch for this worker.");
  }
  const result = correctWorkerPunch(
    db,
    admin,
    punchId,
    {
      clockInAt,
      clockOutAt: clockOutAt || undefined,
      reason: note,
    },
    now,
  );
  if (!punch.clock_out_at && clockOutAt) markOfficeClockOut(db, punchId);
  return { ...result, punch: mapPunch(punchRow(db, punchId)) };
}

export function clockOutWorkerPunch(db, admin, punchId, body, now = new Date()) {
  const punch = punchRow(db, punchId);
  if (!punch) throw httpError(404, "Punch not found.");
  if (punch.clock_out_at) throw httpError(400, "This worker is already clocked out.");
  const clockOutAt = body?.clockOutAt ? parseInstant(body.clockOutAt, "Clock out") : now.toISOString();
  return editWorkerPunch(db, admin, punchId, { clockInAt: punch.clock_in_at, clockOutAt, note: body?.note ?? body?.reason }, now);
}

export function addMissedPunch(db, admin, body, now = new Date()) {
  const employeeId = typeof body?.employeeId === "string" ? body.employeeId.trim() : "";
  if (!employeeId) throw httpError(400, "Choose a worker.");
  const worker = db
    .prepare("SELECT id, display_name, assigned_project_id, active, role FROM employees WHERE id = ?")
    .get(employeeId);
  if (!worker || worker.role !== "employee" || worker.active !== 1) {
    throw httpError(400, "Choose an active worker.");
  }
  const projectId =
    typeof body?.projectId === "string" && body.projectId.trim()
      ? body.projectId.trim()
      : worker.assigned_project_id;
  if (!projectId) throw httpError(400, "Choose a job site.");
  const project = db.prepare("SELECT id, name, active FROM projects WHERE id = ?").get(projectId);
  if (!project) throw httpError(400, "Job site not found.");

  const clockInAt = parseInstant(body?.clockInAt, "Clock in");
  const clockOutAt = parseInstant(body?.clockOutAt, "Clock out");
  if (Date.parse(clockOutAt) <= Date.parse(clockInAt)) {
    throw httpError(400, "Clock out must be after clock in.");
  }
  if (overlappingPunch(db, worker.id, clockInAt, clockOutAt, "")) {
    throw httpError(400, "Those times overlap another punch for this worker.");
  }

  const note = officeNote(body?.note ?? body?.reason);
  const hours = hoursBetween(clockInAt, clockOutAt);
  const id = crypto.randomUUID();
  const weekEnding = snapToSunday(punchLocalDate({ clock_in_at: clockInAt, time_zone: timeZoneForProject(db, project.id) }));
  db.transaction(() => {
    db.prepare(
      `INSERT INTO punches (
         id, employee_id, project_id, clock_in_at, clock_out_at, hours,
         in_status, in_reason, out_status, out_reason,
         original_clock_in_at, original_clock_out_at, correction_reason, corrected_at
       ) VALUES (?, ?, ?, ?, ?, ?, 'no_location', 'Added by the office.', 'no_location', 'Added by the office.', ?, ?, ?, ?)`,
    ).run(id, worker.id, project.id, clockInAt, clockOutAt, hours, clockInAt, clockOutAt, note, now.toISOString());
    recordAdminAudit(db, {
      actor: adminActor(admin),
      action: "punch.add",
      targetType: "punch",
      targetId: id,
      before: null,
      after: {
        name: worker.display_name,
        clockInAt,
        clockOutAt,
        hours,
        reason: note,
      },
      now,
    });
  })();

  const punches = attachTimeZones(db, db.prepare("SELECT * FROM punches WHERE employee_id = ?").all(worker.id));
  const summary = summarizePunches(punches, weekEnding);
  return {
    punch: mapPunch(punchRow(db, id)),
    hours,
    weekEnding,
    weeklyRegular: summary.regular,
    weeklyOvertime: summary.overtime,
    weeklyTotal: summary.total,
  };
}
