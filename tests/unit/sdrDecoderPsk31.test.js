// App code (not a port). The PSK31/63/125 decoder. Written from Peter Martinez G3PLX's public PSK31
// description; the signals come from the independent generator
// (tests/unit/helpers/decoderSignals.js: bpsk31, VARICODE, addAudioNoise),
// never from src/sdr/decoders/**.
import { describe, expect, it } from 'vitest';
import { createDecoder } from '@/sdr/decoders/psk31/decoder.js';
import { VARICODE as DECODER_VARICODE } from '@/sdr/decoders/psk31/varicode.js';
import { VARICODE, addAudioNoise, bpsk31, gaussianSource } from './helpers/decoderSignals.js';
import { bestRatio, nfmBaseline, BLOCK } from './helpers/decoderBudget.js';

const RATE = 48_000;
const STREAM_START = 1_800_000_000_000;
const CHUNK = Math.round((BLOCK * RATE) / 2_400_000); // 328: the VFO loop's audio block

function feed(d, pcm, at = STREAM_START) {
  for (let i = 0; i < pcm.length; i += CHUNK) {
    d.process(pcm.subarray(i, i + CHUNK), RATE, at + (i * 1000) / RATE);
  }
  return at + (pcm.length * 1000) / RATE;
}

// Rows are lines (textRows.js closes one at 80 characters or at a LF).
const textOf = d => (d.snapshot()?.list?.rows ?? []).map(r => r.text.trimEnd()).join('\n');

/** Levenshtein distance (the character error count). */
function editDistance(a, b) {
  const prev = new Array(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const up = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = up;
    }
  }
  return prev[b.length];
}

const TEXT = 'CQ CQ CQ de SP5XYZ SP5XYZ pse k\nThe quick brown fox jumps over the lazy dog 0123456789 times; ok?';

describe('psk31: the varicode table', () => {
  it('is G3PLX\'s 128 codes, equal to the generator\'s independent reading, each unique, starting and ending with 1, no 00 inside', () => {
    expect(DECODER_VARICODE).toHaveLength(128);
    expect([...DECODER_VARICODE]).toEqual([...VARICODE]);
    expect(new Set(DECODER_VARICODE).size).toBe(128);
    for (const c of DECODER_VARICODE) {
      expect(c).toMatch(/^1([01]*1)?$/);
      expect(c.includes('00')).toBe(false);
    }
    // Worked examples from the description's text: space is "1", "e" is "11".
    expect(DECODER_VARICODE[32]).toBe('1');
    expect(DECODER_VARICODE['e'.charCodeAt(0)]).toBe('11');
  });
});

