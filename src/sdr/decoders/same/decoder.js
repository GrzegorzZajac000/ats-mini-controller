// App code (not a port).
// SAME / EAS headers on a VFO's audio, from 47 CFR § 11.31: AFSK at 520.83
// bit/s, mark 2083.3 Hz, space 1562.5 Hz, 8-bit characters (ASCII plus a null
// bit), low bit first, each burst opened by sixteen 0xAB bytes and sent three
// times. Two sliding one-bit correlators give a mark-minus-space decision per
// sample at 12 kHz; the preamble fixes the bit and byte clock; an early-late
// comparison follows the clock through a header. The three bursts are voted
// character by character. Rows are exported like any decoder's.
import { parseHeader, voteBursts } from './header.js';

const TARGET_RATE = 12_000;
const BAUD = 520.83;
const MARK_HZ = 2083.3;
const SPACE_HZ = 1562.5;
const PREAMBLE = 0xab;
const PREAMBLE_BITS = 64;
const PREAMBLE_MIN_MATCH = 60;
const MAX_CHARS = 268; // 31 locations and the fixed fields
const RING = 4096;
const RING_MASK = RING - 1;
const EARLY_LATE = 4; // samples
const TIMING_GAIN = 0.5;
const VOTE_WAIT_MS = 2500;
const DUPLICATE_MS = 180_000;
const MAX_ROWS = 200;

const preambleBit = i => (PREAMBLE >> (i % 8)) & 1;

