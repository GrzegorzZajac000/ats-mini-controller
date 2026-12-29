// App code (not a port).
// Written from public meteorological-service descriptions of HF radio fax
// (constants.js names each: IOC 576, 120 lpm, black 1 500 / white 2 300 Hz,
// start 300 Hz, stop 450 Hz, the phasing line's 25 ms white pulse) and the
// textbooks (Lyons, "Understanding DSP": the quadrature FM discriminator,
// the triangular decimator, the Goertzel detector).
// The WEFAX decoder on a USB VFO's audio.
// The 48 kHz audio is mixed down by 1 900 Hz, decimated to 12 kS/s
// and low-passed; the phase step of the result is the subcarrier frequency,
// which maps black…white to a level 0…1. Goertzel detectors on that level
// find the start signal (black/white at 300 Hz) and the stop signal
// (450 Hz). After the start signal the phasing lines' white pulses are
// found line by line and a straight line is fitted through their centres:
// its slope is the sender's line length (the slant, as ppm) and its offset
// the line start. The first line without a pulse is the picture's first;
// every line is cut into 1 809 pixels (π × IOC) and lands in ONE RGBA
// buffer, as the SSTV decoder's image output does (append-only; the
// buffer grows in steps, so the view redraws only then, and is cut to the
// lines received when the stop signal comes). Settings: `lpm` (120),
// `manualStart` (start a picture at once, without the start signal),
// `freqHz`.
import { FIRFilter } from '../../dsp/filters.js';
import {
  PHASING_MAX_LINES, PHASING_MIN_LINES, TONE_SHARE, TONE_WINDOWS, TONE_WINDOW_S, WEFAX_BLACK_HZ, WEFAX_IOC,
  WEFAX_LINE_PIXELS, WEFAX_LPM, WEFAX_MAX_LINES, WEFAX_PULSE_FRACTION, WEFAX_RATE_HZ, WEFAX_START_HZ, WEFAX_STOP_HZ, WEFAX_WHITE_HZ,
} from './constants.js';

const CENTRE_HZ = (WEFAX_BLACK_HZ + WEFAX_WHITE_HZ) / 2;
const SPAN_HZ = WEFAX_WHITE_HZ - WEFAX_BLACK_HZ;
// Engineering constants (checked by tests/unit/sdrDecoderWefax.test.js):
const LOWPASS_HZ = 1_700; // passes the ±400 Hz swing and ~1.3 kHz of picture detail; stops the 3.4–4.2 kHz image of the mix
const LOWPASS_TAPS = 27;
const TONE_RATE_HZ = 2_000; // the level is averaged down to this for the tone detectors
const MIN_TONE_VARIANCE = 0.02; // a start or stop signal swings black to white (variance 0.25)
const PULSE_WINDOW = 0.1; // the share of a line searched either side of the predicted pulse
const REST_DARK = 0.2; // a phasing line's mean level outside its pulse stays below this
const GROW_LINES = 256; // the picture buffer grows by this many lines

const MODE = `IOC ${WEFAX_IOC} · ${WEFAX_LPM} lpm`;

function goertzel(freqHz, rateHz) {
  const k = 2 * Math.cos((2 * Math.PI * freqHz) / rateHz);
  let s1 = 0, s2 = 0;
  return {
    push(v) {
      const s0 = v + k * s1 - s2;
      s2 = s1;
      s1 = s0;
    },
    /** |X|² of the window, then cleared. */
    take() {
      const p = s1 * s1 + s2 * s2 - k * s1 * s2;
      s1 = s2 = 0;
      return p;
    },
  };
}

