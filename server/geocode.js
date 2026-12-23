const CACHE_DECIMALS = 4;
const NOMINATIM_TIMEOUT_MS = 4000;
const USER_AGENT = "AirmazterzTimesheet/0.1 (partner work-site address; https://github.com/KPosadasAirmazterz/Airmazterz-Timesheet-app)";

export function formatCoordinates(latitude, longitude) {
  return `${Number(latitude).toFixed(CACHE_DECIMALS)}, ${Number(longitude).toFixed(CACHE_DECIMALS)}`;
}

export function coordinateKey(latitude, longitude) {
  return {
    latKey: Number(latitude).toFixed(CACHE_DECIMALS),
    lngKey: Number(longitude).toFixed(CACHE_DECIMALS),
  };
}

function readCache(db, latitude, longitude) {
  const { latKey, lngKey } = coordinateKey(latitude, longitude);
  return db.prepare("SELECT address FROM geo_address_cache WHERE lat_key = ? AND lng_key = ?").get(latKey, lngKey)?.address || "";
}

function writeCache(db, latitude, longitude, address) {
  const { latKey, lngKey } = coordinateKey(latitude, longitude);
  db.prepare(
    `INSERT INTO geo_address_cache (lat_key, lng_key, address, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(lat_key, lng_key) DO UPDATE SET address = excluded.address, updated_at = excluded.updated_at`,
  ).run(latKey, lngKey, address, new Date().toISOString());
}

export async function nominatimReverseGeocode(latitude, longitude) {
  const url = new URL("https://nominatim.openstreetmap.org/reverse");
  url.searchParams.set("format", "jsonv2");
  url.searchParams.set("lat", String(latitude));
  url.searchParams.set("lon", String(longitude));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), NOMINATIM_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
      signal: controller.signal,
    });
    if (!response.ok) return "";
    const data = await response.json().catch(() => ({}));
    return typeof data.display_name === "string" ? data.display_name.trim() : "";
  } catch {
    return "";
  } finally {
    clearTimeout(timer);
  }
}

export function coordinateGeocode(latitude, longitude) {
  return formatCoordinates(latitude, longitude);
}

export function defaultReverseGeocode() {
  if (process.env.REVERSE_GEOCODE === "coordinates") return coordinateGeocode;
  return nominatimReverseGeocode;
}

export async function resolveWorkSiteAddress(db, latitude, longitude, reverseGeocode = defaultReverseGeocode()) {
  const cached = readCache(db, latitude, longitude);
  if (cached) return cached;
  let address = "";
  try {
    address = String((await reverseGeocode(latitude, longitude)) || "").trim();
  } catch {
    address = "";
  }
  if (!address) address = formatCoordinates(latitude, longitude);
  writeCache(db, latitude, longitude, address);
  return address;
}
