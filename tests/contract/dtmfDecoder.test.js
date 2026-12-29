// App code (not a port). The `dtmf` decoder through the decoder contract: the L0 production
// entry, on two bursts of Q.23 digits at 48 kHz (own generator:
// two sines per digit plus seeded noise, nothing from src/sdr/decoders).
import { describe, expect, it } from 'vitest';
import { describeDecoderContract } from './decoder.contract.js';
import { legalRules } from '@/sdr/decoders/legal.js';
import { exportOutput } from '@/sdr/decoders/exports.js';
import { loadProductRegistry } from '../unit/helpers/decoderRegistry.js';

const RATE = 48_000;
const LOW = [697, 770, 852, 941];
const HIGH = [1209, 1336, 1477, 1633];
const KEYS = '123A456B789C*0#D';

function bursts() {
  let s = 7;
  const noise = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296 - 0.5) * 0.02;
  const parts = [];
  for (const text of ['0123', '#*9']) {
    parts.push(new Float32Array(0.3 * RATE));
    for (const ch of text) {
      const k = KEYS.indexOf(ch);
      const tone = new Float32Array(0.07 * RATE);
      for (let n = 0; n < tone.length; n++) tone[n] = 0.2 * (Math.sin((2 * Math.PI * LOW[k >> 2] * n) / RATE) + Math.sin((2 * Math.PI * HIGH[k & 3] * n) / RATE));
      parts.push(tone, new Float32Array(0.06 * RATE));
    }
    parts.push(new Float32Array(1.8 * RATE));
  }
  const all = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    all.set(p, at);
    at += p.length;
  }
  for (let i = 0; i < all.length; i++) all[i] += noise();
  const blocks = [];
  for (let i = 0; i < all.length; i += 328) blocks.push(all.subarray(i, i + 328));
  return blocks;
}

const { decoderById } = await loadProductRegistry();
const entry = decoderById('dtmf');

describeDecoderContract('dtmf', { entry, rateHz: RATE, decodes: true, streamTime: true, settings: { freqHz: 145_500_000 }, blocks: bursts });

describe('dtmf entry', () => {
  it('is the L0 main-thread audio entry exporting CSV and JSON', () => {
    expect(entry).toMatchObject({ legalClass: 'L0', runsIn: 'main', exports: ['csv', 'json'], views: ['list'], needs: { tap: 'audio', rateHz: RATE } });
    expect(legalRules(entry)).toEqual({ persist: true, export: true, bridge: false, notice: true });
  });

  it('rows carry the frozen shape', async () => {
    const { createDecoder } = await entry.load();
    const d = createDecoder({ rateHz: RATE, settings: { freqHz: 145_500_000 }, now: () => 0 });
    let at = 1_800_000_000_000;
    for (const b of bursts()) {
      d.process(b, RATE, at);
      at += (b.length * 1000) / RATE;
    }
    const rows = d.snapshot().list.rows;
    expect(rows.map(r => r.text)).toEqual(['0123', '#*9']);
    for (const row of rows) for (const key of ['key', 'atMs', 'freqHz', 'text', 'digits', 'durationMs']) expect(row).toHaveProperty(key);
    // The decoded digits leave as CSV and JSON.
    const output = { id: 'dtmf', legalClass: entry.legalClass, status: 'decoding', view: d.snapshot(), atMs: 0 };
    for (const format of entry.exports) {
      const res = exportOutput(output, format);
      expect(res.ok, format).toBe(true);
      const text = await res.blob.text();
      for (const row of rows) expect(text, format).toContain(row.text);
    }
  });
});
