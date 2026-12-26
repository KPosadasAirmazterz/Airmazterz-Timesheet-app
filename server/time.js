import {
  addDays,
  dateInWeek,
  isFriday,
  isSunday,
  isValidISODate,
  SATURDAY_WEEK_START,
  snapToFriday,
  snapToSunday,
  snapToWeekEnding,
  weekdayShortName,
  weekBounds,
  weekEndingForDate,
  weekStartForEnding,
  weekStartMonday,
  weekStartSaturday,
} from "../public/shared/dates.js";

/** Airmazterz crews work in the Dallas–Fort Worth area. */
export const TIME_ZONE = "America/Chicago";

export {
  addDays,
  dateInWeek,
  isFriday,
  isSunday,
  isValidISODate,
  SATURDAY_WEEK_START,
  snapToFriday,
  snapToSunday,
  snapToWeekEnding,
  weekdayShortName,
  weekBounds,
  weekEndingForDate,
  weekStartForEnding,
  weekStartMonday,
  weekStartSaturday,
};

export function zonedParts(instant) {
  const date = instant instanceof Date ? instant : new Date(instant);
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
    weekday: "short",
  });
  const parts = {};
  for (const part of fmt.formatToParts(date)) {
    if (part.type !== "literal") parts[part.type] = part.value;
  }
  let hour = Number(parts.hour);
  if (hour === 24) hour = 0;
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour,
    minute: Number(parts.minute),
    second: Number(parts.second),
    weekday: parts.weekday,
  };
}

export function chicagoDate(instant) {
  const parts = zonedParts(instant);
  const month = String(parts.month).padStart(2, "0");
  const day = String(parts.day).padStart(2, "0");
  return `${parts.year}-${month}-${day}`;
}

export function weekEndingForInstant(instant = new Date()) {
  return weekEndingForDate(chicagoDate(instant));
}

export function todayChicago(instant = new Date()) {
  return chicagoDate(instant);
}

export function requireWeekBounds(weekEnding) {
  return weekBounds(weekEnding);
}
