// App code (not a port).
// Written from the textbook OOK line codes (PWM). The `ism` decoder through
// the decoder contract: the L0
// main-thread iq entry on a test-side PWM burst.
import { describe, expect, it } from 'vitest';
import { describeDecoderContract } from './decoder.contract.js';
import { legalRules } from '@/sdr/decoders/legal.js';
import { decoderById } from '@/sdr/decoders/registry.js';

const RATE = 250_000;
const entry = decoderById('ism');

/** Three 24-bit PWM bursts (500 / 1000 µs marks in a 1500 µs period), 20 ms apart, at 20 kHz offset, as 4096-sample blocks. */
function blocks() {
  const us = [];
  for (let r = 0; r < 3; r++) {
    us.push([0, 2_000]);
    for (let k = 0; k < 24; k++) {
      const m = (k * 7 + r) % 3 === 0 ? 1_000 : 500;
      us.push([1, m], [0, 1_500 - m]);
    }
    us.push([0, 18_000]);
  }
  const n = Math.round(us.reduce((a, [, d]) => a + d, 0) * RATE / 1e6);
  const I = new Float32Array(n);
  const Q = new Float32Array(n);
  let at = 0;
  for (const [on, d] of us) {
    const len = Math.round(d * RATE / 1e6);
    for (let k = 0; k < len; k++, at++) {
      const ph = (2 * Math.PI * 20_000 * at) / RATE;
      I[at] = on ? Math.cos(ph) : 0.01 * Math.sin(at * 7.1);
      Q[at] = on ? Math.sin(ph) : 0.01 * Math.cos(at * 3.3);
    }
  }
  const out = [];
  for (let k = 0; k < n; k += 4_096) out.push({ I: I.subarray(k, k + 4_096), Q: Q.subarray(k, k + 4_096) });
  return out;
}

describeDecoderContract('ism', {
  entry,
  rateHz: RATE,
  decodes: true,
  streamTime: true,
  settings: { freqHz: 433_920_000 },
  blocks,
});

describe('ism entry', () => {
  it('is the L0 main-thread iq entry with list + pulses, csv and json', () => {
    expect(entry).toMatchObject({ family: 'ism', legalClass: 'L0', runsIn: 'main', views: ['list', 'pulses'], exports: ['csv', 'json'] });
    expect(legalRules(entry)).toMatchObject({ export: true });
  });
});
