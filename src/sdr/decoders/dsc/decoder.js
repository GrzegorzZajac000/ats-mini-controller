// App code (not a port).
// Written from ITU-R M.493-15.
//
// The DSC decoder core, shared by
// `dsc` (VHF channel 70, the `fm` tap) and `dscHf` (MF/HF, the `iq` tap):
// a front end hands bits (0 = B) to call framers (call.js); a shown call
// becomes a row, a table row and, with a position, a map point. Every call
// is shown, routine ones included (2026-11-03). A call seen
// again within DUPLICATE_WINDOW_MS of stream time (the repeats of one
// distress alert attempt, §11) is counted in `duplicates`, not shown twice.
import { createDscFramer } from './call.js';
import { CATEGORY, FORMAT, NATURE, TELECOMMAND } from './symbols.js';
import { countryOfMmsi } from '../ais/mid.js';

export const MAX_ROWS = 200;
// Engineering constant: repeats of one call, stream time.
export const DUPLICATE_WINDOW_MS = 60_000;

const col = (key, kind, extra) => Object.freeze({ key, labelKey: `SdrDecoderDsc.columns.${key}`, kind, ...extra });
const COLUMNS = Object.freeze([
  col('time', 'time'),
  col('kind', 'text', { valuesKey: 'SdrDecoderDsc.kinds' }),
  col('mmsi', 'text'),
  col('country', 'country'),
  col('about', 'text'),
  col('nature', 'text', { valuesKey: 'SdrDecoderDsc.natures' }),
  col('position', 'text'),
  col('utc', 'text'),
  col('next', 'text', { valuesKey: 'SdrDecoderDsc.telecommands' }),
  col('working', 'hz'),
  col('channel', 'text'),
]);

/** The call's kind: the M.541 names of Tables A1-4.1 to A1-4.7. */
export function kindOf(call) {
  if (call.format === 112) return 'distressAlert';
  if (call.category === 112) {
    if (call.tc1 === 110) return call.distressMmsi === call.selfMmsi ? 'selfCancel' : 'distressAck';
    return call.eos === 122 ? 'relayAck' : 'distressRelay';
  }
  if (call.tc1 === 118) return 'test';
  if (call.category === 110) return 'urgency';
  return call.category === 108 ? 'safety' : 'routine';
}

const pad = (v, n) => String(v).padStart(n, '0');
function dm(v, w, pos, neg) {
  const a = Math.abs(v);
  let d = Math.floor(a);
  let m = Math.round((a - d) * 60);
  if (m === 60) {
    d += 1;
    m = 0;
  }
  return `${pad(d, w)}°${pad(m, 2)}′${v < 0 ? neg : pos}`;
}
export const positionText = (lat, lon) => `${dm(lat, 2, 'N', 'S')} ${dm(lon, 3, 'E', 'W')}`;

/**
 * createDscDecoder({ rateHz, settings, now, frontEnd }) → the decoder module.
 * frontEnd({ rateHz, onBit(bit, index) }) → { process(block), setRate(rateHz), reset() }
 * where bit is 0 (B) or 1 (Y) and `index` the sample in the current block
 * (or −1 when the front end does not say); `polarities` 2 runs a second
 * framer on the inverted bits (a mirrored HF spectrum swaps the tones).
 */
export function createDscDecoder({ rateHz, settings = {}, now = () => Date.now(), frontEnd, polarities = 1 }) {
  let freqHz = settings.freqHz ?? null;
  let rate = rateHz;
  let msPer = 1000 / rate;
  let blockT0 = 0;
  let clock = 0;

  const rows = [];
  const table = [];
  const points = [];
  let dropped = 0;
  let serial = 0;
  let calls = 0;
  const counts = { syncs: 0, badFormat: 0, eccFail: 0, dxRxFail: 0, badCall: 0, incomplete: 0, fromEcc: 0, duplicates: 0 };
  const seen = new Map(); // content → atMs
  let dirty = true;
  let view = null;

  function onCall(call, content) {
    const atMs = clock;
    for (const [k, at] of seen) if (atMs - at > DUPLICATE_WINDOW_MS || at > atMs) seen.delete(k);
    if (seen.has(content)) {
      counts.duplicates += 1;
      return;
    }
    seen.set(content, atMs);
    serial += 1;
    calls += 1;
    const kind = kindOf(call);
    const key = `d${serial}`;
    const who = call.distressMmsi || call.selfMmsi;
    const country = countryOfMmsi(who);
    const hasPos = Number.isFinite(call.lat);
    const position = hasPos ? positionText(call.lat, call.lon) : '';
    const about = call.distressMmsi ?? call.addressMmsi
      ?? (call.area ? `${positionText(call.area.lat, call.area.lon)} +${call.area.dLat}°/${call.area.dLon}°` : '');
    const row = Object.freeze({
      key, atMs, freqHz, ...call, kind, country, eccOk: true,
      // The list's line (labelKey is its localised headline, `call` the MMSI beside it).
      labelKey: `SdrDecoderDsc.kinds.${kind}`, call: call.selfMmsi,
      text: [FORMAT[call.format], CATEGORY[call.category], call.selfMmsi, NATURE[call.nature], position, call.utc && `${call.utc} UTC`]
        .filter(Boolean).join(' '),
    });
    rows.push(row);
    table.push(Object.freeze({
      key,
      cells: Object.freeze({
        time: atMs, kind, mmsi: call.selfMmsi, country, about: about || '',
        nature: NATURE[call.nature] ?? '', position, utc: call.utc ?? '',
        next: TELECOMMAND[call.comm ?? call.tc1] ?? '', working: call.workingHz ?? null, channel: call.channel ?? '',
      }),
    }));
    if (hasPos) points.push(Object.freeze({ key, lat: call.lat, lon: call.lon, label: who, atMs }));
    if (rows.length > MAX_ROWS) {
      const gone = rows.shift();
      table.shift();
      if (points[0]?.key === gone.key) points.shift();
      dropped += 1;
    }
    dirty = true;
  }

  const framers = [];
  for (let p = 0; p < polarities; p++) framers.push(createDscFramer({ onCall, counts }));
  const fe = frontEnd({
    rateHz: rate,
    onBit(bit, index) {
      clock = index >= 0 ? blockT0 + (index + 1) * msPer : blockT0;
      framers[0].bit(bit);
      if (polarities > 1) framers[1].bit(bit ^ 1);
    },
  });

  return {
    process(block, blockRate, atMs) {
      if (!block) return;
      const r = blockRate || rate;
      if (Math.abs(r - rate) > 0.5) {
        rate = r;
        msPer = 1000 / rate;
        fe.setRate(rate);
        for (const f of framers) f.reset();
      }
      blockT0 = Number.isFinite(atMs) ? atMs : now();
      fe.process(block);
    },
    snapshot() {
      if (!dirty) return view;
      dirty = false;
      view = Object.freeze({
        list: { rows: rows.slice(), dropped },
        table: { columns: COLUMNS, rows: table.slice().reverse() },
        map: { points: points.slice().reverse(), tracks: [] },
      });
      return view;
    },
    stats() {
      return { messages: calls, calls, ...counts };
    },
    setSettings(next = {}) {
      if (next.freqHz !== undefined) freqHz = next.freqHz;
      dirty = true;
    },
    reset() {
      fe.reset();
      for (const f of framers) f.reset();
      rows.length = 0;
      table.length = 0;
      points.length = 0;
      seen.clear();
      dropped = 0;
      dirty = true;
    },
    dispose() {
      rows.length = 0;
      table.length = 0;
      points.length = 0;
      seen.clear();
      view = null;
    },
  };
}
