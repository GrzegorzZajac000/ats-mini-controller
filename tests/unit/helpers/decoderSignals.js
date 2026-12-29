// App code (not a port).
// Digital test signals for the decoder tests: the plain-Node
// mirror of the generator inside e2e/support/fakeRtlsdr.mjs, so unit tests
// get the samples the e2e fake stick puts on its antenna. It imports
// nothing (nothing from src/sdr/decoders in particular), and
// tests/unit/sdrDecoderSignals.test.js holds the two copies to the same
// samples: change one, change the other.
//
// Written from the spec texts only:
// - PPM: ICAO Annex 10 Vol. IV (Mode S): an 8 µs preamble of four 0.5 µs
//   pulses at 0, 1.0, 3.5 and 4.5 µs, then 1 µs bit cells from 8 µs, a 1 a
//   pulse in the cell's first half, a 0 one in its second half, bits MSB
//   first;
// - GMSK: ITU-R M.1371 (AIS): 9600 bit/s, BT 0.4, modulation index 0.5, a
//   24-bit training sequence of alternating 0s and 1s, HDLC flags (0x7E),
//   bit stuffing (a 0 after five 1s), NRZI (a 0 is a change), bytes LSB
//   first;
// - AFSK: the Bell 202 tones (mark 1200 Hz, space 2200 Hz, 1200 baud) and
//   the TAPR AX.25 v2.2 framing (flags, stuffing, NRZI, LSB first),
//   frequency-modulated onto the carrier (NFM);
// - Morse: ITU-R M.1677 timing (a dot one unit of 1200/wpm ms,
//   a dash three, one unit between the elements of a character, three
//   between characters, seven between words), an unmodulated keyed
//   carrier that a CW VFO hears at its own pitch;
// - FSK2: two-tone carrier shift, mark the higher RF frequency
//   (+shift/2) by default; ITA2 (ITU-T S.1) characters as a start bit
//   (space), five data bits LSB first and 1.5 stop bits (mark), after a
//   LTRS; or raw NRZ bits (1 = mark);
// - CTCSS (EIA/TIA-603 tones) and DCS (134.4 bit/s NRZ, the 23-bit Golay
//   (23,12) codeword of the octal code, Lin and Costello's generator
//   g(x) = 1 + x² + x⁴ + x⁵ + x⁶ + x¹⁰ + x¹¹): sub-audible frequency
//   modulation, alone on a steady NFM carrier or added to an AFSK one.
// - amMsk (VHF ACARS): an AM carrier whose audio is continuous-phase MSK at
//   2400 bit/s, 2400 Hz for "no change", 1200 Hz for "change";
// - fsk2 `markLow`: binary 1 on the lower
//   frequency (POCSAG "normal").
// The frames are opaque byte strings (hex): the generator builds no
// protocol payload, no checksum, nothing a decoder's protocol owns.

/**
 * A modulator for one carrier with `ppm`, `gmsk` or `afsk`:
 *   ppm:  { frames: [hex], periodMs = 1, offsetMs = 0 }
 *   gmsk: { frames: [hex], baud = 9600, bt = 0.4, periodMs = 1000, offsetMs = 0 }
 *   afsk: { frames: [hex], baud = 1200, markHz = 1200, spaceHz = 2200,
 *           deviationHz = 3000, preambleFlags = 8, periodMs = 1000, offsetMs = 0 }
 *   morse: { text, wpm = 20, periodMs, offsetMs = 0, pitchless: true }
 *   fsk2: { text | bits, baud = 45.45, shiftHz = 170, ita2 = true,
 *           stopBits = 1.5, leadMs = 150, markHigh = true, markLow = false,
 *           periodMs, offsetMs = 0 }   (markLow: true = markHigh: false, POCSAG's
 *           "normal" polarity, binary 1 on the lower frequency)
 *   amMsk: { bits | hex (one or an array, taking turns), baud = 2400, depth = 0.8,
 *            periodMs, offsetMs = 0 }   (VHF ACARS: AM of an MSK
 *            audio, 2400 Hz for a bit equal to the previous one, 1200 Hz for a
 *            change; hex bytes LSB first; off air between blocks)
 *   ctcss: { hz, deviationHz = 500 }   dcs: { code: '023', inverted = false, deviationHz = 500 }
 * One frame a period (the frames take turns), sent from the period's start;
 * nothing on air between frames. A morse or fsk2 carrier sends its whole
 * text a period (default: the text plus a word gap, or plus 1 s). ctcss or
 * dcs alone is a steady NFM carrier with only that tone; with afsk it is
 * added to the AFSK carrier's modulation while it is on air (never with
 * ppm, gmsk, morse, fsk2 or the fake's `fm`). The sub-audible tone and the
 * DCS bits run on stream time. render(re, im, n, rate, t0) writes n
 * samples of unit-amplitude complex baseband from stream time t0 (seconds)
 * and returns whether any of them is on air; samples must be rendered in
 * order (the GMSK and AFSK phases run on), skip(n, rate, t0) moves them on
 * unrendered.
 */
