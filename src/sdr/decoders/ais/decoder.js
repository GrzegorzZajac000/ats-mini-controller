// App code (not a port).
// Follows: ITU-R M.1371-5 (Annex 2 link layer, Annex 8 messages), ITU-R
// M.585 (MMSI forms), IEC 61162-1 (!AIVDM); Maidenhead locator arithmetic.
// The `ais` decoder on an iq tap at
// 162.000 MHz: both channels → the shared HDLC core → the message tables.
// Views: a table of vessels (MMSI, name, call, type, country, SOG, COG,
// heading, km, last heard, channel), a map with tracks, and a list of safety
// messages and SART / MOB / EPIRB alerts. Frames with a bad FCS are counted
// and never shown; other types are counted by type.
import { createHdlcReceiver } from '../hdlc/hdlc.js';
import { createAisDemod, CHANNEL_OFFSET_HZ } from './demod.js';
import { mmsiKind, parseAisMessage, shipTypeKey, toAivdm } from './messages.js';
import { countryOfMmsi } from './mid.js';

const MAX_ROWS = 500;
const MAX_VESSELS = 500;
const MAX_TRACK = 200;
const ALERT_EVERY_MS = 60_000;
const CENTRE_HZ = 162_000_000;
const CHANNELS = ['A', 'B'];
const EARTH_KM = 6371.0088;

const col = (key, kind, extra) => Object.freeze({ key, labelKey: `SdrDecoderAis.columns.${key}`, kind, ...extra });
const COLUMNS = Object.freeze([
  col('mmsi', 'text'),
  col('name', 'text'),
  col('call', 'text'),
  col('type', 'text', { valuesKey: 'SdrDecoderAis.shipTypes' }),
  col('country', 'country'),
  col('sog', 'num'),
  col('cog', 'deg'),
  col('heading', 'deg'),
  col('km', 'km'),
  col('last', 'time'),
  col('channel', 'text'),
]);

