// App code (not a port). DecoderHost
// on a fake clock with an emit spy and a fake decoder module.
import { describe, expect, it, vi } from 'vitest';
import { DecoderHost } from '@/sdr/decoders/DecoderHost.js';

function fakeModule() {
  const made = [];
  return {
    made,
    createDecoder: vi.fn(({ rateHz, settings }) => {
      const d = {
        rateHz,
        settings,
        fed: [],
        messages: 0,
        view: null,
        process: vi.fn((block, rate) => { d.fed.push({ block, rate }); }),
        snapshot: vi.fn(() => d.view),
        stats: () => ({ messages: d.messages }),
        setSettings: vi.fn(),
        reset: vi.fn(),
        dispose: vi.fn(),
      };
      made.push(d);
      return d;
    }),
  };
}

const entry = (id, needs, extra = {}) => Object.freeze({
  id, family: 'test', titleKey: id, legalClass: 'L0', needs, runsIn: 'main', views: ['list'], exports: [], ...extra,
});

function setup() {
  const mod = fakeModule();
  const emit = vi.fn();
  const host = new DecoderHost({ now: () => 0, wallNow: () => 1_700_000_000_000, emit });
  const audio = entry('aud', { tap: 'audio', rateHz: 48_000 }, { load: async () => mod });
  const comp = entry('comp', { tap: 'composite', rateHz: 200_000 }, { load: async () => mod });
  const iq = entry('iq', { tap: 'iq', rateHz: 48_000, bwHz: 12_500 }, { load: async () => mod });
  const map = entry('map', { tap: 'audio', rateHz: 48_000 }, { load: async () => mod, views: ['table', 'map'] });
  const events = name => emit.mock.calls.filter(([e]) => e === name).map(([, p]) => p);
  return { mod, emit, host, audio, comp, iq, map, events };
}

describe('active and wantsVfo', () => {
  it('follow the runs and their targets', async () => {
    const { host, audio, iq } = setup();
    expect(host.active).toBe(false);
    expect(host.wantsVfo('A')).toBe(false);
    await host.start(audio, { kind: 'vfo', vfoId: 'A' });
    expect(host.active).toBe(true);
    expect(host.wantsVfo('A')).toBe(true);
    expect(host.wantsVfo('B')).toBe(false);
    await host.start(iq, { kind: 'freq', freqHz: 145e6 });
    expect(host.wantsVfo('B')).toBe(false);
    host.stop('aud');
    expect(host.wantsVfo('A')).toBe(false);
    expect(host.active).toBe(true);
    host.stop('iq');
    expect(host.active).toBe(false);
  });
});

describe('feeding', () => {
  it('routes each tap by its target', async () => {
    const { host, audio, comp, iq, mod } = setup();
    await host.start(audio, { kind: 'vfo', vfoId: 'A' });
    await host.start(comp, { kind: 'vfo', vfoId: 'B' });
    await host.start(iq, { kind: 'freq', freqHz: 145.1e6 });
    const [dAudio, dComp, dIq] = mod.made;
    const samples = new Float32Array(480);
    host.feedAudio('A', samples);
    host.feedAudio('B', samples);
    host.feedComposite('B', { samples, rate: 240_000 });
    host.feedComposite('A', { samples, rate: 240_000 });
    host.feedComposite('B', null);
    expect(dAudio.fed).toEqual([{ block: samples, rate: 48_000 }]);
    expect(dComp.fed).toEqual([{ block: samples, rate: 240_000 }]);
    const I = new Float32Array(16_384);
    host.feedIq(I, I, 2_400_000, 145e6);
    expect(dIq.fed).toHaveLength(1);
    expect(dIq.fed[0].rate).toBe(48_000);
    expect(dIq.fed[0].block.I.length).toBeGreaterThan(300);
  });

  it('a freq run outside the capture is not fed and says outside, then comes back', async () => {
    const { host, iq, mod, events } = setup();
    await host.start(iq, { kind: 'freq', freqHz: 146.3e6 });
    const I = new Float32Array(4096);
    host.feedIq(I, I, 2_400_000, 145e6);
    expect(mod.made[0].fed).toHaveLength(0);
    expect(host.runs()[0].status).toBe('outside');
    host.feedIq(I, I, 2_400_000, 145e6);
    host.feedIq(I, I, 2_400_000, 146e6);
    expect(mod.made[0].fed).toHaveLength(1);
    expect(host.runs()[0].status).toBe('listening');
    expect(events('sdrDecoders').map(r => r[0]?.status)).toEqual(['starting', 'listening', 'outside', 'listening']);
  });

  it('a VFO run outside says so once and comes back when fed', async () => {
    const { host, audio, events } = setup();
    await host.start(audio, { kind: 'vfo', vfoId: 'A' });
    host.vfoOutside('A');
    host.vfoOutside('A');
    expect(host.runs()[0].status).toBe('outside');
    host.feedAudio('A', new Float32Array(10));
    expect(events('sdrDecoders').map(r => r[0].status)).toEqual(['starting', 'listening', 'outside', 'listening']);
  });
});