describe('psk31: decoding', () => {
  for (const rate of [31, 63, 125]) {
    it(`decodes clean BPSK${rate} at 1000 Hz exactly`, () => {
      const { pcm } = bpsk31(TEXT, { rate, audioHz: 1000, leadS: 0.3, tailS: 3 });
      const d = createDecoder({ rateHz: RATE, settings: { rate, audioHz: 1000, freqHz: 14_070_000 } });
      feed(d, pcm);
      d.process(new Float32Array(RATE * 3), RATE, STREAM_START + 1e6);
      expect(textOf(d)).toBe(TEXT);
      const row = d.snapshot().list.rows[0];
      expect(row.rate).toBe(rate);
      expect(row.freqHz).toBe(14_070_000);
      expect(Math.abs(row.audioHz - 1000)).toBeLessThanOrEqual(3);
      expect(row.atMs).toBeGreaterThanOrEqual(STREAM_START);
    });
  }

  it('LF ends a row; rows carry the stream time', () => {
    const { pcm } = bpsk31('first line\nsecond line', { rate: 31, leadS: 0.2, tailS: 3 });
    const d = createDecoder({ rateHz: RATE, settings: {} });
    feed(d, pcm);
    const rows = d.snapshot().list.rows;
    expect(rows.map(r => r.text)).toEqual(['first line', 'second line']);
    expect(rows[1].atMs).toBeGreaterThan(rows[0].atMs);
  });

  it('follows the audio offset setting (1500 Hz) and an AFC start offset of ±20 Hz', () => {
    for (const off of [-20, 20]) {
      const { pcm } = bpsk31(TEXT, { rate: 31, audioHz: 1500, freqOffsetHz: off, leadS: 0.2, tailS: 2 });
      const d = createDecoder({ rateHz: RATE, settings: { rate: 31, audioHz: 1500 } });
      feed(d, pcm);
      const got = textOf(d);
      expect(editDistance(got, TEXT) / TEXT.length).toBeLessThanOrEqual(0.02);
      expect(Math.abs(d.stats().afcHz - off)).toBeLessThanOrEqual(2);
    }
  });

  it('CER ≤ 2 % at −5 dB SNR in 2.5 kHz with a ±20 Hz start offset (AFC), five seeds each side', () => {
    const results = [];
    for (const off of [-20, 20]) {
      for (let seed = 1; seed <= 5; seed++) {
        const { pcm } = bpsk31(TEXT, { rate: 31, audioHz: 1000, freqOffsetHz: off, leadS: 0.3, tailS: 2, amplitude: 0.5 });
        addAudioNoise(pcm, { snrDb: -5, bandHz: 2500, rateHz: RATE, refPower: 0.125, seed: seed * 7 + (off > 0 ? 1 : 0) });
        const d = createDecoder({ rateHz: RATE, settings: { rate: 31, audioHz: 1000 } });
        feed(d, pcm);
        results.push(editDistance(textOf(d), TEXT) / TEXT.length);
      }
    }
    globalThis.__psk31Cer = results;
    process.stdout.write(`psk31 CER ${results.map(r => r.toFixed(3)).join(" ")}\n`);
    const mean = results.reduce((a, b) => a + b, 0) / results.length;
    expect(mean).toBeLessThanOrEqual(0.02);
    for (const r of results) expect(r).toBeLessThanOrEqual(0.05);
  }, 60_000);

  it('60 s of noise gives no row', () => {
    const d = createDecoder({ rateHz: RATE, settings: { rate: 31, audioHz: 1000 } });
    const g = gaussianSource(3);
    const pcm = new Float32Array(RATE * 60);
    for (let i = 0; i < pcm.length; i++) pcm[i] = 0.3 * g();
    feed(d, pcm);
    expect(d.snapshot()?.list?.rows ?? []).toEqual([]);
    expect(d.stats().messages).toBe(0);
  }, 30_000);

  it('seeded bit-flip and truncation fuzz never throws', () => {
    const { pcm } = bpsk31(TEXT, { rate: 63, leadS: 0.1 });
    const g = gaussianSource(9);
    const d = createDecoder({ rateHz: RATE, settings: { rate: 63 } });
    for (let round = 0; round < 40; round++) {
      const len = Math.floor(Math.abs(g()) * 900);
      const start = Math.floor(Math.abs(g()) * (pcm.length - len - 1));
      const block = pcm.slice(start, start + len);
      for (let i = 0; i < block.length; i += 37) block[i] = -block[i] * 3;
      if (round % 7 === 0) block.fill(Number.NaN);
      expect(() => d.process(block, RATE, STREAM_START + round * 20)).not.toThrow();
    }
    expect(() => d.process(new Float32Array(0), RATE, STREAM_START)).not.toThrow();
    // A NaN block does not poison the decoder: a clean signal still decodes.
    d.reset();
    feed(d, bpsk31('after fuzz', { rate: 63, leadS: 0.2, tailS: 3 }).pcm, STREAM_START + 1e5);
    expect(textOf(d)).toBe('after fuzz');
  });

  it('a rate or audio offset change from setSettings takes effect; reset clears rows but not the count', () => {
    const d = createDecoder({ rateHz: RATE, settings: { rate: 31 } });
    d.setSettings({ rate: 125, audioHz: 1200, freqHz: 7_040_000 });
    feed(d, bpsk31('ABC fast', { rate: 125, audioHz: 1200, leadS: 0.2, tailS: 3 }).pcm);
    expect(textOf(d)).toBe('ABC fast');
    expect(d.snapshot().list.rows[0].freqHz).toBe(7_040_000);
    const n = d.stats().messages;
    expect(n).toBe(1);
    d.reset();
    expect(d.snapshot().list.rows).toEqual([]);
    expect(d.stats().messages).toBe(n);
  });
});

describe('psk31: CPU', () => {
  it('psk31 ≤ 0.03× of one NFM VFO', () => {
    const { pcm } = bpsk31('the quick brown fox jumps over the lazy dog '.repeat(3), { rate: 31 });
    const second = pcm.subarray(0, RATE);
    const blocks = [];
    for (let i = 0; i < second.length; i += CHUNK) blocks.push(second.slice(i, i + CHUNK));
    const d = createDecoder({ rateHz: RATE, settings: { rate: 31 } });
    let at = STREAM_START;
    const ratio = bestRatio(() => { for (const b of blocks) d.process(b, RATE, (at += 6.83)); }, nfmBaseline());
    globalThis.__budgets = { ...globalThis.__budgets, B39psk31: ratio };
    process.stdout.write(`psk31 ${ratio.toFixed(4)}x\n`);
    expect(ratio).toBeLessThanOrEqual(0.03);
  }, 60_000);
});
