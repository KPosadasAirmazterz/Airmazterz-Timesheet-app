import { find } from "geo-tz";
import {
  FALLBACK_TIME_ZONE,
  formatPunchClock,
  formatPunchWhen,
  normalizeTimeZone,
  zoneLabel,
} from "../public/shared/timezone.js";
import { snapToSunday, zonedDate } from "./time.js";

export { FALLBACK_TIME_ZONE, formatPunchClock, formatPunchWhen, normalizeTimeZone, zoneLabel };

const COORD_ADDRESS = /^(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)$/;

export function lookupTimeZone(latitude, longitude) {
  const lat = Number(latitude);
  const lng = Number(longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    return FALLBACK_TIME_ZONE;
  }
  try {
    const zones = find(lat, lng);
    return normalizeTimeZone(Array.isArray(zones) ? zones[0] : zones);
  } catch {
    return FALLBACK_TIME_ZONE;
  }
}

function parseCoordinateAddress(address) {
  const match = COORD_ADDRESS.exec(String(address || "").trim());
  if (!match) return null;
  const latitude = Number(match[1]);
  const longitude = Number(match[2]);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  return { latitude, longitude };
}

function tableColumns(db, table) {
  return db.prepare(`PRAGMA table_info(${table})`).all().map((column) => column.name);
}

function projectLocation(db, projectId) {
  const projectColumns = tableColumns(db, "projects");
  const companyColumns = tableColumns(db, "companies");
  const punchColumns = tableColumns(db, "punches");
  const addressSelect = projectColumns.includes("site_address") ? "p.site_address" : "'' AS site_address";
  const companyJoin = projectColumns.includes("company_id") ? "LEFT JOIN companies c ON c.id = p.company_id" : "";
  const latSelect = companyJoin && companyColumns.includes("site_lat") ? "c.site_lat" : "NULL AS site_lat";
  const lngSelect = companyJoin && companyColumns.includes("site_lng") ? "c.site_lng" : "NULL AS site_lng";
  const row = db
    .prepare(
      `SELECT ${addressSelect}, ${latSelect}, ${lngSelect}
       FROM projects p
       ${companyJoin}
       WHERE p.id = ?`,
    )
    .get(projectId);
  if (!row) return null;
  if (row.site_lat != null && row.site_lng != null) {
    return { latitude: Number(row.site_lat), longitude: Number(row.site_lng) };
  }
  if (punchColumns.includes("in_lat") && punchColumns.includes("in_lng")) {
    const punch = db
      .prepare(
        `SELECT in_lat, in_lng
         FROM punches
         WHERE project_id = ? AND in_lat IS NOT NULL AND in_lng IS NOT NULL
         ORDER BY clock_in_at DESC, id DESC
         LIMIT 1`,
      )
      .get(projectId);
    if (punch) return { latitude: Number(punch.in_lat), longitude: Number(punch.in_lng) };
  }
  return parseCoordinateAddress(row.site_address);
}

export function timeZoneForProject(db, projectId) {
  if (!projectId) return FALLBACK_TIME_ZONE;
  const stored = db.prepare("SELECT time_zone FROM projects WHERE id = ?").get(projectId)?.time_zone;
  if (stored) return normalizeTimeZone(stored);
  return deriveProjectTimeZone(db, projectId);
}

export function deriveProjectTimeZone(db, projectId) {
  const location = projectLocation(db, projectId);
  if (!location) return FALLBACK_TIME_ZONE;
  return lookupTimeZone(location.latitude, location.longitude);
}

export function recomputeProjectTimeZone(db, projectId) {
  if (!projectId) return FALLBACK_TIME_ZONE;
  const zone = deriveProjectTimeZone(db, projectId);
  db.prepare("UPDATE projects SET time_zone = ? WHERE id = ?").run(zone, projectId);
  return zone;
}

export function recomputeCompanyTimeZones(db, companyId) {
  if (!companyId) return;
  const projects = db.prepare("SELECT id FROM projects WHERE company_id = ?").all(companyId);
  for (const project of projects) recomputeProjectTimeZone(db, project.id);
}

export function backfillSiteTimeZones(db) {
  const projects = db.prepare("SELECT id FROM projects").all();
  for (const project of projects) recomputeProjectTimeZone(db, project.id);
}

export function attachTimeZones(db, punches) {
  const ids = [...new Set((punches || []).map((punch) => punch.project_id || punch.projectId).filter(Boolean))];
  const zones = new Map();
  if (ids.length) {
    const placeholders = ids.map(() => "?").join(", ");
    const rows = db.prepare(`SELECT id, time_zone FROM projects WHERE id IN (${placeholders})`).all(...ids);
    for (const row of rows) zones.set(row.id, normalizeTimeZone(row.time_zone));
  }
  return (punches || []).map((punch) => ({
    ...punch,
    time_zone: zones.get(punch.project_id || punch.projectId) || FALLBACK_TIME_ZONE,
  }));
}

export function punchTimeZone(punch) {
  return normalizeTimeZone(punch?.time_zone || punch?.timeZone);
}

export function punchLocalDate(punch) {
  return zonedDate(punch.clock_in_at || punch.clockInAt, punchTimeZone(punch));
}

export function weekEndingForPunch(punch) {
  return snapToSunday(punchLocalDate(punch));
}

export function clockLabel(instant, timeZone) {
  return formatPunchWhen(instant, timeZone);
}
