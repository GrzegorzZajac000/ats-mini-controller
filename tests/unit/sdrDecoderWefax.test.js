// App code (not a port). The HF WEFAX decoder. The signals come from the independent generator
// (tests/unit/helpers/decoderSignals.js: wefaxImage, addAudioNoise), never
// from src/sdr/decoders/**. Its default timings (5 s start, 30 phasing
// lines, 5 s stop + 10 s black) are a shorter phasing than the 60 lines
// the Bureau of Meteorology table gives; one test runs 60.
import { describe, expect, it } from 'vitest';
import { createDecoder } from '@/sdr/decoders/wefax/decoder.js';
import { WEFAX_BLACK_HZ, WEFAX_IOC, WEFAX_LINE_PIXELS, WEFAX_LPM, WEFAX_MAX_LINES, WEFAX_START_HZ, WEFAX_STOP_HZ, WEFAX_WHITE_HZ } from '@/sdr/decoders/wefax/constants.js';
import { addAudioNoise, gaussianSource, wefaxImage } from './helpers/decoderSignals.js';
import { BLOCK, bestRatio, nfmBaseline } from './helpers/decoderBudget.js';

const RATE = 48_000;
const STREAM_START = 1_800_000_000_000;
const CHUNK = Math.round((BLOCK * RATE) / 2_400_000);
const W = WEFAX_LINE_PIXELS;
const H = 40;

// A chart-like test picture: white ground, black bars of varying width,
// a grey ramp and a block per row band.
const grey = (x, y) => {
  if (y % 10 === 0) return 0; // a black rule every ten lines
  if (x > 1500) return Math.round((255 * (x - 1500)) / (W - 1500));
  if ((Math.floor(x / 90) + Math.floor(y / 8)) % 3 === 0) return 30;
  return 230;
};
const picture = Object.assign(grey, { width: W, height: H });

function feed(d, pcm, at = STREAM_START) {
  for (let i = 0; i < pcm.length; i += CHUNK) d.process(pcm.subarray(i, i + CHUNK), RATE, at + (i * 1000) / RATE);
}

function corr(a, b) {
  let ma = 0, mb = 0;
  for (let i = 0; i < a.length; i++) { ma += a[i]; mb += b[i]; }
  ma /= a.length; mb /= b.length;
  let sab = 0, saa = 0, sbb = 0;
  for (let i = 0; i < a.length; i++) {
    const da = a[i] - ma, db = b[i] - mb;
    sab += da * db; saa += da * da; sbb += db * db;
  }
  return sab / Math.sqrt(saa * sbb);
}

/** The best vertical offset of the decoded picture against the source, and the correlation there. */
function match(image) {
  const src = new Float64Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) src[y * W + x] = grey(x, y);
  let best = { offset: null, r: -1 };
  for (let off = -3; off <= 3; off++) {
    const a = [], b = [];
    for (let y = 2; y < H - 2; y++) {
      const dy = y + off;
      if (dy < 0 || dy >= image.lines) continue;
      for (let x = 0; x < W; x++) { a.push(src[y * W + x]); b.push(image.rgba[(dy * W + x) * 4]); }
    }
    if (a.length < W * 10) continue;
    const r = corr(a, b);
    if (r > best.r) best = { offset: off, r };
  }
  return best;
}

describe('wefax: constants', () => {
  it('IOC 576, 120 lpm, π × IOC pixels, the tones', () => {
    expect(WEFAX_IOC).toBe(576);
    expect(WEFAX_LPM).toBe(120);
    expect(WEFAX_LINE_PIXELS).toBe(1809);
    expect([WEFAX_BLACK_HZ, WEFAX_WHITE_HZ, WEFAX_START_HZ, WEFAX_STOP_HZ]).toEqual([1500, 2300, 300, 450]);
  });
});

