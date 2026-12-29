const EARTH_RADIUS_KM = 6371;

function toRad(deg) {
  return (deg * Math.PI) / 180;
}

/**
 * Great-circle (haversine) distance in kilometres between two
 * { lat, lon } points given in decimal degrees. Returns Infinity if either
 * point is missing coordinates, so callers can sort unknowns to the bottom.
 */
export default function distanceKm(a, b) {
  if (
    !a || !b ||
    typeof a.lat !== 'number' || typeof a.lon !== 'number' ||
    typeof b.lat !== 'number' || typeof b.lon !== 'number'
  ) {
    return Infinity;
  }

  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);

  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;

  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}