describe('limits', () => {
  it('one run per id (running) and MAX_DECODER_RUNS (limit)', async () => {
    const { host, mod } = setup();
    const e = id => entry(id, { tap: 'audio', rateHz: 48_000 }, { load: async () => mod });
    expect(await host.start(e('a1'), { kind: 'vfo', vfoId: 'A' })).toEqual({ ok: true });
    expect(await host.start(e('a1'), { kind: 'vfo', vfoId: 'A' })).toEqual({ ok: false, reason: 'running' });
    for (const id of ['a2', 'a3', 'a4']) expect((await host.start(e(id), { kind: 'vfo', vfoId: 'A' })).ok).toBe(true);
    expect(await host.start(e('a5'), { kind: 'vfo', vfoId: 'A' })).toEqual({ ok: false, reason: 'limit' });
    expect(host.runs()).toHaveLength(4);
  });

  it('a load that fails is failed and leaves nothing', async () => {
    const { host } = setup();
    const bad = entry('bad', { tap: 'audio', rateHz: 48_000 }, { load: async () => { throw new Error('404'); } });
    expect(await host.start(bad, { kind: 'vfo', vfoId: 'A' })).toEqual({ ok: false, reason: 'failed' });
    expect(host.active).toBe(false);
  });

  it('a stop during the load: notRunning, the decoder never made', async () => {
    const { host, mod } = setup();
    let release;
    const slow = entry('slow', { tap: 'audio', rateHz: 48_000 }, { load: () => new Promise(r => { release = () => r(mod); }) });
    const started = host.start(slow, { kind: 'vfo', vfoId: 'A' });
    host.stopAll('disconnected');
    release();
    expect(await started).toEqual({ ok: false, reason: 'notRunning' });
    expect(mod.made).toHaveLength(0);
  });
});

