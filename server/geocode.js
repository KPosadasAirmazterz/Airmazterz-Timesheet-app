const NOMINATIM_URL = "https://nominatim.openstreetmap.org/search";
const USER_AGENT = "AirmazterzTimesheet/0.1 (admin job-site lookup; https://github.com/KPosadasAirmazterz/Airmazterz-Timesheet-app)";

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

export async function geocodeAddress(input, fetchImpl = fetch) {
  const address = cleanPart(input?.address, 200);
  const city = cleanPart(input?.city, 80);
  const query = [address, city].filter(Boolean).join(", ");
  if (!query) fail(400, "Enter an address to look up.");

  const url = new URL(NOMINATIM_URL);
  url.searchParams.set("format", "json");
  url.searchParams.set("limit", "1");
  url.searchParams.set("q", query);

  let response;
  try {
    response = await fetchImpl(url, {
      headers: {
        Accept: "application/json",
        "User-Agent": USER_AGENT,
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
