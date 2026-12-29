'use client';

// App code (not a port). The Stations tab's Aviation source:
// what the user looked for, the airports and navaids near it, and the rules
// for tuning and monitoring their frequencies. The data is fetched from the
// committed tiles (src/sdr/aviation/load.js), never imported into a chunk.
//
// Location: opt-in on a press. "Use my location" asks the browser
// only then; the saved site location (`ats-mini-location`) is read, never
// written, and NOT through useGeolocation (an initial-load module: the shared-chunk
// re-split trap). The point stays in module memory for the session and never leaves
// the page: a request names a 20° × 30° tile, nothing finer.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { MAX_VFOS } from '@/sdr/SdrService';
import { PRESET_DEMOD_FIELDS } from '@/sdr/presets';
import { setAviationLabels } from '../../stations/aviationLabels';
import { getAviationIndex, getAviationTile, useAviationTiles } from '@/sdr/aviation/load.js';
import { parseLocation } from '@/sdr/aviation/geo.js';
import { airportByCode, findByCode, nearestAirports, nearestNavaids, searchByName } from '@/sdr/aviation/query.js';
import { scanUsableFraction } from '@/sdr/scan/scanPlan';
import { airTuning } from '@/sdr/aviation/tuning.js';

/** How far around the point tiles are loaded, and airports listed (km). */
export const AVIATION_RADIUS_KM = 250;
/** Airports listed per query. */
export const AIRPORT_LIMIT = 6;
/** Navaids listed per query, within NAVAID_MAX_KM. */
export const NAVAID_LIMIT = 10;
export const NAVAID_MAX_KM = 150;
/** At most this many frequencies go to the scanner's list. */
export const MONITOR_MAX = 24;

const SAVED_LOCATION_KEY = 'ats-mini-location';
// A position the browser found within the last 10 minutes will do.
const GEO_OPTIONS = Object.freeze({ enableHighAccuracy: false, timeout: 10_000, maximumAge: 600_000 });

// The controller's own first: what an airport talks on.
const MONITOR_FIRST = ['TWR', 'GND', 'APP', 'DEP', 'ATIS', 'DEL'];

/** The label a frequency shows: its type code, or for OTHER the type as published. */
export function freqType(freq) {
  if (freq.code === 'OTHER') return freq.raw || 'OTHER';
  return freq.code;
}

// How a channel is tuned: in src/sdr/aviation/tuning.js since the
// band plan list tunes airport frequencies too; re-exported for this tab.
export { airTuning };

/** An airport's frequencies for the scanner's list: the controllers first, each Hz once, at most 24, only what the source tunes. */
export function monitorEntries(frequencies, maxHz) {
  const rank = f => {
    const at = MONITOR_FIRST.indexOf(f.code);
    return at < 0 ? MONITOR_FIRST.length : at;
  };
  const sorted = frequencies.map((f, i) => ({ f, i })).sort((a, b) => rank(a.f) - rank(b.f) || a.i - b.i);
  const seen = new Set();
  const out = [];
  for (const { f } of sorted) {
    if (!(f.hz > 0 && f.hz <= maxHz) || seen.has(f.hz)) continue;
    seen.add(f.hz);
    out.push({ freqHz: f.hz, bandwidthHz: airTuning(f).bandwidth });
    if (out.length === MONITOR_MAX) break;
  }
  return out;
}

/**
 * Which of `entries` a VFO can hear without moving the capture: within the
 * usable share of the effective rate around the centre (the scanner's own
 * rule, scanUsableFraction). `add`: those that also fit under MAX_VFOS.
 */
export function vfoFit(entries, { centreHz, rateHz, vfoCount }) {
  const widthHz = Math.round(scanUsableFraction(rateHz) * rateHz);
  const half = widthHz / 2;
  const fitting = entries.filter(e => Math.abs(e.freqHz - centreHz) <= half);
  const room = Math.max(0, MAX_VFOS - vfoCount);
  const hz = entries.map(e => e.freqHz);
  const spanHz = hz.length ? Math.max(...hz) - Math.min(...hz) : 0;
  return { fitting, add: fitting.slice(0, room), room, n: entries.length, widthHz, spanHz };
}

/** A VFO's demodulator fields (the preset's own list), copied: what Monitor's Undo puts back. */
export function demodSnapshot(vfo) {
  const out = {};
  for (const key of PRESET_DEMOD_FIELDS) if (vfo[key] !== undefined) out[key] = structuredClone(vfo[key]);
  return out;
}