export function createDigitalModulator(carrier) {
  const main = ['ppm', 'gmsk', 'afsk', 'morse', 'fsk2', 'amMsk', 'd8psk', 'ook'].find(k => carrier[k]) ?? null;
  const sub = carrier.ctcss ? 'ctcss' : carrier.dcs ? 'dcs' : null;
  if (carrier.ctcss && carrier.dcs) throw new Error('createDigitalModulator: ctcss and dcs together');
  if (sub && ((main && main !== 'afsk') || carrier.fm)) {
    throw new Error('createDigitalModulator: ctcss or dcs rides alone or on afsk');
  }
  const kind = main ?? (sub ? 'tone' : null);
  if (!kind) throw new Error('createDigitalModulator: no ppm, gmsk, afsk, morse, fsk2, amMsk, ctcss or dcs');
  const spec = kind === 'tone' ? {} : carrier[kind];
  const TWO_PI = 2 * Math.PI;
  const bytesOf = hex => {
    const clean = String(hex).replace(/[^0-9a-fA-F]/g, '');
    const out = [];
    for (let i = 0; i + 1 < clean.length; i += 2) out.push(parseInt(clean.slice(i, i + 2), 16));
    return out;
  };
  const frames = (Array.isArray(spec.frames) ? spec.frames : []).map(bytesOf).filter(b => b.length > 0);
  const offsetS = (Number(spec.offsetMs) || 0) / 1000;
  const baud = Number(spec.baud) > 0 ? Number(spec.baud) : kind === 'gmsk' ? 9600 : kind === 'fsk2' ? 45.45 : kind === 'amMsk' ? 2400 : kind === 'd8psk' ? 10_500 : 1200;
  const markHz = Number(spec.markHz) > 0 ? Number(spec.markHz) : 1200;
  const spaceHz = Number(spec.spaceHz) > 0 ? Number(spec.spaceHz) : 2200;
  const deviationHz = Number(spec.deviationHz) > 0 ? Number(spec.deviationHz) : 3000;
  // Sample times are nudged by a tenth of a nanosecond, so an instant that
  // falls on a symbol or period edge lands on the same side however the
  // stream time was summed (a transfer at a time, or all at once).
  const EDGE_S = 1e-10;
  const FLAG = [0, 1, 1, 1, 1, 1, 1, 0];
  const lsbBits = bytes => {
    const bits = [];
    for (const b of bytes) for (let i = 0; i < 8; i++) bits.push((b >> i) & 1);
    return bits;
  };
  const stuffed = bits => {
    const out = [];
    let ones = 0;
    for (const bit of bits) {
      out.push(bit);
      ones = bit ? ones + 1 : 0;
      if (ones === 5) {
        out.push(0);
        ones = 0;
      }
    }
    return out;
  };
  // NRZI from a mark (+1): a 0 changes the level, a 1 keeps it.
  const nrzi = bits => {
    const levels = new Int8Array(bits.length);
    let level = 1;
    for (let i = 0; i < bits.length; i++) {
      if (bits[i] === 0) level = -level;
      levels[i] = level;
    }
    return levels;
  };
  const hdlc = (bytes, head, tailFlags) => {
    const bits = [...head, ...FLAG, ...stuffed(lsbBits(bytes))];
    for (let i = 0; i < tailFlags; i++) bits.push(...FLAG);
    return bits;
  };

  // Morse (ITU-R M.1677): one keyed level a unit.
  const MORSE = {
    A: '.-', B: '-...', C: '-.-.', D: '-..', E: '.', F: '..-.', G: '--.', H: '....', I: '..', J: '.---',
    K: '-.-', L: '.-..', M: '--', N: '-.', O: '---', P: '.--.', Q: '--.-', R: '.-.', S: '...', T: '-',
    U: '..-', V: '...-', W: '.--', X: '-..-', Y: '-.--', Z: '--..', 0: '-----', 1: '.----', 2: '..---',
    3: '...--', 4: '....-', 5: '.....', 6: '-....', 7: '--...', 8: '---..', 9: '----.', '.': '.-.-.-',
    ',': '--..--', '?': '..--..', '/': '-..-.', '=': '-...-',
  };
  // ITA2 (ITU-T S.1): the letters case by code, and the figures both ITA2
  // and the US teleprinter code agree on. 0x1B is FIGS, 0x1F is LTRS.
  const ITA2_LTRS = '\0E\nA SIU\rDRJNFCKTZLWHYPQOBG\x1bMXV\x1f';
  const ITA2_FIGS = { 3: 0x01, '-': 0x03, 8: 0x06, 7: 0x07, 4: 0x0a, ',': 0x0c, ':': 0x0e, '(': 0x0f, 5: 0x10, ')': 0x12, 2: 0x13, 6: 0x15, 0: 0x16, 1: 0x17, 9: 0x18, '?': 0x19, '.': 0x1c, '/': 0x1d };
  const ita2Codes = text => {
    const codes = [0x1f];
    let figs = false;
    for (const ch of String(text).toUpperCase()) {
      if (ch === ' ' || ch === '\r' || ch === '\n') {
        codes.push(ITA2_LTRS.indexOf(ch));
        continue;
      }
      const letter = ITA2_LTRS.indexOf(ch);
      if (letter > 0 && ch >= 'A' && ch <= 'Z') {
        if (figs) codes.push(0x1f);
        figs = false;
        codes.push(letter);
      } else if (ch in ITA2_FIGS) {
        if (!figs) codes.push(0x1b);
        figs = true;
        codes.push(ITA2_FIGS[ch]);
      } else {
        throw new Error(`createDigitalModulator: no ITA2 code for ${JSON.stringify(ch)}`);
      }
    }
    return codes;
  };
  // DCS: the 12 data bits are the octal code's 9 bits and the marker 100
  // (bit 11 set); the codeword c(x) = x¹¹ d(x) + (x¹¹ d(x) mod g(x)), bit i
  // the coefficient of xⁱ, is sent from bit 11 (the code's LSB) up to bit
  // 22, then parity bits 0 to 10, over and over; inverted sends every bit
  // complemented. 1 is +deviation.
  let dcsBits = null;
  if (sub === 'dcs') {
    const digits = typeof carrier.dcs.code === 'number' ? String(carrier.dcs.code).padStart(3, '0') : String(carrier.dcs.code ?? '');
    if (!/^[0-7]{1,3}$/.test(digits)) throw new Error('createDigitalModulator: dcs code is up to three octal digits');
    const data = parseInt(digits, 8) | 0x800;
    const G = 0xc75; // 1 + x² + x⁴ + x⁵ + x⁶ + x¹⁰ + x¹¹
    let r = data << 11;
    for (let b = 22; b >= 11; b--) if ((r >> b) & 1) r ^= G << (b - 11);
    const word = (data << 11) | r;
    dcsBits = new Uint8Array(23);
    for (let i = 0; i < 23; i++) dcsBits[i] = ((word >> ((11 + i) % 23)) & 1) ^ (carrier.dcs.inverted ? 1 : 0);
  }
  const subSpec = sub ? carrier[sub] : null;
  const subDevHz = subSpec ? (Number(subSpec.deviationHz) > 0 ? Number(subSpec.deviationHz) : 500) : 0;
  const ctcssHz = sub === 'ctcss' ? Number(subSpec.hz) : 0;
  if (sub === 'ctcss' && !(ctcssHz > 0)) throw new Error('createDigitalModulator: ctcss needs hz');
  const DCS_BAUD = 134.4;

  // Per frame: what goes on air and for how long (seconds).
  let bursts;
  let defaultPeriodS = kind === 'ppm' ? 0.001 : 1;
  if (kind === 'tone') {
    bursts = [{ duration: Infinity }];
  } else if (kind === 'morse') {
    const wpm = Number(spec.wpm) > 0 ? Number(spec.wpm) : 20;
    const unitS = 1.2 / wpm;
    const units = [];
    const words = String(spec.text ?? '').toUpperCase().trim().split(/\s+/).filter(Boolean);
    words.forEach((word, w) => {
      if (w > 0) units.push(0, 0, 0, 0, 0, 0); // 7 with the 1 after the last character
      [...word].forEach((ch, c) => {
        const code = MORSE[ch];
        if (!code) throw new Error(`createDigitalModulator: no Morse code for ${JSON.stringify(ch)}`);
        if (c > 0) units.push(0, 0);
        [...code].forEach((el, e) => {
          if (e > 0) units.push(0);
          units.push(1);
          if (el === '-') units.push(1, 1);
        });
        units.push(0);
      });
    });
    const levels = Int8Array.from(units);
    bursts = [{ levels, unitS, duration: levels.length * unitS }];
    defaultPeriodS = (levels.length + 6) * unitS;
  } else if (kind === 'fsk2') {
    // Half-bit levels (1.5 stop bits), +1 mark, −1 space.
    const half = [];
    const put = (level, halves) => {
      for (let i = 0; i < halves; i++) half.push(level);
    };
    const leadHalves = Math.max(0, Math.round(((Number(spec.leadMs) >= 0 && spec.leadMs != null ? Number(spec.leadMs) : 150) / 1000) * baud * 2));
    put(1, leadHalves);
    if (spec.bits != null) {
      for (const b of typeof spec.bits === 'string' ? spec.bits.replace(/[^01]/g, '') : spec.bits) put(Number(b) ? 1 : -1, 2);
    } else {
      const stopHalves = Math.max(2, Math.round((Number(spec.stopBits) > 0 ? Number(spec.stopBits) : 1.5) * 2));
      for (const code of ita2Codes(spec.text ?? '')) {
        put(-1, 2);
        for (let i = 0; i < 5; i++) put((code >> i) & 1 ? 1 : -1, 2);
        put(1, stopHalves);
      }
    }
    put(1, 2);
    const levels = Int8Array.from(half);
    bursts = [{ levels, duration: levels.length / (2 * baud) }];
    defaultPeriodS = bursts[0].duration + 1;
  } else if (kind === 'amMsk') {
    // ACARS: the bits (or each hex frame's bytes, LSB first)
    // as tones, 2400 Hz for a bit equal to the one before it, 1200 Hz for a
    // change (the bit before the first is a 1, the pre-key's).
    const sources = spec.bits != null ? [typeof spec.bits === 'string' ? [...spec.bits.replace(/[^01]/g, '')].map(Number) : Array.from(spec.bits, Number)] : (Array.isArray(spec.hex) ? spec.hex : [spec.hex]).map(bytesOf).filter(b => b.length > 0).map(lsbBits);
    bursts = sources.map(bits => {
      const high = new Uint8Array(bits.length);
      let prev = 1;
      for (let i = 0; i < bits.length; i++) {
        high[i] = bits[i] === prev ? 1 : 0;
        prev = bits[i];
      }
      return { high, duration: bits.length / baud };
    });
    defaultPeriodS = Math.max(0, ...bursts.map(b => b.duration)) + 1;
  } else if (kind === 'd8psk') {
    // VDL Mode 2 (ICAO Annex 10 Vol III / ETSI EN 301 841-1, as
    // vdl2Signal.js reads it): each burst a string of phase changes n
    // ('0'…'7', n·π/4, the ramp and unique word included), raised-cosine
    // pulses (α 0.6, ±6 symbols) at `baud` (10 500 sym/s); symbol k sits
    // 6 symbols + k into the burst, so the leading tail is inside it.
    const groups = Array.isArray(spec.symbols) ? spec.symbols : [spec.symbols];
    bursts = groups.map(text => {
      const digits = [...String(text ?? '')].filter(c => c >= '0' && c <= '7').map(Number);
      const c = new Float64Array(digits.length);
      const s = new Float64Array(digits.length);
      let ph = 0;
      for (let k = 0; k < digits.length; k++) {
        ph += (digits[k] * Math.PI) / 4;
        c[k] = Math.cos(ph);
        s[k] = Math.sin(ph);
      }
      return { c, s, duration: (digits.length + 12) / baud };
    }).filter(b => b.c.length > 0);
    defaultPeriodS = Math.max(0, ...bursts.map(b => b.duration)) + 1;
  } else if (kind === 'ook') {
    // An Oregon Scientific OOK packet (as
    // sdrDecoderIsmProtocol.test.js reads it): on-air bits ('0'/'1' or a
    // list of such strings, one a burst), Manchester with the first half
    // equal to the bit, `halfUs` a half (1e6 / 2048 µs), every mark
    // `shortenUs` shorter and every space as much longer (the
    // transmitter's turn-on and turn-off), the leading and trailing off
    // halves dropped; the carrier is on (1, 0) during a mark.
    const halfUs = Number(spec.halfUs) > 0 ? Number(spec.halfUs) : 1e6 / 2048;
    const shortenUs = Number.isFinite(Number(spec.shortenUs)) ? Number(spec.shortenUs) : 0;
    const groups = Array.isArray(spec.bits) ? spec.bits : [spec.bits];
    bursts = groups.map(text => {
      const bits = [...String(text ?? '')].filter(ch => ch === '0' || ch === '1').map(Number);
      const runs = [];
      for (const b of bits) for (const h of [b, 1 - b]) {
        if (runs.length && runs[runs.length - 1].on === h) runs[runs.length - 1].n += 1;
        else runs.push({ on: h, n: 1 });
      }
      while (runs.length && !runs[0].on) runs.shift();
      while (runs.length && !runs[runs.length - 1].on) runs.pop();
      const starts = new Float64Array(runs.length);
      const on = new Uint8Array(runs.length);
      let at = 0;
      runs.forEach((r, i) => {
        starts[i] = at;
        on[i] = r.on;
        at += (r.n * halfUs + (r.on ? -shortenUs : shortenUs)) / 1e6;
      });
      return { starts, on, duration: at };
    }).filter(b => b.on.length > 0);
    defaultPeriodS = Math.max(0, ...bursts.map(b => b.duration)) + 1;
  } else if (kind === 'ppm') {
    bursts = frames.map(bytes => {
      const bits = [];
      for (const b of bytes) for (let i = 7; i >= 0; i--) bits.push((b >> i) & 1);
      return { bits, duration: (8 + bits.length) * 1e-6 };
    });
  } else if (kind === 'gmsk') {
    const training = [];
    for (let i = 0; i < 24; i++) training.push(i % 2);
    bursts = frames.map(bytes => {
      const levels = nrzi(hdlc(bytes, training, 1));
      return { levels, duration: levels.length / baud };
    });
  } else if (spec.bits != null) {
    // DSC: plain bits, no HDLC and no NRZI; 1 on markHz, 0 on spaceHz (the fake's mirror).
    const raw = typeof spec.bits === 'string' ? [...spec.bits.replace(/[^01]/g, '')].map(Number) : Array.from(spec.bits, Number);
    const levels = Int8Array.from(raw, b => (b ? 1 : -1));
    bursts = [{ levels, duration: levels.length / baud }];
    defaultPeriodS = bursts[0].duration + 1;
  } else {
    const preamble = [];
    const flags = Number.isInteger(spec.preambleFlags) && spec.preambleFlags >= 0 ? spec.preambleFlags : 8;
    for (let i = 0; i < flags - 1; i++) preamble.push(...FLAG);
    bursts = frames.map(bytes => {
      const levels = nrzi(hdlc(bytes, preamble, 2));
      return { levels, duration: levels.length / baud };
    });
  }

  // GMSK's frequency pulse, a 1-symbol rectangle through a Gaussian filter
  // of bandwidth BT/T: p(x) = Φ((x + ½)/σ) − Φ((x − ½)/σ), x in symbols,
  // σ = √ln2 / (2π BT); tabulated over ±2 symbols, 64 points a symbol.
  // Φ from erf, Abramowitz & Stegun 7.1.26 (|error| < 1.5e-7).
  const PULSE_RES = 64;
  const PULSE_SPAN = 2;
  let pulse = null;
  if (kind === 'gmsk') {
    const bt = Number(spec.bt) > 0 ? Number(spec.bt) : 0.4;
    const sigma = Math.sqrt(Math.LN2) / (TWO_PI * bt);
    const erf = x => {
      const s = x < 0 ? -1 : 1;
      const a = Math.abs(x);
      const t = 1 / (1 + 0.3275911 * a);
      const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-a * a);
      return s * y;
    };
    const phi = x => 0.5 * (1 + erf(x / Math.SQRT2));
    pulse = new Float64Array(2 * PULSE_SPAN * PULSE_RES + 2);
    for (let i = 0; i < pulse.length; i++) {
      const x = i / PULSE_RES - PULSE_SPAN;
      pulse[i] = phi((x + 0.5) / sigma) - phi((x - 0.5) / sigma);
    }
  }
  const pulseAt = x => {
    const u = (x + PULSE_SPAN) * PULSE_RES;
    if (u <= 0 || u >= pulse.length - 1) return 0;
    const i = u | 0;
    return pulse[i] + (u - i) * (pulse[i + 1] - pulse[i]);
  };

  // PPM: the share of [u0, u1) µs (burst time) its pulses cover.
  const periodS = Number(spec.periodMs) > 0 ? Number(spec.periodMs) / 1000 : defaultPeriodS;
  const PREAMBLE = [0, 1, 3.5, 4.5];
  const overlap = (u0, u1, s) => Math.max(0, Math.min(u1, s + 0.5) - Math.max(u0, s));
  const ppmCoverage = (bits, u0, u1) => {
    let c = 0;
    if (u0 < 5) for (const s of PREAMBLE) c += overlap(u0, u1, s);
    const from = Math.max(0, Math.floor(u0 - 8) - 1);
    const to = Math.min(bits.length - 1, Math.floor(u1 - 8));
    for (let i = from; i <= to; i++) c += overlap(u0, u1, 8 + i + (bits[i] ? 0 : 0.5));
    return c;
  };

  let phase = 0; // the carrier's FM phase (GMSK, AFSK), radians
  let tonePhase = 0; // the AFSK audio oscillator's, radians

  function render(re, im, n, rate, t0) {
    let any = false;
    const count = kind === 'tone' || kind === 'morse' || kind === 'fsk2' || (kind === 'afsk' && spec.bits != null) ? 1 : kind === 'amMsk' || kind === 'd8psk' || kind === 'ook' ? bursts.length : frames.length;
    if (count === 0 || !(rate > 0)) {
      re.fill(0, 0, n);
      im.fill(0, 0, n);
      return false;
    }
    const dt = 1 / rate;
    for (let k = 0; k < n; k++) {
      const tRaw = t0 + k * dt - offsetS;
      const t = tRaw + EDGE_S;
      const cycle = kind === 'tone' ? 0 : Math.floor(t / periodS);
      const tau = t - cycle * periodS;
      const frame = ((cycle % count) + count) % count;
      const burst = bursts[frame];
      if (kind === 'ppm') {
        // A sample interval may reach into the next period's burst.
        let u0 = (tRaw - cycle * periodS) * 1e6;
        const w = dt * 1e6;
        let c = 0;
        if (u0 < burst.duration * 1e6) c = ppmCoverage(burst.bits, u0, u0 + w);
        if (tau + dt > periodS) {
          const next = bursts[(frame + 1) % frames.length];
          u0 -= periodS * 1e6;
          c += ppmCoverage(next.bits, u0, u0 + w);
        }
        re[k] = c / w;
        im[k] = 0;
        if (c > 0) any = true;
        continue;
      }
      if (tau >= burst.duration || (kind === 'morse' && burst.levels[Math.floor(tau / burst.unitS)] === 0)) {
        re[k] = 0;
        im[k] = 0;
        continue;
      }
      if (kind === 'morse') {
        // Unmodulated: the receiver's BFO makes the pitch.
        re[k] = 1;
        im[k] = 0;
        any = true;
        continue;
      }
      if (kind === 'd8psk') {
        const x = tau * baud - 6; // symbols from the first symbol's centre
        const last = burst.c.length - 1;
        let r = 0;
        let q = 0;
        for (let j = Math.max(0, Math.ceil(x - 6)); j <= Math.min(last, Math.floor(x + 6)); j++) {
          const u = x - j;
          const sinc = u === 0 ? 1 : Math.sin(Math.PI * u) / (Math.PI * u);
          const d = 1 - (1.2 * u) ** 2;
          const h = Math.abs(d) < 1e-9 ? (Math.PI / 4) * sinc : (sinc * Math.cos(0.6 * Math.PI * u)) / d;
          r += h * burst.c[j];
          q += h * burst.s[j];
        }
        re[k] = r;
        im[k] = q;
        if (r !== 0 || q !== 0) any = true;
        continue;
      }
      if (kind === 'ook') {
        let lo = 0;
        let hi = burst.starts.length - 1;
        while (lo < hi) {
          const mid = (lo + hi + 1) >> 1;
          if (burst.starts[mid] <= tau) lo = mid;
          else hi = mid - 1;
        }
        re[k] = burst.on[lo];
        im[k] = 0;
        if (burst.on[lo]) any = true;
        continue;
      }
      if (kind === 'amMsk') {
        // AM (double sideband with carrier) of the MSK audio, depth 0.8 by default.
        const depth = Number(spec.depth) >= 0 && spec.depth != null ? Number(spec.depth) : 0.8;
        const s = Math.min(burst.high.length - 1, Math.floor(tau * baud));
        tonePhase += (TWO_PI * (burst.high[s] ? 2400 : 1200)) / rate;
        if (tonePhase > TWO_PI) tonePhase -= TWO_PI;
        re[k] = (1 + depth * Math.sin(tonePhase)) / (1 + depth);
        im[k] = 0;
        any = true;
        continue;
      }
      if (sub === 'ctcss') phase += (TWO_PI * subDevHz * Math.sin(TWO_PI * ctcssHz * tRaw)) / rate;
      else if (sub === 'dcs') phase += (TWO_PI * subDevHz * (dcsBits[((Math.floor(t * DCS_BAUD) % 23) + 23) % 23] ? 1 : -1)) / rate;
      if (kind === 'tone') {
        // Only the sub-audible tone.
      } else if (kind === 'fsk2') {
        const level = burst.levels[Math.min(burst.levels.length - 1, Math.floor(tau * baud * 2))];
        const shiftHz = Number(spec.shiftHz) > 0 ? Number(spec.shiftHz) : 170;
        phase += (TWO_PI * (spec.markHigh === false || spec.markLow === true ? -level : level) * (shiftHz / 2)) / rate;
      } else if (kind === 'gmsk') {
        const x = tau * baud; // symbols into the burst
        const s = Math.floor(x);
        let f = 0;
        for (let j = Math.max(0, s - PULSE_SPAN); j <= Math.min(burst.levels.length - 1, s + PULSE_SPAN); j++) {
          f += burst.levels[j] * pulseAt(x - j - 0.5);
        }
        // h = 0.5: a peak deviation of a quarter of the bit rate.
        phase += (TWO_PI * (baud / 4) * f) / rate;
      } else {
        const s = Math.min(burst.levels.length - 1, Math.floor(tau * baud));
        tonePhase += (TWO_PI * (burst.levels[s] > 0 ? markHz : spaceHz)) / rate;
        if (tonePhase > TWO_PI) tonePhase -= TWO_PI;
        phase += (TWO_PI * deviationHz * Math.sin(tonePhase)) / rate;
      }
      if (phase > Math.PI) phase -= TWO_PI;
      else if (phase < -Math.PI) phase += TWO_PI;
      re[k] = Math.cos(phase);
      im[k] = Math.sin(phase);
      any = true;
    }
    return any;
  }

  let scratch = null;
  function skip(n, rate, t0) {
    if (kind === 'ppm' || n <= 0) return;
    if (!scratch || scratch.length < n) scratch = { re: new Float32Array(n), im: new Float32Array(n) };
    render(scratch.re, scratch.im, n, rate, t0);
  }

  return { kind, sub, dcsBits, render, skip };
}

