import crypto from "node:crypto";
import { correctWorkerPunch } from "./admin.js";
import { adminActor, recordAdminAudit } from "./audit.js";
import { emptyDays, hoursBetween, summarizePunches } from "./hours.js";
import { applyLunchToPunches, currentLunchSetting, summarizeWithLunch } from "./lunch.js";
import { addDays, dateInWeek, weekBounds, weekEndingForDate, weekEndingForInstant, weekStartForEnding } from "./time.js";
import { decryptString } from "./field-crypto.js";
import { mapPunch } from "./timesheet.js";
import { attachTimeZones, punchLocalDate, timeZoneForProject } from "./timezone.js";

function httpError(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function officeNote(value, { required = false } = {}) {
  if (value == null || value === "") {
    if (required) throw httpError(400, "A note is required.");
    return "Office time adjustment";
  }
  if (typeof value !== "string") throw httpError(400, "Note must be 500 characters or fewer.");
  const cleaned = value.replace(/\s+/g, " ").trim();
  if (cleaned.length > 500) throw httpError(400, "Note must be 500 characters or fewer.");
  if (!cleaned) {
    if (required) throw httpError(400, "A note is required.");
    return "Office time adjustment";
  }
  return cleaned;
}

function parseInstant(value, label) {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) {
    throw httpError(400, `${label} must be a date and time.`);
  }
  return new Date(value).toISOString();
}

const EARLIEST_PUNCH_MS = Date.parse("2000-01-01T00:00:00.000Z");
const FUTURE_SLACK_MS = 24 * 60 * 60 * 1000;

function assertSaneInstant(iso, label, now) {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms) || ms < EARLIEST_PUNCH_MS) {
    throw httpError(400, `${label} must be a date and time.`);
  }
  if (ms > now.getTime() + FUTURE_SLACK_MS) {
    throw httpError(400, `${label} cannot be more than a day in the future.`);
  }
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
  const note = officeNote(body?.note ?? body?.reason, { required: true });
  const clockInAt = body?.clockInAt == null || body?.clockInAt === "" ? punch.clock_in_at : parseInstant(body.clockInAt, "Clock in");
  let clockOutAt = punch.clock_out_at;
  if (body?.clockOutAt != null && body.clockOutAt !== "") {
    clockOutAt = parseInstant(body.clockOutAt, "Clock out");
  }
  assertSaneInstant(clockInAt, "Clock in", now);
  if (clockOutAt) assertSaneInstant(clockOutAt, "Clock out", now);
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
  assertSaneInstant(clockInAt, "Clock in", now);
  assertSaneInstant(clockOutAt, "Clock out", now);
  if (Date.parse(clockOutAt) <= Date.parse(clockInAt)) {
    throw httpError(400, "Clock out must be after clock in.");
  }
  if (overlappingPunch(db, worker.id, clockInAt, clockOutAt, "")) {
    throw httpError(400, "Those times overlap another punch for this worker.");
  }

  const note = officeNote(body?.note ?? body?.reason);
  const hours = hoursBetween(clockInAt, clockOutAt);
  const id = crypto.randomUUID();
  const weekEnding = weekEndingForDate(punchLocalDate({ clock_in_at: clockInAt, time_zone: timeZoneForProject(db, project.id) }));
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
  const summary = summarizeWithLunch(db, worker.id, punches, weekEnding);
  return {
    punch: mapPunch(punchRow(db, id)),
    hours,
    weekEnding,
    weeklyRegular: summary.regular,
    weeklyOvertime: summary.overtime,
    weeklyTotal: summary.total,
  };
}

export function workerHoursWeek(db, employeeId, weekEndingInput, companyIdInput) {
  const worker = db
    .prepare("SELECT id, display_name, role FROM employees WHERE id = ?")
    .get(employeeId);
  if (!worker || worker.role !== "employee") throw httpError(404, "Worker not found.");
  const companyId = typeof companyIdInput === "string" ? companyIdInput.trim() : "";
  let company = null;
  if (companyId) {
    company = db.prepare("SELECT id, name FROM companies WHERE id = ?").get(companyId);
    if (!company) throw httpError(404, "Company not found.");
  }
  const ending = weekEndingInput || weekEndingForInstant(new Date());
  const bounds = weekBounds(ending);
  if (!bounds) {
    throw httpError(400, "Week ending must be the Friday that ends the week, or the Sunday of an earlier Monday–Sunday week.");
  }
  const weekStart = bounds.weekStart;
  const rangeStart = `${addDays(ending, -8)}T00:00:00.000Z`;
  const rangeEnd = `${addDays(ending, 2)}T00:00:00.000Z`;
  const loaded = db
    .prepare(
      `SELECT p.*, pr.name AS project_name, pr.site_address AS site_address, pr.company_id AS project_company_id,
              pr.time_zone AS time_zone,
              c.name AS company_name, c.site_lat, c.site_lng, c.geofence_radius_ft
       FROM punches p
       JOIN projects pr ON pr.id = p.project_id
       LEFT JOIN companies c ON c.id = pr.company_id
       WHERE p.employee_id = ?
         AND p.clock_in_at >= ?
         AND p.clock_in_at < ?
       ORDER BY p.clock_in_at, p.id`,
    )
    .all(worker.id, rangeStart, rangeEnd)
    .filter((row) => {
      const date = punchLocalDate(row);
      return dateInWeek(date, ending);
    });
  const adjusted = applyLunchToPunches(db, worker.id, loaded);
  const adjustedById = new Map(adjusted.punches.map((row) => [row.id, row]));
  const rows = loaded
    .filter((row) => !companyId || row.project_company_id === companyId)
    .map((row) => adjustedById.get(row.id) || row);

  const summary = summarizePunches(rows, ending);
  const days = emptyDays(weekStart, ending).map((day) => ({
    ...day,
    punches: [],
    lunchMinutes: 0,
  }));
  const dayFor = new Map(days.map((day) => [day.date, day]));
  for (const row of rows) {
    row.project_name = [row.company_name, row.site_address, row.project_name]
      .map((part) => (typeof part === "string" ? part.trim() : ""))
      .filter(Boolean)
      .join(" — ") || row.project_name;
    const mapped = mapPunch(row);
    mapped.day = punchLocalDate(row);
    const bucket = dayFor.get(mapped.day);
    if (!bucket) continue;
    bucket.punches.push(mapped);
  }
  for (const day of days) {
    const slot = summary.days.find((item) => item.date === day.date);
    day.hours = slot ? slot.hours : 0;
    const raw = rows
      .filter((row) => punchLocalDate(row) === day.date && row.clock_out_at && row.hours != null)
      .reduce((sum, row) => {
        const original = loaded.find((item) => item.id === row.id);
        return sum + Math.max(0, Number(original?.hours) || 0);
      }, 0);
    const taken = Math.round((raw - day.hours) * 60);
    day.lunchMinutes = taken > 0 ? taken : 0;
  }

  return {
    employeeId: worker.id,
    name: worker.display_name,
    companyId: company?.id || null,
    companyName: company?.name || null,
    weekEnding: ending,
    weekStart,
    timeZone: "America/Chicago",
    regular: summary.regular,
    overtime: summary.overtime,
    total: summary.total,
    days,
  };
}

