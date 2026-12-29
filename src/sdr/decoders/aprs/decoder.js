// App code (not a port).
// Follows: Bell 202 AFSK, TAPR AX.25 v2.2, APRS Protocol Reference 1.0.1
// (+ the 1.1/1.2 addenda); Maidenhead locator arithmetic (IARU).
// The `aprs` decoder on the `fm`
// tap: AFSK → HDLC (the shared core) → AX.25 UI → APRS101. Views: a list of
// packets in the monitor form, a table of stations (call, last heard, km
// from the receiver's locator, path, comment) and a map of positions with
// tracks. Frames with a bad FCS, and frames that are not UI frames, are
// counted in stats() and never shown.
import { createHdlcReceiver } from '../hdlc/hdlc.js';
import { createAfskDemod } from './afsk.js';
import { parseAx25 } from './ax25.js';
import { aprsText, parseAprs } from './aprs.js';

const MAX_ROWS = 500;
const MAX_STATIONS = 500;
const MAX_TRACK = 200;
// AX.25 UI: two addresses, control and PID; at most 8 digipeaters and 256 info octets.
const MIN_FRAME = 16;
const MAX_FRAME = 14 + 56 + 2 + 256;
const EARTH_KM = 6371.0088;

const COLUMNS = Object.freeze([
  Object.freeze({ key: 'call', labelKey: 'SdrDecoderAprs.columns.call', kind: 'text' }),
  Object.freeze({ key: 'last', labelKey: 'SdrDecoderAprs.columns.last', kind: 'time' }),
  Object.freeze({ key: 'km', labelKey: 'SdrDecoderAprs.columns.km', kind: 'km' }),
  Object.freeze({ key: 'path', labelKey: 'SdrDecoderAprs.columns.path', kind: 'text' }),
  Object.freeze({ key: 'comment', labelKey: 'SdrDecoderAprs.columns.comment', kind: 'text' }),
]);

/** The centre of a 4- or 6-character Maidenhead locator, else null (the decoder's own copy, so no page module joins this chunk). */
export function locatorCentre(grid) {
  if (typeof grid !== 'string' || !/^[A-R]{2}[0-9]{2}([A-X]{2})?$/i.test(grid)) return null;
  const g = grid.toUpperCase();
  let lon = (g.charCodeAt(0) - 65) * 20 - 180 + Number(g[2]) * 2;
  let lat = (g.charCodeAt(1) - 65) * 10 - 90 + Number(g[3]);
  if (g.length === 6) {
    lon += (g.charCodeAt(4) - 65) * (2 / 24) + 1 / 24;
    lat += (g.charCodeAt(5) - 65) * (1 / 24) + 1 / 48;
  } else {
    lon += 1;
    lat += 0.5;
  }
  return { lat, lon };
}