/** n samples of `carrier`'s unit-amplitude baseband at `rate`, from stream time t0 (s). */
export function modulate(carrier, rate, n, t0 = 0) {
  const re = new Float32Array(n);
  const im = new Float32Array(n);
  createDigitalModulator(carrier).render(re, im, n, rate, t0);
  return { re, im };
}

// ---------------------------------------------------------------------------
// More generators: a second reading of the standards,
// independent of src/sdr/decoders/**, self-contained (no imports) so they
// can be copied verbatim into e2e/support/fakeRtlsdr.mjs.
// - fsk100: ITU-R M.476-5 / M.625-4 (SITOR, 100 Bd, 170 Hz shift) and
//   ITU-R M.493-15 §1.3.1 (MF/HF DSC, 100 Bd, 170 Hz); both put B (bit 0)
//   on the HIGHER frequency (M.625-4 Table 1 note 2, M.493-15 §1.4).
// - afsk: M.493-15 §1.3.2 (VHF DSC: 1 200 Bd, 1 300 / 2 100 Hz audio);
//   the B (0) state on the higher tone (§1.4). Plain audio for the `fm`
//   tap; the transmitter's pre-emphasis is left out.
// - bpsk31: Peter Martinez G3PLX, "PSK31: A new radio-teletype mode with a
//   traditional philosophy" (Varicode appendix; '0' = a phase reversal,
//   '1' = steady carrier, codes sent left bit first, at least two zeros
//   between characters, the idle a string of zeros; 31.25 Bd; the
//   reversal filtered so continuous reversals are two tones, i.e. a cosine
//   envelope across the bit). 63 and 125 are the same at 62.5 / 125 Bd.
// - wefaxImage: 120 lpm, IOC 576, black 1 500 Hz, white 2 300 Hz, start
//   300 Hz, stop 450 Hz (no citation yet,
//   so every timing below is an option, defaults labelled as
//   engineering constants).
// - synthGfsk: the FT4 waveform (Gaussian-filtered FSK, BT 1.0, the pulse
//   of kgoba/ft8_lib demo/gen_ft8.c, MIT, which ft4Encode.js credits).
// ---------------------------------------------------------------------------

