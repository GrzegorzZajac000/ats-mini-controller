// Resolve a logged frequency and timestamp to an EiBi station name.
// Pure and dependency-free (imported by plain-Node scripts too).
//
// Returns '' rather than a best guess when nothing matches: an unlabelled log
// entry is honest, a wrong label is not.

// SSB tuning carries a BFO offset of up to a few hundred Hz, and the device
// reports frequency in 1 kHz units for AM. 1 kHz of tolerance covers both
// without reaching the neighbouring broadcast channel (5 kHz spacing).
const TOLERANCE_KHZ = 1;

function windowOpen(record, minutesUtc) {
  const { startMin, endMin } = record;
  if (startMin === endMin) return true;
  // A window such as 2300-0200 wraps past midnight and is therefore open when
  // the current minute is after the start OR before the end.
  if (endMin < startMin) return minutesUtc >= startMin || minutesUtc < endMin;
  return minutesUtc >= startMin && minutesUtc < endMin;
}

function windowDurationMinutes(record) {
  const { startMin, endMin } = record;
  if (startMin === endMin) {
    // No time restriction means this broadcast claims the whole day, the least
    // specific claim there is. It must lose to every real window.
    return 1440;
  }
  if (endMin > startMin) {
    return endMin - startMin;
  }
  // Window wraps past midnight (e.g. 2300-0200).
  return 1440 - startMin + endMin;
}

export function matchEibiStation(stations, freqHz, atMs) {
  if (!Array.isArray(stations) || !stations.length) return '';
  const freqKHz = freqHz / 1000;
  const d = new Date(atMs);
  const minutesUtc = d.getUTCHours() * 60 + d.getUTCMinutes();

  let bestMatch = null;
  let bestDuration = Infinity;

  for (let i = 0; i < stations.length; i++) {
    const rec = stations[i];
    if (Math.abs(rec.freqKHz - freqKHz) > TOLERANCE_KHZ) continue;
    if (!windowOpen(rec, minutesUtc)) continue;
    // Skip entries with no station name; a later candidate may carry a real name.
    if (!rec.station) continue;

    const duration = windowDurationMinutes(rec);
    // Narrowest (shortest) window wins. Ties: keep the first candidate.
    if (duration < bestDuration) {
      bestMatch = rec;
      bestDuration = duration;
    }
  }

  return bestMatch ? bestMatch.station : '';
}

export default matchEibiStation;
