// App code (not a port). The `fm` decoder tap: VfoChannel's discriminator output before the
// CTCSS probe, NR, the notches, the high-pass and the squelch gate; null in
// every other mode and while not wanted; the channel's audio and composite
// byte-identical with the tap on or off; zero work and zero allocations
// while off (with a positive control); the host's feedFm; the tap's cost.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VfoChannel, VFO_AUDIO_RATE } from '@/sdr/vfo/vfo-channel.js';
import { DecoderHost } from '@/sdr/decoders/DecoderHost.js';
import { BLOCK, bestRatio, blocks, captureSecond, countAllocations, nfmBaseline } from './helpers/decoderBudget.js';
import { iqSource } from './helpers/scanSignal.js';

const RATE = 2_400_000;
const OFFSET = 100_000;

let consoleSpies;
beforeEach(() => { consoleSpies = ['log', 'info', 'warn', 'error', 'debug'].map(k => vi.spyOn(console, k)); });
afterEach(() => {
  for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
  vi.restoreAllMocks();
});

/** An NFM carrier at OFFSET carrying `toneHz` at `deviationHz`, plus noise. */
function nfmSignal({ seconds = 0.5, toneHz = 1000, deviationHz = 3000, dbfs = -30, noiseDbfs = -60 } = {}) {
  const n = Math.round(RATE * seconds);
  const noise = iqSource({ rate: RATE, noiseDbfs, tones: [] }).next(n);
  const a = 10 ** (dbfs / 20);
  const k = deviationHz / toneHz;
  for (let i = 0; i < n; i++) {
    const t = i / RATE;
    const phase = 2 * Math.PI * OFFSET * t + k * Math.sin(2 * Math.PI * toneHz * t);
    noise.I[i] += a * Math.cos(phase);
    noise.Q[i] += a * Math.sin(phase);
  }
  return noise;
}

const channel = (options = {}) => new VfoChannel({ sampleRate: RATE, offsetHz: OFFSET, mode: 'nfm', bandwidth: 12_500, ...options });

function hash(a) {
  let h = 0;
  for (let i = 0; i < a.length; i++) h = (h * 31 + Math.fround(a[i]) * 1e6) % 1e15;
  return h;
}