/** A seeded uniform PRNG (mulberry32) and a Gaussian from it (Box–Muller). */
export function gaussianSource(seed = 1) {
  let a = seed >>> 0;
  const uni = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return () => {
    const u = Math.max(uni(), 1e-12);
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * uni());
  };
}

/**
 * Two-tone FSK on complex baseband: bit 0 (B) at centreHz + shiftHz / 2,
 * bit 1 (Y) at centreHz − shiftHz / 2 (`invert` swaps them), continuous
 * phase, bit edges on the clock of `baud` (a baud error such as 100.5 is
 * allowed). leadS / tailS of unmodulated carrier (at the B tone) around it.
 *   fsk100(bits, { rateHz = 2000, baud = 100, shiftHz = 170, centreHz = 0,
 *                  amplitude = 1, leadS = 0, tailS = 0, phase = 0, invert = false })
 * Returns { I, Q, rateHz, startSample } (startSample: the first data bit).
 */
export function fsk100(bits, { rateHz = 2000, baud = 100, shiftHz = 170, centreHz = 0, amplitude = 1, leadS = 0, tailS = 0, phase = 0, invert = false } = {}) {
  const lead = Math.round(leadS * rateHz);
  const dataN = Math.round((bits.length / baud) * rateHz);
  const n = lead + dataN + Math.round(tailS * rateHz);
  const I = new Float32Array(n);
  const Q = new Float32Array(n);
  const hi = centreHz + shiftHz / 2;
  const lo = centreHz - shiftHz / 2;
  let ph = phase;
  for (let k = 0; k < n; k++) {
    let bit = 0;
    if (k >= lead && k < lead + dataN) bit = bits[Math.min(bits.length - 1, Math.floor(((k - lead) * baud) / rateHz))];
    const high = (bit === 0) !== invert;
    I[k] = amplitude * Math.cos(ph);
    Q[k] = amplitude * Math.sin(ph);
    ph += (2 * Math.PI * (high ? hi : lo)) / rateHz;
    if (ph > Math.PI) ph -= 2 * Math.PI;
    else if (ph < -Math.PI) ph += 2 * Math.PI;
  }
  return { I, Q, rateHz, startSample: lead };
}

