/* Contract: the burst detector. Display frames in (the full
 * capture's dB, as 'sdrSpectrum' carries them), events out: a narrow strong
 * signal that APPEARS opens one event, one that stays absorbs into the
 * baseline and never does, and a broadcast-wide block never qualifies.
 * The frames are built here from the design's numbers (noise with a little
 * spread, a flat-topped channel 20 dB over it); nothing of the detector's
 * internals is imported. */
import { describe, expect, it } from 'vitest';
import { createBurstDetector } from '@/sdr/display/burstDetector';

const FFT = 8192;
const RATE = 2_400_000;
const CENTRE = 145_500_000;
const BIN_HZ = RATE / FFT;
// The display's frame clock (30 frames a second).
const FRAME_MS = 1000 / 30;
const NOISE_DB = -100;

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const binOf = hz => Math.round(((hz - CENTRE) / RATE) * FFT + FFT / 2);

/**
 * One frame: averaged noise (±2 dB around NOISE_DB) plus flat-topped blocks
 * `{ hz, widthHz, db }` (each block's own spread is the noise's).
 */
function makeFrames(seed = 1) {
  const random = rng(seed);
  const db = new Float32Array(FFT);
  return blocks => {
    for (let i = 0; i < FFT; i++) db[i] = NOISE_DB + (random() + random() - 1) * 2;
    for (const { hz, widthHz, db: level } of blocks) {
      const lo = binOf(hz - widthHz / 2);
      const hi = binOf(hz + widthHz / 2);
      for (let i = Math.max(0, lo); i <= Math.min(FFT - 1, hi); i++) db[i] = level + (random() + random() - 1) * 2;
    }
    return db;
  };
}

const CHANNEL = { hz: 145_625_000, widthHz: 12_500, db: NOISE_DB + 20 };

/**
 * Runs the detector over `seconds` of frames from `t0` ms; `blocksAt(ms)`
 * says what is on air at each frame. Returns every event it reported, with
 * the frame time it was reported at.
 */
function run(detector, frame, { t0 = 0, seconds, blocksAt }) {
  const opened = [];
  const closed = [];
  const frames = Math.round((seconds * 1000) / FRAME_MS);
  for (let k = 0; k < frames; k++) {
    const at = t0 + k * FRAME_MS;
    const out = detector.push(frame(blocksAt(at)), at);
    for (const event of out.opened) opened.push({ event: { ...event }, at });
    for (const event of out.closed) closed.push({ event: { ...event }, at });
  }
  return { opened, closed, end: t0 + frames * FRAME_MS };
}

const detectorAt = () => createBurstDetector({ fftSize: FFT, sampleRate: RATE, centerHz: CENTRE, now: () => 0 });