describe('wefax: decoding', () => {
  it('start tone, phasing lock within 2 lines, the picture (r ≥ 0.95 at 20 dB), stop tone ends it', () => {
    const sig = wefaxImage(picture, { leadS: 1 });
    addAudioNoise(sig.pcm, { snrDb: 20, bandHz: 3000, rateHz: RATE, refPower: 0.125, seed: 5 });
    const d = createDecoder({ rateHz: RATE, settings: { freqHz: 7_878_100 } });
    feed(d, sig.pcm);
    const view = d.snapshot();
    expect(view.image.width).toBe(W);
    expect(view.image.done).toBe(true);
    expect(Math.abs(view.image.lines - H)).toBeLessThanOrEqual(2);
    const m = match(view.image);
    globalThis.__wefax = m;
    process.stdout.write(`wefax offset ${m.offset} r ${m.r.toFixed(4)}\n`);
    expect(Math.abs(m.offset)).toBeLessThanOrEqual(2);
    expect(m.r).toBeGreaterThanOrEqual(0.95);
    expect(view.image.meta.freqHz).toBe(7_878_100);
    expect(view.image.meta.startedAt).toBeGreaterThanOrEqual(STREAM_START);
    expect(view.image.startedAtMs).toBe(view.image.meta.startedAt);
    expect(d.stats().images).toBe(1);
  }, 60_000);

  it('fits the slant from the phasing lines (a sender 400 ppm slow) and the full 60 phasing lines', () => {
    const sig = wefaxImage(picture, { slantPpm: 400, phasingLines: 60, leadS: 0.5 });
    const d = createDecoder({ rateHz: RATE, settings: {} });
    feed(d, sig.pcm);
    const { image } = d.snapshot();
    expect(Math.abs(image.meta.ppm - 400)).toBeLessThanOrEqual(60);
    const m = match(image);
    expect(Math.abs(m.offset)).toBeLessThanOrEqual(2);
    expect(m.r).toBeGreaterThanOrEqual(0.95);
  }, 60_000);

  it('without a start tone nothing starts, unless manualStart; then lines come at once', () => {
    const sig = wefaxImage(picture, { leadS: 0 });
    const body = sig.pcm.subarray(sig.imageStartSample, sig.stopStartSample);
    const off = createDecoder({ rateHz: RATE, settings: {} });
    feed(off, body);
    expect(off.snapshot()).toBeNull();
    const on = createDecoder({ rateHz: RATE, settings: { manualStart: true } });
    feed(on, body);
    const { image } = on.snapshot();
    expect(image.done).toBe(false);
    expect(Math.abs(image.lines - H)).toBeLessThanOrEqual(1);
  }, 30_000);

  it('a picture that never stops ends at WEFAX_MAX_LINES; the image buffer stops growing', () => {
    const d = createDecoder({ rateHz: RATE, settings: { manualStart: true } });
    const pcm = new Float32Array(CHUNK);
    let seed = 3;
    for (let i = 0; i < pcm.length; i++) pcm[i] = ((seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32 - 0.5) * 0.1;
    const lineSamples = (60 / WEFAX_LPM) * RATE;
    const total = Math.ceil((WEFAX_MAX_LINES + 40) * lineSamples);
    let at = STREAM_START;
    for (let n = 0; n < total; n += CHUNK) {
      d.process(pcm, RATE, at);
      at += (CHUNK * 1000) / RATE;
    }
    const { image } = d.snapshot();
    expect(image.lines).toBeLessThanOrEqual(WEFAX_MAX_LINES);
    expect(image.lines).toBeGreaterThan(WEFAX_MAX_LINES - 5);
    expect(image.done).toBe(true);
    expect(image.rgba.length).toBeLessThanOrEqual(WEFAX_LINE_PIXELS * (WEFAX_MAX_LINES + 256) * 4);
  }, 120_000);

  it('60 s of noise gives no picture', () => {
    const d = createDecoder({ rateHz: RATE, settings: {} });
    const g = gaussianSource(4);
    const pcm = new Float32Array(RATE * 60);
    for (let i = 0; i < pcm.length; i++) pcm[i] = 0.3 * g();
    feed(d, pcm);
    expect(d.snapshot()).toBeNull();
    expect(d.stats().messages).toBe(0);
  }, 30_000);

  it('seeded bit-flip and truncation fuzz never throws; reset clears the picture', () => {
    const sig = wefaxImage(picture, { leadS: 0 });
    const g = gaussianSource(10);
    const d = createDecoder({ rateHz: RATE, settings: {} });
    for (let round = 0; round < 60; round++) {
      const len = Math.floor(Math.abs(g()) * 2000);
      const start = Math.floor(Math.abs(g()) * (sig.pcm.length - len - 1));
      const block = sig.pcm.slice(start, start + len);
      for (let i = 0; i < block.length; i += 41) block[i] = -block[i] * 5;
      if (round % 9 === 0) block.fill(Number.NaN);
      expect(() => d.process(block, RATE, STREAM_START + round * 40)).not.toThrow();
    }
    feed(d, sig.pcm);
    expect(d.snapshot().image.lines).toBeGreaterThan(0);
    d.reset();
    expect(d.snapshot()?.image?.lines ?? 0).toBe(0);
  }, 30_000);
});

describe('wefax: CPU', () => {
  it('wefax inside a picture ≤ 0.05× of one NFM VFO', () => {
    const sig = wefaxImage(picture, { leadS: 0 });
    const d = createDecoder({ rateHz: RATE, settings: {} });
    let pos = 0;
    const step = () => {
      const end = Math.min(sig.pcm.length - CHUNK, pos + RATE);
      for (; pos + CHUNK <= end; pos += CHUNK) d.process(sig.pcm.subarray(pos, pos + CHUNK), RATE, STREAM_START + pos / 48);
    };
    // Into the picture (start tone and phasing behind) first.
    while (pos < sig.imageStartSample + RATE) step();
    const ratio = bestRatio(() => { if (pos > sig.stopStartSample - 2 * RATE) pos = sig.imageStartSample + RATE; step(); }, nfmBaseline());
    globalThis.__budgets = { ...globalThis.__budgets, B39wefax: ratio };
    process.stdout.write(`wefax ${ratio.toFixed(4)}x\n`);
    expect(ratio).toBeLessThanOrEqual(0.05);
  }, 60_000);
});
