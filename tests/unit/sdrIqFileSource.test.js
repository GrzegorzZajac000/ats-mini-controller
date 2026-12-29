// App code, written for ATS Mini Controller (2026).
//
// The IQ file source on a fake clock: pacing at every speed, the backlog given up past the lag limit,
// seek on frame boundaries, loop, one end, pause tokens, the read-ahead
// bound, one error for a failed read, and a structural playback event.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSource, probeIqFile } from '@/sdr/sources/file/load.js';
import { IQ_BLOCK_MS, IQ_MAX_LAG_BLOCKS, blockFramesFor } from '@/sdr/sources/file/IqFileSource.js';
import { ENCODE, carriers, rawFile, wavBytes, fileOf } from './helpers/iqFileFixtures.js';

const FAKED = ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance', 'Date'];
const RATE = 250_000;

async function sleep(ms) {
  for (let i = 0; i < ms; i++) await vi.advanceTimersByTimeAsync(1);
}
async function settle(promise) {
  let done = false;
  let value;
  let error;
  promise.then(v => { done = true; value = v; }, e => { done = true; error = e; });
  for (let i = 0; i < 5000 && !done; i++) await vi.advanceTimersByTimeAsync(1);
  if (!done) throw new Error('did not settle');
  if (error) throw error;
  return value;
}

/** A cu8 WAV whose sample n carries n (mod 256) in I, so the frame index can be read back. */
function countingWav(frames, rate = RATE) {
  const data = new Uint8Array(frames * 2);
  for (let n = 0; n < frames; n++) { data[2 * n] = n % 256; data[2 * n + 1] = Math.floor(n / 256) % 256; }
  return fileOf(wavBytes({ format: 'cu8', rate, data }), 'count.wav');
}
const frameOf = (I, Q, i) => Math.round(I[i] * 128 + 127.5) + 256 * Math.round(Q[i] * 128 + 127.5);

async function open(file, options = {}) {
  const result = await probeIqFile([file]);
  expect(result.ok).toBe(true);
  const source = createSource({ probe: result.probe, sampleRate: result.probe.sampleRate ?? RATE, centreHz: 145e6, ...options });
  const events = [];
  source.addEventListener('radio', event => {
    const d = event.detail;
    events.push({ ...d, t: performance.now(), n: d.type === 'samples' ? d.I.length : 0, first: d.type === 'samples' ? frameOf(d.I, d.Q, 0) : null });
  });
  const of = type => events.filter(e => e.type === type);
  return { source, events, of, probe: result.probe };
}

