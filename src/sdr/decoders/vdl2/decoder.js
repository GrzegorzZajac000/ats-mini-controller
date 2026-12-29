// Clean-room implementation of VDL Mode 2
// decoding, written from a specification built on ICAO Annex 10 Vol III and Doc 9776
// and textbooks. No GPL/LGPL decoder source was consulted.
// The `vdl2` decoder: one channel's
// IQ at 105 kS/s (10 samples a symbol) → bursts (phy.js, burst.js) → AVLC
// frames (avlc.js) → rows. A frame whose FCS fails is
// counted, never shown.
import { INFO_FRAMES, framesFromBits, parseFrame } from './avlc.js';
import { parseAoa } from './acars.js';
import { createDemod } from './phy.js';

export const MAX_ROWS = 200;
export const DEFAULT_RATE_HZ = 105_000;

const BROADCAST_TEXT = Object.freeze({
  allAircraft: 'all aircraft', allIcaoGround: 'all ICAO ground stations', allGround: 'all ground stations', allStations: 'all stations',
});

/** The English list text (the view's fallback; SdrDecoderVdl2 carries the words for the UI). */
function textOf(row, infoLength, xidGroups) {
  const head = `${row.src} → ${row.dst} ${row.frameType}`;
  if (row.acars) {
    const a = row.acars;
    return `${head} · ACARS ${a.label} ${a.reg}${a.text ? `: ${a.text}` : ''}`;
  }
  if (xidGroups) return `${head}${xidGroups.length ? ` · ${xidGroups.join(' ')}` : ''}`;
  return infoLength > 0 ? `${head} · ${infoLength} B` : head;
}

/** XID shows its format id and the group ids present, nothing parsed. */
function xidGroupsOf(info) {
  if (info.length < 1 || info[0] !== 0x82) return [];
  const out = [];
  for (const id of [0x80, 0xf0]) if (info.indexOf(id, 1) >= 0) out.push(id.toString(16).toUpperCase());
  return out;
}

export function createDecoder({ rateHz = DEFAULT_RATE_HZ, settings = {}, now = () => Date.now() } = {}) {
  let freqHz = settings.freqHz ?? null;
  let rate = rateHz;
  const rows = [];
  let dropped = 0;
  let messages = 0;
  let serial = 0;
  let dirty = true;
  let view = null;
  const counts = { bursts: 0, frames: 0, crcFail: 0, badFrames: 0, rsFixed: 0, rsFail: 0, syncs: 0, headerFail: 0 };
  const aoaHeaders = {};
  // Stream time: the block's atMs at its first sample's absolute index.
  let blockAt = 0;
  let blockIndex = 0;

  function onBurst({ bits, atIndex }) {
    const atMs = blockAt + ((atIndex - blockIndex) * 1000) / rate;
    for (const bytes of framesFromBits(bits, counts)) {
      const f = parseFrame(bytes);
      if (f === 'crc') { counts.crcFail += 1; continue; }
      if (f === 'bad') { counts.badFrames += 1; continue; }
      counts.frames += 1;
      const row = {
        atMs, freqHz,
        src: f.src.id,
        dst: f.dst.broadcast ? BROADCAST_TEXT[f.dst.broadcast] : f.dst.id,
        srcType: f.src.kind,
        frameType: f.frameType,
        crcOk: true,
        ag: f.ag,
        cr: f.cr,
      };
      if (f.dst.broadcast) row.dstBroadcast = f.dst.broadcast;
      else row.dstType = f.dst.kind;
      let xid = null;
      if (f.frameType === 'INFO' || f.frameType === 'UI') {
        const aoa = parseAoa(f.info);
        if (aoa) {
          row.acars = Object.freeze(aoa.acars);
          aoaHeaders[aoa.header] = (aoaHeaders[aoa.header] ?? 0) + 1;
        }
      } else if (f.frameType === 'XID') xid = xidGroupsOf(f.info);
      if (INFO_FRAMES.has(f.frameType)) row.infoBytes = f.info.length;
      row.text = textOf(row, f.info.length, xid);
      serial += 1;
      rows.push(Object.freeze({ key: `v${serial}`, ...row }));
      if (rows.length > MAX_ROWS) {
        rows.shift();
        dropped += 1;
      }
      messages += 1;
      dirty = true;
    }
  }

  let demod = createDemod({ rateHz: rate, counts, onBurst });

  return {
    process(block, blockRate, atMs) {
      if (!block || !(block.I instanceof Float32Array) || !(block.Q instanceof Float32Array)) return;
      const r = blockRate || block.rate || rate;
      if (Math.abs(r - rate) > 0.5) {
        rate = r;
        demod = createDemod({ rateHz: rate, counts, onBurst });
      }
      blockAt = Number.isFinite(atMs) ? atMs : now();
      blockIndex = demod.end;
      demod.process(block.I, block.Q);
    },
    snapshot() {
      if (!dirty) return view;
      dirty = false;
      view = Object.freeze({ list: { rows: rows.slice(), dropped } });
      return view;
    },
    stats() {
      return { messages, ...counts, aoaHeaders: { ...aoaHeaders } };
    },
    setSettings(next = {}) {
      if (next.freqHz !== undefined) freqHz = next.freqHz;
      dirty = true;
    },
    reset() {
      demod.reset();
      rows.length = 0;
      dropped = 0;
      dirty = true;
    },
    dispose() {
      rows.length = 0;
      view = null;
      demod.reset();
    },
  };
}
