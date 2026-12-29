// 4-character Maidenhead locator (e.g. "JO91") from decimal degrees.
// 4 characters are all the PSK Reporter MQTT topic filter accepts, and the
// stored geolocation is rounded to 2 decimals (~1.1 km) anyway, so a longer
// locator would imply precision we don't have.
export default function latLonToGrid4(latitude, longitude) {
  if (
    typeof latitude !== 'number' ||
    typeof longitude !== 'number' ||
    Number.isNaN(latitude) ||
    Number.isNaN(longitude)
  ) {
    return null;
  }
  // Clamp so 90°N / 180°E fall into the last field instead of one past it.
  const lon = Math.min(Math.max(longitude, -180), 179.999999) + 180;
  const lat = Math.min(Math.max(latitude, -90), 89.999999) + 90;
  return (
    String.fromCharCode(65 + Math.floor(lon / 20)) +
    String.fromCharCode(65 + Math.floor(lat / 10)) +
    String(Math.floor((lon % 20) / 2)) +
    String(Math.floor(lat % 10))
  );
}