// Each demodulator field through the service's own setter (mode and width
// go together: setVfoMode resets the width; the AGC's three numbers are one
// custom patch).
const DEMOD_SETTERS = {
  stepHz: 'setVfoStep',
  filterShape: 'setVfoFilterShape',
  passbandHz: 'setVfoPassbandHz',
  stepSnap: 'setVfoStepSnap',
  squelchEnabled: 'setVfoSquelchEnabled',
  squelchDbfs: 'setVfoSquelchDb',
  squelchSnrDb: 'setVfoSquelchSnrDb',
  squelchOpenOn: 'setVfoSquelchOpenOn',
  squelchTailMs: 'setVfoSquelchTailMs',
  ctcssHz: 'setVfoCtcssHz',
  highpass: 'setVfoHighpass',
  agcPreset: 'setVfoAgcPreset',
  nrEnabled: 'setVfoNrEnabled',
  nrProfile: 'setVfoNrProfile',
  nbEnabled: 'setVfoNbEnabled',
  autoNotch: 'setVfoAutoNotch',
  deEmphasisUs: 'setVfoDeEmphasisUs',
  deviationKhz: 'setVfoDeviationKhz',
  stereo: 'setVfoStereo',
  rdsRegion: 'setVfoRdsRegion',
  cwPitchHz: 'setVfoCwPitchHz',
  rawOutput: 'setVfoRawOutput',
};
const AGC_CUSTOM = [['agcThresholdDbfs', 'thresholdDbfs'], ['agcDecayMs', 'decayMs'], ['agcHangMs', 'hangMs']];
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** Put `snapshot` (demodSnapshot) back on the VFO, field by field, only what differs. */
export function restoreDemod(service, vfoId, snapshot) {
  const now = () => service.vfos.find(v => v.id === vfoId);
  if (!now()) return;
  if (snapshot.mode !== undefined && (now().mode !== snapshot.mode || now().bandwidth !== snapshot.bandwidth)) {
    service.setVfoMode(vfoId, snapshot.mode, snapshot.bandwidth);
  }
  // The AGC's numbers first: a custom patch marks the preset 'custom', and
  // the preset (below) is then put back as it was.
  const patch = {};
  for (const [key, name] of AGC_CUSTOM) if (key in snapshot && !same(now()[key], snapshot[key])) patch[name] = snapshot[key];
  if (Object.keys(patch).length) service.setVfoAgcCustom(vfoId, patch);
  for (const [key, setter] of Object.entries(DEMOD_SETTERS)) {
    if (key in snapshot && !same(now()[key], snapshot[key])) service[setter](vfoId, snapshot[key]);
  }
}

/** A six-character Maidenhead locator. */
export function toLocator(lat, lon) {
  const x = Math.min(359.9999, Math.max(0, lon + 180));
  const y = Math.min(179.9999, Math.max(0, lat + 90));
  const A = 65;
  const a = 65;
  return String.fromCharCode(A + Math.floor(x / 20), A + Math.floor(y / 10))
    + Math.floor((x % 20) / 2) + Math.floor(y % 10)
    + String.fromCharCode(a + Math.floor((x % 2) / (5 / 60)), a + Math.floor((y % 1) / (2.5 / 60)));
}

/** The site's saved location, read only: { lat, lon, grid } | null. */
export function readSavedLocation() {
  try {
    const raw = localStorage.getItem(SAVED_LOCATION_KEY);
    if (!raw) return null;
    const value = JSON.parse(raw);
    // A missing or null coordinate is no location (Number(null) is 0).
    const coord = v => (typeof v === 'number' || (typeof v === 'string' && v.trim() !== '') ? Number(v) : NaN);
    const lat = coord(value?.latitude);
    const lon = coord(value?.longitude);
    if (!(Math.abs(lat) <= 90) || !(Math.abs(lon) <= 180)) return null;
    return { lat, lon, grid: toLocator(lat, lon) };
  } catch {
    return null;
  }
}

// The session's query (the field's text and what it found), kept across a
// remount: the body mounts only while it is shown. Never stored.
const EMPTY_MEMORY = Object.freeze({ text: '', origin: null, problem: null });
let memory = { ...EMPTY_MEMORY };

/** Tests only: forget the session's query. */
export function resetAviation() {
  memory = { ...EMPTY_MEMORY };
}

/** The spectrum's labels for a result: every listed airport's frequencies. */
export function labelsFor(list) {
  if (!list) return [];
  return list.airports.flatMap(({ airport }) => airport.frequencies.map(freq => ({
    freqHz: freq.hz, text: `${airport.ident} ${freqType(freq)}`, spacing: freq.spacing,
  })));
}

// A repeated text alternates a zero-width space, so it is said again.
const fresh = (before, text) => (before === text ? `${text}​` : text);

function listFor(tiles, origin) {
  if (!origin) return null;
  const point = { lat: origin.lat, lon: origin.lon };
  let airports = nearestAirports(tiles, point, { limit: AIRPORT_LIMIT, maxKm: AVIATION_RADIUS_KM })
    .filter(entry => entry.km <= AVIATION_RADIUS_KM);
  if (origin.focus) {
    const own = airports.find(entry => entry.airport.ident === origin.focus);
    if (own) airports = [own, ...airports.filter(entry => entry !== own)];
  }
  const navaids = nearestNavaids(tiles, point, { limit: NAVAID_LIMIT, maxKm: NAVAID_MAX_KM });
  return { airports, navaids };
}

