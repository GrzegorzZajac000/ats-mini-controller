// Clean-room implementation of POCSAG decoding, written
// from a specification built on ITU-R M.584-2
// and textbooks. No GPL/LGPL decoder source was consulted.
// The `pocsag` decoder on the `fm`
// tap. A boxcar takes the 48 kS/s discriminator to 12 kS/s; three chains
// (512, 1200, 2400 bit/s) each integrate and dump with fractional
// weights, slice against a DC-tracking threshold and keep their bit clock
// with a DPLL. A chain synchronises on the SC (≤ 2 bit errors) only after a
// preamble or on two SCs exactly one batch apart, with
// its polarity read from the SC, and then owns the transmission.
// Codewords go through BCH(31,21) + parity, messages are assembled as
// the specification says. At most 200 rows in memory.
import { bchDecode, popcount } from './bch.js';
import { FUNCTION_LETTERS, IDLE_INFO, MAX_MESSAGE_CODEWORDS, SYNC_CODEWORD, SYNC_INVERTED, messageText } from './codec.js';

export const POCSAG_RATES = Object.freeze([512, 1200, 2400]);
export const MAX_ROWS = 200;
const WORK_RATE = 12_000;
// Loop constants (the spec's starting values, kept).
const EMA_HUNT = 1 / 32;
const EMA_SYNC = 1 / 256;
const PHASE_GAIN = 1 / 8;
const FREQ_GAIN = 1 / 128;
const FREQ_LIMIT = 0.01;
const PREAMBLE_VIOLATIONS = 2;
const PREAMBLE_WINDOW = 64;
const SYNC_ERRORS = 2;
const BATCH_BITS = 544;
const HISTORY = 1024;

function normBaud(v) {
  const n = Number(v);
  return POCSAG_RATES.includes(n) ? n : 'auto';
}
const normInvert = v => (v === 'normal' || v === 'inverted' ? v : 'auto');
const normContent = v => (v === 'numeric' || v === 'alpha' ? v : 'auto');

