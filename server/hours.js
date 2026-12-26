import { addDays, dateInWeek, weekdayShortName, weekBounds } from "./time.js";
import { punchLocalDate } from "./timezone.js";

export const WEEKLY_REGULAR_CAP = 40;

export function round2(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

export function hoursBetween(startIso, endIso) {
  const ms = new Date(endIso).getTime() - new Date(startIso).getTime();
  if (!Number.isFinite(ms) || ms <= 0) return 0;
  return round2(ms / 3_600_000);
}

export function splitRegularOvertime(total) {
  const safe = round2(Math.max(0, Number(total) || 0));
  return {
    regular: round2(Math.min(safe, WEEKLY_REGULAR_CAP)),
    overtime: round2(Math.max(safe - WEEKLY_REGULAR_CAP, 0)),
    total: safe,
  };
}

export function emptyDays(weekStart, weekEnding) {
  const ending = weekEnding || addDays(weekStart, 6);
  const days = [];
  for (let date = weekStart; date <= ending; date = addDays(date, 1)) {
    if (!dateInWeek(date, ending)) continue;
    days.push({
      day: weekdayShortName(date),
      date,
      hours: 0,
    });
  }
  return days;
}

/**
 * FLSA weekly overtime, split in clock-in order.
 * Closed punches in the week of each punch's job-site local date are walked from
 * earliest clock-in to latest. From Saturday 2026-12-12 the week is Saturday–Friday.
 * Earlier days stay Monday–Sunday. Hours count as regular until the employee reaches
 * 40 for the whole week, across every project. Hours after that 40th hour are overtime
 * and stay on the punch — and the project — where they were worked. A punch that
 * crosses 40 is split. Open punches add nothing. A shift that crosses midnight stays
 * on the clock-in day in that site's local time.
 *
 * Pass projectId to keep one project's days and its share of that weekly split.
 * Omit it to summarize every punch in the set.
 */
export function summarizePunches(punches, weekEnding, projectId) {
  const bounds = weekBounds(weekEnding);
  const weekStart = bounds ? bounds.weekStart : weekEnding;
  const ordered = punches
    .filter((punch) => punch.clock_out_at != null && punch.hours != null)
    .filter((punch) => dateInWeek(punchLocalDate(punch), weekEnding))
    .slice()
    .sort((a, b) => {
      if (a.clock_in_at < b.clock_in_at) return -1;
      if (a.clock_in_at > b.clock_in_at) return 1;
      return String(a.id).localeCompare(String(b.id));
    });

  let used = 0;
  const days = emptyDays(weekStart, weekEnding);
  const punchIds = [];
  let regular = 0;
  let overtime = 0;
  let total = 0;
  let weeklyRegular = 0;
  let weeklyOvertime = 0;
  let weeklyTotal = 0;

  for (const punch of ordered) {
    const hours = round2(Math.max(0, Number(punch.hours) || 0));
    const regularRoom = round2(Math.max(WEEKLY_REGULAR_CAP - used, 0));
    const punchRegular = round2(Math.min(hours, regularRoom));
    const punchOvertime = round2(Math.max(hours - punchRegular, 0));
    used = round2(used + hours);
    weeklyRegular = round2(weeklyRegular + punchRegular);
    weeklyOvertime = round2(weeklyOvertime + punchOvertime);
    weeklyTotal = round2(weeklyTotal + hours);

    const punchProject = punch.project_id ?? punch.projectId ?? null;
    if (projectId && punchProject !== projectId) continue;
    const date = punchLocalDate(punch);
    const slot = days.find((day) => day.date === date);
    if (slot) slot.hours = round2(slot.hours + hours);
    regular = round2(regular + punchRegular);
    overtime = round2(overtime + punchOvertime);
    total = round2(total + hours);
    punchIds.push(punch.id);
  }

  return {
    weekStart: bounds ? bounds.weekStart : weekStart,
    weekEnding,
    days,
    punchIds,
    regular,
    overtime,
    total,
    weeklyRegular,
    weeklyOvertime,
    weeklyTotal,
  };
}
