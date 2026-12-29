// App code (not a port). The clean audio tap FT8 and FT4 read: the SSB
// demodulator's output before AGC, noise reduction and the squelch, at the
// channel's audio rate, and nothing while no run wants it.
import { describe, expect, it, vi } from 'vitest';
import { DecoderHost } from '@/sdr/decoders/DecoderHost.js';
import { VfoChannel } from '@/sdr/vfo/vfo-channel.js';

const RATE = 240_000;
const BLOCK = 24_000;

function tone(hz, amp) {
  const I = new Float32Array(BLOCK);
  const Q = new Float32Array(BLOCK);
  for (let i = 0; i < BLOCK; i++) {
    I[i] = amp * Math.cos((2 * Math.PI * hz * i) / RATE);
    Q[i] = amp * Math.sin((2 * Math.PI * hz * i) / RATE);
  }
  return [I, Q];
}

const rms = a => Math.sqrt(a.reduce((s, v) => s + v * v, 0) / a.length);

function settle(channel, amp) {
  let audio;
  const [I, Q] = tone(1000, amp);
  for (let i = 0; i < 20; i++) audio = channel.process(I, Q);
  return audio;
}

describe('the clean audio tap', () => {
  const make = (options = {}) => new VfoChannel({ sampleRate: RATE, offsetHz: 0, mode: 'usb', bandwidth: 3000, ...options });

  it('is null until wanted, and in a mode without it', () => {
    const channel = make();
    settle(channel, 0.01);
    expect(channel.getCleanAudio()).toBeNull();
    channel.wantCleanAudio(true);
    settle(channel, 0.01);
    expect(channel.getCleanAudio()).not.toBeNull();
    const nfm = make({ mode: 'nfm', bandwidth: 12_500 });
    nfm.wantCleanAudio(true);
    settle(nfm, 0.01);
    expect(nfm.getCleanAudio()).toBeNull();
  });

  it('has the audio\'s block length and rate', () => {
    const channel = make();
    channel.wantCleanAudio(true);
    const audio = settle(channel, 0.01);
    expect(channel.getCleanAudio()).toHaveLength(audio.length);
  });

  it('still carries the signal with the squelch shut', () => {
    const channel = make({ squelchEnabled: true, squelchDbfs: 0 });
    channel.wantCleanAudio(true);
    const audio = settle(channel, 0.01);
    expect(rms(audio)).toBe(0);
    expect(rms(channel.getCleanAudio())).toBeGreaterThan(0);
  });

  it('follows the input level: AGC is after it', () => {
    const channel = make();
    channel.wantCleanAudio(true);
    settle(channel, 0.1);
    const loud = rms(channel.getCleanAudio());
    settle(channel, 0.01);
    const quiet = rms(channel.getCleanAudio());
    expect(loud / quiet).toBeGreaterThan(8);
    expect(loud / quiet).toBeLessThan(12);
  });
});

describe('the host', () => {
  const fake = () => {
    const decoder = { fed: 0, process() { decoder.fed += 1; }, snapshot: () => null, stats: () => ({ messages: 0 }), setSettings() {}, reset() {}, dispose() {} };
    return { decoder, module: { createDecoder: () => decoder } };
  };
  const entry = (id, cleanAudio, mod) => Object.freeze({ id, family: 'test', titleKey: id, legalClass: 'L0', needs: { tap: 'audio', rateHz: 48_000, ...(cleanAudio ? { cleanAudio: true } : {}) }, runsIn: 'main', views: ['list'], exports: [], load: async () => mod });

  it('feeds each run its own tap, and asks for the clean one only while such a run lasts', async () => {
    const host = new DecoderHost({ now: () => 0, wallNow: () => 0, emit: vi.fn() });
    const a = fake();
    const b = fake();
    await host.start(entry('plain', false, a.module), { kind: 'vfo', vfoId: 'A' });
    expect(host.wantsCleanAudio('A')).toBe(false);
    await host.start(entry('clean', true, b.module), { kind: 'vfo', vfoId: 'A' });
    expect(host.wantsCleanAudio('A')).toBe(true);
    const block = new Float32Array(10);
    host.feedAudio('A', block);
    expect([a.decoder.fed, b.decoder.fed]).toEqual([1, 0]);
    host.feedCleanAudio('A', block);
    expect([a.decoder.fed, b.decoder.fed]).toEqual([1, 1]);
    host.feedCleanAudio('A', null);
    expect(b.decoder.fed).toBe(1);
    host.stop('clean');
    expect(host.wantsCleanAudio('A')).toBe(false);
  });

  it('counts a Worker\'s decoding in the CPU figure, spread over the window', async () => {
    let cpuMs = 0;
    const transport = { kind: 'worker', feed() {}, tick() {}, snapshot: () => null, stats: () => ({ messages: 0, drops: 0, cpuMs }), setSettings() {}, reset() {}, dispose() {} };
    const host = new DecoderHost({ now: () => 0, wallNow: () => 0, emit: vi.fn(), createTransport: async () => ({ transport, runsIn: 'worker' }) });
    const e = Object.freeze({ ...entry('w', true, {}), runsIn: 'worker', slotMs: 15_000, load: async () => ({}) });
    await host.start(e, { kind: 'vfo', vfoId: 'A' });
    for (let t = 1000; t <= 60_000; t += 1000) {
      if (t % 15_000 === 0) cpuMs += 1500; // a slot's decode
      host.endBlock(t);
    }
    expect(host.runs()[0].cpuShare).toBeGreaterThan(0.08);
    expect(host.runs()[0].cpuShare).toBeLessThan(0.15);
  });
});