/**
 * Complex white Gaussian noise added in place so the signal-to-noise ratio
 * in `bandHz` is snrDb: the noise of variance σ² per complex sample spreads
 * over rateHz, so σ² = refPower / snr × rateHz / bandHz (refPower: the
 * signal's power, amplitude² for a constant-envelope carrier).
 */
export function addIqNoise({ I, Q }, { snrDb, bandHz, rateHz, refPower = 1, seed = 1 }) {
  const sigma2 = (refPower / 10 ** (snrDb / 10)) * (rateHz / bandHz);
  const s = Math.sqrt(sigma2 / 2);
  const g = gaussianSource(seed);
  for (let k = 0; k < I.length; k++) {
    I[k] += s * g();
    Q[k] += s * g();
  }
  return { I, Q };
}

/**
 * Real white Gaussian noise added in place so the SNR in `bandHz` is snrDb:
 * σ² = refPower / snr × (rateHz / 2) / bandHz (refPower: amplitude² / 2 for
 * a tone of that amplitude; the WSJT convention for FT4 is bandHz 2 500).
 */
export function addAudioNoise(pcm, { snrDb, bandHz, rateHz = 48_000, refPower, seed = 1 }) {
  const sigma = Math.sqrt((refPower / 10 ** (snrDb / 10)) * (rateHz / 2 / bandHz));
  const g = gaussianSource(seed);
  for (let k = 0; k < pcm.length; k++) pcm[k] += sigma * g();
  return pcm;
}