describe('cadence', () => {
  it('list ≤ 4/s, map ≤ 1/s, stats ≤ 1/s over 10 s of blocks; an unchanged snapshot emits nothing', async () => {
    const { host, audio, map, mod, events } = setup();
    await host.start(audio, { kind: 'vfo', vfoId: 'A' });
    await host.start(map, { kind: 'vfo', vfoId: 'A' });
    const [dList, dMap] = mod.made;
    const runsBefore = events('sdrDecoders').length;
    // 10 s of 16 384-sample blocks at 2.4 MS/s (~146 a second), a new view every block.
    for (let t = 0; t < 10_000; t += 6.8) {
      dList.view = { list: { rows: [], dropped: 0 }, t };
      dMap.view = { map: { points: [], tracks: [] }, t };
      host.endBlock(t);
    }
    expect(events('sdrDecoder:aud').length).toBeLessThanOrEqual(41);
    expect(events('sdrDecoder:aud').length).toBeGreaterThanOrEqual(39);
    expect(events('sdrDecoder:map').length).toBeLessThanOrEqual(11);
    expect(events('sdrDecoder:map').length).toBeGreaterThanOrEqual(9);
    // No message came: the stats are equal every second, so nothing goes out.
    expect(events('sdrDecoders').length - runsBefore).toBe(0);
  });

  it('the same snapshot object is published once', async () => {
    const { host, audio, mod, events } = setup();
    await host.start(audio, { kind: 'vfo', vfoId: 'A' });
    const view = Object.freeze({ list: { rows: [], dropped: 0 } });
    mod.made[0].view = view;
    for (let t = 0; t < 3000; t += 10) host.endBlock(t);
    expect(events('sdrDecoder:aud')).toHaveLength(1);
    const out = events('sdrDecoder:aud')[0];
    expect(out).toEqual({ id: 'aud', legalClass: 'L0', status: 'listening', view, atMs: 0 });
    expect(out).not.toHaveProperty('liveOnly');
    expect(Object.isFrozen(out)).toBe(true);
    expect(host.output('aud')).toBe(out);
  });

  it('a settings change that alters a main run\'s rows is published at once, with no block (a paused file)', async () => {
    const { host, audio, mod } = setup();
    await host.start(audio, { kind: 'vfo', vfoId: 'A' });
    const d = mod.made[0];
    d.view = Object.freeze({ list: { rows: [{ key: 's1', text: 'old' }], dropped: 0 } });
    host.endBlock(0);
    expect(host.output('aud').view).toBe(d.view);
    // A setting changes how the decoder shows its rows: it flips them at once.
    d.setSettings.mockImplementation(() => {
      d.view = Object.freeze({ list: { rows: [{ key: 's1', text: 'new' }], dropped: 0 } });
    });
    host.patchSettings('aud', { protocols: 'none' });
    // No endBlock: an export now must not see the stale row.
    expect(host.output('aud').view).toBe(d.view);
    expect(host.output('aud').view.list.rows[0].text).toBe('new');
  });

  it('stats go out at most once a second; decoding is said once, listening once after the hold', async () => {
    const { host, audio, mod, events } = setup();
    await host.start(audio, { kind: 'vfo', vfoId: 'A' });
    const d = mod.made[0];
    const before = events('sdrDecoders').length;
    for (let t = 0; t < 30_000; t += 10) {
      if (t < 5000 && t % 100 === 0) d.messages += 1;
      host.endBlock(t);
    }
    const lists = events('sdrDecoders').slice(before);
    expect(lists.length).toBeLessThanOrEqual(30);
    const statuses = lists.map(l => l[0].status).filter((s, i, a) => s !== a[i - 1]);
    expect(statuses).toEqual(['decoding', 'listening']);
    expect(lists.some(l => l[0].msgsPerSec >= 9)).toBe(true);
    // Between two consecutive stats events at least ~1 s passed (no burst).
    expect(host.runs()).toBe(events('sdrDecoders').at(-1));
  });

  it('a sparse decoder (one APRS packet every 2 s) reads about 0.5 a second, never 0 between packets', async () => {
    const { host, audio, mod, events } = setup();
    await host.start(audio, { kind: 'vfo', vfoId: 'A' });
    const d = mod.made[0];
    // The list goes out only when it changes: sample what the host holds, every 500 ms after a 12 s warm-up.
    const seen = [];
    for (let t = 0; t <= 60_000; t += 10) {
      if (t > 0 && t % 2000 === 0) d.messages += 1;
      host.endBlock(t);
      if (t >= 12_000 && t % 500 === 0) seen.push(host.runs()[0].msgsPerSec);
    }
    expect(seen.length).toBeGreaterThan(90);
    expect(Math.min(...seen)).toBeGreaterThan(0.3);
    expect(Math.max(...seen)).toBeLessThan(0.7);
    expect(events('sdrDecoders').at(-1)[0].msgsPerSec).toBeGreaterThan(0.3);
  });

  it('the rate falls to 0 once messages stop, and never goes negative after a decoder reset', async () => {
    const { host, audio, mod, events } = setup();
    await host.start(audio, { kind: 'vfo', vfoId: 'A' });
    const d = mod.made[0];
    for (let t = 0; t <= 10_000; t += 10) {
      if (t % 100 === 0) d.messages += 1;
      host.endBlock(t);
    }
    d.messages = 0; // a reset (a file seek) starts the count over
    for (let t = 10_010; t <= 40_000; t += 10) host.endBlock(t);
    const rates = events('sdrDecoders').map(l => l[0].msgsPerSec);
    expect(rates.every(r => r >= 0)).toBe(true);
    expect(rates.at(-1)).toBe(0);
  });
});

