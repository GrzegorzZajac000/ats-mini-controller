/**
 * Compute the current ITU broadcasting season code (e.g. 'a26', 'b25').
 * A-season: last Sunday of March → last Sunday of October (UTC).
 * B-season: everything else (and crosses calendar year boundary).
 */
function lastSundayOf(year, monthIndex) {
  // Last day of the month
  const d = new Date(Date.UTC(year, monthIndex + 1, 0));
  // Walk back to Sunday (0)
  d.setUTCDate(d.getUTCDate() - d.getUTCDay());
  return d;
}

export default function computeSeason(now = new Date()) {
  const year = now.getUTCFullYear();
  const aStart = lastSundayOf(year, 2);
  const aEnd = lastSundayOf(year, 9);

  if (now >= aStart && now < aEnd) {
    return 'a' + String(year % 100).padStart(2, '0');
  }
  // B-season: if before March, attribute to previous year
  const bYear = now < aStart ? year - 1 : year;
  return 'b' + String(bYear % 100).padStart(2, '0');
}