export function createDecoder({ rateHz = 48_000, settings = {}, now = () => Date.now() } = {}) {
  let freqHz = settings.freqHz ?? null;
  let baud = normBaud(settings.baud ?? 'auto');
  let invertSetting = normInvert(settings.invert);
  let content = normContent(settings.content);
  let rate = rateHz;
  let factor = Math.max(1, Math.round(rate / WORK_RATE));
  let decAcc = 0;
  let decN = 0;

  const rows = [];
  let dropped = 0;
  let messages = 0;
  let serial = 0;
  const counts = { syncs: 0, codewords: 0, corrected: 0, rejected: 0, truncated: 0, discarded: 0 };
  let dirty = true;
  let view = null;
  let owner = null;

  function pushRow(row) {
    rows.push(Object.freeze(row));
    if (rows.length > MAX_ROWS) {
      rows.shift();
      dropped += 1;
    }
    messages += 1;
    dirty = true;
  }

  function createChain(bitRate) {
    const c = {
      bitRate,
      step0: bitRate / (rate / factor),
      p: 0, acc: 0, wsum: 0, freq: 0,
      thr: 0, prevD: 0,
      bitIndex: 0, lastBit: -1, sameReg: 0, sameCount: 0, preambleAt: -1e9,
      window: 0,
      history: new Uint8Array(HISTORY),
      matches: [],
      synced: false, inverted: false, word: 0, nbits: 0, slot: 0, misses: 0, bad: 0,
      msg: null, held: [],
    };
    return c;
  }

  let chains = [];
  function buildChains() {
    chains = (baud === 'auto' ? POCSAG_RATES : [baud]).map(createChain);
    owner = null;
  }
  buildChains();

  // ── messages ────────────────────────────────────────────────────
  function closeMessage(c) {
    const m = c.msg;
    if (!m) return;
    c.msg = null;
    const { kind, text } = messageText(m.func, m.blocks, content);
    const row = {
      atMs: m.atMs, freqHz, ric: m.ric, func: FUNCTION_LETTERS[m.func],
      kind, text, fixedBits: m.fixed, baud: c.bitRate, truncated: m.truncated,
    };
    // A message opened in a grace batch (after a missed SC)
    // waits for the next SC; noise after a transmission's end passes the
    // codeword check ~26 % of the time and would otherwise show as tones.
    if (m.grace) c.held.push(row);
    else emit(row);
  }

  function emit(row) {
    if (row.truncated) counts.truncated += 1;
    serial += 1;
    pushRow({ key: `p${serial}`, ...row });
  }

  function loseSync(c) {
    closeMessage(c);
    counts.discarded += c.held.length;
    c.held.length = 0;
    c.synced = false;
    c.misses = 0;
    c.bad = 0;
    c.matches.length = 0;
    if (owner === c) {
      owner = null;
      // The other chains were not fed meanwhile: they start afresh.
      chains = chains.map(o => (o === c ? o : createChain(o.bitRate)));
    }
  }

  function codeword(c, cw, slot, atMs) {
    counts.codewords += 1;
    const r = bchDecode(cw);
    if (r < 0) {
      counts.rejected += 1;
      c.bad += 1;
      if (c.msg) {
        // Shown up to the undecodable codeword.
        c.msg.truncated = true;
        closeMessage(c);
      }
      if (c.bad >= 2) loseSync(c);
      return;
    }
    c.bad = 0;
    const info = r & 0x1fffff;
    const n = r >>> 21;
    counts.corrected += n;
    if (((info >>> 20) & 1) === 0) {
      closeMessage(c);
      if (info === IDLE_INFO) return;
      c.msg = { grace: c.misses > 0, atMs, ric: ((((info >>> 2) & 0x3ffff) << 3) | (slot >> 1)) >>> 0, func: info & 3, blocks: [], fixed: n, truncated: false };
      return;
    }
    const m = c.msg;
    if (!m) return;
    m.blocks.push(info & 0xfffff);
    m.fixed += n;
    if (m.blocks.length >= MAX_MESSAGE_CODEWORDS) {
      m.truncated = true;
      closeMessage(c);
    }
  }

  function acquire(c, inverted) {
    c.synced = true;
    c.inverted = inverted;
    c.nbits = 0;
    c.slot = 0;
    c.word = 0;
    c.misses = 0;
    c.bad = 0;
    counts.syncs += 1;
    if (baud === 'auto') owner = c;
  }

  // ── one sliced bit ────────────────────────────────────────
  function onBit(c, raw, atMs) {
    const index = c.bitIndex++;
    c.history[index % HISTORY] = raw;
    c.window = ((c.window << 1) | raw) >>> 0;
    const same = c.lastBit === raw ? 1 : 0;
    const out = (c.sameReg >>> 31) & 1;
    c.sameReg = ((c.sameReg << 1) | same) >>> 0;
    c.sameCount += same - out;
    c.lastBit = raw;
    if (index >= 32 && c.sameCount <= PREAMBLE_VIOLATIONS) c.preambleAt = index;

    if (!c.synced) {
      const dn = invertSetting === 'inverted' ? 99 : popcount(c.window ^ SYNC_CODEWORD);
      const di = invertSetting === 'normal' ? 99 : popcount(c.window ^ SYNC_INVERTED);
      if (dn > SYNC_ERRORS && di > SYNC_ERRORS) return;
      const inverted = di < dn;
      if (index - c.preambleAt <= PREAMBLE_WINDOW) {
        acquire(c, inverted);
        return;
      }
      // A second SC exactly one batch after the first, same polarity.
      const prior = c.matches.find(m => m.index === index - BATCH_BITS && m.inverted === inverted);
      c.matches = c.matches.filter(m => index - m.index < BATCH_BITS + 8);
      c.matches.push({ index, inverted });
      if (!prior) return;
      acquire(c, inverted);
      const flip = inverted ? 1 : 0;
      for (let k = 0; k < 16; k++) {
        let w = 0;
        const start = index - BATCH_BITS + 1 + k * 32;
        for (let i = 0; i < 32; i++) w = (w << 1) | (c.history[(start + i) % HISTORY] ^ flip);
        codeword(c, w >>> 0, k, atMs);
        if (!c.synced) return;
      }
      return;
    }

    const bit = c.inverted ? raw ^ 1 : raw;
    c.word = ((c.word << 1) | bit) >>> 0;
    if (++c.nbits < 32) return;
    c.nbits = 0;
    const w = c.word;
    if (c.slot < 16) {
      codeword(c, w, c.slot, atMs);
      c.slot += 1;
      return;
    }
    // The SC slot.
    c.slot = 0;
    if (popcount(w ^ SYNC_CODEWORD) <= SYNC_ERRORS) {
      c.misses = 0;
      for (const row of c.held) emit(row);
      c.held.length = 0;
      if (c.msg) c.msg.grace = false;
    } else if (++c.misses >= 2) loseSync(c);
  }

  // ── integrate and dump, threshold, DPLL ───────────────────────
  function step(c, x, atMs) {
    const d = x - c.thr;
    const stepPhase = c.step0 * (1 + c.freq);
    if ((d < 0) !== (c.prevD < 0) && c.prevD !== d) {
      const frac = c.prevD / (c.prevD - d);
      let e = c.p - stepPhase / 2 + frac * stepPhase;
      e -= Math.round(e);
      c.p -= e * PHASE_GAIN;
      if (c.p < 0) c.p = 0;
      let f = c.freq - e * FREQ_GAIN;
      if (f > FREQ_LIMIT) f = FREQ_LIMIT;
      else if (f < -FREQ_LIMIT) f = -FREQ_LIMIT;
      c.freq = f;
    }
    c.prevD = d;
    const end = c.p + stepPhase;
    if (end < 1) {
      c.acc += x * stepPhase;
      c.wsum += stepPhase;
      c.p = end;
      return;
    }
    const w1 = 1 - c.p;
    const mean = (c.acc + x * w1) / (c.wsum + w1);
    const w2 = end - 1;
    c.acc = x * w2;
    c.wsum = w2;
    c.p = w2;
    const raw = mean < c.thr ? 1 : 0;
    c.thr += (mean - c.thr) * (c.synced ? EMA_SYNC : EMA_HUNT);
    onBit(c, raw, atMs);
  }

  function setRate(next) {
    rate = next;
    factor = Math.max(1, Math.round(rate / WORK_RATE));
    decAcc = 0;
    decN = 0;
    for (const c of chains) closeMessage(c);
    buildChains();
  }

  return {
    process(block, blockRate, atMs) {
      if (!(block instanceof Float32Array)) return;
      if (blockRate && blockRate !== rate) setRate(blockRate);
      const t0 = Number.isFinite(atMs) ? atMs : now();
      const msPer = 1000 / rate;
      for (let i = 0; i < block.length; i++) {
        decAcc += block[i];
        if (++decN < factor) continue;
        const x = decAcc / factor;
        decAcc = 0;
        decN = 0;
        const t = t0 + (i + 1) * msPer;
        if (owner) step(owner, x, t);
        else for (let k = 0; k < chains.length; k++) step(chains[k], x, t);
      }
    },
    snapshot() {
      if (!dirty) return view;
      dirty = false;
      view = Object.freeze({ list: { rows: rows.slice(), dropped } });
      return view;
    },
    stats() {
      return { messages, ...counts };
    },
    setSettings(next = {}) {
      if (next.freqHz !== undefined) freqHz = next.freqHz;
      if (next.content !== undefined) content = normContent(next.content);
      const b = next.baud !== undefined ? normBaud(next.baud) : baud;
      const inv = next.invert !== undefined ? normInvert(next.invert) : invertSetting;
      if (b !== baud || inv !== invertSetting) {
        for (const c of chains) closeMessage(c);
        baud = b;
        invertSetting = inv;
        buildChains();
      }
      dirty = true;
    },
    reset() {
      for (const c of chains) c.msg = null;
      buildChains();
      decAcc = 0;
      decN = 0;
      rows.length = 0;
      dropped = 0;
      dirty = true;
    },
    dispose() {
      rows.length = 0;
      chains = [];
      owner = null;
      view = null;
    },
  };
}