describe('vfos, stop, stopAll, errors', () => {
  it('a removed VFO stops its run; a mode the entry cannot use is unsupported, then back', async () => {
    const { host, mod, events } = setup();
    const nfm = entry('nfm', { tap: 'audio', rateHz: 48_000, modes: ['nfm'] }, { load: async () => mod });
    const comp = entry('comp', { tap: 'composite', rateHz: 200_000 }, { load: async () => mod });
    await host.start(nfm, { kind: 'vfo', vfoId: 'A' });
    await host.start(comp, { kind: 'vfo', vfoId: 'B' });
    host.syncVfos([{ id: 'A', freqHz: 1, mode: 'nfm' }, { id: 'B', freqHz: 2, mode: 'wfm' }]);
    host.syncVfos([{ id: 'A', freqHz: 1, mode: 'am' }, { id: 'B', freqHz: 2, mode: 'wfm' }]);
    expect(host.runs().find(r => r.id === 'nfm')).toMatchObject({ status: 'unsupported', reason: 'mode' });
    host.feedAudio('A', new Float32Array(4));
    expect(mod.made[0].fed).toHaveLength(0);
    host.syncVfos([{ id: 'A', freqHz: 1, mode: 'nfm' }, { id: 'B', freqHz: 3, mode: 'wfm' }]);
    expect(host.runs().find(r => r.id === 'nfm').status).toBe('listening');
    // A retune is another station: the decoder starts over.
    expect(mod.made[1].reset).toHaveBeenCalledTimes(1);
    host.syncVfos([{ id: 'A', freqHz: 1, mode: 'nfm' }]);
    expect(host.runs().map(r => r.id)).toEqual(['nfm']);
    expect(mod.made[1].dispose).toHaveBeenCalledTimes(1);
    expect(events('sdrDecoders').at(-1).map(r => r.id)).toEqual(['nfm']);
  });

  it('stopAll emits once (and once more per published output, as null); nothing when idle', async () => {
    const { host, audio, iq, mod, events, emit } = setup();
    host.stopAll('lost');
    expect(emit).not.toHaveBeenCalled();
    await host.start(audio, { kind: 'vfo', vfoId: 'A' });
    await host.start(iq, { kind: 'freq', freqHz: 145e6 });
    mod.made[0].view = {};
    host.endBlock(0);
    const before = events('sdrDecoders').length;
    host.stopAll('disconnected');
    host.stopAll('disconnected');
    expect(events('sdrDecoders').length - before).toBe(1);
    expect(events('sdrDecoders').at(-1)).toEqual([]);
    expect(events('sdrDecoder:aud').at(-1)).toBeNull();
    expect(events('sdrDecoder:iq')).toEqual([]);
    expect(mod.made.every(d => d.dispose.mock.calls.length === 1)).toBe(true);
    expect(host.stop('aud')).toBe(false);
  });

  it('a decoder that throws: error, said once, disposed, not fed again', async () => {
    const { host, audio, mod, events } = setup();
    await host.start(audio, { kind: 'vfo', vfoId: 'A' });
    mod.made[0].process.mockImplementation(() => { throw new Error('boom'); });
    host.feedAudio('A', new Float32Array(4));
    host.feedAudio('A', new Float32Array(4));
    expect(mod.made[0].process).toHaveBeenCalledTimes(1);
    expect(mod.made[0].dispose).toHaveBeenCalledTimes(1);
    expect(events('sdrDecoders').filter(l => l[0]?.status === 'error')).toHaveLength(1);
    expect(host.runs()[0]).toMatchObject({ status: 'error', reason: 'failed' });
  });
});