describe('IqFileSource', () => {
  beforeEach(() => vi.useFakeTimers({ toFake: FAKED, now: 1_000_000 }));
  afterEach(() => vi.useRealTimers());

  it('a block is about 64 ms of file time, at most 65 536 frames, a power of two', () => {
    expect(blockFramesFor(48_000)).toBe(4096);
    expect(blockFramesFor(250_000)).toBe(16_384);
    expect(blockFramesFor(1_024_000)).toBe(65_536);
    expect(blockFramesFor(3_200_000)).toBe(65_536);
    expect(IQ_BLOCK_MS).toBe(64);
    expect(IQ_MAX_LAG_BLOCKS).toBe(4);
  });

  for (const speed of [0.5, 1, 2, 4]) {
    it(`paces at the file rate × ${speed} within 2 % over 1 s of file time`, async () => {
      const { source, of } = await open(countingWav(RATE * 6));
      await settle(source.start());
      if (speed !== 1) await settle(source.setSpeed(speed));
      await sleep(300);
      const first = of('samples').at(-1);
      await sleep(Math.ceil(1200 / speed));
      const after = of('samples').filter(e => e.t > first.t);
      const span = after.at(-1).t - first.t;
      expect(span * speed).toBeGreaterThanOrEqual(1000);
      const measured = (after.reduce((s, e) => s + e.n, 0) / span) * 1000;
      expect(Math.abs(measured / (RATE * speed) - 1), `${measured}`).toBeLessThan(0.02);
      // Contiguous frames, block after block.
      const all = of('samples');
      for (let i = 1; i < all.length; i++) expect(all[i].first).toBe((all[i - 1].first + all[i - 1].n) % 65536);
      await settle(source.stop());
    }, 20_000);
  }

  it('a tick late by more than the lag limit gives the backlog up (no burst)', async () => {
    let skew = 0;
    const now = () => performance.now() + skew;
    const { source, of } = await open(countingWav(RATE * 6), { now });
    await settle(source.start());
    await sleep(200);
    const before = of('samples').length;
    skew += 5000; // the tab slept for 5 s
    await sleep(1);
    await sleep(30);
    // One block for the late tick, not 5 s worth (~76 blocks).
    expect(of('samples').length - before).toBeLessThanOrEqual(2);
    // And the clock starts over from the late tick: the next 300 ms carry
    // 300 ms of file time (16 384-frame blocks of 65.5 ms at 250 kS/s), not
    // the backlog drained back to back.
    const resumed = of('samples').length;
    await sleep(300);
    const frames = of('samples').slice(resumed).reduce((sum, e) => sum + e.n, 0);
    expect(frames).toBeLessThanOrEqual(RATE * 0.3 + 2 * 16_384);
    await settle(source.stop());
  });

  it('seek lands on a frame boundary, clamped to [0, duration); 0, mid and past the end', async () => {
    const frames = RATE * 2;
    const { source, of } = await open(countingWav(frames));
    await settle(source.start());
    await sleep(100);
    const count = of('samples').length;
    const at = source.seek(0.5000013);
    expect(at * RATE).toBe(Math.round(0.5000013 * RATE));
    await sleep(80);
    const next = of('samples')[count];
    expect(next.first).toBe(Math.round(0.5000013 * RATE) % 65536);
    expect(source.seek(99)).toBe((frames - 1) / RATE);
    expect(source.seek(-3)).toBe(0);
    expect(of('playback').filter(e => e.cause === 'seek')).toHaveLength(3);
    await settle(source.stop());
  });

  it('without loop the end comes once: parked, still running, no more samples; Play restarts from 0', async () => {
    const { source, of } = await open(countingWav(RATE));
    await settle(source.start());
    await sleep(1300);
    const ends = of('playback').filter(e => e.cause === 'end');
    expect(ends).toHaveLength(1);
    expect(ends[0].state).toMatchObject({ playing: false, ended: true, durationSec: 1 });
    expect(source.isRunning()).toBe(true);
    const total = of('samples').reduce((s, e) => s + e.n, 0);
    expect(total).toBe(RATE);
    await sleep(500);
    expect(of('samples').reduce((s, e) => s + e.n, 0)).toBe(RATE);
    expect(of('playback').filter(e => e.cause === 'end')).toHaveLength(1);
    expect(source.play()).toBe(true);
    await sleep(20);
    expect(of('samples').at(-1).first).toBe(0);
    expect(source.playbackState()).toMatchObject({ playing: true, ended: false });
    await settle(source.stop());
  });

  it('with loop it wraps to frame 0: a wrap event before the next pass, frame count continuous', async () => {
    const frames = 40_000;
    const { source, events, of } = await open(countingWav(frames));
    source.setLoop(true);
    await settle(source.start());
    await sleep(500);
    const wrap = events.findIndex(e => e.type === 'playback' && e.cause === 'wrap');
    expect(wrap).toBeGreaterThan(0);
    const afterWrap = events.slice(wrap + 1).find(e => e.type === 'samples');
    expect(afterWrap.first).toBe(0);
    const beforeWrap = events.slice(0, wrap).filter(e => e.type === 'samples').reduce((s, e) => s + e.n, 0);
    expect(beforeWrap).toBe(frames);
    expect(of('playback').filter(e => e.cause === 'end')).toEqual([]);
    await settle(source.stop());
  });

  it('pause holds the position and keeps the session; play resumes where it stopped', async () => {
    const { source, of } = await open(countingWav(RATE * 4));
    await settle(source.start());
    await sleep(200);
    expect(source.pause()).toBe(true);
    const n = of('samples').reduce((s, e) => s + e.n, 0);
    await sleep(500);
    expect(of('samples').reduce((s, e) => s + e.n, 0)).toBe(n);
    expect(source.isRunning()).toBe(true);
    expect(source.playbackState()).toMatchObject({ playing: false, ended: false, positionSec: n / RATE });
    source.play();
    await sleep(10);
    expect(of('samples').at(-1).first).toBe(n % 65536);
    await settle(source.stop());
  });

  it('pause tokens park the stream; the file position does not run on meanwhile', async () => {
    const { source, of } = await open(countingWav(RATE * 4));
    await settle(source.start());
    await sleep(150);
    const token = source.pauseStreaming();
    expect(await settle(source.whenParked())).toBe(true);
    const n = of('samples').reduce((s, e) => s + e.n, 0);
    await sleep(400);
    expect(of('samples').reduce((s, e) => s + e.n, 0)).toBe(n);
    source.resumeStreaming(token);
    await sleep(10);
    expect(of('samples').at(-1).first).toBe(n % 65536);
    await settle(source.stop());
  });

  it('read-ahead never holds more than three blocks', async () => {
    const file = countingWav(RATE * 4);
    const slice = file.slice.bind(file);
    const reads = [];
    vi.spyOn(file, 'slice').mockImplementation((a, b) => {
      const blob = slice(a, b);
      return { arrayBuffer: () => { const r = { a, done: false }; reads.push(r); return blob.arrayBuffer().then(x => { r.done = true; return x; }); } };
    });
    const { source, of } = await open(file);
    reads.length = 0;
    await settle(source.start());
    let most = 0;
    for (let i = 0; i < 80; i++) {
      await sleep(10);
      // Blocks requested and not yet emitted.
      const held = new Set(reads.map(r => r.a)).size - of('samples').length;
      most = Math.max(most, held, source.readAhead());
    }
    expect(most).toBeGreaterThanOrEqual(1);
    expect(most).toBeLessThanOrEqual(3);
    await settle(source.stop());
  });

  it('a failed read emits ONE error (transfer, unreadable), then stopped', async () => {
    const file = countingWav(RATE * 4);
    const slice = file.slice.bind(file);
    let fail = false;
    vi.spyOn(file, 'slice').mockImplementation((a, b) => ({
      arrayBuffer: () => (fail ? Promise.reject(new DOMException('moved', 'NotReadableError')) : slice(a, b).arrayBuffer()),
    }));
    const { source, of } = await open(file);
    await settle(source.start());
    await sleep(50);
    fail = true;
    await sleep(800);
    expect(of('error')).toHaveLength(1);
    expect(of('error')[0].error).toMatchObject({ name: 'SourceError', code: 'transfer', detail: 'unreadable' });
    expect(of('error')[0].error.cause).toBeInstanceOf(DOMException);
    expect(of('stopped')).toHaveLength(1);
    expect(source.isRunning()).toBe(false);
  });

  it('a first read that fails rejects start() itself', async () => {
    const file = countingWav(RATE);
    const { source, of } = await open(file);
    vi.spyOn(file, 'slice').mockImplementation(() => ({ arrayBuffer: () => Promise.reject(new Error('gone')) }));
    await expect(settle(source.start())).rejects.toMatchObject({ code: 'transfer', detail: 'unreadable' });
    expect(source.isRunning()).toBe(false);
    expect(of('error')).toEqual([]);
  });

  it('stop() while start() still reads the first block: start rejects closed and nothing plays', async () => {
    const file = countingWav(RATE);
    const { source, of } = await open(file);
    const real = file.slice.bind(file);
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    vi.spyOn(file, 'slice').mockImplementation((a, b) => ({ arrayBuffer: async () => { await gate; return real(a, b).arrayBuffer(); } }));
    const starting = source.start();
    starting.catch(() => {});
    await settle(source.stop());
    release();
    await expect(settle(starting)).rejects.toMatchObject({ name: 'SourceError', code: 'closed' });
    await sleep(300);
    expect(source.isRunning()).toBe(false);
    expect(of('samples')).toEqual([]);
    expect(of('started')).toEqual([]);
  });

  it('no tuning, the file rate only, no stats, no gain', async () => {
    const { source } = await open(countingWav(RATE));
    await expect(source.setFrequency(145e6)).rejects.toMatchObject({ code: 'unsupported' });
    expect(source.getFrequency()).toBe(145e6);
    expect(await source.setSampleRate(RATE)).toBe(RATE);
    await expect(source.setSampleRate(RATE * 2)).rejects.toMatchObject({ code: 'invalid' });
    expect(source.getSampleRate()).toBe(RATE);
    expect(source.getStats()).toBeNull();
    await expect(source.setGain(10)).rejects.toMatchObject({ code: 'unsupported' });
    await expect(source.setSpeed(3)).rejects.toMatchObject({ code: 'invalid' });
    const { probe } = await probeIqFile([countingWav(1000)]);
    expect(() => createSource({ probe, sampleRate: 4e6 })).toThrow(expect.objectContaining({ code: 'invalid' }));
    expect(() => createSource({ probe, sampleRate: RATE, sampleFormat: 'cu16' })).toThrow(expect.objectContaining({ code: 'invalid' }));
  });

  it('playback events are structural: none per block', async () => {
    const { source, of } = await open(countingWav(RATE * 4));
    await settle(source.start());
    await sleep(1000);
    expect(of('samples').length).toBeGreaterThan(10);
    expect(of('playback').map(e => e.cause)).toEqual(['start']);
    source.pause();
    source.play();
    source.setLoop(true);
    await settle(source.setSpeed(2));
    expect(of('playback').map(e => e.cause)).toEqual(['start', 'pause', 'play', 'loop', 'speed']);
    expect(of('playback').at(-1).state).toMatchObject({ playing: true, loop: true, speed: 2, durationSec: 4 });
    await settle(source.stop());
  });

  it('setCentreHz relabels the band: capabilities follow, nothing re-read', async () => {
    const { source } = await open(countingWav(RATE));
    const before = source.capabilities;
    expect(before.ranges[0]).toEqual({ fromHz: 145e6 - RATE / 2, toHz: 145e6 + RATE / 2 });
    source.setCentreHz(100e6);
    expect(source.getFrequency()).toBe(100e6);
    expect(source.capabilities.ranges[0]).toEqual({ fromHz: 100e6 - RATE / 2, toHz: 100e6 + RATE / 2 });
    expect(source.capabilities.label).toBe('count.wav');
  });

  it('converts every native format (a cs16 file decodes on the 1/32768 grid)', async () => {
    const { I, Q } = carriers({ frames: 5000, rate: RATE });
    const file = new File([ENCODE.cs16(I, Q)], 'a.cs16');
    const { source, of } = await open(file, { sampleRate: RATE });
    await settle(source.start());
    await sleep(30);
    const block = of('samples')[0];
    for (let i = 0; i < 50; i++) expect(block.I[i] * 32768).toBe(Math.round(I[i] * 32768));
    expect(rawFile).toBeTypeOf('function');
    await settle(source.stop());
  });
});
