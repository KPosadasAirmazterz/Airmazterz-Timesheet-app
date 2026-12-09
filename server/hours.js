import { addDays, chicagoDate, weekStartMonday } from "./time.js";

export const DAY_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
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

export function emptyDays(weekStart) {
  return DAY_NAMES.map((day, index) => ({
    day,
    date: addDays(weekStart, index),
    hours: 0,
  }));
}

/**
 * Closed punches add their stored hours to the Central Time day of clock-in.
 * A shift that crosses midnight stays on the clock-in day. Open punches add nothing.
 * Overtime is the part of this punch set over 40 hours (one timesheet, one project).
 */
export function summarizePunches(punches, weekEnding) {
  const weekStart = weekStartMonday(weekEnding);
  const days = emptyDays(weekStart);
  const punchIds = [];
  for (const punch of punches) {
    if (punch.clock_out_at == null || punch.hours == null) continue;
    const date = chicagoDate(punch.clock_in_at);
    if (date < weekStart || date > weekEnding) continue;
    const slot = days.find((day) => day.date === date);
    if (!slot) continue;
    slot.hours = round2(slot.hours + Number(punch.hours));
    punchIds.push(punch.id);
  }
  const total = round2(days.reduce((sum, day) => sum + day.hours, 0));
  return {
    weekStart,
    weekEnding,
    days,
    punchIds,
    ...splitRegularOvertime(total),
  };
}