/** Great-circle distance in km (haversine). */
export function distanceKm(a, b) {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLon = (b.lon - a.lon) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function createDecoder({ rateHz = 48_000, settings = {}, now = () => Date.now() } = {}) {
  let freqHz = settings.freqHz ?? null;
  let home = locatorCentre(settings.receiverGrid ?? null);
  let rate = rateHz;
  let blockAt = null;
  const rows = [];
  let dropped = 0;
  let messages = 0;
  let fcsBad = 0;
  let rejected = 0;
  const stations = new Map();
  let dirty = true;
  let view = null;

  function onFrame(bytes, ok) {
    if (!ok) {
      fcsBad += 1;
      return;
    }
    const frame = parseAx25(bytes);
    if (!frame) {
      rejected += 1;
      return;
    }
    accept(frame, Number.isFinite(blockAt) ? blockAt : now());
  }

  const hdlc = createHdlcReceiver({ onFrame, minBytes: MIN_FRAME, maxBytes: MAX_FRAME });
  const onLevel = lv => hdlc.pushBit(lv);
  let demod = createAfskDemod({ rateHz: rate, onLevel });

  function stationFor(key, call) {
    let st = stations.get(key);
    if (st) {
      stations.delete(key); // re-inserted last: the Map stays in heard order
    } else {
      if (stations.size >= MAX_STATIONS) stations.delete(stations.keys().next().value);
      st = { key, call, lastMs: 0, lat: null, lon: null, course: null, path: '', comment: '', track: [] };
    }
    stations.set(key, st);
    return st;
  }

  function place(st, packet, atMs) {
    if (!Number.isFinite(packet.lat) || !Number.isFinite(packet.lon)) return;
    st.lat = packet.lat;
    st.lon = packet.lon;
    st.course = Number.isFinite(packet.course) ? packet.course : null;
    const last = st.track[st.track.length - 1];
    if (!last || Math.abs(last[0] - packet.lat) > 1e-6 || Math.abs(last[1] - packet.lon) > 1e-6) {
      st.track.push([packet.lat, packet.lon, atMs]);
      if (st.track.length > MAX_TRACK) st.track.shift();
    }
  }

  function accept(frame, atMs) {
    const packet = parseAprs(frame.info, frame.dst);
    messages += 1;
    rows.push({ key: `a${messages}`, atMs, freqHz, kind: packet.type, text: `${frame.header}:${aprsText(frame.info)}` });
    if (rows.length > MAX_ROWS) {
      rows.shift();
      dropped += 1;
    }
    const path = frame.path.map(p => (p.repeated ? `${p.call}*` : p.call)).join(',');
    if (packet.type === 'object' || packet.type === 'item') {
      const key = `${packet.type === 'object' ? ';' : ')'}${packet.name}`;
      if (packet.killed) stations.delete(key);
      else {
        const st = stationFor(key, packet.name);
        st.lastMs = atMs;
        st.path = path;
        st.comment = packet.comment ?? '';
        place(st, packet, atMs);
      }
    } else {
      const st = stationFor(frame.src, frame.src);
      st.lastMs = atMs;
      st.path = path;
      if (packet.type === 'status') st.comment = packet.text;
      else if (packet.type !== 'message' && packet.type !== 'raw' && packet.comment) st.comment = packet.comment;
      place(st, packet, atMs);
    }
    dirty = true;
  }

  function kmOf(st) {
    if (!home || st.lat === null) return null;
    return Math.round(distanceKm(home, st) * 10) / 10;
  }

  function build() {
    const list = [...stations.values()].reverse(); // newest first
    const tableRows = list.map(st => ({
      key: st.key,
      cells: { call: st.call, last: st.lastMs, km: kmOf(st), path: st.path, comment: st.comment },
    }));
    const placed = list.filter(st => st.lat !== null);
    const points = placed.map(st => {
      const p = { key: st.key, lat: st.lat, lon: st.lon, label: st.call, atMs: st.lastMs };
      if (st.course !== null) p.headingDeg = st.course;
      return p;
    });
    const tracks = placed.map(st => ({ key: st.key, label: st.call, coords: st.track.slice() }));
    return Object.freeze({
      list: { rows: rows.slice(), dropped },
      table: { columns: COLUMNS, rows: tableRows },
      map: { points, tracks },
    });
  }

  return {
    process(block, blockRate, atMs) {
      if (!(block instanceof Float32Array)) return;
      if (blockRate && blockRate !== rate) {
        rate = blockRate;
        demod = createAfskDemod({ rateHz: rate, onLevel });
        hdlc.reset();
      }
      blockAt = atMs;
      demod.process(block);
    },
    snapshot() {
      if (!dirty) return view;
      dirty = false;
      view = build();
      return view;
    },
    stats() {
      return { messages, fcsBad, rejected };
    },
    setSettings(next = {}) {
      if (next.freqHz !== undefined) freqHz = next.freqHz;
      if (next.receiverGrid !== undefined) home = locatorCentre(next.receiverGrid);
      dirty = true;
    },
    reset() {
      demod.reset();
      hdlc.reset();
      rows.length = 0;
      dropped = 0;
      stations.clear();
      dirty = true;
    },
    dispose() {
      rows.length = 0;
      stations.clear();
      view = null;
    },
  };
}
