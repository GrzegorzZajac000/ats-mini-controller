// App code (not a port). Later passes after subtracting what was decoded: on
// a crowded slot they find stations the first pass cannot, no false ones.
import { describe, expect, it } from 'vitest';
import { decodeFt8 } from '@/decoders/ft8/decode.js';
import { messageToTones } from '@/decoders/ft8/encode.js';
import { decodeFt4 } from '@/sdr/decoders/ft4/decode.js';
import { synthGfsk } from './helpers/decoderSignals.js';
import { ft4Tones } from './helpers/ft4Encode.js';

const RATE = 12_000;
const GRIDS = ['KO02', 'FN42', 'JN58', 'IO91', 'EM12', 'PM95', 'QF22', 'GG66'];

function crowd({ count, seconds, tones, symbolS, bt, startMax }) {
  let seed = 7;
  const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
  const pcm = new Float32Array(seconds * RATE);
  const texts = new Set();
  for (let i = 0; i < count; i++) {
    const text = `CQ SP${i % 10}A${String.fromCharCode(65 + i % 26)}${String.fromCharCode(65 + (i * 7) % 26)} ${GRIDS[i % 8]}`;
    texts.add(text);
    const s = synthGfsk(tones(text), { f0Hz: Math.floor(250 + (2600 * i) / count), symbolS, bt, rateHz: RATE, amplitude: 0.04 * 10 ** (-(rnd() * 24) / 20) });
    const off = Math.round((0.2 + rnd() * startMax) * RATE);
    for (let k = 0; k < s.length && off + k < pcm.length; k++) pcm[off + k] += s[k];
  }
  for (let i = 0; i < pcm.length; i++) pcm[i] += 0.01 * Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());
  return { pcm, texts };
}

const score = (results, texts) => ({ right: results.filter(r => texts.has(r.text)).length, wrong: results.filter(r => !texts.has(r.text)).length });
const NO_LIMIT = { budgetMs: Infinity };

describe('FT8 passes', () => {
  const { pcm, texts } = crowd({ count: 60, seconds: 15, tones: messageToTones, symbolS: 0.16, bt: 2, startMax: 1.2 });

  it('find more stations than one pass and no false ones', () => {
    const one = score(decodeFt8(pcm, RATE, { passes: 1 }), texts);
    const three = score(decodeFt8(pcm, RATE, { passes: 3, ...NO_LIMIT }), texts);
    expect(three.right).toBeGreaterThanOrEqual(one.right + 10);
    expect(three.wrong).toBe(0);
  }, 30_000);

  it('never write on the caller\'s buffer', () => {
    const before = pcm.slice();
    decodeFt8(pcm, RATE, { passes: 2, ...NO_LIMIT });
    expect(pcm).toEqual(before);
  }, 30_000);

  it('stop at the time budget', () => {
    let calls = 0;
    const clock = () => (calls++ === 0 ? 0 : 1e6);
    expect(decodeFt8(pcm, RATE, { passes: 3, budgetMs: 1, clock }).length).toBe(decodeFt8(pcm, RATE, { passes: 1 }).length);
  }, 30_000);
});

describe('FT4 passes', () => {
  it('find more stations than one pass and no false ones', () => {
    const { pcm, texts } = crowd({ count: 44, seconds: 7.5, tones: ft4Tones, symbolS: 0.048, bt: 1, startMax: 0.5 });
    const one = score(decodeFt4(pcm, RATE, { passes: 1 }), texts);
    const three = score(decodeFt4(pcm, RATE, { passes: 3, ...NO_LIMIT }), texts);
    expect(three.right).toBeGreaterThan(one.right);
    expect(three.wrong).toBe(0);
  }, 30_000);
});
