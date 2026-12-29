// App code (not a port). The ADC overload counter (hardware
// finding 4: the manual 38.6 dB default clipped 74 % of the samples next to
// a strong FM station and the app showed nothing). A sample is clipped when
// its I or Q byte sits on a converter rail (cu8 0 or 255); the source
// reports the clipped share of the last 2 s of stream as
// getStats().clippedFraction, which the service publishes as health.clipped.
import { describe, expect, it } from 'vitest';
import { ClipMeter, IQConverter } from '@/sdr/dsp/converters.js';
import { RtlSdrSource } from '@/sdr/sources/rtlsdr/RtlSdrSource.js';

// n IQ pairs, `clipped` of them on a rail (I, Q or both, in turn), the rest mid-scale.
function block(n, clipped) {
  const data = new Uint8Array(n * 2).fill(0x80);
  for (let k = 0; k < clipped; k++) {
    const at = Math.floor((k * n) / clipped) * 2;
    if (k % 3 === 0) data[at] = 0;
    else if (k % 3 === 1) data[at + 1] = 255;
    else { data[at] = 255; data[at + 1] = 0; }
  }
  return data;
}

describe('IQConverter counts the samples on a rail', () => {
  it('should count a pair once when I, Q or both sit at 0 or 255, and nothing else', () => {
    const converter = new IQConverter();
    converter.convert(block(1000, 90));
    expect(converter.clipped).toBe(90);
    const near = new Uint8Array([1, 254, 254, 1, 0x80, 0x80]);
    converter.convert(near);
    expect(converter.clipped).toBe(0);
    converter.convert(new Uint8Array([0, 0, 255, 255, 0x80, 0]));
    expect(converter.clipped).toBe(3);
  });

  it('should still convert exactly as before', () => {
    const { I, Q } = new IQConverter().convert(new Uint8Array([0, 255, 128, 127]));
    expect(Array.from(I)).toEqual([-127.5 / 128, 0.5 / 128]);
    expect(Array.from(Q)).toEqual([127.5 / 128, -0.5 / 128]);
  });
});

describe('ClipMeter: the clipped share of the last 2 s of stream', () => {
  it('should be null before any sample, and the share over what it holds', () => {
    const meter = new ClipMeter();
    expect(meter.fraction()).toBeNull();
    meter.add(1000, 100, 1_000_000);
    meter.add(1000, 0, 1_000_000);
    expect(meter.fraction()).toBeCloseTo(0.05, 10);
  });

  it('should forget blocks older than 2 s of stream at the current rate', () => {
    const meter = new ClipMeter();
    // 1 s fully clipped, then 2 s clean at 1 MS/s: the clipped second is out.
    for (let k = 0; k < 10; k++) meter.add(100_000, 100_000, 1_000_000);
    for (let k = 0; k < 20; k++) meter.add(100_000, 0, 1_000_000);
    expect(meter.fraction()).toBe(0);
    // Half a second clipped of the last two.
    for (let k = 0; k < 5; k++) meter.add(100_000, 100_000, 1_000_000);
    expect(meter.fraction()).toBeCloseTo(0.25, 10);
  });

  it('should start over when the rate changes (another stream), and on reset()', () => {
    const meter = new ClipMeter();
    meter.add(1000, 1000, 2_400_000);
    meter.add(1000, 0, 1_024_000);
    expect(meter.fraction()).toBe(0);
    meter.add(1000, 1000, 1_024_000);
    meter.reset();
    expect(meter.fraction()).toBeNull();
  });

  it('should allocate nothing per block', () => {
    const meter = new ClipMeter();
    const before = meter.blocks;
    for (let k = 0; k < 5000; k++) meter.add(32_768, k % 7, 2_400_000);
    expect(meter.blocks).toBe(before);
    expect(meter.fraction()).toBeGreaterThan(0);
  });
});

describe('RtlSdrSource.getStats().clippedFraction', () => {
  it('should report the clipped share of the blocks it streamed, beside the transfer stats', () => {
    const source = new RtlSdrSource({ sampleRate: 2_400_000, frequency: 100_000_000 });
    source.setSpectrumEnabled(false);
    source.device = { getDetailedTransferStats: () => ({ totalTransfers: 7, droppedTransfers: 0, totalBytes: 1, controlEpoch: 0 }) };
    source.processSampleBlock({ data: block(32_768, 32_768 * 0.74), frequency: 100_000_000, sampleRate: 2_400_000 });
    source.processSampleBlock({ data: block(32_768, 0), frequency: 100_000_000, sampleRate: 2_400_000 });
    const stats = source.getStats();
    expect(stats).toMatchObject({ totalTransfers: 7 });
    expect(stats.clippedFraction).toBeCloseTo(0.37, 3);
  });
});
