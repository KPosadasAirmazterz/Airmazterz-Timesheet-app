const REASON_MAX = 300;

function blank(reason) {
  return {
    status: "no_location",
    reason: String(reason || "No location").slice(0, REASON_MAX),
    latitude: null,
    longitude: null,
    accuracy: null,
    capturedAt: null,
  };
}

/** Accept a client fix, or keep an explicit no-location result with its reason. */
export function normalizeLocation(input) {
  if (!input || typeof input !== "object") return blank("No location");

  const missingCoords = input.latitude == null || input.longitude == null;
  if (input.status === "no_location" || missingCoords) {
    return blank(input.reason || "No location");
  }

  const latitude = Number(input.latitude);
  const longitude = Number(input.longitude);
  if (
    !Number.isFinite(latitude) ||
    !Number.isFinite(longitude) ||
    latitude < -90 ||
    latitude > 90 ||
    longitude < -180 ||
    longitude > 180
  ) {
    return blank("GPS reading was invalid.");
  }

  let accuracy = input.accuracy == null || input.accuracy === "" ? null : Number(input.accuracy);
  if (accuracy != null && (!Number.isFinite(accuracy) || accuracy < 0 || accuracy > 100_000)) {
    accuracy = null;
  }

  let capturedAt = null;
  if (typeof input.capturedAt === "string" && Number.isFinite(Date.parse(input.capturedAt))) {
    capturedAt = new Date(input.capturedAt).toISOString();
  }

  return {
    status: "captured",
    reason: null,
    latitude,
    longitude,
    accuracy,
    capturedAt,
  };
}