describe('VfoChannel.getDiscriminator', () => {
  it('is null before the first block, while not wanted, and in every other mode', () => {
    const signal = nfmSignal({ seconds: 0.05 });
    const c = channel();
    expect(c.getDiscriminator()).toBeNull();
    blocks(signal, (I, Q) => c.process(I, Q));
    expect(c.getDiscriminator()).toBeNull();
    c.wantDiscriminator(true);
    blocks(signal, (I, Q) => c.process(I, Q));
    expect(c.getDiscriminator()).toBeInstanceOf(Float32Array);
    for (const mode of ['wfm', 'am', 'usb', 'lsb', 'cw', 'raw']) {
      const other = channel({ mode, bandwidth: undefined });
      other.wantDiscriminator(true);
      blocks(signal, (I, Q) => other.process(I, Q));
      expect(other.getDiscriminator()).toBeNull();
    }
  });

  it('is the 48 kHz demodulator output before every audio stage: squelch, high-pass, NR, CTCSS do not touch it', () => {
    const signal = nfmSignal({ seconds: 0.4 });
    // A: every stage off, gate open: the audio IS the discriminator.
    const plain = channel({ squelchEnabled: false, highpass: false });
    plain.wantDiscriminator(true);
    // B: every stage on and a closed gate (threshold above the carrier, a CTCSS tone that is not there).
    const staged = channel({ squelchEnabled: true, squelchDbfs: 0, highpass: true, nrEnabled: true, ctcssHz: 88.5, squelchTailMs: 0 });
    staged.wantDiscriminator(true);
    let checked = 0;
    blocks(signal, (I, Q) => {
      const a = plain.process(I, Q);
      const aDisc = plain.getDiscriminator();
      expect(aDisc.length).toBe(a.length);
      expect(Array.from(aDisc)).toEqual(Array.from(a));
      const b = staged.process(I, Q);
      const bDisc = staged.getDiscriminator();
      // The gate zeroes B's audio; the tap is the same discriminator as A's.
      expect(b.every(v => v === 0)).toBe(true);
      expect(Array.from(bDisc)).toEqual(Array.from(aDisc));
      checked += 1;
    });
    expect(checked).toBeGreaterThan(10);
    // ~327.68 samples a full block at 48 kHz from 2.4 MS/s.
    plain.process(signal.I.subarray(0, BLOCK), signal.Q.subarray(0, BLOCK));
    expect(plain.getDiscriminator().length).toBeGreaterThanOrEqual(Math.floor((BLOCK * VFO_AUDIO_RATE) / RATE));
  });

  it('leaves the audio and the composite byte-identical (checksums with the tap on and off)', () => {
    const signal = nfmSignal({ seconds: 0.3 });
    for (const mode of ['nfm', 'wfm']) {
      const off = channel({ mode, bandwidth: undefined });
      const on = channel({ mode, bandwidth: undefined });
      on.wantDiscriminator(true);
      blocks(signal, (I, Q) => {
        expect(hash(on.process(I, Q))).toBe(hash(off.process(I, Q)));
        const ca = on.getComposite();
        const cb = off.getComposite();
        if (ca || cb) expect(hash(ca.samples)).toBe(hash(cb.samples));
      });
    }
  });

  it('turned off again it is null and drops its buffer', () => {
    const signal = nfmSignal({ seconds: 0.02 });
    const c = channel();
    c.wantDiscriminator(true);
    blocks(signal, (I, Q) => c.process(I, Q));
    expect(c.getDiscriminator()).not.toBeNull();
    c.wantDiscriminator(false);
    expect(c.getDiscriminator()).toBeNull();
    expect(c.discBuf).toBeNull();
    blocks(signal, (I, Q) => c.process(I, Q));
    expect(c.getDiscriminator()).toBeNull();
  });
});

describe('an idle tap is zero work and zero allocations', () => {
  it('off: the tap code never runs and holds no buffer; on (positive control): it copies every block and, once warm, allocates nothing', () => {
    // VfoChannel's NFM demodulator itself constructs a few arrays a second
    // (fm-demodulator.js, as its output length alternates; pre-existing,
    // untouched here), so the count is taken inside the tap's
    // own code: copyDiscriminator is everything the tap does per block.
    const signal = captureSecond({ rate: RATE, seconds: (BLOCK * 140) / RATE });
    const c = channel();
    const run = () => blocks(signal, (I, Q) => c.process(I, Q));
    run();
    const copy = vi.spyOn(c, 'copyDiscriminator');
    run();
    expect(copy).not.toHaveBeenCalled();
    expect(c.discBuf).toBeNull();
    expect(c.getDiscriminator()).toBeNull();
    c.wantDiscriminator(true);
    run();
    expect(copy).toHaveBeenCalled();
    copy.mockRestore();
    const original = c.copyDiscriminator.bind(c);
    let inside = 0;
    let calls = 0;
    c.copyDiscriminator = audio => {
      calls += 1;
      let out;
      inside += countAllocations(() => { out = original(audio); });
      return out;
    };
    run();
    expect(calls).toBe(Math.ceil(signal.I.length / BLOCK));
    expect(inside).toBe(0);
  });

  it('the host: wantsFm is false and feedFm feeds nothing without an fm run; true for the fm run\'s VFO only', async () => {
    const host = new DecoderHost({ emit: () => {}, createTransport: async () => ({ transport: fakeTransport(), runsIn: 'main' }) });
    expect(host.wantsFm('A')).toBe(false);
    const audioEntry = entry('aud', 'audio');
    await host.start(audioEntry, { kind: 'vfo', vfoId: 'A' });
    expect(host.wantsVfo('A')).toBe(true);
    expect(host.wantsFm('A')).toBe(false);
    await host.start(entry('fmrun', 'fm'), { kind: 'vfo', vfoId: 'B' });
    expect(host.wantsFm('B')).toBe(true);
    expect(host.wantsFm('A')).toBe(false);
    host.stop('fmrun');
    expect(host.wantsFm('B')).toBe(false);
  });
});