/** The centre of a 4- or 6-character Maidenhead locator, else null. */
function locatorCentre(grid) {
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

function distanceKm(a, b) {
  const rad = Math.PI / 180;
  const h = Math.sin(((b.lat - a.lat) * rad) / 2) ** 2
    + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((b.lon - a.lon) * rad) / 2) ** 2;
  return 2 * EARTH_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

const fixed = v => (v === null ? '—' : v.toFixed(5));

export function createDecoder({ rateHz = 96_000, settings = {}, now = () => Date.now() } = {}) {
  let home = locatorCentre(settings.receiverGrid ?? null);
  let rate = rateHz;
  let blockAt = null;
  const rows = [];
  let dropped = 0;
  let messages = 0;
  let fcsBad = 0;
  let rejected = 0;
  let seq = 0;
  const byType = {};
  const vessels = new Map();
  const lastAlert = new Map();
  let dirty = true;
  let view = null;

  const atNow = () => (Number.isFinite(blockAt) ? blockAt : now());

  function onFrame(bytes, ok, ch) {
    if (!ok) {
      fcsBad += 1;
      return;
    }
    const msg = parseAisMessage(bytes);
    if (!msg) {
      rejected += 1;
      return;
    }
    messages += 1;
    byType[msg.type] = (byType[msg.type] ?? 0) + 1;
    if (!msg.other) accept(msg, bytes, ch, atNow());
  }

  const receivers = CHANNELS.map((_, ch) => createHdlcReceiver({ onFrame: (b, ok) => onFrame(b, ok, ch), minBytes: 5, maxBytes: 128 }));
  const onLevel = (ch, lv) => receivers[ch].pushBit(lv);
  let demod = createAisDemod({ rateHz: rate, onLevel });

  function pushRow(row) {
    rows.push(row);
    if (rows.length > MAX_ROWS) {
      rows.shift();
      dropped += 1;
    }
  }

  function vesselFor(mmsi) {
    const key = String(mmsi).padStart(9, '0');
    let v = vessels.get(key);
    if (v) vessels.delete(key);
    else {
      if (vessels.size >= MAX_VESSELS) {
        // The oldest vessel goes, and its alert time with it: lastAlert
        // holds only vessels in the table (it grew without bound before).
        const oldest = vessels.keys().next().value;
        vessels.delete(oldest);
        lastAlert.delete(oldest);
      }
      const kind = mmsiKind(key);
      v = { key, name: '', call: '', type: kind, country: countryOfMmsi(key), sog: null, cog: null, heading: null, lat: null, lon: null, lastMs: 0, channel: '', track: [], aivdm: [] };
    }
    vessels.set(key, v);
    return v;
  }

  function accept(msg, bytes, ch, atMs) {
    const v = vesselFor(msg.mmsi);
    const special = mmsiKind(v.key);
    v.lastMs = atMs;
    v.channel = CHANNELS[ch];
    v.aivdm = toAivdm(bytes, v.channel, seq++);
    if (msg.name) v.name = msg.name;
    if (msg.callsign) v.call = msg.callsign;
    if (Number.isInteger(msg.shipType) && !special) v.type = shipTypeKey(msg.shipType);
    if (msg.type === 4) v.type = 'base';
    if (msg.type === 21) v.type = 'aton';
    if ('sog' in msg) {
      v.sog = msg.sog;
      v.cog = msg.cog;
      v.heading = msg.heading;
    }
    if (msg.lat !== undefined && msg.lat !== null && msg.lon !== null) {
      v.lat = msg.lat;
      v.lon = msg.lon;
      const last = v.track[v.track.length - 1];
      if (!last || Math.abs(last[0] - msg.lat) > 1e-6 || Math.abs(last[1] - msg.lon) > 1e-6) {
        v.track.push([msg.lat, msg.lon, atMs]);
        if (v.track.length > MAX_TRACK) v.track.shift();
      }
    }
    const freqHz = CENTRE_HZ + (ch === 0 ? -CHANNEL_OFFSET_HZ : CHANNEL_OFFSET_HZ);
    const alert = special === 'sart' || special === 'mob' || special === 'epirb' ? special : null;
    if (msg.type === 14) {
      pushRow({ key: `s${messages}`, atMs, freqHz, kind: alert ?? 'safety', text: `${alert ? `${alert.toUpperCase()} ` : ''}${v.key}: ${msg.text}` });
    } else if (alert && msg.lat !== undefined) {
      const prev = lastAlert.get(v.key);
      if (prev === undefined || atMs - prev >= ALERT_EVERY_MS) {
        lastAlert.set(v.key, atMs);
        pushRow({ key: `s${messages}`, atMs, freqHz, kind: alert, text: `${alert.toUpperCase()} ${v.key} ${fixed(msg.lat)} ${fixed(msg.lon)}` });
      }
    }
    dirty = true;
  }

  function build() {
    const list = [...vessels.values()].reverse(); // newest first
    const tableRows = list.map(v => Object.freeze({
      key: v.key,
      cells: Object.freeze({
        mmsi: v.key, name: v.name, call: v.call, type: v.type ?? 'unknown', country: v.country,
        sog: v.sog, cog: v.cog, heading: v.heading,
        km: home && v.lat !== null ? Math.round(distanceKm(home, v) * 10) / 10 : null,
        last: v.lastMs, channel: v.channel,
      }),
      aivdm: v.aivdm,
    }));
    const placed = list.filter(v => v.lat !== null);
    const points = placed.map(v => {
      const p = { key: v.key, lat: v.lat, lon: v.lon, label: v.name || v.key, atMs: v.lastMs };
      const hd = v.heading ?? v.cog;
      if (hd !== null) p.headingDeg = hd;
      return p;
    });
    const tracks = placed.map(v => ({ key: v.key, label: v.name || v.key, coords: v.track.slice() }));
    return Object.freeze({
      table: { columns: COLUMNS, rows: tableRows },
      map: { points, tracks },
      list: { rows: rows.slice(), dropped },
    });
  }

  return {
    process(block, blockRate, atMs) {
      if (!block || !(block.I instanceof Float32Array) || !(block.Q instanceof Float32Array)) return;
      if (blockRate && blockRate !== rate) {
        rate = blockRate;
        demod = createAisDemod({ rateHz: rate, onLevel });
        for (const r of receivers) r.reset();
      }
      blockAt = atMs;
      demod.process(block.I, block.Q);
    },
    snapshot() {
      if (!dirty) return view;
      dirty = false;
      view = build();
      return view;
    },
    stats() {
      return { messages, fcsBad, rejected, byType: { ...byType } };
    },
    setSettings(next = {}) {
      if (next.receiverGrid !== undefined) home = locatorCentre(next.receiverGrid);
      dirty = true;
    },
    reset() {
      demod.reset();
      for (const r of receivers) r.reset();
      rows.length = 0;
      dropped = 0;
      vessels.clear();
      lastAlert.clear();
      dirty = true;
    },
    dispose() {
      rows.length = 0;
      vessels.clear();
      view = null;
    },
  };
}