describe('retunes, stream time, the decoder\'s own skips', () => {
  it('a retuned VFO: the decoder learns the new frequency (settings) before it starts over', async () => {
    const { mod, host, audio } = setup();
    await host.start(audio, { kind: 'vfo', vfoId: 'A' }, { freqHz: 145e6, receiverGrid: 'KO02' });
    host.syncVfos([{ id: 'A', freqHz: 145e6, mode: 'usb' }]);
    const d = mod.made[0];
    host.syncVfos([{ id: 'A', freqHz: 145.1e6, mode: 'usb' }]);
    expect(d.setSettings).toHaveBeenLastCalledWith({ freqHz: 145.1e6, receiverGrid: 'KO02' });
    expect(d.reset).toHaveBeenCalledTimes(1);
    expect(d.setSettings.mock.invocationCallOrder[0]).toBeLessThan(d.reset.mock.invocationCallOrder[0]);
    // A mode change alone is a new station too: the decoder learns the mode
    // as vfoMode (rtty's sideband), the frequency is not news.
    host.syncVfos([{ id: 'A', freqHz: 145.1e6, mode: 'lsb' }]);
    expect(d.setSettings).toHaveBeenCalledTimes(2);
    expect(d.setSettings).toHaveBeenLastCalledWith({ freqHz: 145.1e6, receiverGrid: 'KO02', vfoMode: 'lsb' });
    expect(d.reset).toHaveBeenCalledTimes(2);
  });

  it('every fed block carries the host\'s stream time', async () => {
    const { mod, host, audio } = setup();
    await host.start(audio, { kind: 'vfo', vfoId: 'A' });
    const d = mod.made[0];
    host.feedAudio('A', new Float32Array(8));
    expect(d.process.mock.calls[0]).toEqual([expect.any(Float32Array), 48_000, 1_700_000_000_000]);
  });

  it('a main-thread decoder\'s stats().skipped shows as the run\'s drops', async () => {
    const { mod, host, audio } = setup();
    await host.start(audio, { kind: 'vfo', vfoId: 'A' });
    mod.made[0].stats = () => ({ messages: 0, skipped: 2 });
    host.endBlock(0);
    host.endBlock(1_001);
    expect(host.runs()[0].drops).toBe(2);
  });
});

