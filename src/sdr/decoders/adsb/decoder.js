// Clean-room implementation of ADS-B / Mode S decoding, written
// from a specification built on ICAO Annex 10 Vol. IV and Doc 9871
// and textbooks. No GPL/LGPL decoder source was consulted.
// Spec: the ADS-B clean-room specification (block boundaries, parity
// rules, one-bit correction, fields, output). The capture
// tap's magnitude in, the PHY (ppm.js), the parity (crc24.js), the field
// maps (frames.js); everything per aircraft (identity, altitude,
// squawk, velocity, CPR positions, Comm-B, country, alerts, the map) is
// aircraft.js's tracker, which this file feeds frame by frame.
// Spec: the Mode A/C clean-room specification
// (the Mode A/C detector runs only between Mode S detections, inside the
// Mode S exclusion spans, so the Mode S path is unchanged).
import { COLUMNS, FIX_MAX_CONFIDENCE, KNOWN_ADDRESS_MS, TABLE_EXPIRY_MS, createTracker } from './aircraft.js';
import { frameHex } from './frames.js';
import { createModeAcDetector } from './modeac.js';
import { NOISE_WINDOW, createPpm, needSamples } from './ppm.js';

export { COLUMNS, FIX_MAX_CONFIDENCE, KNOWN_ADDRESS_MS, TABLE_EXPIRY_MS };
const NF_RING = 64;

export function createDecoder({ rateHz = 2_400_000, settings = {}, fetchJson } = {}) {
  let fs = rateHz;
  let ppm = null;
  let need = 0;
  let buf = new Float32Array(0);
  let len = 0;
  /** Absolute index (in samples since the start) of buf[0]; where the next search starts. */
  let absBase = 0;
  let absSearch = 1;
  let absNew = 0;
  let atNew = 0;
  // The floor per window, by window number.
  const nfWin = new Float64Array(NF_RING);
  const nfIdx = new Float64Array(NF_RING).fill(-1);
  const win = new Float32Array(NOISE_WINDOW);
  let winFill = 0;
  let winNo = 0;
  let meanSum = 0;
  let meanN = 0;

  const counters = { messages: 0, frames: 0, crcOk: 0, corrected: 0, dropped: 0, apUnknown: 0, commbAmbiguous: 0 };
  let dirty = false;
  let view = null;
  // Mode A/C runs only between Mode S detections, gated by the
  // modeAC setting (default off). With it off nothing here runs: the
  // detector is never created and the Mode S path is untouched.
  let macOn = settings.modeAC === true;
  let mac = null;
  let spans = [];
  const tracker = createTracker({ settings, counters, fetchJson, onChange: () => { dirty = true; } });

  function configure(rate) {
    fs = rate;
    ppm = createPpm(fs);
    if (mac) mac = createModeAcDetector({ fs });
    need = needSamples(fs);
    len = 0;
    absBase = 0;
    absSearch = 1;
    winFill = 0;
    winNo = 0;
    meanSum = 0;
    meanN = 0;
    nfIdx.fill(-1);
  }
  configure(fs);

  function nfAt(k) {
    const w = Math.floor((absBase + k) / NOISE_WINDOW) - 1;
    if (w >= 0) {
      const slot = w % NF_RING;
      if (nfIdx[slot] === w) return nfWin[slot];
    }
    return meanN > 0 ? meanSum / meanN : 0;
  }

  /** Samples after k still in k's noise window (nfAt answers the same for them). */
  function nfSpan(k) {
    return NOISE_WINDOW - 1 - ((absBase + k) % NOISE_WINDOW);
  }

  function addWindowSamples(block) {
    for (let i = 0; i < block.length;) {
      const n = Math.min(NOISE_WINDOW - winFill, block.length - i);
      win.set(block.subarray(i, i + n), winFill);
      if (winNo === 0) for (let j = i; j < i + n; j++) { meanSum += block[j]; meanN += 1; }
      winFill += n;
      i += n;
      if (winFill === NOISE_WINDOW) {
        const slot = winNo % NF_RING;
        nfWin[slot] = ppm.noiseFloor(win, 0);
        nfIdx[slot] = winNo;
        winNo += 1;
        winFill = 0;
      }
    }
  }

  function onFrame(frame, nBits, conf, x0) {
    const t = atNew + ((absBase + x0 - absNew) * 1000) / fs;
    const r = tracker.accept(frame, nBits, conf, t);
    // Every accepted Mode S frame excludes the Mode A/C search
    // over its span. Frames the parity rejects are not excluded; the
    // quiet gaps are their defence.
    if (r && macOn) {
      const spu = fs / 1e6;
      spans.push([absBase + x0 - spu, absBase + x0 + (8 + nBits + 1) * spu]);
    }
    return r;
  }

  return {
    process(block, blockRate, atMs) {
      if (!(block instanceof Float32Array) || block.length === 0) return;
      if (blockRate && blockRate !== fs) configure(blockRate);
      // The tail of the last block, then this one.
      // need + 1: the scan starts at index 1 (preamble rule 4 reads the sample before).
      const keep = Math.min(len, need + 1);
      const total = keep + block.length;
      if (buf.length < total) {
        const next = new Float32Array(Math.max(total, buf.length * 2));
        next.set(buf.subarray(len - keep, len));
        buf = next;
      } else if (keep > 0) {
        buf.copyWithin(0, len - keep, len);
      }
      absBase += len - keep;
      buf.set(block, keep);
      len = total;
      absNew = absBase + keep;
      atNew = Number.isFinite(atMs) ? atMs : 0;
      addWindowSamples(block);
      const from = Math.max(1, absSearch - absBase);
      const to = len - need;
      if (to > from) absSearch = absBase + ppm.scan(buf, len, from, to, nfAt, nfSpan, onFrame);
      if (macOn) {
        if (!mac) mac = createModeAcDetector({ fs });
        mac.scan(buf, 1, len, reply => {
          tracker.noteModeAc(reply, atNew + ((absBase + reply.atSample - absNew) * 1000) / fs);
        }, { absBase, exclude: spans, nfAt: a => nfAt(a - absBase), nfSpan: s => nfSpan(s - absBase) });
      }
      spans = [];
      tracker.expire(atNew + (block.length * 1000) / fs);
    },
    snapshot() {
      if (!dirty) return view;
      dirty = false;
      view = tracker.build();
      return view;
    },
    stats() {
      return { ...counters, dropped: counters.dropped + ppm.stats.droppedDf };
    },
    setSettings(next = {}) {
      if (next.modeAC !== undefined) {
        const on = next.modeAC === true;
        if (on !== macOn) {
          macOn = on;
          if (!on) mac = null;
        }
      }
      tracker.setSettings(next);
    },
    reset() {
      configure(fs);
      tracker.clear();
      dirty = true;
    },
    dispose() {
      tracker.clear();
      mac = null;
      buf = new Float32Array(0);
      view = null;
    },
  };
}

/** Exposed for the tests: the frame as hex (the JSON export uses it). */
export { frameHex };
