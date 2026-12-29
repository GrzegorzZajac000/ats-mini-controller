// App code (not a port).
// Five-tone selcall audio for the tests. The tone tables come from public sources: digits 0-9,
// the repeat tone and the tone width, each from two agreeing manufacturer
// documents (Midian "Tone Signaling Charts", Connect Systems programming
// manual). No group, reset or spare tone is here: the record cuts them.
// A tone of a sequence follows the last without a gap; a digit equal to the
// one before it is sent as the standard's repeat tone. Imports nothing.

/** id -> { name, digitsHz[0..9], repeatHz, toneMs } (ZVEI gap 140 vs 150 ms is between sequences, not here). */
export const SELCALL_TABLES = Object.freeze({
  zvei1: { digitsHz: [2400, 1060, 1160, 1270, 1400, 1530, 1670, 1830, 2000, 2200], repeatHz: 2600, toneMs: 70 },
  zvei2: { digitsHz: [2400, 1060, 1160, 1270, 1400, 1530, 1670, 1830, 2000, 2200], repeatHz: 970, toneMs: 70 },
  zvei3: { digitsHz: [2200, 970, 1060, 1160, 1270, 1400, 1530, 1670, 1830, 2000], repeatHz: 2400, toneMs: 70 },
  ccir1: { digitsHz: [1981, 1124, 1197, 1275, 1358, 1446, 1540, 1640, 1747, 1860], repeatHz: 2110, toneMs: 100 },
  ccir2: { digitsHz: [1981, 1124, 1197, 1275, 1358, 1446, 1540, 1640, 1747, 1860], repeatHz: 2110, toneMs: 70 },
  eea: { digitsHz: [1981, 1124, 1197, 1275, 1358, 1446, 1540, 1640, 1747, 1860], repeatHz: 2110, toneMs: 40 },
  eia: { digitsHz: [600, 741, 882, 1023, 1164, 1305, 1446, 1587, 1728, 1869], repeatHz: 459, toneMs: 33 },
  natel: { digitsHz: [1633, 631, 697, 770, 852, 941, 1040, 1209, 1336, 1477], repeatHz: 1805, toneMs: 70 },
  euro: { digitsHz: [979.8, 903.1, 832.5, 767.4, 707.4, 652.0, 601.0, 554.0, 510.7, 470.8], repeatHz: 1062.9, toneMs: 100 },
  modat: { digitsHz: [637.5, 787.5, 937.5, 1087.5, 1237.5, 1387.5, 1537.5, 1687.5, 1837.5, 1987.5], repeatHz: 487.5, toneMs: 40 },
});
export const SELCALL_IDS = Object.freeze(Object.keys(SELCALL_TABLES));

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The symbols of a digit string, one per tone: a digit, or 'R' where it repeats the one before. */
export function selcallSymbols(digits) {
  const out = [];
  let prev = null;
  for (const ch of String(digits)) {
    out.push(ch === prev ? 'R' : ch);
    prev = ch === prev ? null : ch; // after a repeat tone the next equal digit is a plain digit again
  }
  return out;
}

/** [{ symbol, hz, ms }] for a standard and a digit string. */
export function selcallTones(standard, digits) {
  const table = SELCALL_TABLES[standard];
  if (!table) throw new Error(`selcallGen: unknown standard ${standard}`);
  return selcallSymbols(digits).map(symbol => ({ symbol, hz: symbol === 'R' ? table.repeatHz : table.digitsHz[Number(symbol)], ms: table.toneMs }));
}

/**
 * Audio of one sequence at `rateHz`.
 * - `freqErrPct`: every tone off by that percentage; `durationErrPct`: every tone that much longer or shorter.
 * - `snrDb`: white noise that many dB under the tone power over 0 ... rate/2, across the buffer.
 * - `gapMs`: silence between tones (0 for a real encoder).
 * Returns { samples, rateHz, standard, digits, tones: [{ symbol, hz, startSample, endSample }] }.
 */
export function selcallAudio({
  standard = 'zvei1', digits = '12345', rateHz = 48_000, freqErrPct = 0, durationErrPct = 0, gapMs = 0,
  leadMs = 100, tailMs = 100, amp = 0.3, snrDb = null, seed = 1,
} = {}) {
  const tones = selcallTones(standard, digits);
  const u = rng(seed);
  const lead = Math.round((leadMs / 1000) * rateHz);
  const tail = Math.round((tailMs / 1000) * rateHz);
  const gap = Math.round((gapMs / 1000) * rateHz);
  const lens = tones.map(t => Math.round(((t.ms * (1 + durationErrPct / 100)) / 1000) * rateHz));
  const total = lead + lens.reduce((a, b) => a + b, 0) + gap * Math.max(0, tones.length - 1) + tail;
  const samples = new Float32Array(total);
  const out = [];
  let at = lead;
  let phase = u() * 2 * Math.PI;
  tones.forEach((t, i) => {
    const w = (2 * Math.PI * t.hz * (1 + freqErrPct / 100)) / rateHz;
    for (let k = 0; k < lens[i]; k++) {
      samples[at + k] = amp * Math.sin(phase);
      phase += w;
    }
    out.push({ symbol: t.symbol, hz: t.hz, startSample: at, endSample: at + lens[i] });
    at += lens[i] + gap;
  });
  if (snrDb !== null) {
    const sigma = Math.sqrt((amp * amp) / 2 / 10 ** (snrDb / 10));
    const n = rng(seed ^ 0x9e3779b9);
    for (let i = 0; i < total; i++) samples[i] += sigma * Math.sqrt(-2 * Math.log(1 - n())) * Math.cos(2 * Math.PI * n());
  }
  return { samples, rateHz, standard, digits: String(digits), tones: out };
}