describe('burst detector', () => {
  it('a 12.5 kHz channel 20 dB over the noise, keyed after 10 s, opens one event within 300 ms at its centre and width, and closes about 200 ms after it goes', () => {
    const detector = detectorAt();
    const frame = makeFrames(2);
    const on = 10_000;
    const off = 12_000;
    const { opened, closed } = run(detector, frame, {
      seconds: 14,
      blocksAt: at => (at >= on && at < off ? [CHANNEL] : []),
    });
    expect(opened).toHaveLength(1);
    const [{ event, at }] = opened;
    expect(at - on).toBeLessThanOrEqual(300);
    expect(Math.abs(event.freqHz - CHANNEL.hz)).toBeLessThanOrEqual(2 * BIN_HZ);
    expect(Math.abs(event.widthHz - CHANNEL.widthHz)).toBeLessThanOrEqual(4 * BIN_HZ);
    expect(event.peakDb).toBeGreaterThan(NOISE_DB + 15);
    // It started on the first frame that showed it, not when it was confirmed.
    expect(event.startMs - on).toBeLessThanOrEqual(150);
    expect(closed).toHaveLength(1);
    expect(closed[0].event.id).toBe(event.id);
    expect(closed[0].at - off).toBeGreaterThanOrEqual(100);
    expect(closed[0].at - off).toBeLessThanOrEqual(300);
    // Its end is the last frame it was seen on: a 2 s transmission.
    expect(Math.abs(closed[0].event.endMs - closed[0].event.startMs - 2000)).toBeLessThanOrEqual(150);
  });

  it('a carrier that is there from the start is baseline, never an event', () => {
    const detector = detectorAt();
    const { opened } = run(detector, makeFrames(3), { seconds: 30, blocksAt: () => [CHANNEL] });
    expect(opened).toHaveLength(0);
  });

  it('a 200 kHz broadcast-wide block never opens, however strong', () => {
    const detector = detectorAt();
    const wfm = { hz: 145_300_000, widthHz: 200_000, db: NOISE_DB + 30 };
    const { opened } = run(detector, makeFrames(4), { seconds: 20, blocksAt: at => (at >= 10_000 ? [wfm] : []) });
    expect(opened).toHaveLength(0);
  });

  it('two 1 s bursts 2 s apart on one channel are one event; 4 s apart, two', () => {
    const near = detectorAt();
    const twoApart = run(near, makeFrames(5), {
      seconds: 18,
      blocksAt: at => ((at >= 10_000 && at < 11_000) || (at >= 13_000 && at < 14_000) ? [CHANNEL] : []),
    });
    expect(twoApart.opened).toHaveLength(1);
    // One event: its last close covers the second burst.
    const last = twoApart.closed.at(-1).event;
    expect(last.id).toBe(twoApart.opened[0].event.id);
    expect(last.endMs).toBeGreaterThanOrEqual(13_800);

    const far = detectorAt();
    const fourApart = run(far, makeFrames(6), {
      seconds: 20,
      blocksAt: at => ((at >= 10_000 && at < 11_000) || (at >= 15_000 && at < 16_000) ? [CHANNEL] : []),
    });
    expect(fourApart.opened).toHaveLength(2);
    expect(fourApart.opened[0].event.id).not.toBe(fourApart.opened[1].event.id);
  });

  it('after reset() nothing opens for the 5 s warm-up, and a burst after it does', () => {
    const detector = detectorAt();
    const frame = makeFrames(7);
    const first = run(detector, frame, { seconds: 10, blocksAt: () => [] });
    detector.reset();
    // A burst keyed 1 s into the warm-up, for 3 s: the baseline is starting
    // over, so it is not news.
    const warm = run(detector, frame, {
      t0: first.end,
      seconds: 10,
      blocksAt: at => (at >= first.end + 1000 && at < first.end + 4000 ? [CHANNEL] : []),
    });
    expect(warm.opened).toHaveLength(0);
    const after = run(detector, frame, {
      t0: warm.end,
      seconds: 4,
      blocksAt: at => (at >= warm.end + 1000 && at < warm.end + 2000 ? [CHANNEL] : []),
    });
    expect(after.opened).toHaveLength(1);
  });

  it('reset() closes an open event at its last frame and hands it back', () => {
    const detector = detectorAt();
    const frame = makeFrames(8);
    const { opened, end } = run(detector, frame, { seconds: 11, blocksAt: at => (at >= 10_000 ? [CHANNEL] : []) });
    expect(opened).toHaveLength(1);
    const closed = detector.reset();
    expect(closed).toHaveLength(1);
    expect(closed[0].id).toBe(opened[0].event.id);
    expect(closed[0].endMs).toBeLessThanOrEqual(end);
    expect(detector.reset()).toHaveLength(0);
  });

  it('the baseline stays frozen under an open event: a 30 s transmission is one event', () => {
    const detector = detectorAt();
    const { opened, closed } = run(detector, makeFrames(9), {
      seconds: 45,
      blocksAt: at => (at >= 10_000 && at < 40_000 ? [CHANNEL] : []),
    });
    expect(opened).toHaveLength(1);
    expect(closed).toHaveLength(1);
    expect(Math.abs(closed[0].event.endMs - closed[0].event.startMs - 30_000)).toBeLessThanOrEqual(200);
  });

  it('works on 10 frames a second, whatever the display rate', () => {
    // 60 frames a second: still opens within 300 ms, and the open is judged
    // on two decimated frames, not on two 16 ms frames of a blip.
    const detector = detectorAt();
    const frame = makeFrames(10);
    const opened = [];
    for (let at = 0; at < 12_000; at += 1000 / 60) {
      // A 50 ms blip at 10.5 s: shorter than two decimated frames.
      const blip = at >= 10_500 && at < 10_550;
      const keyed = at >= 11_000;
      const out = detector.push(frame(blip || keyed ? [CHANNEL] : []), at);
      for (const event of out.opened) opened.push({ event, at });
    }
    expect(opened).toHaveLength(1);
    expect(opened[0].at - 11_000).toBeLessThanOrEqual(300);
  });

  it('allocates nothing when nothing happens: the same empty result each frame', () => {
    const detector = detectorAt();
    const frame = makeFrames(11);
    const a = detector.push(frame([]), 0);
    const b = detector.push(frame([]), 200);
    expect(a.opened).toHaveLength(0);
    expect(a).toBe(b);
  });
});

