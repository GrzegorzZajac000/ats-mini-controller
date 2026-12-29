// App code (not a port).
// NCDXF/IARU beacons on a CW VFO's 48 kHz audio;
// the schedule is schedule.js.
//
// Every 8 ms the audio is asked, with Goertzel filters, how strong the CW
// pitch is against two reference bins 400 Hz either side (the tone is the
// strongest of three bins 40 Hz apart, and each reference the same, so noise
// reads 1 whatever the level): a ratio, and the same in dB (floored at 0,
// capped at 20) for matching (the block is Hann-windowed, so a strong tone
// does not leak into the reference bins). A slot is judged once its audio plus 5 s on
// either side is in: the slot's expected keying (the scheduled call sign at
// 22 wpm, then the four dashes) is slid over +-5 s of that envelope, and the
// shift at which key-down blocks stand highest over key-up blocks is the
// CLOCK OFFSET of this slot (stream time minus UTC); the median of the last
// 18 is used to place the next slot. A slot is HEARD when that contrast is at
// least 3 dB (noise alone stays under 1.5 over all 1250 shifts), the 100 W dash is above the noise and the half second after each heard dash is quiet, the call sign's own keying stands 4.5 dB over its gaps; a dash is heard when its
// tone is at least 0 dB over the noise in 500 Hz; the SNR at 100 W is the
// mean over the heard dashes of their SNR plus 10 dB for each step down. The
// call sign is read from the envelope in the call window (Morse of ITU-R
// M.1677, units fitted at 15-30 wpm) and CONFIRMED when it spells the
// scheduled one or when the levels share 95 % of the expected keying (away from
// the edges), which a high SNR needs: the Hann blur makes a 54 ms gap read as a mark.
// (morse/ident.js reads 4-14 wpm and wants a text twice, so it cannot confirm a
// once-a-slot 22 wpm call sign.)
// One row per beacon: a beacon heard keeps its row until it is heard again.
import { NCDXF_FREQS_HZ, NCDXF_POWER_W, NCDXF_SLOT_MS, beaconAt, frequencyIndex } from './schedule.js';

const BLOCK_MS = 8;
const DECIMATED_RATE = 6000;
const RING = 5000; // 40 s of blocks
const SPAN_MS = 20_000; // 5 s before the slot, the slot, 5 s after, and 5 s of tail
const PRE_MS = 5000;
const SHIFT_MS = 5000;
const SPREAD_HZ = 40;
const REF_HZ = 400; // beyond the Hann window's 2nd sidelobe: a strong tone does not leak into the reference
const CAP_DB = 20;
const HEARD_CONTRAST_DB = 3; // a beacon at 5 dB SNR stands 3.5 dB, a music note that passed everything else 2.7
const DASH_HEARD_SNR500_DB = 0;
// An 8 ms Hann window has a noise bandwidth of 1.5 bins = 187.5 Hz; SNR is quoted in 500 Hz.
const ENBW_DB = 10 * Math.log10(500 / 187.5);
const DASH_TRIM_MS = 150;
const GAP_TRIM_MS = 100;
const GAP_MAX_SHARE = 0.2;
const DASH_ORDER_DB = 3;
const CONFIRM_AGREEMENT = 0.95;
const EDGE_BLOCKS = 2;
const DASH_EXPECT_DB = 8;
const DASH_EXPECT_SLACK_DB = 8;
const CALL_CONTRAST_MIN_DB = 4.5; // the call sign's own keying (a real beacon: 5 dB at 3 dB SNR, 18 dB at 35; a music note 3)
const LEAK_SNR500_DB = 33; // the Hann window's leakage into the reference bins reads about 38 dB under a tone
const DASH_SURE_SNR500_DB = 5; // a dash this far over the noise has a trustworthy level
const STEP_SPREAD_DB = 6; // allowed spread of the SNR-at-100-W estimates of the sure dashes
const CALL_WPM = 22;
const OFFSET_KEEP = 18;
const FIT_WPM_MIN = 15;
const FIT_WPM_MAX = 30;
const FIT_MAX_ERROR = 0.25;

