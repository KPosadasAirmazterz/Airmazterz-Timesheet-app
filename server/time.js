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

export function zonedDate(instant, timeZone = TIME_ZONE) {
  const date = instant instanceof Date ? instant : new Date(instant);
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: timeZone || TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const parts = {};
  for (const part of fmt.formatToParts(date)) {
    if (part.type !== "literal") parts[part.type] = part.value;
  }
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export function chicagoDate(instant) {
  return zonedDate(instant, TIME_ZONE);
}

export function weekEndingForInstant(instant = new Date(), timeZone = TIME_ZONE) {
  return weekEndingForDate(zonedDate(instant, timeZone));
}

export function todayChicago(instant = new Date()) {
  return chicagoDate(instant);
}

export function todayInZone(instant = new Date(), timeZone = TIME_ZONE) {
  return zonedDate(instant, timeZone);
}

export function requireWeekBounds(weekEnding) {
  return weekBounds(weekEnding);
}
