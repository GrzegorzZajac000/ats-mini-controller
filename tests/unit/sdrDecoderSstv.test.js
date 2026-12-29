// App code (not a port). The SSTV decoder adapter: a Martin M2 picture at 48 kHz in VFO-loop blocks fills one RGBA
// buffer row by row; the buffer is append-only (a row below `lines` never
// changes between snapshots); a second picture gets a new buffer and the
// drop in `lines` says so; meta carries the mode, the stream time and the
// VFO; the fixed-mode setting reaches the decoder.
import { describe, expect, it } from 'vitest';
import { createDecoder } from '@/sdr/decoders/sstv/decoder.js';
import { AUDIO_RATE, STREAM_START, cut, feed, sstvAudio } from './helpers/decoderAudio.js';

const make = (settings = {}) => createDecoder({ rateHz: AUDIO_RATE, settings: { freqHz: 14_230_000, ...settings }, now: () => 1 });
const { pcm, mode, rgb } = sstvAudio('MARTIN_M2');
const blocks = cut(pcm);

function mae(image) {
  let sum = 0;
  let n = 0;
  for (let y = 0; y < image.height; y++) {
    for (let x = 4; x < image.width - 4; x++) {
      for (let c = 0; c < 3; c++) {
        sum += Math.abs(image.rgba[(y * image.width + x) * 4 + c] - rgb[(y * image.width + x) * 3 + c]);
        n += 1;
      }
    }
  }
  return sum / n;
}

describe('the SSTV adapter', () => {
  it('decodes the picture into one append-only RGBA buffer, with the meta', () => {
    const d = make();
    const half = Math.floor(blocks.length / 2);
    feed(d, blocks.slice(0, half));
    const a = d.snapshot();
    expect(a.image).toMatchObject({ width: mode.width, height: mode.height });
    expect(a.image.lines).toBeGreaterThan(10);
    expect(a.image.lines).toBeLessThan(mode.height);
    const rows = a.image.lines;
    const head = a.image.rgba.slice(0, rows * mode.width * 4);
    feed(d, blocks.slice(half), STREAM_START + (half * blocks[0].length * 1000) / AUDIO_RATE);
    const b = d.snapshot();
    expect(b).not.toBe(a);
    expect(b.image.rgba).toBe(a.image.rgba);
    expect(Array.from(b.image.rgba.subarray(0, head.length))).toEqual(Array.from(head));
    expect(b.image.lines).toBe(mode.height);
    expect(b.image.meta).toEqual({ mode: 'Martin M2', startedAt: expect.any(Number), freqHz: 14_230_000 });
    expect(b.image.meta.startedAt).toBeGreaterThanOrEqual(STREAM_START);
    expect(b.image.meta.startedAt).toBeLessThan(STREAM_START + 5_000);
    expect(mae(b.image)).toBeLessThanOrEqual(12);
    expect(d.stats().messages).toBe(mode.height);
    expect(d.snapshot()).toBe(b);
  }, 60_000);

  it('a second picture gets a new buffer and starts from line 0', () => {
    const d = make();
    const end = feed(d, blocks);
    const first = d.snapshot().image;
    feed(d, blocks.slice(0, Math.floor(blocks.length / 3)), end);
    const second = d.snapshot().image;
    expect(second.rgba).not.toBe(first.rgba);
    expect(second.lines).toBeLessThan(first.lines);
    expect(first.lines).toBe(mode.height);
  }, 60_000);

  it('the mode setting reaches the decoder (fixedModeKey); reset clears the picture', () => {
    const d = make({ mode: 'SCOTTIE_S1' });
    const seen = [];
    d.setSettings({ mode: 'auto' });
    d.setSettings({ mode: 'MARTIN_M2' });
    feed(d, blocks.slice(0, 2000));
    seen.push(d.snapshot()?.image?.lines ?? 0);
    expect(seen[0]).toBeGreaterThan(0);
    d.reset();
    expect(d.snapshot()).toBeNull();
  }, 60_000);
});
