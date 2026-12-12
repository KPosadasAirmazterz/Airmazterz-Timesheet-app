import crypto from "node:crypto";
import { emptyDays, hoursBetween, summarizePunches } from "./hours.js";
import { projectLabel } from "./labels.js";
import { normalizeLocation } from "./location.js";
import { addDays, chicagoDate, isValidISODate, todayChicago, weekEndingForInstant, weekStartMonday } from "./time.js";

function httpError(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function cleanRequired(value, label, max) {
  if (typeof value !== "string") throw httpError(400, `${label} is required.`);
  const cleaned = value.replace(/\s+/g, " ").trim();
  if (!cleaned) throw httpError(400, `${label} is required.`);
  if (cleaned.length > max) throw httpError(400, `${label} must be ${max} characters or fewer.`);
  return cleaned;
}

function mapLocation(status, reason, latitude, longitude, accuracy, capturedAt) {
  if (!status) return null;
  return {
    status,
    reason: reason || null,
    latitude,
    longitude,
    accuracy,
    capturedAt: capturedAt || null,
  };
}

export function mapPunch(row) {
  return {
    id: row.id,
    employeeId: row.employee_id,
    projectId: row.project_id,
    projectName: row.project_name,
    clockInAt: row.clock_in_at,
    clockOutAt: row.clock_out_at,
    hours: row.hours,
    clockInLocation: mapLocation(
      row.in_status,
      row.in_reason,
      row.in_lat,
      row.in_lng,
      row.in_accuracy,
      row.in_captured_at,
    ),
    clockOutLocation: row.clock_out_at
      ? mapLocation(row.out_status, row.out_reason, row.out_lat, row.out_lng, row.out_accuracy, row.out_captured_at)
      : null,
  };
}

const PUNCH_SELECT = `
  SELECT p.*, pr.name AS project_name
  FROM punches p
  JOIN projects pr ON pr.id = p.project_id
`;

function punchById(db, id) {
  return db.prepare(`${PUNCH_SELECT} WHERE p.id = ?`).get(id);
}

function openPunchRow(db, employeeId) {
  return db
    .prepare(
      `${PUNCH_SELECT}
       WHERE p.employee_id = ? AND p.clock_out_at IS NULL
       ORDER BY p.clock_in_at DESC
       LIMIT 1`,
    )
    .get(employeeId);
}

function inThisWeek(row, weekStart, weekEnding) {
  if (!row) return false;
  const date = chicagoDate(row.clock_in_at);
  return date >= weekStart && date <= weekEnding;
}

function cleanForeman(value) {
  if (typeof value !== "string") return null;
  const cleaned = value.replace(/\s+/g, " ").trim();
  return cleaned || null;
}

/** The worker's own assignment. Client week, project, and foreman values are never read. */
export function workerAssignment(db, employeeId) {
  const row = db
    .prepare(
      `SELECT e.assigned_project_id AS project_id,
              e.assigned_foreman AS foreman,
              p.name AS project_name,
              p.po_number, p.label_mode, p.active AS project_active,
              c.name AS company_name, c.address AS company_address, c.city AS company_city
       FROM employees e
       LEFT JOIN projects p ON p.id = e.assigned_project_id
       LEFT JOIN companies c ON c.id = p.company_id
       WHERE e.id = ?`,
    )
    .get(employeeId);
  const project =
    row?.project_id && row.project_name && row.project_active === 1
      ? {
          id: row.project_id,
          name: projectLabel({
            name: row.project_name,
            poNumber: row.po_number,
            labelMode: row.label_mode,
            companyName: row.company_name,
            companyAddress: row.company_address,
            companyCity: row.company_city,
          }),
        }
      : null;
  return { project, foreman: cleanForeman(row?.foreman) };
}

export function weekPayload(db, employeeId) {
  const ending = weekEndingForInstant(new Date());
  const weekStart = weekStartMonday(ending);
  const assignment = workerAssignment(db, employeeId);
  const project = assignment.project;
  const openRow = openPunchRow(db, employeeId);
  const openPunch = openRow
    ? { ...mapPunch(openRow), inThisWeek: inThisWeek(openRow, weekStart, ending) }
    : null;

  const base = {
    weekEnding: ending,
    weekStart,
    timeZone: "America/Chicago",
    projectId: project?.id ?? null,
    projectName: project?.name ?? null,
    foreman: assignment.foreman,
    days: emptyDays(weekStart),
    regular: 0,
    overtime: 0,
    total: 0,
    punches: [],
    openPunch,
    submission: null,
  };

  if (!project) return base;

  // Wide UTC bounds, then Central Time dates decide what is actually in the week.
  const rangeStart = `${addDays(ending, -8)}T00:00:00.000Z`;
  const rangeEnd = `${addDays(ending, 2)}T00:00:00.000Z`;
  const rows = db
    .prepare(
      `${PUNCH_SELECT}
       WHERE p.employee_id = ?
         AND p.clock_out_at IS NOT NULL
         AND p.clock_in_at >= ?
         AND p.clock_in_at < ?
       ORDER BY p.clock_in_at DESC`,
    )
    .all(employeeId, rangeStart, rangeEnd);

  const summary = summarizePunches(rows, ending, project.id);
  const visible = rows
    .filter((row) => row.project_id === project.id && inThisWeek(row, weekStart, ending))
    .map(mapPunch);
  const submission = db
    .prepare(
      `SELECT id, submitted_at, foreman, signature, regular_hours, overtime_hours, total_hours,
              approved_at, approved_company_name, approved_admin_name
       FROM timesheets
       WHERE employee_id = ? AND project_id = ? AND week_ending = ?`,
    )
    .get(employeeId, project.id, ending);
  const flag = submission
    ? null
    : db
        .prepare(
          `SELECT company_name, note, flagged_at, kind
           FROM timesheet_flags
           WHERE employee_id = ? AND project_id = ? AND week_ending = ?`,
        )
        .get(employeeId, project.id, ending);

  const reset = submission
    ? null
    : db
        .prepare(
          `SELECT created_at FROM hour_resets
           WHERE employee_id = ? AND project_id = ? AND week_ending = ?`,
        )
        .get(employeeId, project.id, ending);

  return {
    ...base,
    projectId: project.id,
    days: summary.days,
    regular: summary.regular,
    overtime: summary.overtime,
    total: summary.total,
    punches: visible.map((punch) => ({ ...punch, projectName: project.name })),
    flag: flag
      ? { companyName: flag.company_name, note: flag.note, flaggedAt: flag.flagged_at, kind: flag.kind || "flag" }
      : null,
    reset: reset ? { at: reset.created_at } : null,
    submission: submission
      ? {
          id: submission.id,
          submittedAt: submission.submitted_at,
          foreman: submission.foreman,
          signature: submission.signature,
          regular: submission.regular_hours,
          overtime: submission.overtime_hours,
          total: submission.total_hours,
          approvedAt: submission.approved_at,
          approvedBy: submission.approved_company_name || submission.approved_admin_name,
        }
      : null,
  };
}

export function clock(db, employee, body) {
  const action = body?.action;
  if (action !== "in" && action !== "out") throw httpError(400, "Action must be in or out.");
  const location = normalizeLocation(body?.location);

  const punchId = db.transaction(() => {
    const open = db
      .prepare("SELECT id, clock_in_at FROM punches WHERE employee_id = ? AND clock_out_at IS NULL LIMIT 1")
      .get(employee.id);

    if (action === "in") {
      if (open) throw httpError(400, "You are already clocked in.");
      const project = workerAssignment(db, employee.id).project;
      if (!project) throw httpError(400, "No project assigned yet. Contact the office.");
      const id = crypto.randomUUID();
      const now = new Date().toISOString();
      db.prepare(
        `INSERT INTO punches (
           id, employee_id, project_id, clock_in_at, clock_out_at, hours,
           in_status, in_reason, in_lat, in_lng, in_accuracy, in_captured_at
         ) VALUES (?, ?, ?, ?, NULL, NULL, ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        employee.id,
        project.id,
        now,
        location.status,
        location.reason,
        location.latitude,
        location.longitude,
        location.accuracy,
        location.capturedAt,
      );
      return id;
    }

    if (!open) throw httpError(400, "You are not clocked in.");
    const now = new Date().toISOString();
    const hours = hoursBetween(open.clock_in_at, now);
    db.prepare(
      `UPDATE punches SET
         clock_out_at = ?,
         hours = ?,
         out_status = ?,
         out_reason = ?,
         out_lat = ?,
         out_lng = ?,
         out_accuracy = ?,
         out_captured_at = ?
       WHERE id = ?`,
    ).run(
      now,
      hours,
      location.status,
      location.reason,
      location.latitude,
      location.longitude,
      location.accuracy,
      location.capturedAt,
      open.id,
    );
    return open.id;
  })();

  const punch = mapPunch(punchById(db, punchId));
  const labeled = workerAssignment(db, employee.id).project;
  if (labeled && punch.projectId === labeled.id) punch.projectName = labeled.name;
  return punch;
}

export function submitTimesheet(db, employee, body) {
  const weekEnding = weekEndingForInstant(new Date());
  const assignment = workerAssignment(db, employee.id);
  const project = assignment.project;
  if (!project) throw httpError(400, "No project assigned yet. Contact the office.");
  const foreman = assignment.foreman;
  if (!foreman) throw httpError(400, "No foreman assigned yet. Contact the office.");
  const signature = cleanRequired(body?.signature, "Signature", 80);
  let notes = "";
  if (body?.notes != null && body.notes !== "") {
    if (typeof body.notes !== "string") throw httpError(400, "Notes must be text.");
    notes = body.notes.replace(/\s+/g, " ").trim();
    if (notes.length > 2000) throw httpError(400, "Notes must be 2000 characters or fewer.");
  }
  const dateSubmitted = todayChicago(new Date());
  let signatureDate = dateSubmitted;
  if (body?.signatureDate) {
    if (!isValidISODate(body.signatureDate)) throw httpError(400, "Signature date is not a real date.");
    signatureDate = body.signatureDate;
  }

  return db.transaction(() => {
    const existing = db
      .prepare("SELECT id FROM timesheets WHERE employee_id = ? AND project_id = ? AND week_ending = ?")
      .get(employee.id, project.id, weekEnding);
    if (existing) {
      throw httpError(409, "A timesheet for this week and project was already submitted.");
    }

    const rangeStart = `${addDays(weekEnding, -8)}T00:00:00.000Z`;
    const rangeEnd = `${addDays(weekEnding, 2)}T00:00:00.000Z`;
    const rows = db
      .prepare(
        `SELECT * FROM punches
         WHERE employee_id = ? AND clock_out_at IS NOT NULL
           AND clock_in_at >= ? AND clock_in_at < ?`,
      )
      .all(employee.id, rangeStart, rangeEnd);
    const summary = summarizePunches(rows, weekEnding, project.id);
    if (summary.total <= 0) {
      throw httpError(400, "This week has no hours for that project. Clock in and out before submitting.");
    }

    const id = crypto.randomUUID();
    const submittedAt = new Date().toISOString();
    try {
      db.prepare(
        `INSERT INTO timesheets (
           id, employee_id, project_id, week_ending, foreman, notes, signature,
           signature_date, date_submitted, regular_hours, overtime_hours, total_hours,
           days_json, submitted_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        employee.id,
        project.id,
        weekEnding,
        foreman,
        notes,
        signature,
        signatureDate,
        dateSubmitted,
        summary.regular,
        summary.overtime,
        summary.total,
        JSON.stringify({ days: summary.days, punchIds: summary.punchIds }),
        submittedAt,
      );
    } catch (error) {
      if (String(error.code || "").startsWith("SQLITE_CONSTRAINT")) {
        throw httpError(409, "A timesheet for this week and project was already submitted.");
      }
      throw error;
    }
    db.prepare(
      "DELETE FROM timesheet_flags WHERE employee_id = ? AND project_id = ? AND week_ending = ?",
    ).run(employee.id, project.id, weekEnding);
    db.prepare(
      "DELETE FROM hour_resets WHERE employee_id = ? AND project_id = ? AND week_ending = ?",
    ).run(employee.id, project.id, weekEnding);

    return {
      id,
      submittedAt,
      weekEnding,
      projectId: project.id,
      projectName: project.name,
      foreman,
      notes,
      signature,
      signatureDate,
      dateSubmitted,
      days: summary.days,
      regular: summary.regular,
      overtime: summary.overtime,
      total: summary.total,
    };
  })();
}
