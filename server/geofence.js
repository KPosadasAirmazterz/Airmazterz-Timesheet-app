const EARTH_METERS = 6_371_000;
const METERS_TO_FEET = 3.280839895;
const FEET_PER_MILE = 5280;
export const DEFAULT_GEOFENCE_RADIUS_FT = 500;

function toRad(degrees) {
  return (Number(degrees) * Math.PI) / 180;
}

/** Great-circle distance in feet between two WGS84 points. */
export function haversineFeet(lat1, lng1, lat2, lng2) {
  const φ1 = toRad(lat1);
  const φ2 = toRad(lat2);
  const Δφ = toRad(lat2 - lat1);
  const Δλ = toRad(lng2 - lng1);
  const a =
    Math.sin(Δφ / 2) * Math.sin(Δφ / 2) +
    Math.cos(φ1) * Math.cos(φ2) * Math.sin(Δλ / 2) * Math.sin(Δλ / 2);
  const meters = 2 * EARTH_METERS * Math.asin(Math.min(1, Math.sqrt(a)));
  return meters * METERS_TO_FEET;
}

export function formatDistanceFeet(feet) {
  const value = Number(feet);
  if (!Number.isFinite(value) || value < 0) return "";
  if (value < FEET_PER_MILE) return `${Math.round(value)} ft`;
  const miles = value / FEET_PER_MILE;
  const rounded = miles >= 10 ? Math.round(miles) : Math.round(miles * 10) / 10;
  return `${rounded} mi`;
}

export function siteFromCompany(row) {
  if (!row) return null;
  const lat = row.site_lat ?? row.siteLat ?? row.lat;
  const lng = row.site_lng ?? row.siteLng ?? row.lng;
  if (lat == null || lng == null) return null;
  const latitude = Number(lat);
  const longitude = Number(lng);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  const radiusRaw = row.geofence_radius_ft ?? row.geofenceRadiusFt ?? row.radiusFt;
  const radius = Number(radiusRaw);
  return {
    lat: latitude,
    lng: longitude,
    radiusFt: Number.isFinite(radius) && radius > 0 ? radius : DEFAULT_GEOFENCE_RADIUS_FT,
  };
}

function capturedPoint(location) {
  if (!location || location.status !== "captured") return null;
  const latitude = Number(location.latitude);
  const longitude = Number(location.longitude);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  return { latitude, longitude };
}

/**
 * Flag-only site check. Returns null when the company has no geofence
 * or the punch has no GPS, so callers can hide the badge.
 */
export function siteCheck(location, site) {
  const fence = siteFromCompany(site) || (site?.lat != null && site?.lng != null ? siteFromCompany({
    site_lat: site.lat,
    site_lng: site.lng,
    geofence_radius_ft: site.radiusFt,
  }) : null);
  const point = capturedPoint(location);
  if (!fence || !point) return null;
  const distanceFeet = haversineFeet(point.latitude, point.longitude, fence.lat, fence.lng);
  const onSite = distanceFeet <= fence.radiusFt;
  const distanceLabel = formatDistanceFeet(distanceFeet);
  return {
    status: onSite ? "on_site" : "off_site",
    distanceFeet: Math.round(distanceFeet),
    distanceLabel,
    radiusFt: fence.radiusFt,
    badge: `${onSite ? "On-site" : "Off-site"} · ${distanceLabel}`,
  };
}