function fakeTransport() {
  const fed = [];
  return {
    fed,
    kind: 'main',
    feed(block, rateHz, atMs) { fed.push({ n: block.length, rateHz, atMs }); },
    tick() {},
    snapshot: () => null,
    stats: () => ({ messages: 0, drops: 0 }),
    setSettings() {},
    reset() {},
    dispose() {},
  };
}

const entry = (id, tap, extra = {}) => Object.freeze({
  id, family: 'test', titleKey: id, legalClass: 'L0',
  needs: Object.freeze({ tap, rateHz: 48_000, ...extra }),
  runsIn: 'main', views: Object.freeze(['list']), exports: Object.freeze([]),
  load: async () => ({}),
});

describe('DecoderHost#feedFm', () => {
  it('feeds an fm run on its VFO at 48 kHz with the block time; nothing for null, another VFO or another tap', async () => {
    const made = [];
    let wall = 1_800_000_000_000;
    const host = new DecoderHost({
      emit: () => {},
      wallNow: () => wall,
      createTransport: async () => { const t = fakeTransport(); made.push(t); return { transport: t, runsIn: 'main' }; },
    });
    await host.start(entry('fmrun', 'fm'), { kind: 'vfo', vfoId: 'A' });
    await host.start(entry('aud', 'audio'), { kind: 'vfo', vfoId: 'A' });
    const block = new Float32Array(328);
    host.feedFm('A', block);
    host.feedFm('A', null);
    host.feedFm('B', block);
    wall += 7;
    host.feedFm('A', block);
    expect(made[0].fed).toEqual([{ n: 328, rateHz: 48_000, atMs: 1_800_000_000_000 }, { n: 328, rateHz: 48_000, atMs: 1_800_000_000_007 }]);
    expect(made[1].fed).toEqual([]);
    expect(host.runs().find(r => r.id === 'fmrun')).toMatchObject({ tap: 'fm', rateHz: 48_000 });
  });

  it('an fm run on a VFO that is not NFM is unsupported (reason mode)', async () => {
    const host = new DecoderHost({ emit: () => {}, createTransport: async () => ({ transport: fakeTransport(), runsIn: 'main' }) });
    await host.start(entry('fmrun', 'fm'), { kind: 'vfo', vfoId: 'A' });
    host.syncVfos([{ id: 'A', freqHz: 145e6, mode: 'wfm' }]);
    expect(host.runs()[0]).toMatchObject({ status: 'unsupported', reason: 'mode' });
    host.syncVfos([{ id: 'A', freqHz: 145e6, mode: 'nfm' }]);
    expect(host.runs()[0].status).not.toBe('unsupported');
  });
});

describe('the active tap costs at most 0.005× of one NFM VfoChannel', () => {
  it('the tap\'s own work (one copy of the block\'s 48 kHz audio) over 1 s, against the baseline', () => {
    // On vs off whole channels differ by less than the timing noise (±0.03×
    // measured), so the bound is on what the tap adds per block: the copy.
    const signal = captureSecond({ rate: RATE });
    const c = channel();
    c.wantDiscriminator(true);
    const audio = new Float32Array(328).map((_, i) => Math.sin(i / 7));
    const blocksPerSecond = Math.ceil(signal.I.length / BLOCK);
    const tap = () => { for (let i = 0; i < blocksPerSecond; i++) { c.copyDiscriminator(i & 1 ? audio : audio.subarray(0, 327)); c.getDiscriminator(); } };
    const ratio = bestRatio(tap, nfmBaseline({ signal }), { tries: 3 });
    expect(ratio).toBeLessThanOrEqual(0.005);
  }, 60_000);
});
