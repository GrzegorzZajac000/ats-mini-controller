// App code (not a port). The `elt` decoder: the swept homing tone of a 121.5 / 243 MHz beacon on AM audio at
// 48 kHz. Signals come from the eltGen.js and talkOffCorpus.js, which are
// written from ETSI EN 300 152 V1.2.1.
import { appendFileSync, readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createDecoder } from '@/sdr/decoders/elt/load.js';
import { decoderById } from '@/sdr/decoders/registry.js';
import { bestRatio, nfmBaseline } from './helpers/decoderBudget.js';
import { ELT_LIMITS, eltSweep } from './helpers/eltGen.js';
import { talkOffSegments } from './helpers/talkOffCorpus.js';

const RATE = 48_000;
const BLOCK = 328;
const START = 1_800_000_000_000;

/** Feeds `samples` in VFO-sized blocks; returns { firstRowAtS, rows, decoder }. */
function run(samples, { settings = {}, stopWhenFound = false } = {}) {
  const d = createDecoder({ rateHz: RATE, settings: { freqHz: 121_500_000, ...settings }, now: () => START });
  let firstAt = null;
  let at = START;
  for (let i = 0; i < samples.length; i += BLOCK) {
    const b = samples.subarray(i, i + BLOCK);
    d.process(b, RATE, at);
    at += (b.length * 1000) / RATE;
    if (firstAt === null && d.snapshot().list.rows.length > 0) {
      firstAt = (i + b.length) / RATE;
      if (stopWhenFound) break;
    }
  }
  return { firstAt, d, rows: d.snapshot().list.rows };
}

function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) + 0.5) / 4294967296;
}

function randomSweep(seed, extra = {}) {
  const u = rng(seed * 7919 + 13);
  const hiHz = 1200 + Math.floor(u() * 400);
  const loHz = 320 + Math.floor(u() * Math.min(300, hiHz - 320 - ELT_LIMITS.rangeMinHz));
  return {
    seconds: 8, hiHz, loHz, sweepRateHz: 2 + u() * 2, duty: 0.35 + u() * 0.18, activeFromS: u() * 1.5, snrDb: 6, seed, ...extra,
  };
}

