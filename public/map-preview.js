import { t, translateError } from "./i18n.js";

export function punchMapUrl(latitude, longitude) {
  return `https://www.google.com/maps?q=${latitude},${longitude}`;
}

export function locationCaptured(location) {
  return Boolean(
    location &&
      location.status === "captured" &&
      location.latitude != null &&
      location.longitude != null &&
      Number.isFinite(Number(location.latitude)) &&
      Number.isFinite(Number(location.longitude)),
  );
}

function tilePoint(latitude, longitude, zoom) {
  const scale = 2 ** zoom;
  const x = ((Number(longitude) + 180) / 360) * scale;
  const latRad = (Number(latitude) * Math.PI) / 180;
  const y = ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * scale;
  return { x, y };
}

function siteBadge(siteCheck) {
  if (!siteCheck?.status || !siteCheck.distanceLabel) return null;
  const badge = document.createElement("span");
  badge.className = siteCheck.status === "off_site" ? "site-badge off-site" : "site-badge on-site";
  badge.dataset.siteStatus = siteCheck.status;
  const key = siteCheck.status === "off_site" ? "Off-site · {distance}" : "On-site · {distance}";
  badge.textContent = t(key, { distance: siteCheck.distanceLabel });
  return badge;
}

export function renderMapPreview(location, { label, siteCheck } = {}) {
  const wrap = document.createElement("div");
  wrap.className = "map-preview";
  if (label) {
    const heading = document.createElement("p");
    heading.className = "map-preview-label";
    heading.textContent = t(label);
    wrap.append(heading);
  }

  if (!locationCaptured(location)) {
    const missing = document.createElement("p");
    missing.className = "no-location";
    const reason = location?.reason ? ` (${translateError(location.reason)})` : "";
    missing.textContent = t("No location{reason}", { reason });
    wrap.append(missing);
    return wrap;
  }

  const latitude = Number(location.latitude);
  const longitude = Number(location.longitude);
  const link = document.createElement("a");
  link.className = "map-preview-link";
  link.href = punchMapUrl(latitude, longitude);
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.setAttribute("aria-label", t("Open map"));

  const frame = document.createElement("span");
  frame.className = "map-preview-frame";
  const tiles = document.createElement("span");
  tiles.className = "map-preview-tiles";
  const zoom = 16;
  const point = tilePoint(latitude, longitude, zoom);
  const originX = Math.floor(point.x) - 1;
  const originY = Math.floor(point.y) - 1;
  const maxTile = 2 ** zoom;
  for (let row = 0; row < 3; row += 1) {
    for (let col = 0; col < 3; col += 1) {
      const tileX = ((originX + col) % maxTile + maxTile) % maxTile;
      const tileY = originY + row;
      const img = document.createElement("img");
      img.alt = "";
      img.decoding = "async";
      img.loading = "lazy";
      if (tileY >= 0 && tileY < maxTile) {
        img.src = `/map-tile/${zoom}/${tileX}/${tileY}`;
      }
      tiles.append(img);
    }
  }
  const pinX = (point.x - originX) * 256;
  const pinY = (point.y - originY) * 256;
  tiles.style.transform = `translate(${120 - pinX}px, ${70 - pinY}px)`;
  const pin = document.createElement("span");
  pin.className = "map-preview-pin";
  pin.setAttribute("aria-hidden", "true");
  const credit = document.createElement("span");
  credit.className = "map-preview-credit";
  credit.textContent = "© OpenStreetMap";
  frame.append(tiles, pin, credit);

  const caption = document.createElement("span");
  caption.className = "map-preview-caption";
  caption.textContent = t("Map");
  link.append(frame, caption);
  wrap.append(link);

  const badge = siteBadge(siteCheck);
  if (badge) wrap.append(badge);
  return wrap;
}