export function createDecoder({ rateHz = 48_000, settings = {}, now = () => Date.now() } = {}) {
  let freqHz = settings.freqHz ?? null;
  const rows = [];
  let serial = 0;
  let dropped = 0;
  let messages = 0;
  let dirty = false;
  const makeView = () => Object.freeze({ list: Object.freeze({ rows: Object.freeze(rows.slice()), dropped }) });
  let view = makeView();

  function makeChain(rate) {
    const m = Math.max(1, Math.round(rate / TARGET_RATE));
    const fs = rate / m;
    const sps = fs / BAUD;
    const len = Math.max(2, Math.round(sps));
    return {
      rate, m, fs, sps, len,
      acc: 0, count: 0, n: 0,
      markStep: (2 * Math.PI * MARK_HZ) / fs,
      spaceStep: (2 * Math.PI * SPACE_HZ) / fs,
      mPhase: 0, sPhase: 0,
      hist: new Float32Array(len * 4),
      histAt: 0,
      mRe: 0, mIm: 0, sRe: 0, sIm: 0,
      d: new Float32Array(RING),
    };
  }
  let c = makeChain(rateHz);

  // ---- bursts ------------------------------------------------------------
  let reading = null; // { nextBit, byte, bits, chars, leading }
  let bursts = [];
  let lastBurstMs = 0;
  let lastAlert = null;

  function pushRow(fields) {
    serial += 1;
    messages += 1;
    rows.push(Object.freeze({ key: `s${serial}`, freqHz, ...fields }));
    if (rows.length > MAX_ROWS) {
      rows.shift();
      dropped += 1;
    }
    dirty = true;
  }

  function finishBursts(atMs) {
    const copies = bursts;
    bursts = [];
    if (copies.length === 0) return;
    const voted = voteBursts(copies);
    if (voted.startsWith('NNNN')) {
      if (lastAlert?.eomAt === undefined || atMs - lastAlert.eomAt > DUPLICATE_MS) {
        pushRow({ atMs: Math.round(atMs), kind: 'eom', text: 'End of message', labels: [['SdrDecoderSame.rows.eom', {}]] });
        if (lastAlert) lastAlert.eomAt = atMs;
      }
      return;
    }
    const parsed = parseHeader(voted) ?? copies.map(parseHeader).find(Boolean);
    if (!parsed) return;
    if (lastAlert && lastAlert.header === parsed.header && atMs - lastAlert.atMs < DUPLICATE_MS) return;
    lastAlert = { header: parsed.header, atMs };
    const issued = `${String(parsed.day).padStart(3, '0')} ${String(parsed.hour).padStart(2, '0')}:${String(parsed.minute).padStart(2, '0')} UTC`;
    pushRow({
      atMs: Math.round(atMs),
      kind: 'alert',
      originator: parsed.originator,
      event: parsed.event,
      eventName: parsed.eventName,
      locations: parsed.locations.join(' '),
      validMinutes: parsed.validMinutes,
      issued,
      sender: parsed.sender,
      header: parsed.header,
      copies: copies.length,
      text: `${parsed.eventName} · ${parsed.originatorName} · ${parsed.areas.join(', ')} · ${parsed.validMinutes} min · ${issued} · ${parsed.sender}`,
    });
  }

  function endBurst(atMs) {
    const text = reading.chars;
    reading = null;
    if (text.length >= 4) {
      bursts.push(text);
      lastBurstMs = atMs;
    }
  }

  function takeBit(bit, atMs) {
    const r = reading;
    r.byte |= bit << r.bits;
    r.bits += 1;
    if (r.bits < 8) return;
    const raw = r.byte;
    r.byte = 0;
    r.bits = 0;
    if (r.leading) {
      if (raw === PREAMBLE && r.chars === '') {
        if (++r.preambles > 24) reading = null;
        return;
      }
      r.leading = false;
    }
    const ch = raw & 0x7f;
    if (ch < 0x20 || ch > 0x7e) {
      endBurst(atMs);
      return;
    }
    r.chars += String.fromCharCode(ch);
    if (r.chars.length >= MAX_CHARS) endBurst(atMs);
    else if (r.chars === 'NNNN') endBurst(atMs);
    else if (r.chars.length <= 4 && !'ZCZC'.startsWith(r.chars) && !'NNNN'.startsWith(r.chars)) reading = null;
  }

  function sync() {
    const { d, n, sps } = c;
    if (n < PREAMBLE_BITS * sps + 2) return;
    let match = 0;
    for (let b = 0; b < PREAMBLE_BITS; b++) {
      const at = Math.round(n - (PREAMBLE_BITS - 1 - b) * sps) & RING_MASK;
      if ((d[at] > 0 ? 1 : 0) === preambleBit(b)) match += 1;
      else if (b + 1 - match > PREAMBLE_BITS - PREAMBLE_MIN_MATCH) return;
    }
    if (match >= PREAMBLE_MIN_MATCH) reading = { nextBit: n + sps, byte: 0, bits: 0, chars: '', leading: true, preambles: 0 };
  }

  function sample(x, atMs) {
    const chain = c;
    const { hist, len, markStep, spaceStep, d } = chain;
    const mr = x * Math.cos(chain.mPhase);
    const mi = -x * Math.sin(chain.mPhase);
    const sr = x * Math.cos(chain.sPhase);
    const si = -x * Math.sin(chain.sPhase);
    chain.mPhase = (chain.mPhase + markStep) % (2 * Math.PI);
    chain.sPhase = (chain.sPhase + spaceStep) % (2 * Math.PI);
    const at = chain.histAt;
    chain.mRe += mr - hist[at];
    chain.mIm += mi - hist[at + 1];
    chain.sRe += sr - hist[at + 2];
    chain.sIm += si - hist[at + 3];
    hist[at] = mr;
    hist[at + 1] = mi;
    hist[at + 2] = sr;
    hist[at + 3] = si;
    chain.histAt = at + 4 === len * 4 ? 0 : at + 4;
    chain.n += 1;
    const n = chain.n;
    d[n & RING_MASK] = chain.mRe * chain.mRe + chain.mIm * chain.mIm - (chain.sRe * chain.sRe + chain.sIm * chain.sIm);
    if (!reading) {
      sync();
      return;
    }
    // Wait for the late sample of the early-late pair.
    if (n < reading.nextBit + EARLY_LATE) return;
    const t = Math.round(reading.nextBit);
    const early = Math.abs(d[(t - EARLY_LATE) & RING_MASK]);
    const late = Math.abs(d[(t + EARLY_LATE) & RING_MASK]);
    const bit = d[t & RING_MASK] > 0 ? 1 : 0;
    const sum = early + late;
    const err = sum > 0 ? (late - early) / sum : 0;
    reading.nextBit += chain.sps + Math.max(-1, Math.min(1, err * TIMING_GAIN));
    takeBit(bit, atMs);
  }

  return {
    process(block, blockRate, atMs) {
      const rate = blockRate > 0 && Number.isFinite(blockRate) ? blockRate : c.rate;
      if (rate !== c.rate) c = makeChain(rate);
      const t0 = Number.isFinite(atMs) ? atMs : now();
      const msPer = 1000 / rate;
      const { m } = c;
      for (let i = 0; i < block.length; i++) {
        c.acc += block[i];
        if (++c.count < m) continue;
        sample(c.acc / m, t0 + i * msPer);
        c.acc = 0;
        c.count = 0;
      }
      const end = t0 + block.length * msPer;
      // Three copies, or the wait is over: a third copy never comes.
      if (bursts.length > 0 && !reading && (bursts.length >= 3 || end - lastBurstMs > VOTE_WAIT_MS)) finishBursts(lastBurstMs);
    },
    snapshot() {
      if (dirty) {
        dirty = false;
        view = makeView();
      }
      return view;
    },
    stats() {
      return { messages };
    },
    setSettings(next = {}) {
      if (next.freqHz !== undefined) freqHz = next.freqHz;
    },
    reset() {
      c = makeChain(c.rate);
      reading = null;
      bursts = [];
      lastAlert = null;
      rows.length = 0;
      dropped = 0;
      dirty = true;
    },
    dispose() {
      rows.length = 0;
      bursts = [];
      reading = null;
      view = makeView();
    },
  };
}