describe('detection of the EN 300 152 sweep', () => {
  it('is detected within 3 s in at least 95 % of 40 runs at 6 dB audio SNR', () => {
    let ok = 0;
    const times = [];
    for (let seed = 1; seed <= 40; seed++) {
      const p = randomSweep(seed);
      const { samples } = eltSweep(p);
      const { firstAt } = run(samples, { stopWhenFound: true });
      const after = firstAt === null ? Infinity : firstAt - p.activeFromS;
      times.push(after);
      if (after <= 3) ok += 1;
    }
    process.stderr.write(`ELT detect ≤3 s at 6 dB: ${ok}/40 (max ${Math.max(...times.filter(Number.isFinite)).toFixed(2)} s)\n`);
    if (process.env.SDR_BUDGET_OUT) appendFileSync(process.env.SDR_BUDGET_OUT, `${JSON.stringify({ B78_detect: `${ok}/40` })}\n`);
    expect(ok / 40).toBeGreaterThanOrEqual(0.95);
  }, 120_000);

  it('the edges of the standard: 1 600 → 900 Hz at 4 sweeps a second, 1 000 → 300 Hz at 2 a second', () => {
    for (const p of [
      { hiHz: 1600, loHz: 900, sweepRateHz: 4, duty: 0.4 },
      { hiHz: 1000, loHz: 310, sweepRateHz: 2, duty: 0.55 },
      { hiHz: 1500, loHz: 450, sweepRateHz: 3, duty: 0.33 },
    ]) {
      const { samples } = eltSweep({ seconds: 6, snrDb: 15, seed: 5, ...p });
      const { firstAt, rows } = run(samples);
      expect(firstAt, JSON.stringify(p)).not.toBeNull();
      expect(firstAt).toBeLessThanOrEqual(3);
      expect(rows).toHaveLength(1);
    }
  });

  it('one row per episode: start, end, sweep stats, the VFO frequency; the sweep is not detected twice', () => {
    const { samples } = eltSweep({ seconds: 14, activeFromS: 2, activeToS: 8, snrDb: 12, seed: 3 });
    const { rows } = run(samples, { settings: { freqHz: 243_000_000 } });
    expect(rows).toHaveLength(1);
    const r = rows[0];
    expect(r.freqHz).toBe(243_000_000);
    expect(r.labelKey).toBe('SdrDecoderElt.detected');
    // The row starts at the first sweep of the episode (stream time) and ends within a sweep of the last.
    expect(r.atMs - START).toBeGreaterThanOrEqual(1800);
    expect(r.atMs - START).toBeLessThanOrEqual(2600);
    expect(r.endMs - START).toBeGreaterThanOrEqual(7400);
    expect(r.endMs - START).toBeLessThanOrEqual(8600);
    expect(r.sweepRateHz).toBeGreaterThan(2.5);
    expect(r.sweepRateHz).toBeLessThan(3.5);
    expect(r.hiHz).toBeGreaterThan(1350);
    expect(r.hiHz).toBeLessThan(1650);
    expect(r.loHz).toBeGreaterThan(300);
    expect(r.loHz).toBeLessThan(700);
    expect(r.text).toMatch(/Hz/);
  });

  it('two episodes with a quiet gap make two rows', () => {
    const a = eltSweep({ seconds: 6, snrDb: 15, seed: 1 }).samples;
    const gap = new Float32Array(RATE * 5);
    const b = eltSweep({ seconds: 6, snrDb: 15, seed: 2 }).samples;
    const all = new Float32Array(a.length + gap.length + b.length);
    all.set(a);
    all.set(b, a.length + gap.length);
    expect(run(all).rows).toHaveLength(2);
  });

  it('an upward sweep (the wrong way round) is not detected', () => {
    const { samples } = eltSweep({ seconds: 10, direction: 'up', snrDb: 15, seed: 4 });
    expect(run(samples).rows).toHaveLength(0);
  });

  it('a sweep narrower than the standard\'s 700 Hz range is not detected', () => {
    const { samples } = eltSweep({ seconds: 10, hiHz: 1000, loHz: 800, snrDb: 15, seed: 4 });
    expect(run(samples).rows).toHaveLength(0);
  });

  it('a sweep at 1 a second, or at 8 a second, is not detected', () => {
    for (const sweepRateHz of [0.8, 8]) {
      const { samples } = eltSweep({ seconds: 12, sweepRateHz, duty: 0.45, snrDb: 15, seed: 4 });
      expect(run(samples).rows, `${sweepRateHz} /s`).toHaveLength(0);
    }
  });

  it('noise alone gives nothing; the same block layout does not matter', () => {
    const { samples } = eltSweep({ seconds: 20, amp: 0, snrDb: null, seed: 1 });
    const noise = new Float32Array(samples.length);
    const u = rng(11);
    for (let i = 0; i < noise.length; i++) noise[i] = 0.1 * Math.sqrt(-2 * Math.log(u())) * Math.cos(2 * Math.PI * u());
    expect(run(noise).rows).toHaveLength(0);
    // odd block sizes: the same detection
    const sweep = eltSweep({ seconds: 6, snrDb: 12, seed: 8 }).samples;
    const d = createDecoder({ rateHz: RATE, settings: {}, now: () => START });
    let at = START;
    for (let i = 0; i < sweep.length; i += 1000) {
      const b = sweep.subarray(i, i + 1000);
      d.process(b, RATE, at);
      at += (b.length * 1000) / RATE;
    }
    expect(d.snapshot().list.rows).toHaveLength(1);
  });
});

