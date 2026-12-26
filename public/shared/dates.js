/** Calendar dates as YYYY-MM-DD. No clock and no time zone. */

/** Saturday–Friday weeks start on this Chicago date. Earlier days stay Monday–Sunday. */
export const SATURDAY_WEEK_START = "2026-12-12";

const DAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function isValidISODate(iso) {
  if (typeof iso !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return false;
  const [year, month, day] = iso.split("-").map(Number);
  const utc = new Date(Date.UTC(year, month - 1, day));
  return utc.getUTCFullYear() === year && utc.getUTCMonth() === month - 1 && utc.getUTCDate() === day;
}

export function addDays(iso, days) {
  const [year, month, day] = iso.split("-").map(Number);
  const utc = new Date(Date.UTC(year, month - 1, day));
  utc.setUTCDate(utc.getUTCDate() + days);
  const y = String(utc.getUTCFullYear()).padStart(4, "0");
  const m = String(utc.getUTCMonth() + 1).padStart(2, "0");
  const d = String(utc.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function weekdayIndex(iso) {
  if (!isValidISODate(iso)) return null;
  const [year, month, day] = iso.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}

export function weekdayShortName(iso) {
  const index = weekdayIndex(iso);
  return index == null ? "" : DAY_SHORT[index];
}

/** Sunday is the last day of a Monday–Sunday week. */
export function isSunday(iso) {
  return weekdayIndex(iso) === 0;
}

/** Friday is the last day of a Saturday–Friday week. */
export function isFriday(iso) {
  return weekdayIndex(iso) === 5;
}

/** Move a calendar date to the Sunday of its Monday–Sunday week. */
export function snapToSunday(iso) {
  const weekday = weekdayIndex(iso);
  if (weekday == null) return null;
  const daysUntilSunday = weekday === 0 ? 0 : 7 - weekday;
  return addDays(iso, daysUntilSunday);
}

/** Move a calendar date to the Friday of its Saturday–Friday week. */
export function snapToFriday(iso) {
  const weekday = weekdayIndex(iso);
  if (weekday == null) return null;
  const daysUntilFriday = (5 - weekday + 7) % 7;
  return addDays(iso, daysUntilFriday);
}

export function weekStartMonday(weekEndingSunday) {
  return addDays(weekEndingSunday, -6);
}

export function weekStartSaturday(weekEndingFriday) {
  return addDays(weekEndingFriday, -6);
}

/** Week start is six days before the week-ending date in both calendars. */
export function weekStartForEnding(weekEnding) {
  return addDays(weekEnding, -6);
}

/**
 * Week-ending date for a Chicago calendar day.
 * Before 2026-12-12 the week is Monday–Sunday. From that Saturday the week is Saturday–Friday.
 */
export function weekEndingForDate(iso) {
  if (!isValidISODate(iso)) return null;
  if (iso < SATURDAY_WEEK_START) return snapToSunday(iso);
  return snapToFriday(iso);
}

/** Snap a picked date to the week-ending date of the week that contains it. */
export function snapToWeekEnding(iso) {
  return weekEndingForDate(iso);
}

/**
 * A stored or requested week-ending date.
 * Friday endings are valid when that Saturday–Friday week starts on or after 2026-12-12.
 * Sunday endings stay valid when that Monday–Sunday week starts before 2026-12-12.
 * The Sunday 2026-12-13 week is the shortened boundary week: Monday Dec 7 through Friday Dec 11.
 */
export function weekBounds(weekEnding) {
  if (!isValidISODate(weekEnding)) return null;
  if (isFriday(weekEnding)) {
    const weekStart = weekStartSaturday(weekEnding);
    if (weekStart < SATURDAY_WEEK_START) return null;
    return { weekStart, weekEnding, legacy: false };
  }
  if (isSunday(weekEnding)) {
    const weekStart = weekStartMonday(weekEnding);
    if (weekStart >= SATURDAY_WEEK_START) return null;
    return { weekStart, weekEnding, legacy: true };
  }
  return null;
}

export function dateInWeek(iso, weekEnding) {
  const bounds = weekBounds(weekEnding);
  if (!bounds || !isValidISODate(iso)) return false;
  if (iso < bounds.weekStart || iso > bounds.weekEnding) return false;
  return weekEndingForDate(iso) === weekEnding;
}