// --- Fix round: things that did not appear --------------------

import { SpectrumAnalyzer } from '@/sdr/dsp/spectrum';

/**
 * A broadcast FM station as the stick hands it over, `offsetHz` from the
 * capture's centre: a composite of programme audio whose loudness wanders
 * (so the deviation's edges come and go), the 19 kHz pilot, a stereo
 * difference on 38 kHz and an RDS-like 57 kHz subcarrier, frequency
 * modulated at 75 kHz peak, plus the receiver's noise. One display frame's
 * window (the analyser keeps only its last fftSize samples) at time `t0`.
 */
function broadcastFm({ rate, offsetHz, seed = 3 }) {
  const random = rng(seed);
  const tones = Array.from({ length: 6 }, () => ({ hz: 80 + random() * 14_000, rate: 0.05 + random() * 0.6, phase: random() * 6.28 }));
  const side = Array.from({ length: 3 }, () => ({ hz: 120 + random() * 12_000, rate: 0.05 + random() * 0.5, phase: random() * 6.28 }));
  const noise = rng(seed + 1);
  return (t0, n, gain = 1) => {
    const I = new Float32Array(n);
    const Q = new Float32Array(n);
    let phase = 0;
    for (let i = 0; i < n; i++) {
      const t = t0 + i / rate;
      let mono = 0;
      for (const tone of tones) mono += (0.5 + 0.5 * Math.sin(2 * Math.PI * tone.rate * t + tone.phase)) * Math.sin(2 * Math.PI * tone.hz * t);
      let diff = 0;
      for (const tone of side) diff += (0.5 + 0.5 * Math.sin(2 * Math.PI * tone.rate * t + tone.phase)) * Math.sin(2 * Math.PI * tone.hz * t);
      // Loud passages now and then: the deviation reaches its edges.
      const loud = 0.45 + 0.4 * Math.max(0, Math.sin(2 * Math.PI * 0.13 * t)) ** 2;
      const composite = loud * (mono / tones.length) * 1.6
        + 0.09 * Math.cos(2 * Math.PI * 19_000 * t)
        + 0.25 * (diff / side.length) * Math.cos(2 * Math.PI * 38_000 * t)
        + 0.04 * Math.sign(Math.sin(2 * Math.PI * 1187.5 * t)) * Math.cos(2 * Math.PI * 57_000 * t);
      phase += (2 * Math.PI * (offsetHz + 75_000 * composite)) / rate;
      const a = 0.3 * gain;
      const ns = 0.004 * gain;
      I[i] = a * Math.cos(phase) + ns * (noise() + noise() - 1);
      Q[i] = a * Math.sin(phase) + ns * (noise() + noise() - 1);
    }
    return { I, Q };
  };
}