export function createDecoder({ rateHz, settings = {}, now = () => Date.now() } = {}) {
  let rate = rateHz;
  let manual = settings.manualStart === true;
  let manualUsed = false;
  let freqHz = settings.freqHz ?? null;
  let at = 0;

  // The front end (rebuilt on a rate change).
  let D, fs, norm, cw, sw, lpI, lpQ, L, tonePer, toneN;
  let c = 1, s = 0, j = 0, aRe = 0, aIm = 0, bRe = 0, bIm = 0, pRe = 0, pIm = 0, zpRe = 1, zpIm = 0;
  let ring, n = 0;
  let toneSum = 0, toneCount = 0, wSum = 0, wSq = 0, wCount = 0, startRun = 0, stopRun = 0, startSeen = false;
  let g300, g450;

  function configure() {
    D = Math.max(1, Math.round(rate / WEFAX_RATE_HZ));
    fs = rate / D;
    norm = 1 / (D * D);
    const w = (2 * Math.PI * CENTRE_HZ) / rate;
    cw = Math.cos(w);
    sw = Math.sin(w);
    lpI = FIRFilter.lowPass(fs, LOWPASS_HZ, LOWPASS_TAPS);
    lpQ = FIRFilter.lowPass(fs, LOWPASS_HZ, LOWPASS_TAPS);
    L = (fs * 60) / WEFAX_LPM;
    ring = new Float32Array(Math.ceil(2 * L));
    tonePer = Math.max(1, Math.round(fs / TONE_RATE_HZ));
    toneN = Math.round(TONE_WINDOW_S * (fs / tonePer));
    g300 = goertzel(WEFAX_START_HZ, fs / tonePer);
    g450 = goertzel(WEFAX_STOP_HZ, fs / tonePer);
    c = 1; s = 0; j = 0; aRe = aIm = bRe = bIm = pRe = pIm = 0; zpRe = 1; zpIm = 0;
    toneSum = toneCount = wSum = wSq = wCount = startRun = stopRun = 0;
    startSeen = false;
    state = 'idle';
  }

  // The picture.
  let state = 'idle';
  let base = 0, profile = null, fitA = 0, fitB = 0, fit = null, nextLine = 0;
  let lineStart = 0, lineLen = 0, ppm = 0, curLine = 0, sum = null, cnt = null;
  let image = null, rgba = null, lines = 0, capacity = 0, images = 0, messages = 0;
  let dirty = false, view = null;

  function newImage(startAbs, len, slantPpm) {
    images += 1;
    capacity = GROW_LINES;
    rgba = new Uint8ClampedArray(WEFAX_LINE_PIXELS * capacity * 4);
    lines = 0;
    image = { startedAt: at, done: false };
    lineStart = startAbs;
    lineLen = len;
    ppm = slantPpm;
    curLine = 0;
    sum = new Float32Array(WEFAX_LINE_PIXELS);
    cnt = new Uint16Array(WEFAX_LINE_PIXELS);
    state = 'image';
    dirty = true;
  }

  function emitRow() {
    if (lines >= capacity) {
      const more = new Uint8ClampedArray(WEFAX_LINE_PIXELS * (capacity + GROW_LINES) * 4);
      more.set(rgba);
      rgba = more;
      capacity += GROW_LINES;
    }
    let last = 255;
    let o = lines * WEFAX_LINE_PIXELS * 4;
    for (let x = 0; x < WEFAX_LINE_PIXELS; x++, o += 4) {
      if (cnt[x] > 0) last = Math.round((sum[x] / cnt[x]) * 255);
      rgba[o] = rgba[o + 1] = rgba[o + 2] = last;
      rgba[o + 3] = 255;
    }
    sum.fill(0);
    cnt.fill(0);
    lines += 1;
    messages += 1;
    dirty = true;
  }

  function finish(trimLines = 0) {
    if (!image) return;
    lines = Math.max(0, lines - trimLines);
    image.done = true;
    state = 'idle';
    dirty = true;
  }

  function imageSample(v, abs) {
    const pos = (abs - lineStart) / lineLen;
    if (pos < 0) return;
    const line = Math.floor(pos);
    while (curLine < line) {
      emitRow();
      curLine += 1;
      if (lines >= WEFAX_MAX_LINES) {
        finish();
        return;
      }
    }
    const x = Math.min(WEFAX_LINE_PIXELS - 1, Math.floor((pos - line) * WEFAX_LINE_PIXELS));
    sum[x] += v;
    cnt[x] += 1;
  }

  const ringAt = abs => ring[abs % ring.length];

  /** The phasing line `l` (predicted pulse centre e): its pulse centre, or null when it has none. */
  function phasingLine(e) {
    const win = PULSE_WINDOW * L;
    const pulse = WEFAX_PULSE_FRACTION * L;
    let white = 0, wsum = 0, wpos = 0, rest = 0, restN = 0;
    for (let k = Math.ceil(e - win); k <= e + win; k++) {
      const v = ringAt(k);
      if (v > 0.5) {
        white += 1;
        wsum += v;
        wpos += v * k;
      }
    }
    for (let k = Math.ceil(e + win); k < e + L - win; k += 4) {
      rest += ringAt(k);
      restN += 1;
    }
    if (white < 0.5 * pulse || white > 1.6 * pulse || rest / restN > REST_DARK) return null;
    return wpos / wsum;
  }

  function startPicture() {
    // The line starts half a pulse before the pulse centre.
    const start = fitA + fitB * nextLine - (WEFAX_PULSE_FRACTION * fitB) / 2;
    newImage(start, fitB, (fitB / L - 1) * 1e6);
    for (let k = Math.ceil(start); k < n; k++) imageSample(ringAt(k), k);
  }

  function phasingStep() {
    const rel = n - base;
    if (!fit) {
      // A coarse profile of lines 1…4 (line 0 may still hold the start signal).
      if (rel < L) return;
      if (rel < 5 * L) {
        profile[Math.floor(((rel % L) / L) * profile.length)] += ringAt(n);
        return;
      }
      const bins = profile.length;
      const width = Math.max(1, Math.round(WEFAX_PULSE_FRACTION * bins));
      let best = -1, bestAt = 0;
      for (let b = 0; b < bins; b++) {
        let acc = 0;
        for (let k = 0; k < width; k++) acc += profile[(b + k) % bins];
        if (acc > best) {
          best = acc;
          bestAt = b;
        }
      }
      const centre = ((bestAt + width / 2) / bins) * L;
      fitA = base + centre;
      fitB = L;
      nextLine = 5 + (centre < 0.5 * L ? 1 : 0);
      fit = { n: 0, sl: 0, sll: 0, sc: 0, slc: 0 };
      return;
    }
    const e = fitA + fitB * nextLine;
    if (n < e + L - PULSE_WINDOW * L) return;
    const centre = phasingLine(e);
    if (centre !== null) {
      const f = fit;
      f.n += 1; f.sl += nextLine; f.sll += nextLine * nextLine; f.sc += centre; f.slc += nextLine * centre;
      if (f.n >= 2) {
        const det = f.n * f.sll - f.sl * f.sl;
        const B = (f.n * f.slc - f.sl * f.sc) / det;
        if (Math.abs(B / L - 1) < 0.01) {
          fitB = B;
          fitA = (f.sc - B * f.sl) / f.n;
        }
      } else fitA = centre - fitB * nextLine;
    } else if (fit.n >= PHASING_MIN_LINES) {
      startPicture();
      return;
    }
    nextLine += 1;
    if (nextLine > PHASING_MAX_LINES) startPicture();
  }

  function toneWindow() {
    const mean = wSum / wCount;
    const variance = wSq / wCount - mean * mean;
    const norm2 = 2 / (wCount * wCount);
    const loud = variance > MIN_TONE_VARIANCE;
    const s300 = loud && (norm2 * g300.take()) / variance > TONE_SHARE;
    const s450 = loud && (norm2 * g450.take()) / variance > TONE_SHARE;
    if (!loud) {
      g300.take();
      g450.take();
    }
    wSum = wSq = wCount = 0;
    startRun = s300 ? startRun + 1 : 0;
    stopRun = s450 ? stopRun + 1 : 0;
    if (startRun >= TONE_WINDOWS && !startSeen) {
      startSeen = true;
      if (state === 'image') finish(Math.ceil((TONE_WINDOWS * TONE_WINDOW_S * fs) / lineLen));
      state = 'start';
    } else if (!s300 && state === 'start') {
      // The start signal ended: phasing follows.
      startSeen = false;
      state = 'phasing';
      base = n;
      profile = new Float32Array(200);
      fit = null;
    }
    if (stopRun >= TONE_WINDOWS) {
      if (state === 'image') finish(Math.ceil((TONE_WINDOWS * TONE_WINDOW_S * fs) / lineLen));
      else if (state === 'phasing') state = 'idle';
      stopRun = 0;
    }
  }

  function level(v) {
    ring[n % ring.length] = v;
    toneSum += v;
    if (++toneCount === tonePer) {
      const t = toneSum / tonePer;
      toneSum = toneCount = 0;
      g300.push(t);
      g450.push(t);
      wSum += t;
      wSq += t * t;
      if (++wCount === toneN) toneWindow();
    }
    if (state === 'idle' && manual && !manualUsed) {
      manualUsed = true;
      newImage(n, L, 0);
    }
    if (state === 'phasing') phasingStep();
    else if (state === 'image') imageSample(v, n);
    n += 1;
  }

  configure();

  return {
    process(block, blockRate, atMs) {
      if (blockRate && blockRate !== rate) {
        rate = blockRate;
        configure();
      }
      at = Number.isFinite(atMs) ? atMs : now();
      for (let i = 0; i < block.length; i++) {
        const x = Number.isFinite(block[i]) ? block[i] : 0;
        const re = x * c;
        const im = -x * s;
        const nc = c * cw - s * sw;
        s = s * cw + c * sw;
        c = nc;
        aRe += (j + 1) * re;
        aIm += (j + 1) * im;
        bRe += (D - 1 - j) * re;
        bIm += (D - 1 - j) * im;
        if (++j < D) continue;
        j = 0;
        const g = 1 / Math.hypot(c, s);
        c *= g;
        s *= g;
        lpI.push((aRe + pRe) * norm);
        lpQ.push((aIm + pIm) * norm);
        pRe = bRe;
        pIm = bIm;
        aRe = aIm = bRe = bIm = 0;
        const zRe = lpI.compute();
        const zIm = lpQ.compute();
        const f = CENTRE_HZ + (Math.atan2(zIm * zpRe - zRe * zpIm, zRe * zpRe + zIm * zpIm) * fs) / (2 * Math.PI);
        zpRe = zRe;
        zpIm = zIm;
        const v = (f - WEFAX_BLACK_HZ) / SPAN_HZ;
        level(v < 0 ? 0 : v > 1 ? 1 : v);
      }
    },
    snapshot() {
      if (!dirty) return view;
      dirty = false;
      if (!image) return (view = null);
      const meta = Object.freeze({ mode: MODE, startedAt: image.startedAt, freqHz, ppm: Math.round(ppm) });
      view = Object.freeze({
        image: Object.freeze({
          width: WEFAX_LINE_PIXELS,
          height: image.done ? Math.max(1, lines) : capacity,
          lines,
          rgba,
          done: image.done,
          startedAtMs: image.startedAt,
          meta,
        }),
      });
      return view;
    },
    stats() {
      return { messages, images, state, ppm: Math.round(ppm) };
    },
    setSettings(next = {}) {
      if (typeof next.manualStart === 'boolean' && next.manualStart !== manual) {
        manual = next.manualStart;
        manualUsed = false;
      }
      if (next.freqHz !== undefined) {
        freqHz = next.freqHz;
        dirty = true;
      }
    },
    reset() {
      configure();
      image = null;
      rgba = null;
      lines = 0;
      manualUsed = false;
      dirty = true;
    },
    dispose() {
      image = null;
      rgba = null;
      view = null;
    },
  };
}
