import { siteCheck } from "./geofence.js";
import { summarizeWithLunch } from "./lunch.js";
import { mapPunch } from "./timesheet.js";
import { adminActor, recordAdminAudit } from "./audit.js";
import { correctPunch } from "./agent.js";
import { addMailboxItem } from "./mailbox.js";
import { lockoutResult, noteCredentialAttempt, rejectIfLocked, verifyStoredSecret } from "./auth.js";
import { addDays, weekBounds, weekEndingForDate, weekEndingForInstant, weekStartForEnding } from "./time.js";
import { punchLocalDate, timeZoneForProject } from "./timezone.js";

function httpError(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

/**
 * Read-only week for an administrator. Hours and overtime come from stored punches.
 * Foreman is included only when that employee already submitted the project timesheet.
 */
export function adminWeek(db, weekEndingInput) {
  const ending = weekEndingInput || weekEndingForInstant(new Date());
  const bounds = weekBounds(ending);
  if (!bounds) throw httpError(400, "Week ending must be the Friday that ends the week, or the Sunday of an earlier Monday–Sunday week.");
  const weekStart = weekStartForEnding(ending);
  const rangeStart = `${addDays(ending, -8)}T00:00:00.000Z`;
  const rangeEnd = `${addDays(ending, 2)}T00:00:00.000Z`;
  const rows = db
    .prepare(
      `SELECT p.*, pr.name AS project_name, pr.site_address AS site_address, pr.time_zone AS time_zone,
              c.name AS company_name,
              c.site_lat, c.site_lng, c.geofence_radius_ft,
              e.display_name AS employee_name, e.username AS employee_username, e.in_house_foreman
       FROM punches p
       JOIN projects pr ON pr.id = p.project_id
       JOIN employees e ON e.id = p.employee_id
       LEFT JOIN companies c ON c.id = pr.company_id
       WHERE p.clock_out_at IS NOT NULL
         AND p.clock_in_at >= ?
         AND p.clock_in_at < ?
       ORDER BY p.clock_in_at, p.id`,
    )
    .all(rangeStart, rangeEnd);

  const byEmployee = new Map();
  for (const row of rows) {
    const date = punchLocalDate(row);
    if (date < weekStart || date > ending) continue;
    if (weekEndingForDate(date) !== ending) continue;
    if (!byEmployee.has(row.employee_id)) {
      byEmployee.set(row.employee_id, {
        id: row.employee_id,
        name: row.employee_name,
        username: row.employee_username,
        inHouse: row.in_house_foreman === 1,
        punches: [],
      });
    }
    row.project_name = [row.company_name, row.site_address, row.project_name]
      .map((part) => (typeof part === "string" ? part.trim() : ""))
      .filter(Boolean)
      .join(" — ") || row.project_name;
    byEmployee.get(row.employee_id).punches.push(row);
  }

  const sheets = db
    .prepare(
      `SELECT id, employee_id, project_id, foreman, approved_at, approved_company_name, approved_admin_name
       FROM timesheets WHERE week_ending = ?`,
    )
    .all(ending);
  const sheetFor = new Map(sheets.map((sheet) => [`${sheet.employee_id}:${sheet.project_id}`, sheet]));
  const flags = db
    .prepare(
      `SELECT employee_id, project_id, company_name, note, flagged_at
       FROM timesheet_flags WHERE week_ending = ?`,
    )
    .all(ending);
  const flagFor = new Map(flags.map((flag) => [`${flag.employee_id}:${flag.project_id}`, flag]));

  const employees = [...byEmployee.values()]
    .map((employee) => {
      const summary = summarizeWithLunch(db, employee.id, employee.punches, ending);
      const projects = [];
      const seen = new Set();
      for (const punch of employee.punches) {
        if (seen.has(punch.project_id)) continue;
        seen.add(punch.project_id);
        const projectSummary = summarizeWithLunch(db, employee.id, employee.punches, ending, punch.project_id);
        const projectPunches = employee.punches
          .filter((row) => row.project_id === punch.project_id)
          .map((row) => {
            const mapped = mapPunch(row);
            mapped.clockInSite = siteCheck(mapped.clockInLocation, row);
            mapped.clockOutSite = siteCheck(mapped.clockOutLocation, row);
            return mapped;
          });
        const key = `${employee.id}:${punch.project_id}`;
        const sheet = sheetFor.get(key);
        const flag = flagFor.get(key);
        let approval = { status: "not_submitted" };
        if (sheet?.approved_at) {
          approval = {
            status: "approved",
            companyName: sheet.approved_company_name || sheet.approved_admin_name,
            approvedAt: sheet.approved_at,
          };
        } else if (sheet) {
          approval = { status: "waiting" };
        } else if (flag) {
          approval = {
            status: "flagged",
            companyName: flag.company_name,
            note: flag.note,
            flaggedAt: flag.flagged_at,
          };
        } else if (
          db
            .prepare(
              "SELECT 1 AS ok FROM hour_resets WHERE employee_id = ? AND project_id = ? AND week_ending = ?",
            )
            .get(employee.id, punch.project_id, ending)
        ) {
          approval = { status: "needs_signature" };
        }
        projects.push({
          projectId: punch.project_id,
          projectName: punch.project_name,
          foreman: sheet?.foreman ?? null,
          inHouse: employee.inHouse,
          timesheetId: sheet?.id ?? null,
          approval,
          days: projectSummary.days,
          regular: projectSummary.regular,
          overtime: projectSummary.overtime,
          total: projectSummary.total,
          punches: projectPunches,
        });
      }
      return {
        id: employee.id,
        name: employee.name,
        username: employee.username,
        regular: summary.regular,
        overtime: summary.overtime,
        total: summary.total,
        projects,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name, "en", { sensitivity: "base" }));

  return {
    weekEnding: ending,
    weekStart,
    timeZone: "America/Chicago",
    employees,
  };
}

const DELETE_LOCK = `CREATE TRIGGER IF NOT EXISTS timesheets_lock_approved_delete
BEFORE DELETE ON timesheets
WHEN OLD.approved_at IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'approved timesheet is locked');
END;`;

function deleteTimesheet(db, row) {
  if (!row?.approved_at) {
    db.prepare("DELETE FROM timesheets WHERE id = ?").run(row.id);
    return;
  }
  db.exec("DROP TRIGGER IF EXISTS timesheets_lock_approved_delete");
  try {
    db.prepare("DELETE FROM timesheets WHERE id = ?").run(row.id);
  } finally {
    db.exec(DELETE_LOCK);
  }
}

export function clearWeekPaper(db, employeeId, projectId, weekEnding, nowIso) {
  const sheet = db
    .prepare("SELECT id, approved_at FROM timesheets WHERE employee_id = ? AND project_id = ? AND week_ending = ?")
    .get(employeeId, projectId, weekEnding);
  const flag = db
    .prepare("SELECT id FROM timesheet_flags WHERE employee_id = ? AND project_id = ? AND week_ending = ?")
    .get(employeeId, projectId, weekEnding);
  if (!sheet && !flag) return false;
  if (sheet) deleteTimesheet(db, sheet);
  if (flag) db.prepare("DELETE FROM timesheet_flags WHERE id = ?").run(flag.id);
  db.prepare(
    `INSERT INTO hour_resets (employee_id, project_id, week_ending, created_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT (employee_id, project_id, week_ending) DO UPDATE SET created_at = excluded.created_at`,
  ).run(employeeId, projectId, weekEnding, nowIso);
  return true;
}

function lockoutError(result) {
  const error = httpError(result.status, result.body.error);
  error.retryAfter = result.retryAfter;
  return error;
}

export async function approveInHouseTimesheet(db, admin, timesheetId, password, req, now = new Date()) {
  const sheet = db
    .prepare(
      `SELECT t.id, t.approved_at, t.foreman, e.display_name AS worker_name, e.in_house_foreman
       FROM timesheets t
       JOIN employees e ON e.id = t.employee_id
       WHERE t.id = ?`,
    )
    .get(timesheetId);
  if (!sheet) throw httpError(404, "Timesheet not found.");
  if (sheet.in_house_foreman !== 1) throw httpError(403, "Only an Airmazterz foreman sheet can be approved here.");
  if (sheet.approved_at) throw httpError(409, "This timesheet is already approved.");
  const adminRow = db
    .prepare("SELECT id, username, display_name, password_hash, active FROM employees WHERE id = ?")
    .get(admin.id);
  if (!adminRow || adminRow.active !== 1) throw httpError(403, "Administrator login required.");
  const locked = rejectIfLocked(db, req, adminRow.username, now);
  if (locked) throw lockoutError(locked);
  const supplied = typeof password === "string" ? password : "";
  const verdict = await verifyStoredSecret(supplied, adminRow.password_hash);
  if (!verdict.ok) {
    const lockedUntil = noteCredentialAttempt(db, req, {
      username: adminRow.username,
      employeeId: adminRow.id,
      success: false,
      now,
    });
    if (lockedUntil) throw lockoutError(lockoutResult(lockedUntil, now));
    throw httpError(400, "Password is wrong.");
  }
  const approvedAt = now.toISOString();
  db.transaction(() => {
    noteCredentialAttempt(db, req, {
      username: adminRow.username,
      employeeId: adminRow.id,
      success: true,
      now,
    });
    if (verdict.upgradeHash) {
      db.prepare("UPDATE employees SET password_hash = ? WHERE id = ? AND password_hash = ?").run(
        verdict.upgradeHash,
        adminRow.id,
        adminRow.password_hash,
      );
    }
    const changed = db
      .prepare(
        `UPDATE timesheets
         SET approved_at = ?, approved_admin_id = ?, approved_admin_name = ?
         WHERE id = ? AND approved_at IS NULL`,
      )
      .run(approvedAt, adminRow.id, adminRow.display_name, sheet.id);
    if (changed.changes !== 1) throw httpError(409, "This timesheet is already approved.");
    recordAdminAudit(db, {
      actor: adminActor(admin),
      action: "timesheet.approve",
      targetType: "timesheet",
      targetId: sheet.id,
      before: { name: sheet.worker_name, approved: false },
      after: { name: sheet.worker_name, approvedBy: adminRow.display_name },
      now,
    });
  })();
  return {
    id: sheet.id,
    workerName: sheet.worker_name,
    approvedBy: adminRow.display_name,
    approvedAt,
  };
}

export function correctWorkerPunch(db, admin, punchId, body, now = new Date()) {
  const punch = db
    .prepare(
      `SELECT p.id, p.employee_id, p.project_id, p.clock_in_at, p.clock_out_at, e.display_name AS worker_name
       FROM punches p
       JOIN employees e ON e.id = p.employee_id
       WHERE p.id = ?`,
    )
    .get(punchId);
  if (!punch) throw httpError(404, "Punch not found.");
  const result = correctPunch(db, {
    punchId,
    clockInAt: body?.clockInAt,
    clockOutAt: body?.clockOutAt,
    reason: body?.reason,
  });
  db.prepare("UPDATE punches SET corrected_by = ? WHERE id = ?").run(adminActor(admin), punchId);
  const updated = db.prepare("SELECT clock_in_at, clock_out_at, original_clock_in_at, original_clock_out_at FROM punches WHERE id = ?").get(punchId);
  const timeZone = timeZoneForProject(db, punch.project_id);
  const weeks = new Set([
    weekEndingForDate(punchLocalDate({ clock_in_at: punch.clock_in_at, time_zone: timeZone })),
    weekEndingForDate(punchLocalDate({ clock_in_at: updated.clock_in_at, time_zone: timeZone })),
  ]);
  let resigned = false;
  const nowIso = now.toISOString();
  db.transaction(() => {
    for (const weekEnding of weeks) {
      if (clearWeekPaper(db, punch.employee_id, punch.project_id, weekEnding, nowIso)) resigned = true;
    }
    addMailboxItem(db, {
      kind: "hours",
      employeeId: punch.employee_id,
      projectId: punch.project_id,
      weekEnding: weekEndingForDate(punchLocalDate({ clock_in_at: updated.clock_in_at, time_zone: timeZone })),
      actorName: admin?.name || adminActor(admin),
      note: body.reason.trim(),
      createdAt: nowIso,
    });
    recordAdminAudit(db, {
      actor: adminActor(admin),
      action: "punch.correct",
      targetType: "punch",
      targetId: punch.id,
      before: { name: punch.worker_name, clockInAt: punch.clock_in_at, clockOutAt: punch.clock_out_at },
      after: {
        name: punch.worker_name,
        clockInAt: updated.clock_in_at,
        clockOutAt: updated.clock_out_at,
        reason: body.reason.trim(),
      },
      now,
    });
  })();
  return { ...result, originalClockInAt: updated.original_clock_in_at, originalClockOutAt: updated.original_clock_out_at, resigned };
}