/**
 * Two-tone AFSK audio (VHF DSC): bit 0 (B) on highHz, bit 1 (Y) on lowHz,
 * continuous phase, at `baud`.
 *   afsk(bits, lowHz = 1300, highHz = 2100, { rateHz = 48000, baud = 1200,
 *        amplitude = 0.5, leadS = 0, tailS = 0, invert = false })
 * Returns { pcm, rateHz, startSample }.
 */
export function afsk(bits, lowHz = 1300, highHz = 2100, { rateHz = 48_000, baud = 1200, amplitude = 0.5, leadS = 0, tailS = 0, invert = false } = {}) {
  const lead = Math.round(leadS * rateHz);
  const dataN = Math.round((bits.length / baud) * rateHz);
  const n = lead + dataN + Math.round(tailS * rateHz);
  const pcm = new Float32Array(n);
  let ph = 0;
  for (let k = lead; k < lead + dataN; k++) {
    const bit = bits[Math.min(bits.length - 1, Math.floor(((k - lead) * baud) / rateHz))];
    const high = (bit === 0) !== invert;
    pcm[k] = amplitude * Math.sin(ph);
    ph += (2 * Math.PI * (high ? highHz : lowHz)) / rateHz;
    if (ph > 2 * Math.PI) ph -= 2 * Math.PI;
  }
  return { pcm, rateHz, startSample: lead };
}