// The letters and digits of ITU-R M.1677 (a call sign has no more), written out here.
const CHAR_TO_MORSE = Object.freeze({
  A: '.-', B: '-...', C: '-.-.', D: '-..', E: '.', F: '..-.', G: '--.', H: '....', I: '..', J: '.---', K: '-.-', L: '.-..', M: '--',
  N: '-.', O: '---', P: '.--.', Q: '--.-', R: '.-.', S: '...', T: '-', U: '..-', V: '...-', W: '.--', X: '-..-', Y: '-.--', Z: '--..',
  0: '-----', 1: '.----', 2: '..---', 3: '...--', 4: '....-', 5: '.....', 6: '-....', 7: '--...', 8: '---..', 9: '----.',
});
const MORSE_TO_CHAR = Object.freeze(Object.fromEntries(Object.entries(CHAR_TO_MORSE).map(([ch, code]) => [code, ch])));

const col = (key, kind, extra) => Object.freeze({ key, labelKey: `SdrDecoderNcdxf.columns.${key}`, kind, ...extra });
const COLUMNS = Object.freeze([
  col('slot', 'time'),
  col('call', 'text'),
  col('freq', 'hz'),
  col('steps', 'text'),
  col('snr', 'int'),
  col('state', 'text', { valuesKey: 'SdrDecoderNcdxf.state' }),
  col('confirmed', 'text', { valuesKey: 'SdrDecoderNcdxf.confirmedValues' }),
  col('offset', 'num'),
]);

/** Key-down windows of `text` at `wpm`, ms from 0 (dit 1.2/wpm s, gaps 1 / 3 units). */
export function morseWindowsMs(text, wpm = CALL_WPM) {
  const unit = 1200 / wpm;
  const on = [];
  let t = 0;
  for (const ch of String(text).toUpperCase()) {
    const code = CHAR_TO_MORSE[ch];
    if (!code) continue;
    [...code].forEach((el, i) => {
      if (i) t += unit;
      const len = el === '.' ? unit : 3 * unit;
      on.push([t, t + len]);
      t += len;
    });
    t += 3 * unit;
  }
  return on;
}

/** Text from marks and gaps (ms) at the best-fitting speed of 15-30 wpm, or null. */
export function readMorse(marks, gaps) {
  if (marks.length < 2) return null;
  let best = null;
  for (let wpm = FIT_WPM_MAX; wpm >= FIT_WPM_MIN; wpm -= 0.25) {
    const unit = 1200 / wpm;
    let err = 0;
    for (const m of marks) err += Math.min(Math.abs(Math.log(m / unit)), Math.abs(Math.log(m / (3 * unit))));
    for (const g of gaps) err += Math.min(Math.abs(Math.log(g / unit)), Math.abs(Math.log(g / (3 * unit))));
    err /= marks.length + gaps.length;
    if (!best || err < best.err) best = { err, unit };
  }
  if (!best || best.err > FIT_MAX_ERROR) return null;
  let code = '';
  let text = '';
  marks.forEach((m, i) => {
    if (i > 0 && gaps[i - 1] >= 2 * best.unit) {
      text += MORSE_TO_CHAR[code] ?? '?';
      code = '';
    }
    code += m >= 2 * best.unit ? '-' : '.';
  });
  return text + (MORSE_TO_CHAR[code] ?? '?');
}

/** Key-down marks and the gaps between them (ms) from a level series: a dropout of one block is bridged, a mark under two blocks dropped. */
function keyRuns(seg, thr, bm) {
  const runs = []; // [startIndex, endIndex)
  let start = -1;
  for (let i = 0; i <= seg.length; i++) {
    const on = i < seg.length && seg[i] >= thr;
    if (on && start < 0) start = i;
    else if (!on && start >= 0) {
      const last = runs[runs.length - 1];
      if (last && start - last[1] < 2) last[1] = i;
      else runs.push([start, i]);
      start = -1;
    }
  }
  const kept = runs.filter(([a, b]) => b - a >= 2);
  const marks = kept.map(([a, b]) => (b - a) * bm);
  const gaps = kept.slice(1).map(([a], i) => (a - kept[i][1]) * bm);
  return { marks, gaps };
}

