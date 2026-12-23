const USER_AGENT =
  "AirmazterzTimesheet/0.1 (admin map preview; https://github.com/KPosadasAirmazterz/Airmazterz-Timesheet-app)";
const cache = new Map();
const MAX_CACHE = 200;

function fail(status, message) {
  const error = new Error(message);
  error.status = status;
  throw error;
}

function parseTilePart(value, max) {
  if (!/^\d+$/.test(String(value || ""))) fail(400, "Map tile is invalid.");
  const number = Number(value);
  if (!Number.isInteger(number) || number < 0 || number > max) fail(400, "Map tile is invalid.");
  return number;
}

export async function readMapTile(zoomRaw, xRaw, yRaw, fetchImpl = fetch) {
  const zoom = parseTilePart(zoomRaw, 19);
  const limit = 2 ** zoom;
  const x = parseTilePart(xRaw, limit - 1);
  const y = parseTilePart(yRaw, limit - 1);
  const key = `${zoom}/${x}/${y}`;
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now()) return hit;

  let response;
  try {
    response = await fetchImpl(`https://tile.openstreetmap.org/${zoom}/${x}/${y}.png`, {
      headers: {
        Accept: "image/png",
        "User-Agent": USER_AGENT,
        Referer: "https://www.openstreetmap.org/",
      },
    });
  } catch {
    fail(503, "Map preview is unavailable.");
  }
  if (!response.ok) fail(503, "Map preview is unavailable.");
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length < 200) fail(503, "Map preview is unavailable.");
  const tile = {
    buffer,
    contentType: "image/png",
    expires: Date.now() + 6 * 60 * 60 * 1000,
  };
  if (cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value);
  cache.set(key, tile);
  return tile;
}