/** G3PLX's Varicode appendix: ASCII 0–127 → code (sent left bit first). */
export const VARICODE = Object.freeze([
  '1010101011', '1011011011', '1011101101', '1101110111', '1011101011', '1101011111', '1011101111', '1011111101',
  '1011111111', '11101111', '11101', '1101101111', '1011011101', '11111', '1101110101', '1110101011',
  '1011110111', '1011110101', '1110101101', '1110101111', '1101011011', '1101101011', '1101101101', '1101010111',
  '1101111011', '1101111101', '1110110111', '1101010101', '1101011101', '1110111011', '1011111011', '1101111111',
  '1', '111111111', '101011111', '111110101', '111011011', '1011010101', '1010111011', '101111111',
  '11111011', '11110111', '101101111', '111011111', '1110101', '110101', '1010111', '110101111',
  '10110111', '10111101', '11101101', '11111111', '101110111', '101011011', '101101011', '110101101',
  '110101011', '110110111', '11110101', '110111101', '111101101', '1010101', '111010111', '1010101111',
  '1010111101', '1111101', '11101011', '10101101', '10110101', '1110111', '11011011', '11111101',
  '101010101', '1111111', '111111101', '101111101', '11010111', '10111011', '11011101', '10101011',
  '11010101', '111011101', '10101111', '1101111', '1101101', '101010111', '110110101', '101011101',
  '101110101', '101111011', '1010101101', '111110111', '111101111', '111111011', '1010111111', '101101101',
  '1011011111', '1011', '1011111', '101111', '101101', '11', '111101', '1011011',
  '101011', '1101', '111101011', '10111111', '11011', '111011', '1111', '111',
  '111111', '110111111', '10101', '10111', '101', '110111', '1111011', '1101011',
  '11011111', '1011101', '111010101', '1010110111', '110111011', '1010110101', '1011010111', '1110110101',
]);

/** The PSK31 bit stream for `text`: preamble zeros, each code + "00", postamble ones. */
export function psk31Bits(text, { preambleBits = 32, postambleBits = 32 } = {}) {
  const bits = [];
  for (let i = 0; i < preambleBits; i++) bits.push(0);
  for (const ch of String(text)) {
    const code = ch.charCodeAt(0);
    if (code > 127) throw new Error(`psk31Bits: ${JSON.stringify(ch)} is not ASCII`);
    for (const b of VARICODE[code]) bits.push(b === '1' ? 1 : 0);
    bits.push(0, 0);
  }
  for (let i = 0; i < postambleBits; i++) bits.push(1);
  return Uint8Array.from(bits);
}

/**
 * BPSK31/63/125 audio of `text` at audioHz: a 0 bit reverses the carrier's
 * polarity with a cosine envelope across that bit, a 1 keeps it.
 *   bpsk31(text, { rate = 31 | 63 | 125, audioHz = 1000, rateHz = 48000,
 *          amplitude = 0.5, leadS = 0, tailS = 0, preambleBits, postambleBits, freqOffsetHz = 0 })
 * Returns { pcm, rateHz, baud, bits, startSample }.
 */
export function bpsk31(text, { rate = 31, audioHz = 1000, rateHz = 48_000, amplitude = 0.5, leadS = 0, tailS = 0, preambleBits = 32, postambleBits = 32, freqOffsetHz = 0 } = {}) {
  const baud = rate === 125 ? 125 : rate === 63 ? 62.5 : 31.25;
  const bits = psk31Bits(text, { preambleBits, postambleBits });
  const lead = Math.round(leadS * rateHz);
  const dataN = Math.round((bits.length / baud) * rateHz);
  const n = lead + dataN + Math.round(tailS * rateHz);
  const pcm = new Float32Array(n);
  const w = (2 * Math.PI * (audioHz + freqOffsetHz)) / rateHz;
  // The polarity at the start of each bit: +1, flipped by every 0 before it.
  const startPol = new Int8Array(bits.length + 1);
  startPol[0] = 1;
  for (let j = 0; j < bits.length; j++) startPol[j + 1] = bits[j] === 0 ? -startPol[j] : startPol[j];
  for (let k = lead; k < lead + dataN; k++) {
    const pos = ((k - lead) * baud) / rateHz;
    const i = Math.min(bits.length - 1, Math.floor(pos));
    const env = bits[i] === 0 ? startPol[i] * Math.cos(Math.PI * (pos - i)) : startPol[i];
    pcm[k] = amplitude * env * Math.cos(w * k);
  }
  return { pcm, rateHz, baud, bits, startSample: lead };
}