/**
 * How much of the key-down/key-up pattern the call-window levels share with the expected keying,
 * leaving out two blocks either side of each expected edge (the Hann window blurs an edge by that much).
 */
function agreement(seg, thr, expectedOn, bm) {
  const want = new Uint8Array(seg.length);
  for (const [a, b] of expectedOn) for (let i = Math.round(a / bm); i < Math.round(b / bm) && i < want.length; i++) want[i] = 1;
  let total = 0;
  let same = 0;
  for (let i = 0; i < seg.length; i++) {
    let edge = false;
    for (let k = -EDGE_BLOCKS; k <= EDGE_BLOCKS && !edge; k++) if (i + k >= 0 && i + k < seg.length && want[i + k] !== want[i]) edge = true;
    if (edge) continue;
    total += 1;
    if ((seg[i] >= thr ? 1 : 0) === want[i]) same += 1;
  }
  return total ? same / total : 0;
}

function goertzel(x, n, coeff) {
  let s1 = 0;
  let s2 = 0;
  for (let i = 0; i < n; i++) {
    const s0 = x[i] + coeff * s1 - s2;
    s2 = s1;
    s1 = s0;
  }
  return s1 * s1 + s2 * s2 - coeff * s1 * s2;
}

const median = a => {
  const s = a.slice().sort((x, y) => x - y);
  return s[s.length >> 1];
};

