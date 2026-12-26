import crypto from "node:crypto";
import { adminActor, recordAdminAudit } from "./audit.js";
import { round2, summarizePunches } from "./hours.js";
import { clearWeekPaper } from "./admin.js";
import { addMailboxItem } from "./mailbox.js";
import { addDays, todayChicago, weekBounds, weekEndingForDate } from "./time.js";
import { attachTimeZones, punchLocalDate } from "./timezone.js";

const LUNCH_MAX_MINUTES = 240;

function httpError(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

export function currentLunchSetting(db, employeeId) {
  const row = db
    .prepare(
      `SELECT minutes, effective_date
       FROM lunch_settings
       WHERE employee_id = ?
       ORDER BY effective_date DESC, created_at DESC
       LIMIT 1`,
    )
    .get(employeeId);
  return {
    minutes: row ? Number(row.minutes) || 0 : 0,
    effectiveDate: row?.effective_date || null,
  };
}

export function lunchMinutesOn(db, employeeId, date) {
  const row = db
    .prepare(
      `SELECT minutes
       FROM lunch_settings
       WHERE employee_id = ? AND effective_date <= ?
       ORDER BY effective_date DESC, created_at DESC
       LIMIT 1`,
    )
    .get(employeeId, date);
  return row ? Math.max(0, Number(row.minutes) || 0) : 0;
}

export function applyLunchToPunches(db, employeeId, punches) {
  const copies = attachTimeZones(db, punches).map((punch) => ({ ...punch }));
  const byDay = new Map();
  for (const punch of copies) {
    if (punch.clock_out_at == null || punch.hours == null) continue;
    const date = punchLocalDate(punch);
    if (!byDay.has(date)) byDay.set(date, []);
    byDay.get(date).push(punch);
  }
  const lunchByDay = new Map();
  for (const [date, dayPunches] of byDay) {
    const minutes = lunchMinutesOn(db, employeeId, date);
    if (minutes <= 0) continue;
    const ordered = dayPunches.slice().sort((a, b) => {
      if (a.clock_in_at < b.clock_in_at) return -1;
      if (a.clock_in_at > b.clock_in_at) return 1;
      return String(a.id).localeCompare(String(b.id));
    });
    const dayTotal = round2(ordered.reduce((sum, punch) => sum + Math.max(0, Number(punch.hours) || 0), 0));
    if (dayTotal <= 0) continue;
    let remaining = round2(Math.min(dayTotal, minutes / 60));
    const takenHours = remaining;
    for (let index = ordered.length - 1; index >= 0 && remaining > 0; index -= 1) {
      const punch = ordered[index];
      const available = round2(Math.max(0, Number(punch.hours) || 0));
      const take = round2(Math.min(available, remaining));
      punch.hours = round2(available - take);
      remaining = round2(remaining - take);
    }
    lunchByDay.set(date, Math.round(takenHours * 60));
  }
  return { punches: copies, lunchByDay };
}

export function summarizeWithLunch(db, employeeId, punches, weekEnding, projectId) {
  const adjusted = applyLunchToPunches(db, employeeId, punches);
  const summary = summarizePunches(adjusted.punches, weekEnding, projectId);
  summary.lunchByDay = adjusted.lunchByDay;
  summary.punches = adjusted.punches;
  return summary;
}

function readMinutes(value) {
  if (value == null || value === "") return 0;
  const minutes = typeof value === "number" ? value : Number(String(value).trim());
  if (!Number.isInteger(minutes) || minutes < 0 || minutes > LUNCH_MAX_MINUTES) {
    throw httpError(400, "Lunch must be a whole number of minutes from 0 to 240.");
  }
  return minutes;
}

export function previousWeekStart(now = new Date()) {
  const bounds = weekBounds(weekEndingForDate(todayChicago(now)));
  return addDays(bounds.weekStart, -7);
}

function affectedLunchWeeks(db, employeeId, effectiveDate) {
  const sheets = db
    .prepare(
      `SELECT DISTINCT project_id, week_ending FROM timesheets
       WHERE employee_id = ? AND week_ending >= ?`,
    )
    .all(employeeId, effectiveDate);
  const flags = db
    .prepare(
      `SELECT DISTINCT project_id, week_ending FROM timesheet_flags
       WHERE employee_id = ? AND week_ending >= ?`,
    )
    .all(employeeId, effectiveDate);
  const weeks = new Map();
  for (const row of [...sheets, ...flags]) weeks.set(`${row.project_id}:${row.week_ending}`, row);
  return [...weeks.values()];
}

function weekHours(db, employeeId, projectId, weekEnding) {
  const rangeStart = `${addDays(weekEnding, -8)}T00:00:00.000Z`;
  const rangeEnd = `${addDays(weekEnding, 2)}T00:00:00.000Z`;
  const rows = db
    .prepare(
      `SELECT * FROM punches
       WHERE employee_id = ? AND clock_out_at IS NOT NULL
         AND clock_in_at >= ? AND clock_in_at < ?`,
    )
    .all(employeeId, rangeStart, rangeEnd);
  return summarizeWithLunch(db, employeeId, attachTimeZones(db, rows), weekEnding, projectId).total;
}

function clearLunchWeeks(db, employeeId, weeks, beforeHours, admin, minutes, now) {
  let resigned = false;
  const nowIso = now.toISOString();
  const note = minutes > 0
    ? `Lunch changed to ${minutes} minutes.`
    : "Lunch turned off.";
  for (const row of weeks) {
    const key = `${row.project_id}:${row.week_ending}`;
    if (weekHours(db, employeeId, row.project_id, row.week_ending) === beforeHours.get(key)) continue;
    if (!clearWeekPaper(db, employeeId, row.project_id, row.week_ending, nowIso)) continue;
    resigned = true;
    addMailboxItem(db, {
      kind: "hours",
      employeeId,
      projectId: row.project_id,
      weekEnding: row.week_ending,
      actorName: admin?.name || adminActor(admin),
      note,
      createdAt: nowIso,
    });
  }
  return resigned;
}

export function setWorkerLunch(db, admin, employeeId, body, now = new Date()) {
  const worker = db
    .prepare("SELECT id, display_name, role FROM employees WHERE id = ?")
    .get(employeeId);
  if (!worker || worker.role !== "employee") throw httpError(404, "Worker not found.");
  const minutes = readMinutes(body?.minutes);
  const before = currentLunchSetting(db, employeeId);
  const effectiveDate = previousWeekStart(now);
  const weeks = affectedLunchWeeks(db, worker.id, effectiveDate);
  const beforeHours = new Map(
    weeks.map((row) => [`${row.project_id}:${row.week_ending}`, weekHours(db, worker.id, row.project_id, row.week_ending)]),
  );
  let resigned = false;
  db.transaction(() => {
    db.prepare(
      `INSERT INTO lunch_settings (id, employee_id, minutes, effective_date, created_at)
       VALUES (?, ?, ?, ?, ?)`,
    ).run(crypto.randomUUID(), worker.id, minutes, effectiveDate, now.toISOString());
    resigned = clearLunchWeeks(db, worker.id, weeks, beforeHours, admin, minutes, now);
    recordAdminAudit(db, {
      actor: adminActor(admin),
      action: "employee.set_lunch",
      targetType: "employee",
      targetId: worker.id,
      before: { name: worker.display_name, lunchMinutes: before.minutes },
      after: { name: worker.display_name, lunchMinutes: minutes, effectiveDate },
      now,
    });
  })();
  return {
    id: worker.id,
    name: worker.display_name,
    lunchMinutes: minutes,
    lunchEffectiveDate: effectiveDate,
    resigned,
  };
}