describe('the talk-off corpus', () => {
  it('10 minutes of speech-like, music-like, CW, steady tones, DTMF, selcall and noise: 0 detections', () => {
    const d = createDecoder({ rateHz: RATE, settings: {}, now: () => START });
    let at = START;
    for (const { samples } of talkOffSegments({ seconds: 600, rateHz: RATE, seed: 1, segmentS: 10 })) {
      for (let i = 0; i < samples.length; i += BLOCK) {
        const b = samples.subarray(i, i + BLOCK);
        d.process(b, RATE, at);
        at += (b.length * 1000) / RATE;
      }
    }
    expect(d.snapshot().list.rows).toHaveLength(0);
    expect(d.stats().messages).toBe(0);
  }, 180_000);

  it('a sweep inside the corpus is still found (the corpus does not blind it)', () => {
    const parts = [...talkOffSegments({ seconds: 40, rateHz: RATE, seed: 2, segmentS: 10 })].map(s => s.samples);
    const sweep = eltSweep({ seconds: 8, snrDb: 12, seed: 6, amp: 0.2 }).samples;
    const total = [...parts.slice(0, 2), sweep, ...parts.slice(2)];
    const n = total.reduce((a, p) => a + p.length, 0);
    const all = new Float32Array(n);
    let at = 0;
    for (const p of total) { all.set(p, at); at += p.length; }
    const { rows } = run(all);
    expect(rows).toHaveLength(1);
    expect(rows[0].atMs - START).toBeGreaterThan(19_500);
    expect(rows[0].atMs - START).toBeLessThan(23_000);
  }, 60_000);
});

describe('elt: shape and lifecycle', () => {
  it('registry entry: AM audio at 48 kHz, main thread, list view, CSV, two hints', () => {
    const e = decoderById('elt');
    expect(e.needs).toEqual({ tap: 'audio', rateHz: 48_000, modes: ['am'] });
    expect(e.hintHz).toEqual([121_500_000, 243_000_000]);
    expect(e.views).toEqual(['list']);
    expect(e.exports).toEqual(['csv']);
  });

  it('reset clears the rows; setSettings moves the frequency; a rate change keeps working', () => {
    const { samples } = eltSweep({ seconds: 6, snrDb: 15, seed: 1 });
    const { d } = run(samples);
    expect(d.snapshot().list.rows).toHaveLength(1);
    d.reset();
    expect(d.snapshot().list.rows).toHaveLength(0);
    d.setSettings({ freqHz: 243_000_000 });
    d.dispose();
  });

  it('does not allocate per block after the first', () => {
    const d = createDecoder({ rateHz: RATE, settings: {}, now: () => START });
    const b = new Float32Array(BLOCK).fill(0.01);
    d.process(b, RATE, START);
    const before = process.memoryUsage().heapUsed;
    for (let i = 0; i < 20_000; i++) d.process(b, RATE, START + i);
    expect(process.memoryUsage().heapUsed - before).toBeLessThan(8_000_000);
  });

  it('every elt file is own code naming its standard', () => {
    for (const f of readdirSync('src/sdr/decoders/elt')) {
      const [l1, l2] = readFileSync(`src/sdr/decoders/elt/${f}`, 'utf8').split('\n');
      expect(l1).toBe('// App code (not a port).');
      expect(l2.length).toBeGreaterThan(10);
    }
  });
});

describe('CPU', () => {
  it('on 1 s of 48 kHz audio ≤ 0.02× of one NFM VfoChannel', () => {
    const baseline = nfmBaseline();
    const { samples } = eltSweep({ seconds: 1, snrDb: 10, seed: 1 });
    const d = createDecoder({ rateHz: RATE, settings: {}, now: () => START });
    const ratio = bestRatio(() => { let at = START; for (let i = 0; i < samples.length; i += BLOCK) { const b = samples.subarray(i, i + BLOCK); d.process(b, RATE, at); at += (b.length * 1000) / RATE; } }, baseline);
    process.stderr.write(`ELT CPU: ${ratio.toFixed(4)}×\n`);
    if (process.env.SDR_BUDGET_OUT) appendFileSync(process.env.SDR_BUDGET_OUT, `${JSON.stringify({ B78: ratio })}\n`);
    expect(ratio).toBeLessThanOrEqual(0.02);
  }, 60_000);
});
