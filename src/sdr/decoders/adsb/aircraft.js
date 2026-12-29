// Clean-room implementation of ADS-B / Mode S decoding, written
// from a specification built on ICAO Annex 10 Vol. IV and Doc 9871
// and textbooks. No GPL/LGPL decoder source was consulted.
// Spec: the ADS-B clean-room specification (parity rules, the
// known-address set, one-bit fix, alerts, row fields, track rules, AP / DP
// address recovery, Comm-B decision, country).
// Per-ICAO state, a 60 s known-address set, expiry 60 s
// (known) / 5 min (table), the alerts list, the map with 1 s tracks, the
// near-airport column through the aviation tiles (src/sdr/aviation).
// Spec: the Mode A/C clean-room specification
// (Mode A/C rows aggregate by code in the list only, never the table or
// the map; a code equal to a tracked aircraft's squawk is marked matched).
import { haversineKm } from '../../aviation/geo.js';
import { loadIndex, loadTile, tilesNear } from '../../aviation/query.js';
import { countryOf, loadBlocks } from './blocks.js';
import { gillhamToFeet } from './modeac.js';
import { inferCommB } from './commb.js';
import { cprGlobal, cprLocal } from './cpr.js';
import { flipBit, oneBitError, syndrome } from './crc24.js';
import { addressOf, bits, code13, decodeAc13, decodeId13, decodeMe, dfOf, frameHex, onGroundFromCa, onGroundFromFs, validAddress } from './frames.js';

/** An AP address counts only if a clean DF 11/17/18 carried it this recently. */
export const KNOWN_ADDRESS_MS = 60_000;
/** An aircraft leaves the table after this long without a frame. */
export const TABLE_EXPIRY_MS = 5 * 60_000;
/** A one-bit fix only on a frame whose weakest bit is this unsure or less. */
export const FIX_MAX_CONFIDENCE = 0.5;
/** Pair window, reference age, plausibility and checks. */
export const CPR_PAIR_MS = 10_000;
export const CPR_REF_MS = 60_000;
export const GLOBAL_MAX_NM = 300;
export const SURFACE_MAX_NM = 45;
/** Comm-B rules R3 e / R5: altitude and ADS-B state count this long. */
export const FRESH_MS = 10_000;
/** An aircraft's alerts close after this long with none held. */
export const ALERT_CLOSE_MS = 60_000;
/** Tracks one point a second at most; near airport within 50 km. */
export const TRACK_EVERY_MS = 1000;
export const AIRPORT_MAX_KM = 50;
const AIRPORT_EVERY_MS = 10_000;
const RETRY_MS = 60_000;
const MAX_AIRCRAFT = 500;
const MAX_TRACK = 300;
const MAX_ALERTS = 200;
const MAX_FRAMES = 8;
const KM_PER_NM = 1.852;
const DP_BDS = [0x20, 0x40, 0x50, 0x60];
const ALERT_SQUAWKS = new Set(['7500', '7600', '7700']);
const FREQ_HZ = 1_090_000_000;

const col = (key, kind) => Object.freeze({ key, labelKey: `SdrDecoderAdsb.columns.${key}`, kind });
/** The frozen table row shape. */
export const COLUMNS = Object.freeze([
  col('icao', 'text'), col('call', 'text'), col('country', 'country'), col('squawk', 'text'),
  col('altFt', 'int'), col('gsKn', 'int'), col('trackDeg', 'deg'), col('vrFpm', 'int'),
  col('selAltFt', 'int'), col('ias', 'int'), col('mach', 'num'), col('km', 'km'),
  col('airport', 'text'), col('msgs', 'int'), col('lastMs', 'time'),
]);

const hex6 = a => a.toString(16).toUpperCase().padStart(6, '0');
const round = (v, k = 1) => (v === null ? null : Math.round(v * k) / k);
const nm = (a, b) => haversineKm(a, b) / KM_PER_NM;

