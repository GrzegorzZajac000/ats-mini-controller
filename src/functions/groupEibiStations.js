/**
 * Groups filtered EiBi rows into one entry per (frequency, receive-mode).
 *
 * Pure and time-independent — on-air status is NOT baked in here (it changes
 * every 30s); the card computes it at render from each station's windows.
 *
 * The EiBi file repeats a frequency at two levels: the same station appears once
 * per language/time slot, AND different stations share one frequency. Both
 * collapse here:
 *   - distinct station within a group = (station name + ITU country), so a brand
 *     relayed from two countries yields two location-distinct lines;
 *   - each distinct station aggregates its languages, targets, and schedule
 *     windows across the merged rows.
 *
 * @param {Array} rows - filtered EiBi records (freqKHz, freqHz, mode, modeLabel,
 *   station, itu, language, target, startMin, endMin, days)
 * @returns {Array} group objects:
 *   { key, freqKHz, freqHz, mode, stations: [{station, itu, languages[],
 *     targets[], windows:[{startMin,endMin,days,modeLabel}]}], itus[],
 *     station (=primary name), primaryItu }
 */

function ciCompare(a, b) {
  return (a || '').localeCompare(b || '', undefined, { sensitivity: 'base' });
}

export default function groupEibiStations(rows) {
  const groups = new Map(); // key -> group
  const stationIndex = new Map(); // key -> Map(stationKey -> station obj)
  const ituSets = new Map(); // key -> Set(itu)

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const mode = r.mode || 'AM';
    const key = r.freqHz + '|' + mode;

    let g = groups.get(key);
    if (!g) {
      g = {
        key,
        freqKHz: r.freqKHz,
        freqHz: r.freqHz,
        mode,
        stations: [],
        itus: [],
        station: '',
        primaryItu: '',
      };
      groups.set(key, g);
      stationIndex.set(key, new Map());
      ituSets.set(key, new Set());
    }

    const station = r.station || '';
    const itu = r.itu || '';
    const sKey = station + '|' + itu;
    const sIdx = stationIndex.get(key);
    let s = sIdx.get(sKey);
    if (!s) {
      s = { station, itu, languages: [], targets: [], windows: [] };
      sIdx.set(sKey, s);
      g.stations.push(s);
    }

    if (r.language && !s.languages.includes(r.language)) s.languages.push(r.language);
    if (r.target && !s.targets.includes(r.target)) s.targets.push(r.target);
    s.windows.push({
      startMin: r.startMin,
      endMin: r.endMin,
      days: r.days,
      modeLabel: r.modeLabel || 'AM',
    });

    const ituSet = ituSets.get(key);
    if (itu && !ituSet.has(itu)) {
      ituSet.add(itu);
      g.itus.push(itu);
    }
  }

  const out = [];
  for (const g of groups.values()) {
    // Primary station = alphabetically-first name (case-insensitive), ITU as
    // tiebreak. Used for the collapsed line and as the name-sort key.
    let primary = g.stations[0];
    for (let i = 1; i < g.stations.length; i++) {
      const s = g.stations[i];
      const c = ciCompare(s.station, primary.station);
      if (c < 0 || (c === 0 && (s.itu || '').localeCompare(primary.itu || '') < 0)) {
        primary = s;
      }
    }
    g.station = primary ? primary.station : '';
    g.primaryItu = primary ? primary.itu : '';
    out.push(g);
  }

  return out;
}