describe('burst detector: nothing that did not appear', () => {
  const RATE_FM = 2_400_000;

  it('a WFM station with pilot, stereo and RDS, through the display analyser, makes no mark in 30 s', () => {
    const station = broadcastFm({ rate: RATE_FM, offsetHz: 400_000 });
    const analyser = new SpectrumAnalyzer({ fftSize: FFT });
    const detector = createBurstDetector({ fftSize: FFT, sampleRate: RATE_FM, centerHz: 98_000_000 });
    const opened = [];
    for (let k = 0; k < 30 * 30; k++) {
      const at = k * FRAME_MS;
      const { I, Q } = station(at / 1000, FFT);
      analyser.feed(I, Q);
      const frame = analyser.analyze(at);
      for (const event of detector.push(frame.db, at).opened) opened.push(event);
    }
    expect(opened.map(e => `${(e.freqHz / 1e6).toFixed(4)} MHz ${e.widthHz} Hz`)).toEqual([]);
  }, 120_000);

  it('a 15 dB gain step on steady carriers and noise makes no mark', () => {
    const analyser = new SpectrumAnalyzer({ fftSize: FFT });
    const detector = createBurstDetector({ fftSize: FFT, sampleRate: RATE, centerHz: CENTRE });
    const random = rng(21);
    const carriers = [-600_000, -150_000, 90_000, 500_000];
    const opened = [];
    for (let k = 0; k < 25 * 30; k++) {
      const at = k * FRAME_MS;
      const gain = at >= 10_000 ? 10 ** (15 / 20) : 1;
      const I = new Float32Array(FFT);
      const Q = new Float32Array(FFT);
      const t0 = at / 1000;
      for (let i = 0; i < FFT; i++) {
        const t = t0 + i / RATE;
        let re = 0.002 * (random() + random() - 1);
        let im = 0.002 * (random() + random() - 1);
        for (const hz of carriers) {
          re += 0.02 * Math.cos(2 * Math.PI * hz * t);
          im += 0.02 * Math.sin(2 * Math.PI * hz * t);
        }
        I[i] = gain * re;
        Q[i] = gain * im;
      }
      analyser.feed(I, Q);
      for (const event of detector.push(analyser.analyze(at).db, at).opened) opened.push(event);
    }
    expect(opened).toEqual([]);
  }, 60_000);

  it('the keyed channel still opens after a gain step and its warm-up', () => {
    const detector = detectorAt();
    const frame = makeFrames(31);
    const opened = [];
    for (let k = 0; k < 30 * 30; k++) {
      const at = k * FRAME_MS;
      const db = frame(at >= 20_000 && at < 21_000 ? [CHANNEL] : []);
      // +15 dB on everything from 10 s.
      if (at >= 10_000) for (let i = 0; i < db.length; i++) db[i] += 15;
      for (const event of detector.push(db, at).opened) opened.push({ event, at });
    }
    expect(opened).toHaveLength(1);
    expect(opened[0].at - 20_000).toBeLessThanOrEqual(300);
  });

  it('the noise floor stepping 6 dB or more (gain, AGC) starts the baseline over: nothing opens in the new warm-up', () => {
    const detector = detectorAt();
    const frame = makeFrames(41);
    const opened = [];
    for (let k = 0; k < 25 * 30; k++) {
      const at = k * FRAME_MS;
      // +8 dB on everything from 10 s (under the 12 dB margin, so only the
      // floor's read sees it); a burst 2 s later, inside the new warm-up,
      // and another 8 s later, after it.
      const db = frame((at >= 12_000 && at < 13_000) || (at >= 18_000 && at < 19_000) ? [CHANNEL] : []);
      if (at >= 10_000) for (let i = 0; i < db.length; i++) db[i] += 8;
      for (const event of detector.push(db, at).opened) opened.push({ event, at });
    }
    expect(opened).toHaveLength(1);
    expect(opened[0].at).toBeGreaterThanOrEqual(18_000);
  });
});