/** The centre of a 4- or 6-character Maidenhead locator, else null. */
export function gridCentre(grid) {
  if (typeof grid !== 'string' || !/^[A-R]{2}[0-9]{2}([A-X]{2})?$/i.test(grid)) return null;
  const g = grid.toUpperCase();
  let lon = (g.charCodeAt(0) - 65) * 20 - 180 + Number(g[2]) * 2 + 1;
  let lat = (g.charCodeAt(1) - 65) * 10 - 90 + Number(g[3]) + 0.5;
  if (g.length === 6) {
    lon += (g.charCodeAt(4) - 65) * (2 / 24) + 1 / 24 - 1;
    lat += (g.charCodeAt(5) - 65) * (1 / 24) + 1 / 48 - 0.5;
  }
  return { lat, lon };
}

async function fetchJsonDefault(url) {
  const r = await fetch(url, { credentials: 'same-origin' });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

/** Airports (ident, lat, lon) of the tiles around `home`, flat; null when the data cannot be had. */
async function loadAirports(fetchJson, home) {
  try {
    const index = await loadIndex(fetchJson);
    const ids = tilesNear(index, home, GLOBAL_MAX_NM * KM_PER_NM + AIRPORT_MAX_KM);
    const tiles = await Promise.all(ids.map(id => loadTile(fetchJson, id)));
    return tiles.flatMap(t => t.airports.map(a => ({ ident: a.ident, lat: a.lat, lon: a.lon })));
  } catch {
    return null;
  }
}

function nearestAirport(airports, p) {
  if (!airports) return null;
  const box = AIRPORT_MAX_KM / 111;
  const boxLon = box / Math.max(0.05, Math.cos((p.lat * Math.PI) / 180));
  let best = null;
  let bestKm = AIRPORT_MAX_KM;
  for (const a of airports) {
    if (Math.abs(a.lat - p.lat) > box || Math.abs(a.lon - p.lon) > boxLon) continue;
    const km = haversineKm(p, a);
    if (km <= bestKm) {
      bestKm = km;
      best = a.ident;
    }
  }
  return best;
}

/**
 * The per-ICAO state behind the decoder: `accept(frame, nBits, conf, t)` for
 * every frame the PHY found (true when the frame was a reply worth skipping
 * past), `expire()`, `build()` for the views.
 */
export function createTracker({ settings = {}, counters, fetchJson = fetchJsonDefault, onChange = () => {} }) {
  let home = gridCentre(settings.receiverGrid ?? null);
  let fixOneBit = settings.fixOneBit !== false;
  // Mode A/C rows live in the list view only, never in the table
  // or on the map (no address, no position). Off by default.
  let modeAC = settings.modeAC === true;
  const ac = new Map();
  const known = new Map();
  const aircraft = new Map();
  const alerts = [];
  let alertsDropped = 0;
  let alertSeq = 0;
  let lastMs = 0;
  let blocks = null;
  let blocksAskedAt = -Infinity;
  let airports = null;
  let airportsFor = null;
  let airportsAskedAt = -Infinity;

  /** Asked once; after a failure, again a minute (of signal time) later. */
  function wantBlocks(t) {
    if (blocks || t - blocksAskedAt < RETRY_MS) return;
    blocksAskedAt = t;
    loadBlocks(fetchJson).then(rows => {
      if (!rows) return;
      blocks = rows;
      for (const a of aircraft.values()) a.country = countryOf(blocks, a.icao);
      onChange();
    });
  }

  function wantAirports(t) {
    if (!home || airportsFor === home || t - airportsAskedAt < RETRY_MS) return;
    airportsAskedAt = t;
    const asked = home;
    airportsFor = home;
    airports = null;
    loadAirports(fetchJson, home).then(list => {
      if (airportsFor !== asked) return;
      if (!list) {
        airportsFor = null;
        return;
      }
      airports = list;
      for (const a of aircraft.values()) a.airportAtMs = -Infinity;
      onChange();
    });
  }

  function plane(icao, t) {
    let a = aircraft.get(icao);
    if (!a) {
      a = {
        icao, key: hex6(icao), country: countryOf(blocks, icao), call: null, squawk: null, altFt: null, altAtMs: -Infinity,
        gsKn: null, trackDeg: null, vrFpm: null, velAtMs: -Infinity, ias: null, mach: null, selAltFt: null,
        cpr: { even: null, odd: null }, pos: null, ref: null, track: [], airport: null, airportAtMs: -Infinity,
        alerts: new Map(), frames: [], msgs: 0, lastMs: t,
      };
      aircraft.set(icao, a);
      if (aircraft.size > MAX_AIRCRAFT) aircraft.delete(aircraft.keys().next().value);
      wantBlocks(t);
    }
    a.msgs += 1;
    a.lastMs = t;
    return a;
  }

  function holdAlert(a, kind, t) {
    if (!a.alerts.has(kind)) {
      alertSeq += 1;
      alerts.unshift(Object.freeze({
        key: `x${alertSeq}`, atMs: t, freqHz: FREQ_HZ, kind: 'alert', alert: kind, icao: a.key, call: a.call,
        labelKey: `SdrDecoderAdsb.alerts.${kind}`, text: `${a.key}${a.call ? ` ${a.call}` : ''} · ${ALERT_TEXT[kind]}`,
      }));
      if (alerts.length > MAX_ALERTS) {
        alerts.pop();
        alertsDropped += 1;
      }
    }
    a.alerts.set(kind, t);
  }

  function place(a, fix, t, surface) {
    a.pos = { lat: fix.lat, lon: fix.lon, atMs: t, surface };
    a.ref = a.pos;
    const last = a.track[a.track.length - 1];
    if (!last || t - last[2] >= TRACK_EVERY_MS) {
      a.track.push([fix.lat, fix.lon, t]);
      if (a.track.length > MAX_TRACK) a.track.shift();
    }
    if (airports && t - a.airportAtMs >= AIRPORT_EVERY_MS) {
      a.airport = nearestAirport(airports, fix);
      a.airportAtMs = t;
    }
  }

  /** Track rules 1–3, 5, 6 (airborne). */
  function airborne(a, m, t) {
    const odd = m.f === 1;
    a.cpr[odd ? 'odd' : 'even'] = { xz: m.lonCpr, yz: m.latCpr, atMs: t, surface: false };
    const other = a.cpr[odd ? 'even' : 'odd'];
    let global = null;
    if (other && !other.surface && t - other.atMs <= CPR_PAIR_MS) {
      const e = a.cpr.even;
      const o = a.cpr.odd;
      global = cprGlobal(e.xz, e.yz, o.xz, o.yz, odd);
      if (global && home && nm(global, home) > GLOBAL_MAX_NM) global = null;
    }
    const ref = a.ref && !a.ref.surface && t - a.ref.atMs <= CPR_REF_MS ? a.ref : null;
    let fix = null;
    if (ref) {
      const local = cprLocal(m.lonCpr, m.latCpr, odd, ref.lat, ref.lon, false);
      if (!local || nm(local, ref) > 10 + 0.6 * ((t - ref.atMs) / 1000)) {
        // Rule 2: drop the fix and the reference; rule 1 again, from a pair
        // that does not lean on the half heard before the jump. A local
        // decode past a pole fails the same way.
        a.ref = null;
        a.cpr[odd ? 'even' : 'odd'] = null;
      } else {
        fix = global && nm(global, local) > 0.5 ? global : local;
      }
    } else {
      fix = global;
    }
    if (fix) place(a, fix, t, false);
  }

  /** Track rule 4 (surface: local only, against the receiver or the last surface fix). */
  function surfaceFix(a, m, t) {
    if (!home) return;
    const own = a.ref && a.ref.surface && t - a.ref.atMs <= CPR_REF_MS ? a.ref : home;
    const fix = cprLocal(m.lonCpr, m.latCpr, m.f === 1, own.lat, own.lon, true);
    if (fix && nm(fix, home) <= SURFACE_MAX_NM) place(a, fix, t, true);
  }

  function applyMe(a, frame, t) {
    const m = decodeMe(frame);
    switch (m.type) {
      case 'ident':
        a.call = m.call;
        break;
      case 'badCall':
        counters.dropped += 1;
        return false;
      case 'altitude':
        if (m.altFt !== null) setAlt(a, m.altFt, t);
        break;
      case 'airbornePosition':
        if (m.altFt !== null) setAlt(a, m.altFt, t);
        if (m.ss === 1) holdAlert(a, 'ss1', t);
        airborne(a, m, t);
        break;
      case 'surfacePosition':
        if (m.gsKn !== null) a.gsKn = m.gsKn;
        if (m.trackDeg !== null) a.trackDeg = m.trackDeg;
        surfaceFix(a, m, t);
        break;
      case 'velocity':
        if (m.subtype <= 2) {
          a.gsKn = m.gsKn;
          a.trackDeg = m.trackDeg;
          a.velAtMs = t;
        } else if (m.airspeedType === 'ias' && m.airspeedKn !== null) {
          a.ias = m.airspeedKn;
        }
        a.vrFpm = m.vrFpm;
        break;
      case 'status':
        if (m.subtype === 1 && m.emergency >= 1 && m.emergency <= 6) holdAlert(a, `em${m.emergency}`, t);
        break;
      default:
        break;
    }
    return true;
  }

  function setAlt(a, ft, t) {
    a.altFt = ft;
    a.altAtMs = t;
  }

  function setSquawk(a, sq, t) {
    a.squawk = sq;
    if (ALERT_SQUAWKS.has(sq)) holdAlert(a, `sq${sq}`, t);
  }

  /**
   * One accepted Mode A/C reply: garbled replies are never
   * aggregated. A code needs 2 replies within 10 s before its row is
   * shown; `spi` holds 30 s.
   */
  function noteModeAc(reply, t) {
    if (!modeAC || reply.garbled) return;
    // An accepted reply is a decoded message (like a Mode S squitter):
    // the card's status follows the rows.
    if (counters) counters.messages += 1;
    const octal = reply.code.toString(8).padStart(4, '0');
    let e = ac.get(octal);
    if (!e) {
      e = { code: octal, int: reply.code, count: 0, times: [], lastMs: 0, spiMs: -Infinity };
      ac.set(octal, e);
    }
    e.count += 1;
    e.lastMs = t;
    e.times.push(t);
    if (reply.spi) e.spiMs = t;
    while (e.times.length > 0 && e.times[0] < t - 10_000) e.times.shift();
    onChange();
  }

  /** The ICAO address of the tracked aircraft with this squawk, seen in the last 60 s. */
  function matchSquawk(octal, t) {
    let best = null;
    for (const a of aircraft.values()) {
      if (a.squawk !== octal || t - a.lastMs > 60_000) continue;
      if (!best || a.lastMs > best.lastMs) best = a;
    }
    return best ? best.key : null;
  }

  /** The Mode A/C list rows, re-evaluated on every build. */
  function macRows(t) {
    const rows = [];
    for (const e of ac.values()) {
      let recent = 0;
      for (const ts of e.times) if (ts >= t - 10_000 && ts <= t) recent++;
      if (recent < 2) continue;
      const spi = e.lastMs - e.spiMs <= 30_000;
      const matched = matchSquawk(e.code, t);
      const emergency = e.code === '7500' || e.code === '7600' || e.code === '7700' ? e.code : null;
      const identity = emergency !== null || e.code === '2000' || e.code === '0000';
      const altitudeFt = spi || identity || matched !== null ? null : gillhamToFeet(e.int);
      rows.push(Object.freeze({
        kind: 'modeAC', key: `ac:${e.code}`, atMs: e.lastMs, code: e.code,
        altitudeFt, spi, count: e.count, matched, emergency,
      }));
    }
    rows.sort((a, b) => (a.code < b.code ? -1 : 1));
    return rows;
  }

  /** Is this DF 11/17/18 frame clean (or fixable)? Mutates the frame on a fix. */
  function checkPi(frame, nBits, conf, s, isAllCall) {
    if (isAllCall ? s < 0x80 : s === 0) return 'ok';
    if (!fixOneBit || conf > FIX_MAX_CONFIDENCE) return null;
    const k = oneBitError(s, nBits);
    if (k < 6) return null;
    flipBit(frame, k);
    return 'fixed';
  }

  const isKnown = (icao, t) => {
    const seen = known.get(icao);
    return seen !== undefined && t - seen <= KNOWN_ADDRESS_MS;
  };

  function remember(a, frame, nBits) {
    a.frames.push(frameHex(frame, nBits));
    if (a.frames.length > MAX_FRAMES) a.frames.shift();
  }

  function squitter(frame, nBits, conf, df, s, t) {
    const verdict = checkPi(frame, nBits, conf, s, df === 11);
    if (!verdict) {
      counters.dropped += 1;
      return false;
    }
    const icao = addressOf(frame);
    // DF 18 CF 0 and 6 as DF 17; the rest counted, not shown, not known.
    if (!validAddress(icao) || (df === 18 && bits(frame, 6, 8) !== 0 && bits(frame, 6, 8) !== 6)) {
      counters.dropped += 1;
      return true;
    }
    counters[verdict === 'ok' ? 'crcOk' : 'corrected'] += 1;
    known.set(icao, t);
    const a = plane(icao, t);
    if (df !== 18) {
      const og = onGroundFromCa(bits(frame, 6, 8));
      if (og !== null) a.onGround = og;
    }
    if (df !== 11 && !applyMe(a, frame, t)) return true;
    remember(a, frame, nBits);
    return 'shown';
  }

  /** AP formats with the DF 20/21 DP recovery and the Comm-B decision. */
  function addressed(frame, nBits, df, s, t) {
    let icao = s;
    let bds;
    if (!isKnown(icao, t)) {
      icao = -1;
      if (df === 20 || df === 21) {
        let hits = 0;
        for (const b of DP_BDS) {
          if (isKnown((s ^ (b << 16)) >>> 0, t)) {
            hits += 1;
            icao = (s ^ (b << 16)) >>> 0;
            bds = b;
          }
        }
        if (hits !== 1) icao = -1;
      }
      if (icao < 0) {
        counters.apUnknown += 1;
        return false;
      }
    }
    const code = code13(frame);
    const alt = df === 5 || df === 21 ? null : decodeAc13(code);
    let reg = null;
    if (df === 20 || df === 21) {
      const old = aircraft.get(icao);
      const h = alt ?? (old && t - old.altAtMs <= FRESH_MS ? old.altFt : null);
      const adsb = old && t - old.velAtMs <= FRESH_MS ? { gsKn: old.gsKn, trackDeg: old.trackDeg, vrFpm: old.vrFpm } : null;
      reg = inferCommB(frame, { h, adsb, known: bds });
      if (bds !== undefined && !reg) {
        counters.dropped += 1;
        return true;
      }
      if (reg === 'ambiguous') counters.commbAmbiguous += 1;
      else if (!reg) counters.dropped += 1;
    }
    const a = plane(icao, t);
    if (df === 5 || df === 21) setSquawk(a, decodeId13(code), t);
    else if (alt !== null) setAlt(a, alt, t);
    const og = onGroundFromFs(bits(frame, 6, 8));
    if (og !== null) a.onGround = og;
    if (reg && reg !== 'ambiguous') applyCommB(a, reg, t);
    remember(a, frame, nBits);
    return 'shown';
  }

  function applyCommB(a, r, t) {
    const fresh = t - a.velAtMs <= FRESH_MS;
    if (r.bds === 0x20) a.call = r.call;
    else if (r.bds === 0x40) a.selAltFt = r.mcpFt ?? r.fmsFt ?? a.selAltFt;
    else if (r.bds === 0x50) {
      if (!fresh && r.gsKn !== null) a.gsKn = r.gsKn;
      if (!fresh && r.trackDeg !== null) a.trackDeg = r.trackDeg;
    } else {
      if (r.iasKn !== null) a.ias = r.iasKn;
      if (r.mach !== null) a.mach = r.mach;
      if (!fresh && r.baroFpm !== null) a.vrFpm = r.baroFpm;
    }
  }

  return {
    /** One frame of a kept DF at time t (ms). → false when it was not a reply (the PHY scans on inside it). */
    accept(frame, nBits, conf, t) {
      counters.frames += 1;
      const df = dfOf(frame);
      const s = syndrome(frame, nBits);
      const r = df === 11 || df === 17 || df === 18 ? squitter(frame, nBits, conf, df, s, t) : addressed(frame, nBits, df, s, t);
      if (r === 'shown') {
        counters.messages += 1;
        lastMs = t;
        if (home && !airportsFor) wantAirports(t);
        onChange();
        return true;
      }
      return r;
    },
    /**
     * nowMs: the stream time the last block reached: a sky gone
     * quiet still ages the known set, the alerts and the table,
     * instead of waiting for the next shown frame.
     */
    expire(nowMs) {
      if (Number.isFinite(nowMs) && nowMs > lastMs) lastMs = nowMs;
      for (const [icao, seen] of known) if (lastMs - seen > KNOWN_ADDRESS_MS) known.delete(icao);
      let gone = false;
      for (const [code, e] of ac) {
        if (lastMs - e.lastMs > TABLE_EXPIRY_MS) {
          ac.delete(code);
          gone = true;
        }
      }
      for (const [icao, a] of aircraft) {
        if (lastMs - a.lastMs > TABLE_EXPIRY_MS) {
          aircraft.delete(icao);
          gone = true;
          continue;
        }
        if (a.alerts.size > 0) {
          let held = false;
          for (const at of a.alerts.values()) if (lastMs - at <= ALERT_CLOSE_MS) held = true;
          if (!held) a.alerts.clear();
        }
      }
      if (gone) onChange();
    },
    setSettings(next) {
      if (next.modeAC !== undefined) {
        const on = next.modeAC === true;
        if (on !== modeAC) {
          modeAC = on;
          if (!on && ac.size > 0) {
            ac.clear();
            onChange();
          }
        }
      }
      if (next.fixOneBit !== undefined) fixOneBit = next.fixOneBit !== false;
      if (next.receiverGrid !== undefined) {
        const h = gridCentre(next.receiverGrid);
        if (h?.lat !== home?.lat || h?.lon !== home?.lon) {
          home = h;
          airports = null;
          airportsFor = null;
          airportsAskedAt = -Infinity;
          for (const a of aircraft.values()) a.airport = null;
          onChange();
        }
      }
    },
    clear() {
      aircraft.clear();
      known.clear();
      ac.clear();
      alerts.length = 0;
      alertsDropped = 0;
    },
    noteModeAc,
    build() {
      const list = [...aircraft.values()].sort((x, y) => y.lastMs - x.lastMs);
      const rows = list.map(a => Object.freeze({
        key: a.key,
        cells: Object.freeze({
          icao: a.key, call: a.call, country: a.country, squawk: a.squawk, altFt: a.altFt,
          gsKn: round(a.gsKn), trackDeg: round(a.trackDeg, 10), vrFpm: a.vrFpm,
          selAltFt: a.selAltFt, ias: a.ias, mach: round(a.mach, 1000),
          km: home && a.pos ? round(haversineKm(home, a.pos), 10) : null,
          airport: a.airport, msgs: a.msgs, lastMs: a.lastMs,
        }),
        frames: Object.freeze(a.frames.slice()),
      }));
      const placed = list.filter(a => a.pos);
      const points = placed.map(a => {
        const p = { key: a.key, lat: a.pos.lat, lon: a.pos.lon, label: a.call || a.key, atMs: a.pos.atMs };
        if (a.trackDeg !== null) p.headingDeg = a.trackDeg;
        return Object.freeze(p);
      });
      const tracks = placed.map(a => Object.freeze({ key: a.key, label: a.call || a.key, coords: a.track.slice() }));
      return Object.freeze({
        table: Object.freeze({ columns: COLUMNS, rows: Object.freeze(rows) }),
        map: Object.freeze({ points: Object.freeze(points), tracks: Object.freeze(tracks) }),
        list: Object.freeze({ rows: Object.freeze(alerts.slice().concat(macRows(lastMs))), dropped: alertsDropped }),
      });
    },
  };
}

/** Alert words in the list's text: the aviation codes and phrases, the same in every language. */
const ALERT_TEXT = Object.freeze({
  sq7500: '7500', sq7600: '7600', sq7700: '7700', ss1: 'ALERT',
  em1: 'EMERGENCY', em2: 'LIFEGUARD', em3: 'MINIMUM FUEL', em4: 'NO COMMS', em5: 'UNLAWFUL INTERFERENCE', em6: 'DOWNED',
});
