import { summarizePunches } from "./hours.js";
import { mapPunch } from "./timesheet.js";
import { addDays, chicagoDate, isSunday, weekEndingForInstant, weekStartMonday } from "./time.js";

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
  if (!isSunday(ending)) throw httpError(400, "Week ending must be the Sunday that ends the week.");
  const weekStart = weekStartMonday(ending);
  const rangeStart = `${addDays(ending, -8)}T00:00:00.000Z`;
  const rangeEnd = `${addDays(ending, 2)}T00:00:00.000Z`;
  const rows = db
    .prepare(
      `SELECT p.*, pr.name AS project_name, e.display_name AS employee_name, e.username AS employee_username
       FROM punches p
       JOIN projects pr ON pr.id = p.project_id
       JOIN employees e ON e.id = p.employee_id
       WHERE p.clock_out_at IS NOT NULL
         AND p.clock_in_at >= ?
         AND p.clock_in_at < ?
       ORDER BY p.clock_in_at, p.id`,
    )
    .all(rangeStart, rangeEnd);

  const byEmployee = new Map();
  for (const row of rows) {
    const date = chicagoDate(row.clock_in_at);
    if (date < weekStart || date > ending) continue;
    if (!byEmployee.has(row.employee_id)) {
      byEmployee.set(row.employee_id, {
        id: row.employee_id,
        name: row.employee_name,
        username: row.employee_username,
        punches: [],
      });
    }
    byEmployee.get(row.employee_id).punches.push(row);
  }

  const sheets = db
    .prepare(
      `SELECT employee_id, project_id, foreman, approved_at, approved_company_name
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
      const summary = summarizePunches(employee.punches, ending);
      const projects = [];
      const seen = new Set();
      for (const punch of employee.punches) {
        if (seen.has(punch.project_id)) continue;
        seen.add(punch.project_id);
        const projectSummary = summarizePunches(employee.punches, ending, punch.project_id);
        const projectPunches = employee.punches
          .filter((row) => row.project_id === punch.project_id)
          .map(mapPunch);
        const key = `${employee.id}:${punch.project_id}`;
        const sheet = sheetFor.get(key);
        const flag = flagFor.get(key);
        let approval = { status: "not_submitted" };
        if (sheet?.approved_at) {
          approval = {
            status: "approved",
            companyName: sheet.approved_company_name,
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
        }
        projects.push({
          projectId: punch.project_id,
          projectName: punch.project_name,
          foreman: sheet?.foreman ?? null,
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
