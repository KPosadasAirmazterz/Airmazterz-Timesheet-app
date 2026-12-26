import { addDays, isSunday, weekBounds, weekEndingForDate } from "./time.js";
import { summarizePunches } from "./hours.js";
import { attachTimeZones, punchLocalDate } from "./timezone.js";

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

function markReset(db, employeeId, projectId, weekEnding, nowIso) {
  if (!weekBounds(weekEnding)) return;
  db.prepare(
    `INSERT INTO hour_resets (employee_id, project_id, week_ending, created_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT (employee_id, project_id, week_ending) DO UPDATE SET created_at = excluded.created_at`,
  ).run(employeeId, projectId, weekEnding, nowIso);
}

function clearWeekPaper(db, employeeId, projectId, weekEnding, nowIso) {
  const sheet = db
    .prepare("SELECT id, approved_at FROM timesheets WHERE employee_id = ? AND project_id = ? AND week_ending = ?")
    .get(employeeId, projectId, weekEnding);
  const flag = db
    .prepare("SELECT id FROM timesheet_flags WHERE employee_id = ? AND project_id = ? AND week_ending = ?")
    .get(employeeId, projectId, weekEnding);
  if (!sheet && !flag) return { cleared: false, approved: false };
  if (sheet) deleteTimesheet(db, sheet);
  if (flag) db.prepare("DELETE FROM timesheet_flags WHERE id = ?").run(flag.id);
  markReset(db, employeeId, projectId, weekEnding, nowIso);
  return { cleared: true, approved: Boolean(sheet?.approved_at) };
}

function sheetStillMatches(db, sheet) {
  if (!weekBounds(sheet.week_ending)) return false;
  const punches = db
    .prepare(
      `SELECT id, project_id, clock_in_at, clock_out_at, hours
       FROM punches WHERE employee_id = ? AND clock_out_at IS NOT NULL`,
    )
    .all(sheet.employee_id);
  const summary = summarizePunches(attachTimeZones(db, punches), sheet.week_ending, sheet.project_id);
  return (
    Number(sheet.total_hours) === summary.total &&
    Number(sheet.regular_hours) === summary.regular &&
    Number(sheet.overtime_hours) === summary.overtime
  );
}

/** New week-ending dates that now hold punches from an old Monday–Sunday week. */
function resignWeeksFor(db, employeeId, projectId, oldSundayEnding) {
  const weeks = new Set();
  if (weekBounds(oldSundayEnding)) weeks.add(oldSundayEnding);
  const oldStart = addDays(oldSundayEnding, -6);
  const punches = db
    .prepare(
      `SELECT clock_in_at, project_id FROM punches
       WHERE employee_id = ? AND project_id = ? AND clock_out_at IS NOT NULL`,
    )
    .all(employeeId, projectId);
  for (const punch of attachTimeZones(db, punches)) {
    const date = punchLocalDate(punch);
    if (date < oldStart || date > oldSundayEnding) continue;
    const nextEnding = weekEndingForDate(date);
    if (nextEnding) weeks.add(nextEnding);
  }
  return [...weeks];
}

function needsRebucket(weekEnding) {
  return isSunday(weekEnding) && weekEnding >= "2026-12-13";
}

/**
 * Re-bucket stored week paper from Saturday 2026-12-12.
 * Punches stay. A timesheet, flag, or approval whose Monday–Sunday week no longer
 * matches the Saturday–Friday hours is cleared the same way a punch correction clears
 * it, and hour_resets asks for a new signature. A Dec 13 sheet whose hours are only
 * Mon Dec 7–Fri Dec 11 stays signed.
 */
export function rebucketSaturdayWeeks(db, now = new Date()) {
  const nowIso = now.toISOString();
  const reset = [];
  db.transaction(() => {
    const sheets = db
      .prepare(
        `SELECT id, employee_id, project_id, week_ending, approved_at, total_hours, regular_hours, overtime_hours
         FROM timesheets`,
      )
      .all();
    for (const sheet of sheets) {
      if (!needsRebucket(sheet.week_ending)) continue;
      if (sheetStillMatches(db, sheet)) continue;
      const weeks = resignWeeksFor(db, sheet.employee_id, sheet.project_id, sheet.week_ending);
      const cleared = clearWeekPaper(db, sheet.employee_id, sheet.project_id, sheet.week_ending, nowIso);
      for (const weekEnding of weeks) markReset(db, sheet.employee_id, sheet.project_id, weekEnding, nowIso);
      reset.push({
        kind: "timesheet",
        id: sheet.id,
        employeeId: sheet.employee_id,
        projectId: sheet.project_id,
        weekEnding: sheet.week_ending,
        approved: Boolean(sheet.approved_at),
        cleared: cleared.cleared,
        resignWeeks: weeks,
      });
    }

    const flags = db.prepare("SELECT id, employee_id, project_id, week_ending FROM timesheet_flags").all();
    for (const flag of flags) {
      if (!needsRebucket(flag.week_ending)) continue;
      if (weekBounds(flag.week_ending)) {
        const punches = db
          .prepare(
            `SELECT clock_in_at, project_id FROM punches
             WHERE employee_id = ? AND project_id = ? AND clock_out_at IS NOT NULL`,
          )
          .all(flag.employee_id, flag.project_id);
        const moved = attachTimeZones(db, punches).some((punch) => {
          const date = punchLocalDate(punch);
          return date >= "2026-12-12" && date <= flag.week_ending;
        });
        if (!moved) continue;
      }
      const weeks = resignWeeksFor(db, flag.employee_id, flag.project_id, flag.week_ending);
      clearWeekPaper(db, flag.employee_id, flag.project_id, flag.week_ending, nowIso);
      for (const weekEnding of weeks) markReset(db, flag.employee_id, flag.project_id, weekEnding, nowIso);
      reset.push({
        kind: "flag",
        id: flag.id,
        employeeId: flag.employee_id,
        projectId: flag.project_id,
        weekEnding: flag.week_ending,
        resignWeeks: weeks,
      });
    }

    const resets = db.prepare("SELECT rowid AS rid, employee_id, project_id, week_ending, created_at FROM hour_resets").all();
    for (const row of resets) {
      if (!(isSunday(row.week_ending) && row.week_ending >= "2026-12-20")) continue;
      const next = weekEndingForDate(row.week_ending);
      if (!next || next === row.week_ending || !weekBounds(next)) continue;
      db.prepare("DELETE FROM hour_resets WHERE rowid = ?").run(row.rid);
      markReset(db, row.employee_id, row.project_id, next, row.created_at || nowIso);
      reset.push({ kind: "hour_resets", weekEnding: row.week_ending, remappedTo: next });
    }

    const mailbox = db.prepare("SELECT rowid AS rid, week_ending FROM mailbox_items").all();
    for (const row of mailbox) {
      if (!(isSunday(row.week_ending) && row.week_ending >= "2026-12-20")) continue;
      const next = weekEndingForDate(row.week_ending);
      if (!next || next === row.week_ending) continue;
      db.prepare("UPDATE mailbox_items SET week_ending = ? WHERE rowid = ?").run(next, row.rid);
      reset.push({ kind: "mailbox_items", weekEnding: row.week_ending, remappedTo: next });
    }
  })();
  return reset;
}