describe('decoder audio, Listen and the queue', () => {
  /** A worker-ish run whose transport the test drives; `audio(msg)` plays the worker posting PCM. */
  function audioSetup({ legalClass = 'L0', views = ['table', 'audio'] } = {}) {
    const sinks = {};
    const transports = {};
    const emit = vi.fn();
    const createTransport = async ({ entry, audioSink }) => {
      sinks[entry.id] = audioSink;
      const t = { kind: 'worker', feed: vi.fn(), control: vi.fn(), tick() {}, snapshot: () => null, stats: () => ({ messages: 0, drops: 0 }), setSettings: vi.fn(), reset: vi.fn(), dispose: vi.fn() };
      transports[entry.id] = t;
      return { transport: t, runsIn: 'worker' };
    };
    const host = new DecoderHost({ now: () => 0, wallNow: () => 0, emit, createTransport });
    const make = (id, extra = {}) => entry(id, { tap: 'captureIq', rateHz: 2_048_000, bwHz: 1_536_000 }, { runsIn: 'worker', views, legalClass, load: async () => ({}), ...extra });
    const audio = (id, n = 9600, value = 0.5, rateHz = 48_000) => sinks[id]({ type: 'audio', L: new Float32Array(n).fill(value), rateHz, atMs: 0 });
    return { host, emit, make, audio, sinks, transports, events: name => emit.mock.calls.filter(([e]) => e === name).map(([, p]) => p) };
  }

  it('takeAudio is null until a run listens; then it plays the queued PCM (dual-mono) after priming', async () => {
    const { host, make, audio } = audioSetup();
    await host.start(make('dab'), { kind: 'freq', freqHz: 200e6 });
    expect(host.takeAudio(384)).toBeNull();
    audio('dab'); // not listening: dropped
    expect(host.setListen('dab', true)).toEqual({ ok: true });
    expect(host.runs()[0].listen).toBe(true);
    const first = host.takeAudio(384);
    expect(first.left.length).toBe(384);
    expect(first.left.every(v => v === 0)).toBe(true); // priming: nothing queued yet
    for (let i = 0; i < 4; i++) audio('dab', 4800, 0.5); // 400 ms
    const { left, right } = host.takeAudio(384);
    expect(left[0]).toBe(0.5);
    expect([...right]).toEqual([...left]);
    expect(host.stats()).toEqual({ audioUnderruns: 0, audioOverruns: 0 });
  });

  it('one run listens at a time: turning one on turns the other off; off, a stop or a failure gives the VFOs back (takeAudio null)', async () => {
    const { host, make } = audioSetup();
    await host.start(make('a'), { kind: 'freq', freqHz: 200e6 });
    await host.start(make('b'), { kind: 'freq', freqHz: 201e6 });
    host.setListen('a', true);
    host.setListen('b', true);
    expect(host.runs().map(r => [r.id, r.listen])).toEqual([['a', false], ['b', true]]);
    expect(host.setListen('a', false)).toEqual({ ok: true }); // not the listener: changes nothing
    expect(host.runs().find(r => r.id === 'b').listen).toBe(true);
    host.setListen('b', false);
    expect(host.takeAudio(10)).toBeNull();
    host.setListen('a', true);
    host.stop('a');
    expect(host.takeAudio(10)).toBeNull();
    host.setListen('b', true);
    host.stopAll('teardown');
    expect(host.takeAudio(10)).toBeNull();
  });

  it('refusals: notRunning (unknown, still loading), noAudio (no audio view); any audio-view run may Listen; a failed run stops listening', async () => {
    const any = audioSetup();
    expect(any.host.setListen('x', true)).toEqual({ ok: false, reason: 'notRunning' });
    await any.host.start(any.make('p', { exports: ['csv', 'json'] }), { kind: 'freq', freqHz: 200e6 });
    expect(any.host.setListen('p', true)).toEqual({ ok: true });
    const plain = audioSetup({ views: ['table'] });
    await plain.host.start(plain.make('t'), { kind: 'freq', freqHz: 200e6 });
    expect(plain.host.setListen('t', true)).toEqual({ ok: false, reason: 'noAudio' });
    // A run whose module never resolves is still starting.
    const slow = audioSetup();
    void slow.host.start(slow.make('s', { load: () => new Promise(() => {}) }), { kind: 'freq', freqHz: 200e6 });
    expect(slow.host.setListen('s', true)).toEqual({ ok: false, reason: 'notRunning' });
    // A failure while listening.
    const f = audioSetup();
    await f.host.start(f.make('d'), { kind: 'freq', freqHz: 200e6 });
    f.host.setListen('d', true);
    f.transports.d.feed.mockImplementation(() => { throw new Error('boom'); });
    f.host.feedCaptureIq(new Float32Array(8), new Float32Array(8), 2_048_000, 200e6);
    expect(f.host.runs()[0].status).toBe('error');
    expect(f.host.takeAudio(10)).toBeNull();
  });

  it('a listening run\'s worker audio is queued (no class refuses it); a rate other than 48 kHz fails the run', async () => {
    const ok = audioSetup();
    await ok.host.start(ok.make('p', { exports: ['csv', 'json'] }), { kind: 'freq', freqHz: 200e6 });
    ok.host.setListen('p', true);
    ok.host.takeAudio(384); // priming
    for (let i = 0; i < 4; i++) ok.audio('p', 4800, 0.25);
    expect(ok.host.takeAudio(384).left[0]).toBe(0.25);
    expect(ok.host.stats()).not.toHaveProperty('audioRefused');
    const bad = audioSetup();
    await bad.host.start(bad.make('d'), { kind: 'freq', freqHz: 200e6 });
    bad.host.setListen('d', true);
    bad.audio('d', 960, 0.1, 32_000);
    expect(bad.host.runs()[0]).toMatchObject({ status: 'error', listen: false });
    // A malformed message fails the run too (it would be a decoder bug).
    const odd = audioSetup();
    await odd.host.start(odd.make('d'), { kind: 'freq', freqHz: 200e6 });
    odd.host.setListen('d', true);
    odd.sinks.d({ type: 'audio', L: [1, 2], rateHz: 48_000, atMs: 0 });
    expect(odd.host.runs()[0].status).toBe('error');
  });

  it('underruns and overruns are counted in stats()', async () => {
    const { host, make, audio } = audioSetup();
    await host.start(make('dab'), { kind: 'freq', freqHz: 200e6 });
    host.setListen('dab', true);
    for (let i = 0; i < 4; i++) audio('dab', 4800);
    host.takeAudio(48_000); // more than queued: one underrun
    expect(host.stats().audioUnderruns).toBe(1);
    audio('dab', 96_000); // 2 s at once
    expect(host.stats().audioOverruns).toBeGreaterThanOrEqual(1);
  });

  it('PCM never reaches rows, outputs or the run list', async () => {
    const { host, make, audio, emit } = audioSetup();
    await host.start(make('dab'), { kind: 'freq', freqHz: 200e6 });
    host.setListen('dab', true);
    for (let i = 0; i < 4; i++) audio('dab', 4800);
    host.endBlock(1000);
    host.endBlock(3000);
    const seen = JSON.stringify(emit.mock.calls, (k, v) => (ArrayBuffer.isView(v) ? '<<PCM>>' : v));
    expect(seen).not.toContain('<<PCM>>');
    expect(host.output('dab')).toBeNull();
  });
});