function readablePhone(value) {
  const raw = String(value || "").trim();
  if (!raw) return "";
  if (!raw.startsWith("v1:")) return raw;
  try {
    return String(decryptString(raw) || "").trim();
  } catch {
    return "";
  }
}

export function adminCompanyWorkerQuickView(db, companyId, employeeId, weekEndingInput) {
  const hours = workerHoursWeek(db, employeeId, weekEndingInput, companyId);
  const worker = db
    .prepare(
      `SELECT e.id, e.display_name AS name, e.trade, e.assigned_foreman, e.phone
       FROM employees e
       WHERE e.id = ?`,
    )
    .get(employeeId);
  const open = db
    .prepare(
      `SELECT p.clock_in_at
       FROM punches p
       JOIN projects pr ON pr.id = p.project_id
       WHERE p.employee_id = ? AND p.clock_out_at IS NULL AND pr.company_id = ?
       ORDER BY p.clock_in_at DESC, p.id DESC
       LIMIT 1`,
    )
    .get(employeeId, companyId);
  const recentTimesheets = db
    .prepare(
      `SELECT t.week_ending, t.regular_hours, t.overtime_hours, t.total_hours, t.approved_at,
              pr.name AS project_name
       FROM timesheets t
       JOIN projects pr ON pr.id = t.project_id
       WHERE t.employee_id = ? AND pr.company_id = ?
       ORDER BY t.week_ending DESC, t.submitted_at DESC
       LIMIT 4`,
    )
    .all(employeeId, companyId)
    .map((row) => ({
      weekEnding: row.week_ending,
      weekStart: weekStartForEnding(row.week_ending),
      projectName: row.project_name,
      regular: row.regular_hours,
      overtime: row.overtime_hours,
      total: row.total_hours,
      approved: Boolean(row.approved_at),
    }));
  return {
    id: worker.id,
    name: worker.name,
    trade: worker.trade || "",
    assignedForeman: worker.assigned_foreman || "",
    phone: readablePhone(worker.phone),
    onSite: Boolean(open),
    clockInAt: open?.clock_in_at || null,
    companyId: hours.companyId,
    companyName: hours.companyName,
    timeZone: hours.timeZone,
    thisWeek: {
      weekStart: hours.weekStart,
      weekEnding: hours.weekEnding,
      days: hours.days.map((day) => ({
        day: day.day,
        date: day.date,
        hours: day.hours,
        lunchMinutes: day.lunchMinutes || 0,
        punches: day.punches.map((punch) => {
          const mapped = {
            id: punch.id,
            clockInAt: punch.clockInAt,
            clockOutAt: punch.clockOutAt,
            hours: punch.clockOutAt ? punch.hours : null,
            clockInLocation: punch.clockInLocation,
            clockOutLocation: punch.clockOutLocation,
            clockInSite: punch.clockInSite,
            clockOutSite: punch.clockOutSite,
          };
          const row = db
            .prepare("SELECT correction_reason, corrected_at, corrected_by FROM punches WHERE id = ?")
            .get(punch.id);
          const note = String(row?.correction_reason || "").replace(/\s+/g, " ").trim();
          if (note) {
            mapped.editNote = note;
            mapped.editedBy = row.corrected_by || "";
            mapped.editedAt = row.corrected_at || null;
          }
          return mapped;
        }),
      })),
      regular: hours.regular,
      overtime: hours.overtime,
      total: hours.total,
    },
    recentTimesheets,
    lunchMinutes: currentLunchSetting(db, worker.id).minutes,
    lunchEffectiveDate: currentLunchSetting(db, worker.id).effectiveDate,
  };
}
