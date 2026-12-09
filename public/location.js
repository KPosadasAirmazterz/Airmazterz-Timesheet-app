/** GPS capture for clock in and clock out. A failed fix never throws. */

export const GPS_OPTIONS = {
  enableHighAccuracy: true,
  timeout: 12000,
  maximumAge: 0,
};

/** A fix is reusable only while it is strictly under two minutes old. */
export const FRESH_FIX_MS = 2 * 60 * 1000;

export function gpsMessage(error) {
  const code = error?.code;
  if (code === 1) return "GPS permission was denied.";
  if (code === 2) return "GPS location is unavailable.";
  if (code === 3) return "GPS request timed out.";
  return "GPS location is unavailable.";
}

export function fixFromPosition(position, nowMs) {
  const coords = position?.coords;
  if (!coords) return null;
  const { latitude, longitude } = coords;
  // 0 is a real coordinate. Only null and non-numbers are missing.
  if (latitude == null || longitude == null) return null;
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  const accuracy = Number.isFinite(coords.accuracy) ? coords.accuracy : null;
  return {
    latitude,
    longitude,
    accuracy,
    capturedAt: new Date(nowMs).toISOString(),
  };
}

function captured(fix, reused) {
  return {
    status: "captured",
    reason: null,
    latitude: fix.latitude,
    longitude: fix.longitude,
    accuracy: fix.accuracy ?? null,
    capturedAt: fix.capturedAt,
    reused,
  };
}

export function reuseFreshFix(cachedFix, nowMs) {
  if (!cachedFix || cachedFix.latitude == null || cachedFix.longitude == null) return null;
  const capturedAt = Date.parse(cachedFix.capturedAt);
  if (!Number.isFinite(capturedAt)) return null;
  const age = nowMs - capturedAt;
  if (age < 0 || age >= FRESH_FIX_MS) return null;
  return captured(cachedFix, true);
}

/**
 * Try the GPS radio twice. Then reuse a fix from the last two minutes.
 * If that is also missing, return status "no_location" and the reason.
 */
export async function captureLocation({ getPosition, getCache, setCache, now = () => Date.now(), onAttempt }) {
  let lastReason = "GPS location is unavailable.";
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    if (onAttempt) onAttempt(attempt);
    try {
      const position = await getPosition();
      const fix = fixFromPosition(position, now());
      if (!fix) {
        lastReason = "GPS location is unavailable.";
        continue;
      }
      if (setCache) setCache(fix);
      return captured(fix, false);
    } catch (error) {
      lastReason = gpsMessage(error);
    }
  }
  const reused = reuseFreshFix(getCache ? getCache() : null, now());
  if (reused) return reused;
  return {
    status: "no_location",
    reason: lastReason,
    latitude: null,
    longitude: null,
    accuracy: null,
    capturedAt: null,
    reused: false,
  };
}