/**
 * The Aviation body's state. `say(key, values)` turns a message key into
 * the text the polite line announces (the body's translator), so this hook
 * holds no copy. Returns { status, error, sourceDate, text, setText,
 * origin, problem, list, news, find, locate, fromSaved, saved, canLocate }.
 */
export function useAviation(say) {
  const data = useAviationTiles();
  const { loadNear } = data;
  const [text, setTextState] = useState(memory.text);
  const [origin, setOrigin] = useState(memory.origin);
  const [problem, setProblem] = useState(memory.problem);
  const [news, setNews] = useState('');
  const [saved] = useState(readSavedLocation);
  const sayRef = useRef(say);
  useLayoutEffect(() => {
    sayRef.current = say;
  });

  // A remount (the tab shown again, the language switch) finds its tiles
  // again: from the session's cache, no new request.
  useEffect(() => {
    if (memory.origin) loadNear(memory.origin, AVIATION_RADIUS_KM);
  }, [loadNear]);

  const setText = useCallback(value => {
    memory.text = value;
    setTextState(value);
  }, []);

  const announce = useCallback(message => setNews(before => fresh(before, message)), []);

  const fail = useCallback((key, values) => {
    const next = { key, values };
    memory.problem = next;
    setProblem(next);
    announce(sayRef.current(key, values));
  }, [announce]);

  const show = useCallback(async (next, place) => {
    const tiles = await loadNear(next, AVIATION_RADIUS_KM);
    // A tile that did not load is said like any answer (4.1.3).
    if (!tiles) {
      fail('loadFailed');
      return;
    }
    memory.origin = next;
    memory.problem = null;
    setOrigin(next);
    setProblem(null);
    const found = listFor(tiles, next);
    // The result, not the body, owns the labels: they stay up while
    // the body is hidden or gone, and a result with no airports clears them.
    setAviationLabels(labelsFor(found));
    const count = found?.airports.length ?? 0;
    announce(sayRef.current('results', { count, place }));
  }, [loadNear, announce, fail]);

  const find = useCallback(async () => {
    const query = memory.text.trim();
    if (!query) return;
    const point = parseLocation(query);
    if (point) {
      await show({ ...point, focus: null, place: { text: query.toUpperCase() } }, query.toUpperCase());
      return;
    }
    // A code needs the index: the one the mount fetched, or (that one
    // failed) asked again now. Still failing, that is the answer, never
    // "nothing found" for a code that may well exist.
    let index = data.index;
    if (!index) {
      try {
        index = await getAviationIndex();
      } catch {
        fail('loadFailed');
        return;
      }
    }
    const tileId = findByCode(index, query);
    if (tileId) {
      let tile;
      try {
        tile = await getAviationTile(tileId);
      } catch {
        fail('loadFailed');
        return;
      }
      const airport = airportByCode([tile], query);
      if (!airport) {
        fail('unknownCode', { code: query.toUpperCase() });
        return;
      }
      await show({ lat: airport.lat, lon: airport.lon, focus: airport.ident, place: { text: airport.ident } }, airport.ident);
      return;
    }
    const byName = searchByName(data.tiles, query, { limit: 1 })[0] ?? (data.tiles.length ? airportByCode(data.tiles, query) : null);
    if (byName) {
      await show({ lat: byName.lat, lon: byName.lon, focus: byName.ident, place: { text: byName.ident } }, byName.ident);
      return;
    }
    fail('noMatch', { query });
  }, [data.index, data.tiles, show, fail]);

  const canLocate = typeof navigator !== 'undefined' && Boolean(navigator.geolocation?.getCurrentPosition);

  const locate = useCallback(() => {
    if (!navigator.geolocation?.getCurrentPosition) {
      fail('geo.unsupported');
      return;
    }
    navigator.geolocation.getCurrentPosition(
      position => {
        const { latitude, longitude } = position.coords;
        show({ lat: latitude, lon: longitude, focus: null, place: { key: 'location' } }, sayRef.current('place.location'));
      },
      error => fail(error?.code === 1 ? 'geo.denied' : 'geo.unavailable'),
      GEO_OPTIONS,
    );
  }, [show, fail]);

  const fromSaved = useCallback(() => {
    if (!saved) return;
    show({ lat: saved.lat, lon: saved.lon, focus: null, place: { key: 'saved' } }, sayRef.current('place.saved'));
  }, [saved, show]);

  const list = useMemo(() => listFor(data.tiles, origin), [data.tiles, origin]);

  return {
    status: data.status,
    error: data.error,
    sourceDate: data.index?.sourceDate ?? null,
    text,
    setText,
    origin,
    problem,
    list,
    news,
    find,
    locate,
    fromSaved,
    saved,
    canLocate,
  };
}