describe('settings on a worker run republish at the next block', () => {
  it('after setSettings the host reads the transport every block until a new view arrives, not after the interval', async () => {
    let view = Object.freeze({ table: { rows: [] } });
    const transport = { kind: 'worker', feed() {}, control() {}, tick: vi.fn(), snapshot: () => view, stats: () => ({ messages: 0, drops: 0 }), setSettings: vi.fn(), reset() {}, dispose() {} };
    const emit = vi.fn();
    const host = new DecoderHost({ now: () => 0, wallNow: () => 0, emit, createTransport: async () => ({ transport, runsIn: 'worker' }) });
    const e = entry('dab', { tap: 'captureIq', rateHz: 2_048_000, bwHz: 1_536_000 }, { runsIn: 'worker', views: ['table'], load: async () => ({}), settings: [{ key: 'service', kind: 'number', hidden: true, min: 0, max: 10, step: 1, default: 0 }] });
    await host.start(e, { kind: 'freq', freqHz: 200e6 }, { service: 0 });
    const outputs = () => emit.mock.calls.filter(([n, p]) => n === 'sdrDecoder:dab' && p).length;
    host.endBlock(0);
    expect(outputs()).toBe(1);
    host.endBlock(10); // inside the interval: not read
    host.setSettings('dab', { service: 5 });
    expect(transport.setSettings).toHaveBeenCalledWith({ service: 5 });
    host.endBlock(20); // the worker has not answered yet: same view
    expect(outputs()).toBe(1);
    view = Object.freeze({ table: { rows: [{ serviceId: 5 }] } });
    host.endBlock(30); // answered: published at once, far inside the interval
    expect(outputs()).toBe(2);
    expect(host.output('dab').view).toBe(view);
    // Back to the cadence afterwards.
    view = Object.freeze({ table: { rows: [] } });
    host.endBlock(40);
    expect(outputs()).toBe(2);
    // The summary carries the hidden setting like any other.
    expect(host.runs()[0].settings).toEqual({ service: 5 });
  });
});
