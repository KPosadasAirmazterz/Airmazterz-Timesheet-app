/** Site clock labels. Payroll and display both use the job site IANA zone. */

export const FALLBACK_TIME_ZONE = "America/Chicago";

const ZONE_LABELS = {
  "America/New_York": "ET",
  "America/Detroit": "ET",
  "America/Kentucky/Louisville": "ET",
  "America/Kentucky/Monticello": "ET",
  "America/Indiana/Indianapolis": "ET",
  "America/Indiana/Vincennes": "ET",
  "America/Indiana/Winamac": "ET",
  "America/Indiana/Marengo": "ET",
  "America/Indiana/Petersburg": "ET",
  "America/Indiana/Vevay": "ET",
  "America/Chicago": "CT",
  "America/Indiana/Tell_City": "CT",
  "America/Indiana/Knox": "CT",
  "America/Menominee": "CT",
  "America/North_Dakota/Center": "CT",
  "America/North_Dakota/New_Salem": "CT",
  "America/North_Dakota/Beulah": "CT",
  "America/Denver": "MT",
  "America/Boise": "MT",
  "America/Phoenix": "MST",
  "America/Los_Angeles": "PT",
  "America/Anchorage": "AKT",
  "America/Juneau": "AKT",
  "America/Sitka": "AKT",
  "America/Metlakatla": "AKT",
  "America/Yakutat": "AKT",
  "America/Nome": "AKT",
  "America/Adak": "HT",
  "Pacific/Honolulu": "HT",
};

export function normalizeTimeZone(value) {
  const zone = typeof value === "string" ? value.trim() : "";
  if (!zone || zone.startsWith("Etc/")) return FALLBACK_TIME_ZONE;
  try {
    Intl.DateTimeFormat("en-US", { timeZone: zone }).format(new Date());
    return zone;
  } catch {
    return FALLBACK_TIME_ZONE;
  }
}

export function zoneLabel(timeZone) {
  const zone = normalizeTimeZone(timeZone);
  if (ZONE_LABELS[zone]) return ZONE_LABELS[zone];
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      timeZoneName: "short",
    }).formatToParts(new Date());
    const name = parts.find((part) => part.type === "timeZoneName")?.value || "";
    const compact = name.replace(/[^A-Za-z]/g, "").toUpperCase();
    return compact.slice(0, 4) || "CT";
  } catch {
    return "CT";
  }
}

function partsFor(iso, timeZone, options, locale = "en-US") {
  const date = iso instanceof Date ? iso : new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  const fmt = new Intl.DateTimeFormat(locale, {
    timeZone: normalizeTimeZone(timeZone),
    hourCycle: "h12",
    ...options,
  });
  const parts = {};
  for (const part of fmt.formatToParts(date)) {
    if (part.type !== "literal") parts[part.type] = part.value;
  }
  return parts;
}

export function formatPunchWhen(iso, timeZone, locale = "en-US") {
  const parts = partsFor(
    iso,
    timeZone,
    {
      weekday: "short",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    },
    locale,
  );
  if (!parts) return "";
  const period = String(parts.dayPeriod || "")
    .replace(/\s/g, "")
    .toUpperCase();
  return `${parts.weekday}, ${parts.month} ${parts.day}, ${parts.hour}:${parts.minute} ${period} ${zoneLabel(timeZone)}`;
}

export function formatPunchClock(iso, timeZone, locale = "en-US") {
  const parts = partsFor(
    iso,
    timeZone,
    {
      hour: "numeric",
      minute: "2-digit",
    },
    locale,
  );
  if (!parts) return "";
  const period = String(parts.dayPeriod || "")
    .replace(/\s/g, "")
    .toUpperCase();
  return `${parts.hour}:${parts.minute} ${period} ${zoneLabel(timeZone)}`;
}

export function zonedWall(iso, timeZone) {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: normalizeTimeZone(timeZone),
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const parts = {};
  for (const part of fmt.formatToParts(date)) {
    if (part.type !== "literal") parts[part.type] = part.value;
  }
  if (parts.hour === "24") parts.hour = "00";
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

export function zonedWallToIso(wall, timeZone) {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(wall || "");
  if (!match) return null;
  const zone = normalizeTimeZone(timeZone);
  const desired = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), Number(match[4]), Number(match[5]));
  let guess = desired;
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  for (let step = 0; step < 4; step += 1) {
    const parts = {};
    for (const part of fmt.formatToParts(new Date(guess))) {
      if (part.type !== "literal") parts[part.type] = part.value;
    }
    const hour = parts.hour === "24" ? 0 : Number(parts.hour);
    const got = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), hour, Number(parts.minute));
    if (got === desired) break;
    guess += desired - got;
  }
  return new Date(guess).toISOString();
}
