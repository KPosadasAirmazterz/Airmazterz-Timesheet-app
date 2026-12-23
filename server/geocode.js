const CACHE_DECIMALS = 4;
const NOMINATIM_TIMEOUT_MS = 4000;
const NOMINATIM_SEARCH_URL = "https://nominatim.openstreetmap.org/search";
const REVERSE_USER_AGENT =
  "AirmazterzTimesheet/0.1 (partner work-site address; https://github.com/KPosadasAirmazterz/Airmazterz-Timesheet-app)";
const SEARCH_USER_AGENT =
  "AirmazterzTimesheet/0.1 (admin job-site lookup; https://github.com/KPosadasAirmazterz/Airmazterz-Timesheet-app)";

function fail(status, message) {
  const error = new Error(message);
  error.status = status;
  throw error;
}

function cleanPart(value, max) {
  if (value == null) return "";
  if (typeof value !== "string") fail(400, "Enter an address to look up.");
  return value.replace(/\s+/g, " ").trim().slice(0, max);
}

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
      headers: { "User-Agent": REVERSE_USER_AGENT, Accept: "application/json" },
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

export async function geocodeAddress(input, fetchImpl = fetch) {
  const address = cleanPart(input?.address, 200);
  const city = cleanPart(input?.city, 80);
  const query = [address, city].filter(Boolean).join(", ");
  if (!query) fail(400, "Enter an address to look up.");

  const url = new URL(NOMINATIM_SEARCH_URL);
  url.searchParams.set("format", "json");
  url.searchParams.set("limit", "1");
  url.searchParams.set("q", query);

  let response;
  try {
    response = await fetchImpl(url, {
      headers: {
        Accept: "application/json",
        "User-Agent": SEARCH_USER_AGENT,
      },
    });
  } catch {
    fail(503, "Could not look up that address. Check the connection and try again.");
  }

  if (!response.ok) {
    fail(503, "Could not look up that address. Check the connection and try again.");
  }

  let rows;
  try {
    rows = await response.json();
  } catch {
    fail(503, "Could not look up that address. Check the connection and try again.");
  }

  const hit = Array.isArray(rows) ? rows[0] : null;
  const latitude = Number(hit?.lat);
  const longitude = Number(hit?.lon);
  if (!hit || !Number.isFinite(latitude) || !Number.isFinite(longitude)) {
    fail(404, "No coordinates were found for that address.");
  }

  return {
    latitude,
    longitude,
    label: typeof hit.display_name === "string" ? hit.display_name : query,
  };
}
