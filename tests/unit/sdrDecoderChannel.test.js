// App code (not a port). The hidden IQ channel.
import { describe, expect, it } from 'vitest';
import { DecoderChannel } from '@/sdr/decoders/DecoderChannel.js';
import { BLOCK, blocks, captureSecond, countAllocations } from './helpers/decoderBudget.js';

const RATE = 2_400_000;

function run(channel, signal) {
  const I = [];
  const Q = [];
  let rate = 0;
  blocks(signal, (bi, bq) => {
    const out = channel.process(bi, bq);
    I.push(...out.I);
    Q.push(...out.Q);
    rate = out.rate;
  });
  return { I, Q, rate };
}

const power = ({ I, Q }, from = 2000) => {
  let p = 0;
  for (let i = from; i < I.length; i++) p += I[i] * I[i] + Q[i] * Q[i];
  return p / (I.length - from);
};

describe('DecoderChannel', () => {
  it('a tone at +300 kHz comes out at DC at 48 kS/s, within 1 Hz', () => {
    const channel = new DecoderChannel({ sampleRate: RATE, offsetHz: 300_000, outRateHz: 48_000 });
    const out = run(channel, captureSecond({ rate: RATE, seconds: 0.5, tones: [{ offsetHz: 300_000, dbfs: -20 }] }));
    expect(out.rate).toBe(48_000);
    let re = 0;
    let im = 0;
    for (let i = 2001; i < out.I.length; i++) {
      re += out.I[i] * out.I[i - 1] + out.Q[i] * out.Q[i - 1];
      im += out.Q[i] * out.I[i - 1] - out.I[i] * out.Q[i - 1];
    }
    const hz = (Math.atan2(im, re) * out.rate) / (2 * Math.PI);
    expect(Math.abs(hz)).toBeLessThan(1);
    expect(10 * Math.log10(power(out))).toBeGreaterThan(-23);
  });

  it('rejects a tone at +400 kHz by at least 50 dB', () => {
    const on = run(new DecoderChannel({ sampleRate: RATE, offsetHz: 300_000, outRateHz: 48_000 }),
      captureSecond({ rate: RATE, seconds: 0.5, tones: [{ offsetHz: 300_000, dbfs: -20 }] }));
    const off = run(new DecoderChannel({ sampleRate: RATE, offsetHz: 300_000, outRateHz: 48_000 }),
      { ...captureSecond({ rate: RATE, seconds: 0.5, tones: [{ offsetHz: 400_000, dbfs: -20 }] }) });
    // The noise of the generator sits under both: what counts is the tone gone.
    expect(10 * Math.log10(power(on) / power(off))).toBeGreaterThanOrEqual(50);
  });

  it('allocates nothing after the first block', () => {
    const channel = new DecoderChannel({ sampleRate: RATE, offsetHz: 300_000, outRateHz: 48_000 });
    const sig = captureSecond({ rate: RATE, seconds: 0.1 });
    const I = sig.I.subarray(0, BLOCK);
    const Q = sig.Q.subarray(0, BLOCK);
    expect(countAllocations(() => channel.process(I, Q))).toBeGreaterThan(0);
    expect(countAllocations(() => { for (let i = 0; i < 10; i++) channel.process(I, Q); })).toBe(0);
  });

  it('an offset change rebuilds only the shifter step; a rate change the decimator', () => {
    const channel = new DecoderChannel({ sampleRate: RATE, offsetHz: 300_000, outRateHz: 48_000 });
    const decimator = channel.decimator;
    const shifter = channel.shifter;
    channel.setOffset(-200_000);
    expect(channel.decimator).toBe(decimator);
    expect(channel.shifter).toBe(shifter);
    channel.setSampleRate(2_400_000);
    expect(channel.decimator).toBe(decimator);
    channel.setSampleRate(1_024_000);
    expect(channel.decimator).not.toBe(decimator);
    expect(channel.shifter).toBe(shifter);
    // 1 024 000 / 48 000 = 21.3 → factor 21: never below the rate asked for.
    expect(channel.rate).toBeCloseTo(1_024_000 / 21, 6);
    expect(channel.rate).toBeGreaterThanOrEqual(48_000);
  });
});
