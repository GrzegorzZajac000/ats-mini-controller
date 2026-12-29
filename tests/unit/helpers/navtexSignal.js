// App code (not a port).
// Written from ITU-R M.625-4 (Tables 1, 2; §4.2, §4.4.2, §4.6.7.1),
// M.476-5 §1.2/§1.4 and M.540-2 Annex II §3 (Fig. 1). Test side only:
// imports nothing from src/sdr/decoders (an independent reading for the
// decoder's tests, next to the sitorB / fsk100 generators).
//
// sitorBits(text, …) builds a whole collective B-mode emission: phasing
// pairs (RQ in DX, α in RX), the traffic with every signal sent in DX and
// again four signals later in RX, then idle α in DX for the end of
// emission. fskIq(bits, …) keys complex baseband FSK at 100 Bd (± an
// error), tones ±85 Hz about DC (+ an offset), phase continuous, bit 0
// (B) on the HIGHER tone, plus white Gaussian noise for an SNR measured in
// a given bandwidth.

// M.625-4 Table 1, emitted 7-unit signal per combination (bit position 1 first).
export const TABLE1 = Object.freeze({
  A: 'BBBYYYB', B: 'YBYYBBB', C: 'BYBBBYY', D: 'BBYYBYB', E: 'YBBYBYB', F: 'BBYBBYY', G: 'BYBYBBY',
  H: 'BYYBYBB', I: 'BYBBYYB', J: 'BBBYBYY', K: 'YBBBBYY', L: 'BYBYYBB', M: 'BYYBBBY', N: 'BYYBBYB',
  O: 'BYYYBBB', P: 'BYBBYBY', Q: 'YBBBYBY', R: 'BYBYBYB', S: 'BBYBYYB', T: 'YYBYBBB', U: 'YBBBYYB',
  V: 'YYBBBBY', W: 'BBBYYBY', X: 'YBYBBBY', Y: 'BBYBYBY', Z: 'BBYYYBB',
  CR: 'YYYBBBB', LF: 'YYBBYBB', LTRS: 'YBYBBYB', FIGS: 'YBBYBBY', SPACE: 'YYBBBYB', NONE: 'YBYBYBB',
});
// Table 2 (mode B): phasing signal 1 = idle α, phasing signal 2 = RQ, idle β.
export const ALPHA_UNITS = 'BBBBYYY';
export const RQ_UNITS = 'YBBYYBB';
export const BETA_UNITS = 'BBYYBBY';
// Figure case (Table 1) of the letters used here.
const FIGURE_OF = { '-': 'A', '?': 'B', ':': 'C', 3: 'E', 8: 'I', '(': 'K', ')': 'L', '.': 'M', ',': 'N', 9: 'O', 0: 'P', 1: 'Q', 4: 'R', "'": 'S', 5: 'T', 7: 'U', '=': 'V', 2: 'W', '/': 'X', 6: 'Y', '+': 'Z' };

/** Text → list of 7-unit strings with letter/figure shifts (ITA2). */
export function ita2Units(text) {
  const out = [];
  let figures = null;
  for (const ch of text) {
    if (ch === '\r') out.push(TABLE1.CR);
    else if (ch === '\n') out.push(TABLE1.LF);
    else if (ch === ' ') out.push(TABLE1.SPACE);
    else if (TABLE1[ch] && ch.length === 1) {
      if (figures !== false) out.push(TABLE1.LTRS);
      figures = false;
      out.push(TABLE1[ch]);
    } else if (FIGURE_OF[ch]) {
      if (figures !== true) out.push(TABLE1.FIGS);
      figures = true;
      out.push(TABLE1[FIGURE_OF[ch]]);
    } else throw new Error(`no ITA2 signal for ${JSON.stringify(ch)}`);
  }
  return out;
}

/** One NAVTEX message as M.540-2 Fig. 1 lays it out (after the phasing). */
export function navtexText({ station = 'F', subject = 'A', serial = '12', body }) {
  return `ZCZC ${station}${subject}${serial}\r\n${body}\r\nNNNN\r\n\n`;
}

/**
 * Units in transmission order: DX at slot 2k, RX at slot 2k + 1 carrying
 * DX k − 2 (sent four signals after its DX), α in RX during phasing.
 */
export function sitorSlots(dxUnits) {
  const slots = [];
  for (let k = 0; k < dxUnits.length; k++) {
    slots.push(dxUnits[k]);
    const back = dxUnits[k - 2];
    slots.push(back === undefined || back === RQ_UNITS ? ALPHA_UNITS : back);
  }
  return slots;
}

/** A whole emission's bits (0 = B, 1 = Y): phasing, message(s), end. */
export function sitorBits(texts, { phasing = 24, gapPhasing = 12, endAlpha = 30 } = {}) {
  const dx = [];
  const list = Array.isArray(texts) ? texts : [texts];
  list.forEach((t, i) => {
    for (let k = 0; k < (i === 0 ? phasing : gapPhasing); k++) dx.push(RQ_UNITS);
    dx.push(...ita2Units(t));
  });
  for (let k = 0; k < endAlpha; k++) dx.push(ALPHA_UNITS);
  const bits = [];
  for (const u of sitorSlots(dx)) for (const c of u) bits.push(c === 'Y' ? 1 : 0);
  return bits;
}

export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Complex FSK. snrDb is signal power over the noise power in `noiseBwHz`
 * (white over the whole rate); null = no noise. lead/tail seconds of
 * noise (or silence) around the emission.
 */
export function fskIq(bits, { rate = 2_000, baud = 100, offsetHz = 0, shiftHz = 170, snrDb = null, noiseBwHz = 500, seed = 1, lead = 0.37, tail = 0.5, mirror = false } = {}) {
  const n = Math.round((lead + bits.length / baud + tail) * rate);
  const I = new Float32Array(n);
  const Q = new Float32Array(n);
  const rnd = mulberry32(seed);
  const gauss = () => {
    const u = Math.max(rnd(), 1e-12);
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rnd());
  };
  const sigma = snrDb == null ? 0 : Math.sqrt(((rate / noiseBwHz) * 10 ** (-snrDb / 10)) / 2);
  let ph = 0;
  const start = Math.round(lead * rate);
  for (let i = 0; i < n; i++) {
    const t = (i - start) / rate;
    const b = Math.floor(t * baud);
    if (b >= 0 && b < bits.length) {
      const f = offsetHz + (bits[b] ? -shiftHz / 2 : shiftHz / 2);
      ph += (2 * Math.PI * f) / rate;
      I[i] = Math.cos(ph);
      Q[i] = Math.sin(ph);
    }
    if (sigma) {
      I[i] += sigma * gauss();
      Q[i] += sigma * gauss();
    }
    if (mirror) Q[i] = -Q[i];
  }
  return { I, Q, rate };
}

/** Blocks of `size` samples. */
export function iqBlocks({ I, Q }, size = 200) {
  const out = [];
  for (let at = 0; at < I.length; at += size) out.push({ I: I.subarray(at, at + size), Q: Q.subarray(at, at + size) });
  return out;
}
