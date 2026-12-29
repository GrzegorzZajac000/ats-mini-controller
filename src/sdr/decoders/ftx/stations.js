// App code (not a port).
// The stations an FT8 or FT4 run has placed on the map: whoever sent a
// locator (a CQ or a first answer, "CALL1 CALL2 KO02"), one point per call,
// the latest wins. A 4-character locator is a square of 1° by 2°, so a point
// is that square's centre and the view says the locator, not a coordinate.

export const FTX_MAX_STATIONS = 200;
export const FTX_STATION_AGE_MS = 30 * 60 * 1000;
export const FTX_RINGS_KM = Object.freeze([1000, 5000, 10000]);

const CALL = '[A-Z0-9]*\\d[A-Z0-9]*(?:\\/[A-Z0-9]+)?';
const GRID = '[A-R]{2}\\d{2}';
const CQ_RE = new RegExp(`^CQ (?:(?:[A-Z]{1,4}|\\d{3}) )?(${CALL}) (${GRID})$`);
const REPLY_RE = new RegExp(`^(?:${CALL}|<[^>]+>) (${CALL}) (?:R )?(${GRID})$`);

/** Who a message's locator belongs to, as { call, grid }, or null. RR73 is an answer, not a square. */
export function ftxStation(text) {
  const m = CQ_RE.exec(text) ?? REPLY_RE.exec(text);
  if (!m || m[2] === 'RR73') return null;
  return { call: m[1], grid: m[2] };
}

/** The centre of a 4-character locator as { lat, lon } (the decoders' own copy, so no page module joins this chunk). */
export function ftxGridCentre(grid) {
  return {
    lon: (grid.charCodeAt(0) - 65) * 20 - 180 + Number(grid[2]) * 2 + 1,
    lat: (grid.charCodeAt(1) - 65) * 10 - 90 + Number(grid[3]) + 0.5,
  };
}

export function createFtxStations() {
  /** call → its latest point; a Map keeps the newest last. */
  const stations = new Map();
  return {
    /** A decoded message at slot time `atMs`. */
    note(text, atMs) {
      const found = ftxStation(text);
      if (!found) return;
      const { lat, lon } = ftxGridCentre(found.grid);
      stations.delete(found.call);
      stations.set(found.call, Object.freeze({ key: found.call, label: found.call, grid: found.grid, lat, lon, atMs }));
    },
    /** The map view: the newest stations, none older than FTX_STATION_AGE_MS. */
    view() {
      let newest = -Infinity;
      for (const s of stations.values()) newest = Math.max(newest, s.atMs);
      for (const [call, s] of stations) {
        if (s.atMs < newest - FTX_STATION_AGE_MS || stations.size > FTX_MAX_STATIONS) stations.delete(call);
      }
      return Object.freeze({ points: Object.freeze([...stations.values()]), tracks: Object.freeze([]), ringsKm: FTX_RINGS_KM, fit: 'points' });
    },
    clear() {
      stations.clear();
    },
  };
}