export function createDecoder({ rateHz = 48_000, settings = {}, now = () => Date.now() } = {}) {
  let freqHz = Number.isFinite(settings.freqHz) ? settings.freqHz : null;
  let pitchHz = Number.isFinite(settings.pitchHz) ? settings.pitchHz : 700;
  let rate = rateHz;
  const rows = new Map(); // call → cells
  let messages = 0;
  let dirty = true;
  let view = null;

  // ---- the envelope ------------------------------------------------------
  let blockN = 0; // input samples per block
  let m = 1; // input samples averaged into one filter sample
  let nd = 0; // filter samples per block
  let fsd = rate;
  let acc = 0;
  let accN = 0;
  let coeffs = null;
  let buf = new Float32Array(0);
  let hann = new Float32Array(0);
  let fill = 0;
  let blockStartMs = 0;
  let originMs = null;
  let j = 0; // blocks completed
  const ratio = new Float32Array(RING);
  const level = new Float32Array(RING);
  let offsets = [];
  let nextSlot = null; // UTC ms of the next slot to judge

  function setup() {
    // Averaged down to about 6 kHz first (the filters only look at 300-1400 Hz): a Goertzel bank on 48 samples, not 384.
    m = Math.max(1, Math.round(rate / DECIMATED_RATE));
    fsd = rate / m;
    nd = Math.max(16, Math.round((fsd * BLOCK_MS) / 1000));
    blockN = nd * m;
    buf = new Float32Array(nd);
    hann = new Float32Array(nd);
    for (let i = 0; i < nd; i++) hann[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * (i + 0.5)) / nd);
    fill = 0;
    acc = 0;
    accN = 0;
    const w = hz => 2 * Math.cos((2 * Math.PI * Math.min(fsd / 2 - 20, Math.max(30, hz))) / fsd);
    const tone = [-SPREAD_HZ, 0, SPREAD_HZ].map(d => w(pitchHz + d));
    const loHz = pitchHz - REF_HZ >= 150 ? pitchHz - REF_HZ : pitchHz + REF_HZ + 300; // a low pitch has no room below: use the far side
    const lo = [-SPREAD_HZ, 0, SPREAD_HZ].map(d => w(loHz + d));
    const hi = [-SPREAD_HZ, 0, SPREAD_HZ].map(d => w(pitchHz + REF_HZ + d));
    coeffs = { tone, lo, hi };
  }
  function clearEnvelope() {
    j = 0;
    originMs = null;
    fill = 0;
    offsets = [];
    nextSlot = null;
    ratio.fill(0);
    level.fill(0);
  }
  setup();

  const blockMs = () => (blockN / rate) * 1000;
  const offsetMs = () => (offsets.length ? median(offsets) : 0);

  function pushBlock() {
    for (let i = 0; i < nd; i++) buf[i] *= hann[i];
    const { tone, lo, hi } = coeffs;
    let p = 0;
    let a = 0;
    let b = 0;
    for (let k = 0; k < 3; k++) {
      p = Math.max(p, goertzel(buf, nd, tone[k]));
      a = Math.max(a, goertzel(buf, nd, lo[k]));
      b = Math.max(b, goertzel(buf, nd, hi[k]));
    }
    const r = p / Math.max((a + b) / 2, 1e-20);
    ratio[j % RING] = r;
    level[j % RING] = Math.min(CAP_DB, Math.max(0, 10 * Math.log10(Math.max(r, 1e-6))));
    j += 1;
  }

  // ---- judging a slot ----------------------------------------------------
  function judge(slotMs) {
    const beacon = beaconAt(slotMs + 1, freqHz);
    if (!beacon) return;
    const bm = blockMs();
    const off = offsetMs();
    const startBlock = Math.round((slotMs + off - PRE_MS - originMs) / bm);
    const n = Math.round(SPAN_MS / bm);
    const px = new Float64Array(n + 1);
    const pr = new Float64Array(n + 1);
    for (let i = 0; i < n; i++) {
      const g = startBlock + i;
      const ok = g >= 0 && g < j && g >= j - RING;
      px[i + 1] = px[i] + (ok ? level[g % RING] : 0);
      pr[i + 1] = pr[i] + (ok ? ratio[g % RING] : 1);
    }
    const callOn = morseWindowsMs(beacon.call);
    const on = callOn.concat(beacon.dashWindowsMs);
    const offIv = [];
    let t = 0;
    for (const [a, b] of on) {
      if (a > t) offIv.push([t, a]);
      t = Math.max(t, b);
    }
    if (t < NCDXF_SLOT_MS) offIv.push([t, NCDXF_SLOT_MS]);
    const at = (ms, d) => Math.max(0, Math.min(n, Math.round((PRE_MS + d + ms) / bm)));
    const sumOver = (ivs, p, d) => {
      let s = 0;
      let c = 0;
      for (const [a, b] of ivs) {
        const i0 = at(a, d);
        const i1 = at(b, d);
        if (i1 > i0) { s += p[i1] - p[i0]; c += i1 - i0; }
      }
      return [s, c];
    };
    let best = -Infinity;
    let bestD = 0;
    const steps = Math.floor(SHIFT_MS / bm);
    for (let s = -steps; s <= steps; s++) {
      const d = s * bm;
      const [son, con] = sumOver(on, px, d);
      const [soff, coff] = sumOver(offIv, px, d);
      if (!con || !coff) continue;
      const contrast = son / con - soff / coff;
      if (contrast > best) { best = contrast; bestD = d; }
    }
    const row = { slot: slotMs, call: beacon.call, freq: NCDXF_FREQS_HZ[frequencyIndex(freqHz)], steps: '', snr: null, state: 'notHeard', confirmed: '', offset: Math.round(off / 10) / 100 };
    // The call sign alone: its key-down blocks against the key-up blocks between its marks and after it.
    const callOff = [];
    let ct = 0;
    for (const [a, b] of callOn) {
      if (a > ct) callOff.push([ct, a]);
      ct = b;
    }
    callOff.push([ct, beacon.dashWindowsMs[0][0] - 200]);
    const [con2, ccn] = sumOver(callOn, px, bestD);
    const [cof2, ccf] = sumOver(callOff, px, bestD);
    const callContrast = ccn && ccf ? con2 / ccn - cof2 / ccf : 0;
    // The ratio the key-up blocks read (median, an edge of each key-up stretch left out): 1 for white noise, more when a
    // CW filter has cut the reference bins' noise (the real CW chain's 500 Hz filter: 9 dB). SNR is taken against it.
    const quiet = [];
    for (const [a, b] of offIv) for (let g = at(a, bestD) + 3; g < at(b, bestD) - 3; g++) quiet.push(pr[g + 1] - pr[g]);
    const r0 = Math.max(1, quiet.length ? median(quiet) : 1);
    const leakDb = LEAK_SNR500_DB - 10 * Math.log10(r0);
    // Dash SNRs at the best shift.
    const dashSnr = beacon.dashWindowsMs.map(([a, b]) => {
      const i0 = at(a + DASH_TRIM_MS, bestD);
      const i1 = at(b - DASH_TRIM_MS, bestD);
      if (i1 <= i0) return -Infinity;
      const mean = (pr[i1] - pr[i0]) / (i1 - i0);
      return 10 * Math.log10(Math.max(mean / r0 - 1, 1e-3)) - ENBW_DB;
    });
    const heardDash = dashSnr.map(v => v >= DASH_HEARD_SNR500_DB);
    // A beacon's dashes are separated by silence: the 0.5 s after each heard dash must be quiet
    // (a steady carrier, a music note or a talker fails).
    let gapQuiet = true;
    for (let i = 0; i < 3; i++) {
      if (!heardDash[i]) continue;
      const g0 = at(beacon.dashWindowsMs[i][1] + GAP_TRIM_MS, bestD);
      const g1 = at(beacon.dashWindowsMs[i + 1][0] - GAP_TRIM_MS, bestD);
      const excess = g1 > g0 ? (pr[g1] - pr[g0]) / (g1 - g0) / r0 - 1 : Infinity;
      if (excess > GAP_MAX_SHARE * Math.pow(10, (dashSnr[i] + ENBW_DB) / 10)) gapQuiet = false;
    }
    // The dashes fall 10 dB each: a quieter dash heard before a louder one is not a beacon.
    let ordered = true;
    for (let i = 1; i < 4; i++) {
      if (heardDash[i] && (!heardDash[i - 1] || dashSnr[i] > dashSnr[i - 1] + DASH_ORDER_DB)) ordered = false;
    }
    // Every dash well above the noise must give the same SNR at 100 W once its 10 dB step is added back.
    const heardIdx = [0, 1, 2, 3].filter(i => heardDash[i]);
    // A dash this loud reads the Hann window's own leakage into the reference bins, not the noise: its SNR is
    // only "at least" that (the real CW chain gives 60 dB; ncdxfGen's 25 dB tone never got there). Such a dash
    // proves presence but not the 10 dB step, so the SNR at 100 W is taken from the others, and from the
    // loudest dash as a lower bound when all are that loud.
    const open = heardIdx.filter(i => dashSnr[i] < leakDb);
    const sure = open.filter(i => dashSnr[i] >= DASH_SURE_SNR500_DB);
    const pool = (open.length ? (sure.length ? sure : open) : heardIdx.slice(0, 1)).map(i => dashSnr[i] + 10 * i);
    const steady = pool.length > 0 && Math.max(...pool) - Math.min(...pool) <= STEP_SPREAD_DB;
    // ...and a dash that should stand clear of the noise by that SNR must be there.
    const level100 = pool.length ? pool.reduce((x, y) => x + y, 0) / pool.length : 0;
    let complete = true;
    for (let i = 1; i < 4; i++) {
      const want = Math.min(level100 - 10 * i, leakDb); // a dash cannot read above the leakage floor
      if (want >= DASH_EXPECT_DB && dashSnr[i] < want - DASH_EXPECT_SLACK_DB) complete = false;
    }
    if (best >= HEARD_CONTRAST_DB && heardDash[0] && gapQuiet && ordered && steady && complete && callContrast >= CALL_CONTRAST_MIN_DB) {
      const snr100 = pool.reduce((x, y) => x + y, 0) / pool.length;
      offsets.push(off + bestD);
      if (offsets.length > OFFSET_KEEP) offsets.shift();
      // The call sign: key-down blocks of the call window at the best shift.
      const callEnd = Math.min(NCDXF_SLOT_MS * 0.4, callOn[callOn.length - 1][1] + 300);
      const i0 = at(0, bestD);
      const i1 = at(callEnd, bestD);
      const seg = [];
      for (let i = i0; i < i1; i++) seg.push(px[i + 1] - px[i]);
      const top = seg.slice().sort((x, y) => x - y)[Math.floor(seg.length * 0.85)] ?? 0;
      const thr = Math.max(3, top / 2);
      const { marks, gaps } = keyRuns(seg, thr, bm);
      const text = readMorse(marks, gaps);
      Object.assign(row, {
        steps: NCDXF_POWER_W.filter((_, i) => heardDash[i]).join(', '),
        snr: Math.round(snr100),
        state: 'heard',
        confirmed: text === beacon.call || agreement(seg, thr, callOn, bm) >= CONFIRM_AGREEMENT ? 'yes' : 'no',
        offset: Math.round(offsetMs() / 10) / 100,
      });
      messages += 1;
    }
    const was = rows.get(beacon.call);
    if (row.state === 'heard' || !was || was.state !== 'heard') {
      rows.set(beacon.call, Object.freeze(row));
      dirty = true;
    }
  }

  function judgeDue() {
    if (originMs === null || freqHz === null) return;
    const bm = blockMs();
    if (nextSlot === null) nextSlot = Math.ceil((originMs + 3000 - offsetMs()) / NCDXF_SLOT_MS) * NCDXF_SLOT_MS;
    for (;;) {
      const endBlock = Math.round((nextSlot + offsetMs() + NCDXF_SLOT_MS + SHIFT_MS - originMs) / bm);
      if (endBlock > j) return;
      judge(nextSlot);
      nextSlot += NCDXF_SLOT_MS;
    }
  }

  const makeView = () => {
    const list = Array.from(rows.values()).sort((a, b) => beaconAt(a.slot + 1, a.freq).index - beaconAt(b.slot + 1, b.freq).index);
    return Object.freeze({
      table: Object.freeze({ columns: COLUMNS, rows: Object.freeze(list.map(cells => Object.freeze({ key: cells.call, cells }))) }),
    });
  };

  return {
    process(block, blockRate, atMs) {
      if (blockRate > 0 && Number.isFinite(blockRate) && blockRate !== rate) {
        rate = blockRate;
        setup();
        clearEnvelope();
      }
      if (frequencyIndex(freqHz) < 0) return;
      const t0 = Number.isFinite(atMs) ? atMs : now();
      const msPer = 1000 / rate;
      if (originMs !== null && fill === 0 && accN === 0 && Math.abs(t0 - (originMs + j * blockMs())) > 40) clearEnvelope();
      for (let i = 0; i < block.length; i++) {
        if (fill === 0 && accN === 0) {
          blockStartMs = t0 + i * msPer;
          if (originMs === null) originMs = blockStartMs;
          else if (Math.abs(blockStartMs - (originMs + j * blockMs())) > 40) { clearEnvelope(); originMs = blockStartMs; }
        }
        acc += block[i];
        if (++accN < m) continue;
        buf[fill++] = acc / m;
        acc = 0;
        accN = 0;
        if (fill === nd) {
          fill = 0;
          pushBlock();
        }
      }
      judgeDue();
    },
    snapshot() {
      if (dirty || !view) {
        dirty = false;
        view = makeView();
      }
      return view;
    },
    stats() {
      return { messages };
    },
    setSettings(next = {}) {
      if (next.freqHz !== undefined && next.freqHz !== freqHz) {
        freqHz = Number.isFinite(next.freqHz) ? next.freqHz : null;
        clearEnvelope();
      }
      if (Number.isFinite(next.pitchHz) && next.pitchHz !== pitchHz) {
        pitchHz = next.pitchHz;
        setup();
        clearEnvelope();
      }
    },
    reset() {
      clearEnvelope();
      rows.clear();
      dirty = true;
    },
    dispose() {
      rows.clear();
      view = null;
    },
  };
}