/**
 * HF radio fax audio (FM of the subcarrier between black and white) of a
 * grey image, at `lpm` lines a minute, ⌊π × ioc⌋ pixels a line.
 *   wefaxImage(image, { lpm = 120, ioc = 576, rateHz = 48000, blackHz = 1500,
 *     whiteHz = 2300, amplitude = 0.5, startHz = 300, startS = 5,
 *     phasingLines = 30, phasing = { pulseFraction: 0.05, pulse: 255, rest: 0 },
 *     stopHz = 450, stopS = 5, blackTailS = 10, leadS = 0, slantPpm = 0 })
 * `image` is { width, height, data } (grey bytes, 0 black, row-major) or a
 * function (x, y) → grey with { width, height } on it. The start and stop
 * signals switch black / white as a square wave at startHz / stopHz. The
 * timings (startS, phasingLines, the phasing pulse, stopS, blackTailS) are
 * engineering constants until a source is cited. slantPpm
 * stretches every line (a sender clock error) for the slant tests.
 * Returns { pcm, rateHz, linePixels, lineSamples, phasingStartSample,
 * imageStartSample, stopStartSample, lines }.
 */
export function wefaxImage(image, {
  lpm = 120, ioc = 576, rateHz = 48_000, blackHz = 1500, whiteHz = 2300, amplitude = 0.5,
  startHz = 300, startS = 5, phasingLines = 30, phasing = { pulseFraction: 0.05, pulse: 255, rest: 0 },
  stopHz = 450, stopS = 5, blackTailS = 10, leadS = 0, slantPpm = 0,
} = {}) {
  const linePixels = Math.floor(Math.PI * ioc); // 1 809 for IOC 576
  const lineS = (60 / lpm) * (1 + slantPpm * 1e-6);
  const lineSamples = lineS * rateHz;
  const width = image.width;
  const height = image.height;
  const grey = typeof image === 'function' ? image : (x, y) => image.data[y * width + x];
  const lead = Math.round(leadS * rateHz);
  const phasingStart = lead + Math.round(startS * rateHz);
  const imageStart = phasingStart + Math.round(phasingLines * lineSamples);
  const stopStart = imageStart + Math.round(height * lineSamples);
  const n = stopStart + Math.round((stopS + blackTailS) * rateHz);
  const pcm = new Float32Array(n);
  const hzOf = level => blackHz + ((whiteHz - blackHz) * level) / 255;
  let ph = 0;
  for (let k = 0; k < n; k++) {
    let level;
    if (k < lead) level = null;
    else if (k < phasingStart) level = Math.sin((2 * Math.PI * startHz * (k - lead)) / rateHz) >= 0 ? 255 : 0;
    else if (k < imageStart) {
      const f = ((k - phasingStart) / lineSamples) % 1;
      level = f < phasing.pulseFraction ? phasing.pulse : phasing.rest;
    } else if (k < stopStart) {
      const t = (k - imageStart) / lineSamples;
      const y = Math.min(height - 1, Math.floor(t));
      const x = Math.min(width - 1, Math.floor((t - Math.floor(t)) * width));
      level = grey(x, y);
    } else if (k < stopStart + Math.round(stopS * rateHz)) {
      level = Math.sin((2 * Math.PI * stopHz * (k - stopStart)) / rateHz) >= 0 ? 255 : 0;
    } else level = 0;
    if (level === null) continue;
    pcm[k] = amplitude * Math.sin(ph);
    ph += (2 * Math.PI * hzOf(level)) / rateHz;
    if (ph > 2 * Math.PI) ph -= 2 * Math.PI;
  }
  return { pcm, rateHz, linePixels, lineSamples, phasingStartSample: phasingStart, imageStartSample: imageStart, stopStartSample: stopStart, lines: height };
}

/** erf by Abramowitz & Stegun 7.1.26 (|error| < 1.5e-7). */
function erf(x) {
  const s = Math.sign(x);
  const a = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * a);
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-a * a);
  return s * y;
}

/**
 * Gaussian-filtered FSK audio of `tones` (the FTx waveform): tone spacing
 * 1 / symbolS, the Gaussian frequency pulse of BT `bt` over three symbols,
 * the first and last symbols extended, a raised-cosine ramp of 1/8 symbol at
 * both ends (kgoba/ft8_lib demo/gen_ft8.c, MIT: gfsk_pulse / synth_gfsk).
 *   synthGfsk(tones, { f0Hz, symbolS, bt, rateHz = 48000, amplitude = 0.3 }) → Float32Array
 */
export function synthGfsk(tones, { f0Hz, symbolS, bt, rateHz = 48_000, amplitude = 0.3 }) {
  const K = Math.PI * Math.sqrt(2 / Math.log(2));
  const sps = Math.round(rateHz * symbolS);
  const nSym = tones.length;
  const nWave = nSym * sps;
  const pulse = new Float64Array(3 * sps);
  for (let i = 0; i < 3 * sps; i++) {
    const t = i / sps - 1.5;
    pulse[i] = (erf(K * bt * (t + 0.5)) - erf(K * bt * (t - 0.5))) / 2;
  }
  const peak = (2 * Math.PI) / sps; // modulation index 1
  const dphi = new Float64Array(nWave + 2 * sps).fill((2 * Math.PI * f0Hz) / rateHz);
  for (let i = 0; i < nSym; i++) for (let j = 0; j < 3 * sps; j++) dphi[j + i * sps] += peak * tones[i] * pulse[j];
  for (let j = 0; j < 2 * sps; j++) {
    dphi[j] += peak * pulse[j + sps] * tones[0];
    dphi[j + nSym * sps] += peak * pulse[j] * tones[nSym - 1];
  }
  const out = new Float32Array(nWave);
  let phi = 0;
  for (let k = 0; k < nWave; k++) {
    out[k] = amplitude * Math.sin(phi);
    phi = (phi + dphi[k + sps]) % (2 * Math.PI);
  }
  const ramp = Math.floor(sps / 8);
  for (let i = 0; i < ramp; i++) {
    const env = (1 - Math.cos((2 * Math.PI * i) / (2 * ramp))) / 2;
    out[i] *= env;
    out[nWave - 1 - i] *= env;
  }
  return out;
}
