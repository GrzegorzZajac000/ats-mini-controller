import { beforeAll, describe, expect, it, vi } from 'vitest';
import { DC_GUARD_BINS, levelNoiseBandwidthHz } from '@/sdr/scan/channelPower';
import { buildChannels, planWindows } from '@/sdr/scan/scanPlan';
import { HIT_FRAMES, MAX_HITS, SCAN_FRAME_MS, SCAN_LARGE_FRAME_MS, ScanEngine, scanFrameMs } from '@/sdr/scan/scanEngine';
import { VfoChannel } from '@/sdr/vfo/vfo-channel';
import { iqSource } from './helpers/scanSignal';

const RATE = 240_000;
const CENTRE = 100_012_500;
const OPTIONS = { dwellMs: 100, resumeMs: 1000, onSignal: 'listen', threshold: { auto: true }, lockouts: [] };

// One window at CENTRE: 99.950–100.075 MHz at 25 kHz is ±75 kHz of the
// usable ±90 kHz (0.75 of 240 kS/s).
function plan(fromHz = 99_950_000, toHz = 100_075_000, captureCentreHz = CENTRE) {
  const { channels } = buildChannels({ source: 'range', fromHz, toHz, stepHz: 25_000, group: null, list: [] }, []);
  return { channels, ...planWindows(channels, { rateHz: RATE, captureCentreHz }) };
}
function harness(extra = {}) {
  const log = [];
  const states = [];
  const activity = [];
  const engine = new ScanEngine({
    hop: async centreHz => { log.push(['hop', centreHz]); },
    onHold: ch => log.push(['hold', ch.freqHz]),
    onRelease: () => log.push(['release']),
    onState: s => states.push(s),
    onHits() {},
    onActivity: a => activity.push(a),
    ...extra,
  });
  const run = (src, seconds) => { for (let fed = 0; fed < RATE * seconds; fed += 4096) { const { I, Q } = src.next(4096); engine.feed(I, Q, RATE); } };
  // For hopping plans: the engine awaits each hop, so the test lets the
  // promise jobs run between blocks (a resolved hop finishes in a few).
  const runAsync = async (src, seconds) => {
    for (let fed = 0; fed < RATE * seconds; fed += 4096) {
      const { I, Q } = src.next(4096);
      engine.feed(I, Q, RATE);
      for (let k = 0; k < 4; k++) await Promise.resolve();
    }
  };
  return { engine, log, states, activity, run, runAsync };
}
const hops = log => log.filter(([k]) => k === 'hop');
// On at 2.0–3.5 s, off until 6.5 s (period 4.5 s).
const KEYED = { offsetHz: 37_500, dbfs: -30, keying: { onMs: 1500, offMs: 3000, offsetMs: 2500 } };
// 100.000 MHz (−12.5 kHz): on at 1.0–1.5 s and 5.5–6.0 s.
const SHORT = { offsetHz: -12_500, dbfs: -30, keying: { onMs: 500, offMs: 4000, offsetMs: 3500 } };

// Shared fixtures, generated once per file (the suite runs in parallel, and
// these tests used to rebuild the same seconds of signal again and again).
//
// cachedSource(config): the blocks iqSource(config) would give, 4096
// samples at a time, kept the first time they are made, so every test that
// asks for the same signal gets exactly what a fresh iqSource gave it.
const BLOCK_SAMPLES = 4096;
const sourceCache = new Map();
function cachedSource(config) {
  const key = JSON.stringify(config);
  let entry = sourceCache.get(key);
  if (!entry) {
    entry = { src: iqSource(config), blocks: [] };
    sourceCache.set(key, entry);
  }
  let k = 0;
  return {
    next(count) {
      if (count !== BLOCK_SAMPLES) throw new Error(`cachedSource serves ${BLOCK_SAMPLES}-sample blocks only`);
      while (entry.blocks.length <= k) entry.blocks.push(entry.src.next(BLOCK_SAMPLES));
      return entry.blocks[k++];
    },
  };
}
const keyedSource = () => cachedSource({ rate: RATE, noiseDbfs: -50, tones: [KEYED] });
const keyedAndShort = () => cachedSource({ rate: RATE, noiseDbfs: -50, tones: [KEYED, SHORT] });
function prefill(source, seconds) {
  for (let fed = 0; fed < RATE * seconds; fed += BLOCK_SAMPLES) source.next(BLOCK_SAMPLES);
}

// sharedNoise(): one record of complex white noise, −45 dBFS in all, seed
// 61. iqSource's noise does not depend on the rate, so it serves every rate
// (4 M samples: 1.67 s at 2.4 MS/s, 16.7 s at 240 kS/s). mixInto() adds
// carriers to a stretch of it: phasors, phase-continuous across calls,
// keyed on the stream clock (sample index / rate) like iqSource's tones.
let noiseRecord = null;
const sharedNoise = () => (noiseRecord ??= iqSource({ rate: 2_400_000, noiseDbfs: -45, seed: 61 }).next(4_000_000));
function carriers(rate, tones) {
  return tones.map(({ offsetHz, dbfs, keying }) => ({
    a: 10 ** (dbfs / 20), keying, re: 1, im: 0,
    stepRe: Math.cos((2 * Math.PI * offsetHz) / rate), stepIm: Math.sin((2 * Math.PI * offsetHz) / rate),
  }));
}
function mixInto(noise, pos, I, Q, rate, list) {
  for (let n = 0; n < I.length; n++) {
    let re = noise.I[pos + n];
    let im = noise.Q[pos + n];
    const ms = ((pos + n) / rate) * 1000;
    for (const c of list) {
      const k = c.keying;
      if (!k || ((ms + (k.offsetMs ?? 0)) % (k.onMs + k.offMs)) < k.onMs) {
        re += c.a * c.re;
        im += c.a * c.im;
      }
      const next = c.re * c.stepRe - c.im * c.stepIm;
      c.im = c.re * c.stepIm + c.im * c.stepRe;
      c.re = next;
    }
    I[n] = re;
    Q[n] = im;
  }
  for (const c of list) {
    const norm = 1 / Math.hypot(c.re, c.im);
    c.re *= norm;
    c.im *= norm;
  }
}

describe('ScanEngine', () => {
  // The shared fixtures are built here, once, so no single case carries
  // their cost (under a loaded parallel run the first one used to).
  beforeAll(() => {
    sharedNoise();
    prefill(keyedSource(), 11.5); // the longest run on it: lock out, 11.3 s
    prefill(keyedAndShort(), 10.6); // the activity test, 10.5 s
  }, 60_000);

  it('holds on a channel that keys up, then resumes after the silence (stream time)', () => {
    const { engine, log, run } = harness();
    engine.start(plan(), OPTIONS);
    const src = keyedSource();
    run(src, 1.9);
    expect(engine.snapshot().state).toBe('sweeping');
    run(src, 0.4); // 2.3 s
    expect(engine.snapshot()).toMatchObject({ state: 'holding', hold: { freqHz: 100_050_000 } });
    run(src, 1.1); // 3.4 s: still on
    expect(engine.snapshot().state).toBe('holding');
    run(src, 1.2); // 4.6 s: 1.1 s of silence
    expect(engine.snapshot().state).toBe('sweeping');
    expect(log).toEqual([['hold', 100_050_000], ['release']]);
    expect(engine.hits()).toEqual([expect.objectContaining({ freqHz: 100_050_000 })]);
  });

  it('counts the hold countdown and the level on the stream clock, and reports a hit with its wall time', () => {
    let wall = Date.parse('2026-10-15T12:10:00Z');
    const hitsSeen = [];
    const { engine, run } = harness({ wallNow: () => wall, onHits: list => hitsSeen.push(list) });
    engine.start(plan(), OPTIONS);
    const src = keyedSource();
    run(src, 2.3);
    const holding = engine.snapshot().hold;
    expect(holding).toMatchObject({ key: '100050000', resumeInMs: null });
    expect(Math.abs(holding.dbfs + 30)).toBeLessThanOrEqual(1);
    wall += 60_000; // the wall clock jumps; the countdown must not
    run(src, 1.6); // 3.9 s: about 0.4 s of silence
    const { resumeInMs } = engine.snapshot().hold;
    expect(resumeInMs).toBeGreaterThan(500);
    expect(resumeInMs).toBeLessThan(700);
    expect(hitsSeen).toHaveLength(1);
    expect(hitsSeen[0]).toEqual([
      expect.objectContaining({ at: '2026-10-15T12:10:00.000Z', key: '100050000', freqHz: 100_050_000, label: null, bookmarkId: null }),
    ]);
    expect(typeof hitsSeen[0][0].id).toBe('string');
  });

  it('a one-window plan never hops; "stay" holds until skip; "log" never holds and logs once per transmission', async () => {
    const stay = harness();
    stay.engine.start(plan(), { ...OPTIONS, onSignal: 'stay' });
    const src = keyedSource();
    stay.run(src, 4.6); // the carrier went off at 3.5 s; "stay" does not let go
    expect(stay.engine.snapshot()).toMatchObject({ state: 'holding', hold: { freqHz: 100_050_000, resumeInMs: null } });
    expect(stay.engine.skip()).toBe(true);
    expect(stay.engine.snapshot()).toMatchObject({ state: 'sweeping', hold: null });
    expect(stay.engine.skip()).toBe(false); // nothing held
    stay.run(src, 4.4); // 9.0 s: the second transmission (6.5–8.0 s) holds again
    expect(stay.log).toEqual([['hold', 100_050_000], ['release'], ['hold', 100_050_000]]);
    expect(stay.engine.hits()).toHaveLength(2);

    const log = harness();
    log.engine.start(plan(), { ...OPTIONS, onSignal: 'log' });
    log.run(keyedSource(), 9);
    expect(log.log).toEqual([]);
    expect(log.engine.snapshot().state).toBe('sweeping');
    expect(log.engine.hits().map(h => h.freqHz)).toEqual([100_050_000, 100_050_000]);

    // A plan that fits but sits on DC moves once at Start, then never again.
    const once = harness();
    const onDc = plan(99_925_000, 100_075_000, 100_000_000);
    expect(onDc).toMatchObject({ hops: false, recentre: true });
    once.engine.start(onDc, OPTIONS);
    await once.runAsync(iqSource({ rate: RATE, noiseDbfs: -50 }), 2);
    expect(hops(once.log)).toEqual([['hop', onDc.windows[0].centreHz]]);
    expect(once.engine.snapshot()).toMatchObject({ state: 'sweeping', hops: false, windows: 1 });
  });

  it('a skipped carrier that stays on is not held again until it has closed', () => {
    const { engine, log, run } = harness();
    engine.start(plan(), { ...OPTIONS, onSignal: 'stay' });
    const src = iqSource({ rate: RATE, noiseDbfs: -50, tones: [{ offsetHz: 37_500, dbfs: -30 }] });
    run(src, 0.5);
    expect(engine.skip()).toBe(true);
    run(src, 2);
    expect(log).toEqual([['hold', 100_050_000], ['release']]);
  });

  it('lock out ends the hold and ignores that channel from then on', () => {
    const { engine, log, run } = harness();
    engine.start(plan(), { ...OPTIONS, onSignal: 'stay' });
    const src = keyedSource();
    run(src, 2.3);
    expect(engine.snapshot().state).toBe('holding');
    expect(engine.lockOut()).toBe('100050000');
    expect(engine.snapshot()).toMatchObject({ state: 'sweeping', hold: null });
    expect(engine.lockOut()).toBeNull(); // nothing held
    run(src, 6.7); // 9.0 s: the second transmission (6.5–8.0 s) goes unheard
    expect(log).toEqual([['hold', 100_050_000], ['release']]);
    expect(engine.hits()).toHaveLength(1);
    // The lockouts are the caller's list: clearing it brings the channel back.
    engine.setOptions({ lockouts: [] });
    run(src, 2.3); // 11.3 s: the third transmission (11.0–12.5 s)
    expect(log).toEqual([['hold', 100_050_000], ['release'], ['hold', 100_050_000]]);
    // A lockout given at start counts from the first frame, and one made
    // during a scan still holds when the next start passes no list.
    const fresh = harness();
    fresh.engine.start(plan(), { ...OPTIONS, lockouts: ['100050000'] });
    fresh.run(keyedSource(), 3);
    expect(fresh.log).toEqual([]);
    const again = harness();
    again.engine.start(plan(), { ...OPTIONS, onSignal: 'stay' });
    const steady = iqSource({ rate: RATE, noiseDbfs: -50, tones: [{ offsetHz: 37_500, dbfs: -30 }] });
    again.run(steady, 0.5);
    expect(again.engine.lockOut()).toBe('100050000');
    again.engine.stop('user');
    const { lockouts, ...rest } = OPTIONS;
    expect(lockouts).toEqual([]);
    again.engine.start(plan(), rest);
    again.run(steady, 1);
    expect(again.log).toEqual([['hold', 100_050_000], ['release']]);
  });

  it('pause keeps the hold or the place; resume goes on from there', async () => {
    const { engine, log, run } = harness();
    engine.start(plan(), OPTIONS);
    const src = keyedSource();
    run(src, 2.3);
    expect(engine.pause()).toBe(true);
    expect(engine.pause()).toBe(false);
    expect(engine.snapshot()).toMatchObject({ state: 'paused', hold: { freqHz: 100_050_000 } });
    run(src, 3); // 5.3 s: the carrier went off at 3.5 s, and nothing lets go while paused
    expect(engine.snapshot()).toMatchObject({ state: 'paused', hold: { freqHz: 100_050_000 } });
    expect(log).toEqual([['hold', 100_050_000]]);
    expect(engine.resume()).toBe(true);
    expect(engine.snapshot().state).toBe('holding');
    run(src, 0.9); // 6.2 s: 0.9 s of silence counted from the resume
    expect(engine.snapshot().state).toBe('holding');
    run(src, 0.2); // 6.4 s
    expect(engine.snapshot().state).toBe('sweeping');
    expect(log).toEqual([['hold', 100_050_000], ['release']]);

    // Hopping: Pause keeps the window and its progress; Resume finishes its dwell.
    const h = harness();
    const hopping = plan(99_900_000, 100_300_000);
    h.engine.start(hopping, { ...OPTIONS, onSignal: 'log' });
    const noise = iqSource({ rate: RATE, noiseDbfs: -50, seed: 3 });
    await h.runAsync(noise, 0.05); // the first hop, its settle and a little dwell
    expect(hops(h.log)).toHaveLength(1);
    expect(h.engine.pause()).toBe(true);
    const at = h.engine.snapshot();
    expect(at).toMatchObject({ state: 'paused', window: 0 });
    await h.runAsync(noise, 1);
    expect(h.engine.snapshot()).toMatchObject({ state: 'paused', window: 0, progress: at.progress });
    expect(hops(h.log)).toHaveLength(1);
    expect(h.engine.resume()).toBe(true);
    await h.runAsync(noise, 0.12);
    expect(hops(h.log)).toEqual([['hop', hopping.windows[0].centreHz], ['hop', hopping.windows[1].centreHz]]);
  });

  it('hops window by window, awaits each hop and drops the settle samples', async () => {
    let release;
    const { engine, log, run } = harness({ hop: centreHz => { log.push(['hop', centreHz]); return new Promise(r => { release = r; }); } });
    engine.start(plan(99_900_000, 100_300_000), { ...OPTIONS, onSignal: 'log' }); // 17 channels, 204 kHz usable → 3 windows
    expect(engine.snapshot()).toMatchObject({ hops: true, windows: 3 });
    // While the first hop is pending, a loud carrier must count for nothing.
    run(iqSource({ rate: RATE, noiseDbfs: -50, tones: [{ offsetHz: 25_000, dbfs: -20 }] }), 0.2);
    release();
    await new Promise(resolve => setTimeout(resolve, 0)); // let the engine's await of the hop finish
    // The first 20 ms after it still carries the old window's samples.
    run(iqSource({ rate: RATE, noiseDbfs: -50, tones: [{ offsetHz: 25_000, dbfs: -20 }] }), 0.015);
    run(iqSource({ rate: RATE, noiseDbfs: -50, seed: 9 }), 0.3);
    expect(engine.hits()).toEqual([]);
    expect(log.filter(([k]) => k === 'hop').length).toBeGreaterThanOrEqual(2);
  });

  it('the settle is dropped, not dwelt on: the next hop comes a settle plus a dwell after the last', async () => {
    // With these constants the first FFT after a hop (the last 1024 samples
    // of a 25 ms frame) never reaches back into the 20 ms settle, so the
    // settle shows in the timing: 20 ms dropped, then 100 ms of dwell.
    const { engine, log } = harness();
    const hopping = plan(99_900_000, 100_300_000);
    engine.start(hopping, { ...OPTIONS, onSignal: 'log' });
    await Promise.resolve();
    await Promise.resolve(); // the first hop has settled
    const noise = iqSource({ rate: RATE, noiseDbfs: -50, seed: 4 });
    const feed = samples => { const { I, Q } = noise.next(samples); engine.feed(I, Q, RATE); };
    feed(RATE * 0.110); // 110 ms: 20 ms settle + 90 ms of the 100 ms dwell
    expect(hops(log)).toHaveLength(1);
    expect(engine.snapshot().progress).toBeCloseTo(0.75 / 3, 2); // three frames of four
    feed(RATE * 0.010); // 120 ms: the fourth frame ends the dwell
    expect(hops(log)).toEqual([['hop', hopping.windows[0].centreHz], ['hop', hopping.windows[1].centreHz]]);
  });

  it('visits every window in order, counts the sweeps, and holds a carrier in a later window', async () => {
    const hopping = plan(99_900_000, 100_300_000);
    const { engine, log, runAsync } = harness();
    engine.start(hopping, OPTIONS);
    // 100.200 MHz sits in the second window; the source is the capture at
    // whatever centre the scanner hopped to, so the test moves the tone.
    const noise = iqSource({ rate: RATE, noiseDbfs: -50, seed: 5 });
    await runAsync(noise, 1);
    const centres = hops(log).map(([, c]) => c);
    expect(centres.slice(0, 4)).toEqual([...hopping.windows.map(w => w.centreHz), hopping.windows[0].centreHz]);
    const snap = engine.snapshot();
    expect(snap.sweep).toBeGreaterThan(1);
    expect(snap.sweepMs).toBeGreaterThan(300);
    expect(snap.progress).toBeGreaterThanOrEqual(0);
    expect(snap.progress).toBeLessThan(1);

    const second = hopping.windows[1];
    let centre = null;
    const tonal = harness({
      hop: async c => { centre = c; tonal.log.push(['hop', c]); },
    });
    tonal.engine.start(hopping, OPTIONS);
    const sources = new Map(hopping.windows.map(w => [w.centreHz, iqSource({
      rate: RATE, noiseDbfs: -50, seed: 11, tones: w === second ? [{ offsetHz: 100_200_000 - w.centreHz, dbfs: -30 }] : [],
    })]));
    for (let fed = 0; fed < RATE * 2; fed += 4096) {
      const { I, Q } = centre === null ? { I: new Float32Array(4096), Q: new Float32Array(4096) } : sources.get(centre).next(4096);
      tonal.engine.feed(I, Q, RATE);
      for (let k = 0; k < 4; k++) await Promise.resolve();
    }
    expect(tonal.engine.snapshot()).toMatchObject({ state: 'holding', window: 1, hold: { freqHz: 100_200_000 } });
    // While held, the scan stays on that window: no hop after the hold.
    const holdAt = tonal.log.findIndex(([k]) => k === 'hold');
    expect(tonal.log.slice(holdAt + 1)).toEqual([]);
    expect(tonal.log.at(-2)).toEqual(['hop', second.centreHz]);
  });

  it('a refused hop stops the scan with tuneFailed', async () => {
    const { engine } = harness({ hop: async () => { throw new Error('refused'); } });
    engine.start(plan(99_900_000, 100_300_000), OPTIONS);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(engine.snapshot()).toMatchObject({ state: 'idle', reason: 'tuneFailed' });
    // A hop that throws before returning a promise stops it the same way.
    const sync = harness({ hop: () => { throw new Error('refused'); } });
    sync.engine.start(plan(99_900_000, 100_300_000), OPTIONS);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(sync.engine.snapshot()).toMatchObject({ state: 'idle', reason: 'tuneFailed' });
  });

  it('a hop that settles after stop() or a newer start() does nothing', async () => {
    const pending = [];
    const { engine, states } = harness({ hop: () => new Promise((resolve, reject) => { pending.push({ resolve, reject }); }) });
    engine.start(plan(99_900_000, 100_300_000), OPTIONS);
    expect(engine.stop('user')).toBe(true);
    expect(engine.stop('user')).toBe(false);
    pending[0].reject(new Error('late'));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(engine.snapshot()).toMatchObject({ state: 'idle', reason: 'user' });
    engine.start(plan(99_900_000, 100_300_000), OPTIONS);
    const second = engine.snapshot();
    engine.start(plan(99_900_000, 100_300_000), OPTIONS);
    pending[1].reject(new Error('superseded'));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(engine.snapshot()).toMatchObject({ state: 'sweeping', reason: null });
    expect(second.state).toBe('sweeping');
    expect(states.filter(s => s.reason === 'tuneFailed')).toEqual([]);
  });

  it('a hop that resolves after a newer start() does not put the new scan into a settle', async () => {
    const pending = [];
    const { engine, log } = harness({ hop: c => { log.push(['hop', c]); return new Promise(resolve => { pending.push(resolve); }); } });
    engine.start(plan(99_900_000, 100_300_000), OPTIONS); // hops: the first one pending
    engine.start(plan(), OPTIONS); // one window at the capture: measures at once
    pending[0]();
    await new Promise(resolve => setTimeout(resolve, 0));
    const src = iqSource({ rate: RATE, noiseDbfs: -50, tones: [{ offsetHz: 37_500, dbfs: -30 }] });
    const { I, Q } = src.next(RATE * 0.055);
    engine.feed(I, Q, RATE); // frames at 25 and 50 ms: open, held
    expect(engine.snapshot()).toMatchObject({ state: 'holding', hold: { freqHz: 100_050_000 } });
  });

  it('a frame half filled before a pause starts over after it', () => {
    const { engine } = harness();
    engine.start(plan(), { ...OPTIONS, onSignal: 'log' });
    const noise = iqSource({ rate: RATE, noiseDbfs: -50, seed: 6 });
    const feed = samples => { const { I, Q } = noise.next(samples); engine.feed(I, Q, RATE); };
    feed(RATE * 0.012); // 12 ms: no frame yet
    engine.pause();
    feed(RATE * 0.5); // the paused stream counts for nothing
    engine.resume();
    // The 12 ms before the pause could be minutes old by now: the frame
    // takes 25 ms of samples from the resume.
    feed(RATE * 0.015);
    expect(engine.snapshot().progress).toBe(0);
    feed(RATE * 0.010);
    expect(engine.snapshot().progress).toBeCloseTo(0.25, 5);
  });

  it('publishes its state on transitions and at most four times a second of stream', () => {
    const { engine, states, run } = harness();
    engine.start(plan(), OPTIONS);
    run(keyedSource(), 9);
    // Start, hold, release, hold (6.5 s) and the 4 a second of progress.
    expect(states.length).toBeLessThanOrEqual(4 * 9 + 4);
    expect(states.length).toBeGreaterThan(4 * 9 - 4);
    expect(new Set(states).size).toBe(states.length); // a new object each time
    expect(states[0]).toMatchObject({ state: 'sweeping', reason: null, channels: 6, windows: 1, hops: false, recentre: false, window: 0 });
    expect(engine.stop('user')).toBe(true);
    expect(states.at(-1)).toMatchObject({ state: 'idle', reason: 'user', hold: null });
  });

  it('activity: open time, watched time, transmissions and Live, ranked by open time', () => {
    let wall = Date.parse('2026-10-15T12:10:00Z');
    const { engine, activity, run } = harness({ wallNow: () => wall });
    engine.start(plan(), { ...OPTIONS, onSignal: 'log' });
    const src = keyedAndShort();
    run(src, 2.2);
    expect(engine.activity().rows.find(r => r.freqHz === 100_050_000)).toMatchObject({ live: true });
    run(src, 1.8); // 4.0 s
    expect(engine.activity().rows.find(r => r.freqHz === 100_050_000)).toMatchObject({ live: false });
    run(src, 5); // 9.0 s
    const { since, elapsedMs, rows } = engine.activity();
    expect(since).toBe('2026-10-15T12:10:00.000Z');
    expect(Math.abs(elapsedMs - 9000)).toBeLessThanOrEqual(50);
    expect(rows.map(r => r.freqHz)).toEqual([100_050_000, 100_000_000]);
    expect(Math.abs(rows[0].openMs - 3000)).toBeLessThanOrEqual(100);
    expect(rows[0]).toMatchObject({ key: '100050000', label: null, transmissions: 2, live: false });
    expect(Math.abs(rows[0].watchedMs - 9000)).toBeLessThanOrEqual(50);
    expect(Math.abs(rows[1].openMs - 1000)).toBeLessThanOrEqual(100);
    expect(rows[1].transmissions).toBe(2);
    // At most once a second of stream (plus the empty table a new plan
    // starts with), each a new object.
    expect(activity.length).toBeLessThanOrEqual(1 + 9);
    expect(activity.length).toBeGreaterThan(0);
    expect(new Set(activity).size).toBe(activity.length);
    wall += 3_600_000;
    engine.resetActivity();
    expect(engine.activity()).toEqual({ since: '2026-10-15T13:10:00.000Z', elapsedMs: 0, rows: [] });
    expect(activity.at(-1)).toEqual(engine.activity());
    // Stop freezes the statistics; the same plan started again keeps them, another plan clears them.
    run(src, 0.5);
    engine.stop('user');
    const frozen = engine.activity();
    run(src, 1);
    expect(engine.activity()).toEqual(frozen);
    engine.start(plan(), { ...OPTIONS, onSignal: 'log' });
    expect(engine.activity().elapsedMs).toBe(frozen.elapsedMs);
    engine.start(plan(99_900_000, 100_100_000), { ...OPTIONS, onSignal: 'log' });
    expect(engine.activity()).toMatchObject({ elapsedMs: 0, rows: [] });
  });

  it('a carrier on through a Reset shows again as one transmission', () => {
    const { engine, run } = harness();
    engine.start(plan(), { ...OPTIONS, onSignal: 'log' });
    const src = iqSource({ rate: RATE, noiseDbfs: -50, tones: [{ offsetHz: 37_500, dbfs: -30 }] });
    run(src, 1);
    engine.resetActivity();
    run(src, 1);
    const [row] = engine.activity().rows;
    expect(row).toMatchObject({ freqHz: 100_050_000, transmissions: 1, live: true });
    expect(Math.abs(row.openMs - 1000)).toBeLessThanOrEqual(50);
  });

  it('a short blip is not a transmission; a gap under a second keeps it one', () => {
    const { engine, run } = harness();
    engine.start(plan(), { ...OPTIONS, onSignal: 'log' });
    // On 400 ms, off 600 ms: the gaps are under ACTIVITY_GAP_MS, so one transmission.
    const src = iqSource({ rate: RATE, noiseDbfs: -50, tones: [{ offsetHz: 37_500, dbfs: -30, keying: { onMs: 400, offMs: 600 } }] });
    run(src, 4);
    const [row] = engine.activity().rows;
    expect(row).toMatchObject({ freqHz: 100_050_000, transmissions: 1 });
    expect(Math.abs(row.openMs - 1600)).toBeLessThanOrEqual(100);
    // One frame above the threshold is not HIT_FRAMES: no row for it.
    expect(HIT_FRAMES).toBe(2);
    const blip = harness();
    blip.engine.start(plan(), { ...OPTIONS, onSignal: 'log' });
    blip.run(iqSource({ rate: RATE, noiseDbfs: -50, tones: [{ offsetHz: 37_500, dbfs: -30, keying: { onMs: SCAN_FRAME_MS - 10, offMs: 2000 - SCAN_FRAME_MS + 10, offsetMs: 1990 } }] }), 1.5);
    expect(blip.engine.activity().rows).toEqual([]);
    expect(blip.engine.hits()).toEqual([]);
  });

  it('a manual dBFS threshold decides on the level', () => {
    const { engine, log, run } = harness();
    // −30 dBFS carrier vs a −25 dBFS threshold: never above.
    engine.start(plan(), { ...OPTIONS, threshold: { dbfs: -25 } });
    const src = keyedSource();
    run(src, 4);
    expect(log).toEqual([]);
    engine.setOptions({ threshold: { dbfs: -35 } });
    run(src, 3); // 7.0 s: the second transmission at 6.5 s
    expect(log).toEqual([['hold', 100_050_000]]);
  });

  it('keeps the newest MAX_HITS hits, oldest first', () => {
    const { engine } = harness();
    // Every channel keyed 60 ms on, 60 ms off; resume 0 logs every opening.
    const tones = [-62_500, -37_500, -12_500, 12_500, 37_500, 62_500]
      .map(offsetHz => ({ offsetHz, dbfs: -30, keying: { onMs: 60, offMs: 60 } }));
    engine.start(plan(), { ...OPTIONS, onSignal: 'log', resumeMs: 0 });
    // 11 s of the shared noise with the six carriers on it (about 91
    // openings each; iqSource tones for that long took most of this test's time).
    const noise = sharedNoise();
    const list = carriers(RATE, tones);
    const I = new Float32Array(BLOCK_SAMPLES);
    const Q = new Float32Array(BLOCK_SAMPLES);
    for (let pos = 0; pos + BLOCK_SAMPLES <= RATE * 11; pos += BLOCK_SAMPLES) {
      mixInto(noise, pos, I, Q, RATE, list);
      engine.feed(I, Q, RATE);
    }
    const hits = engine.hits();
    expect(MAX_HITS).toBe(500);
    expect(hits).toHaveLength(MAX_HITS);
    expect(hits[0].id).not.toBe(hits.at(-1).id);
    expect(new Set(hits.map(h => h.id)).size).toBe(MAX_HITS);
    // The first ones were dropped: the oldest kept is not the first opening.
    expect(Number(hits[0].id)).toBeGreaterThan(1);
    expect(engine.hits()).not.toBe(hits); // a copy each time
  });

  it('switching to "log" during a hold lets go; nothing happens while idle', () => {
    const { engine, log, run } = harness();
    run(iqSource({ rate: RATE, noiseDbfs: -50 }), 0.5); // not started: ignored
    expect(engine.active).toBe(false);
    engine.start(plan(), OPTIONS);
    expect(engine.active).toBe(true);
    run(iqSource({ rate: RATE, noiseDbfs: -50, tones: [{ offsetHz: 37_500, dbfs: -30 }] }), 0.5);
    expect(engine.snapshot().state).toBe('holding');
    engine.setOptions({ onSignal: 'log' });
    expect(engine.snapshot()).toMatchObject({ state: 'sweeping', hold: null });
    expect(log).toEqual([['hold', 100_050_000], ['release']]);
    engine.stop('user');
    expect(engine.active).toBe(false);
  });

  it('reads on the scan VFO meter scale with levelBwHz from a real VfoChannel', () => {
    // 12.5 kHz channels round a centre between two of them: the channel's
    // own bins read the noise in 12.5 kHz, the NFM meter at 240 kS/s in
    // ~51 kHz, 6 dB more.
    const { channels } = buildChannels({ source: 'range', fromHz: 99_950_000, toHz: 100_075_000, stepHz: 12_500, group: null, list: [] }, []);
    const narrow = { channels, ...planWindows(channels, { rateHz: RATE, captureCentreHz: 100_006_250 }) };
    expect(narrow).toMatchObject({ hops: false, recentre: false });
    const vfo = new VfoChannel({ sampleRate: RATE, offsetHz: 0, mode: 'nfm', bandwidth: 12_500 });
    const levelBwHz = levelNoiseBandwidthHz(vfo);
    const meterNoise = -50 + 10 * Math.log10(levelBwHz / RATE);
    const plainNoise = -50 + 10 * Math.log10(12_500 / RATE);
    // The real meter reads that noise where the scanner says it does.
    const probe = iqSource({ rate: RATE, noiseDbfs: -50, seed: 21 });
    for (let k = 0; k < 30; k++) {
      const { I, Q } = probe.next(8192);
      vfo.process(I, Q);
      if (k === 0) vfo.snapSignalLevel();
    }
    expect(Math.abs(vfo.getSignalLevel() - meterNoise)).toBeLessThanOrEqual(1);
    expect(meterNoise - plainNoise).toBeGreaterThan(5);
    const noise = seed => cachedSource({ rate: RATE, noiseDbfs: -50, seed });
    // 1.5 dB above the meter-scale noise: nothing holds.
    const above = harness();
    above.engine.start(narrow, { ...OPTIONS, threshold: { dbfs: meterNoise + 1.5 }, levelBwHz });
    above.run(noise(22), 3);
    expect(above.log).toEqual([]);
    // Between the two readings: noise is over it on the meter scale only.
    const between = (plainNoise + meterNoise) / 2;
    const meter = harness();
    meter.engine.start(narrow, { ...OPTIONS, threshold: { dbfs: between }, levelBwHz });
    meter.run(noise(23), 0.5);
    expect(meter.log[0]?.[0]).toBe('hold');
    const plain = harness();
    plain.engine.start(narrow, { ...OPTIONS, threshold: { dbfs: between } });
    plain.run(noise(23), 3);
    expect(plain.log).toEqual([]);
    // Auto decides the same with and without the meter width.
    const keyed = keyedSource;
    const withMeter = harness();
    withMeter.engine.start(plan(), { ...OPTIONS, levelBwHz });
    withMeter.run(keyed(), 8.5); // the second hold lets go at 9.0 s
    const without = harness();
    without.engine.start(plan(), OPTIONS);
    without.run(keyed(), 8.5);
    expect(withMeter.log).toEqual([['hold', 100_050_000], ['release'], ['hold', 100_050_000]]);
    expect(without.log).toEqual(withMeter.log);
    expect(without.engine.activity().rows.map(r => [r.key, r.transmissions]))
      .toEqual(withMeter.engine.activity().rows.map(r => [r.key, r.transmissions]));
  });

  it('measures each channel on the meter of its own mode (levelBwHzByMode), else levelBwHz', () => {
    const bookmarks = [
      { id: 'am', freqHz: 99_975_000, mode: 'am', name: 'AM', bandwidthHz: null, includeInScan: true },
      { id: 'usb', freqHz: 100_000_000, mode: 'usb', name: 'USB', bandwidthHz: null, includeInScan: true },
      { id: 'nfm', freqHz: 100_050_000, mode: 'nfm', name: 'NFM', bandwidthHz: null, includeInScan: true },
    ];
    const { channels } = buildChannels({ source: 'bookmarks', group: null, stepHz: 12_500 }, bookmarks);
    const mixed = { channels, ...planWindows(channels, { rateHz: RATE, captureCentreHz: CENTRE }) };
    expect(mixed).toMatchObject({ hops: false, recentre: false });
    // Noise −50 dBFS over 240 kHz: 100 kHz of meter reads −53.8, 30 kHz −59.0.
    const { engine } = harness();
    engine.start(mixed, {
      ...OPTIONS, onSignal: 'log', threshold: { dbfs: -56.4 }, levelBwHz: 100_000, levelBwHzByMode: { nfm: 100_000, am: 30_000 },
    });
    const run = src => { for (let fed = 0; fed < RATE; fed += 4096) { const { I, Q } = src.next(4096); engine.feed(I, Q, RATE); } };
    run(iqSource({ rate: RATE, noiseDbfs: -50, seed: 31 }));
    // USB has no entry: it takes levelBwHz.
    expect([...new Set(engine.hits().map(h => h.bookmarkId))].sort()).toEqual(['nfm', 'usb']);
    // With no levelBwHz, a mode the map lacks reads its own bins: USB's
    // 2.7 kHz of noise (−69.5 dBFS) is over −75, not corrected below it.
    const own = harness();
    own.engine.start(mixed, { ...OPTIONS, onSignal: 'log', threshold: { dbfs: -75 }, levelBwHzByMode: { nfm: 100_000 } });
    const src = iqSource({ rate: RATE, noiseDbfs: -50, seed: 32 });
    for (let fed = 0; fed < RATE * 0.5; fed += 4096) { const { I, Q } = src.next(4096); own.engine.feed(I, Q, RATE); }
    expect([...new Set(own.engine.hits().map(h => h.bookmarkId))].sort()).toEqual(['am', 'nfm', 'usb']);
    // …and stays over it the whole time (a reading pulled under the floor
    // would only flicker open).
    const { elapsedMs, rows } = own.engine.activity();
    for (const key of ['99975000', '100000000']) {
      expect(rows.find(r => r.key === key)?.openMs).toBeGreaterThan(0.9 * elapsedMs);
    }
  });

  it('publishes the hits of one frame together', () => {
    const calls = [];
    const { engine, run } = harness({ onHits: list => calls.push(list.length) });
    engine.start(plan(), { ...OPTIONS, onSignal: 'log' });
    // All six channels key up together at 1.0 s.
    const tones = [-62_500, -37_500, -12_500, 12_500, 37_500, 62_500]
      .map(offsetHz => ({ offsetHz, dbfs: -30, keying: { onMs: 500, offMs: 1500, offsetMs: 1000 } }));
    run(iqSource({ rate: RATE, noiseDbfs: -50, tones }), 1.3);
    expect(calls).toEqual([6]);
  });

  it('a Reset of the statistics does not log a carrier again that closed only briefly', () => {
    const { engine, run } = harness();
    engine.start(plan(), { ...OPTIONS, onSignal: 'log' }); // resume 1000 ms
    const src = iqSource({ rate: RATE, noiseDbfs: -50, tones: [{ offsetHz: 37_500, dbfs: -30, keying: { onMs: 400, offMs: 600 } }] });
    run(src, 0.6); // on 0–0.4 s, closed since
    engine.resetActivity();
    run(src, 1.0); // on again at 1.0 s, 600 ms after it closed
    expect(engine.hits()).toHaveLength(1);
    // The statistics start over: their first transmission is that one.
    expect(engine.activity().rows[0]).toMatchObject({ key: '100050000', transmissions: 1 });
  });

  it('does not count the DC spike as a signal in the channel that holds DC', () => {
    // 100.025 MHz spans 0…+25 kHz of the capture: DC is its lowest bin.
    const { engine, log, run } = harness();
    engine.start(plan(), OPTIONS);
    run(iqSource({ rate: RATE, noiseDbfs: -50, tones: [{ offsetHz: 0, dbfs: -30 }] }), 2);
    expect(log).toEqual([]);
    expect(engine.activity().rows).toEqual([]);
    // A carrier on that channel's centre, beside the spike, still counts.
    const near = harness();
    near.engine.start(plan(), OPTIONS);
    near.run(iqSource({ rate: RATE, noiseDbfs: -50, tones: [{ offsetHz: 0, dbfs: -30 }, { offsetHz: 12_500, dbfs: -30 }] }), 0.5);
    expect(near.log).toEqual([['hold', 100_025_000]]);
  });

  it('allocates no view of a block while it measures', () => {
    const { engine, run } = harness();
    engine.start(plan(), { ...OPTIONS, onSignal: 'log' });
    const src = keyedSource();
    run(src, 0.2);
    const blocks = Array.from({ length: 40 }, () => src.next(4096));
    const spy = vi.spyOn(Object.getPrototypeOf(Float32Array.prototype), 'subarray');
    try {
      for (const { I, Q } of blocks) engine.feed(I, Q, RATE);
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  it('frames every 50 ms at the 8192-point cap, every 25 ms below it', () => {
    expect([scanFrameMs(1024), scanFrameMs(4096), scanFrameMs(8192)]).toEqual([SCAN_FRAME_MS, SCAN_FRAME_MS, SCAN_LARGE_FRAME_MS]);
    expect(SCAN_LARGE_FRAME_MS).toBe(50);
    // 1 kHz steps at 2.4 MS/s take the 8192-point FFT.
    const rate = 2_400_000;
    const { channels } = buildChannels({ source: 'range', fromHz: 144_000_000, toHz: 144_100_000, stepHz: 1_000, group: null, list: [] }, []);
    const first = planWindows(channels, { rateHz: rate, captureCentreHz: 144_000_000 });
    const khz = { channels, ...planWindows(channels, { rateHz: rate, captureCentreHz: first.windows[0].centreHz }) };
    expect(khz).toMatchObject({ ok: true, hops: false, recentre: false });
    const { engine } = harness();
    engine.start(khz, { ...OPTIONS, dwellMs: 1000, onSignal: 'log' });
    const src = iqSource({ rate, noiseDbfs: -50 });
    const feed = seconds => { const { I, Q } = src.next(Math.round(rate * seconds)); engine.feed(I, Q, rate); };
    feed(0.075); // one 50 ms frame, not three of 25 ms
    expect(engine.snapshot().progress).toBeCloseTo(0.05, 5);
    feed(0.025);
    expect(engine.snapshot().progress).toBeCloseTo(0.1, 5);
  });

  it('holds a carrier 2.5, 3.0 or 3.5 kHz from the old centre at its level (2048 points at 2.4 MS/s)', async () => {
    const rate = 2_400_000;
    // 144.2–145.8 MHz (±806.25 kHz of the usable ±900 kHz): one window.
    const { channels } = buildChannels({ source: 'range', fromHz: 144_200_000, toHz: 145_800_000, stepHz: 12_500, group: null, list: [] }, []);
    for (const offsetHz of [2_500, 3_000, 3_500]) {
      // The capture sits offsetHz above 145.000 MHz: under the DC mask
      // (±3 bins of 1172 Hz) unless the plan moves it.
      const atStart = { channels, ...planWindows(channels, { rateHz: rate, captureCentreHz: 145_000_000 + offsetHz }) };
      expect(atStart, String(offsetHz)).toMatchObject({ ok: true, hops: false, recentre: true });
      const centre = atStart.windows[0].centreHz;
      let tunedTo = null;
      const { engine, log } = harness({ hop: async c => { tunedTo = c; } });
      engine.start(atStart, OPTIONS);
      await Promise.resolve();
      await Promise.resolve();
      expect(tunedTo).toBe(centre);
      const src = iqSource({ rate, noiseDbfs: -45, tones: [{ offsetHz: 145_000_000 - centre, dbfs: -40 }] });
      for (let fed = 0; fed < rate * 0.12; fed += 32_768) { const { I, Q } = src.next(32_768); engine.feed(I, Q, rate); }
      expect(log, String(offsetHz)).toEqual([['hold', 145_000_000]]);
      expect(Math.abs(engine.snapshot().hold.dbfs + 40), String(offsetHz)).toBeLessThanOrEqual(1.5);
    }
  });

  it('lights one channel for one carrier at 1 kHz steps: a local maximum within 5 bins', () => {
    const rate = 2_400_000;
    const { channels } = buildChannels({ source: 'range', fromHz: 144_000_000, toHz: 144_100_000, stepHz: 1_000, group: null, list: [] }, []);
    const first = planWindows(channels, { rateHz: rate, captureCentreHz: 144_000_000 });
    const khz = { channels, ...planWindows(channels, { rateHz: rate, captureCentreHz: first.windows[0].centreHz }) };
    expect(khz).toMatchObject({ ok: true, hops: false, recentre: false });
    const centre = khz.windows[0].centreHz;
    // 8192 points (293 Hz bins), 50 ms frames: the Blackman-Harris main
    // lobe (±4 bins) reaches both 1 kHz neighbours.
    const FRAME = rate * 0.05;
    const I = new Float32Array(FRAME);
    const Q = new Float32Array(FRAME);
    const scan = (carriersHz, frames, eachFrame) => {
      const { engine } = harness();
      engine.start(khz, { ...OPTIONS, onSignal: 'log' });
      const noise = sharedNoise();
      const list = carriers(rate, carriersHz.map(hz => ({ offsetHz: hz - centre, dbfs: -40 })));
      for (let k = 0; k < frames; k++) {
        mixInto(noise, k * FRAME, I, Q, rate, list);
        engine.feed(I, Q, rate);
        eachFrame?.(engine, k);
      }
      return engine;
    };
    let lit = 0;
    const one = scan([144_050_000], 32, (engine, k) => {
      if (k < HIT_FRAMES) return; // open from the second frame on
      const live = engine.activity().rows.filter(r => r.live).map(r => r.freqHz);
      if (live.length === 1 && live[0] === 144_050_000) lit++;
    });
    expect(lit).toBe(30);
    expect(one.hits().map(h => h.freqHz)).toEqual([144_050_000]);
    expect(one.activity().rows.map(r => r.freqHz)).toEqual([144_050_000]);
    // Two carriers 2 kHz (6.8 bins) apart are two channels.
    const two = scan([144_050_000, 144_052_000], 6);
    expect(two.activity().rows.map(r => r.freqHz).sort((a, b) => a - b)).toEqual([144_050_000, 144_052_000]);
  });

  it('takes a channel\'s own levelBwHz before its mode\'s, and the mode\'s before levelBwHz', () => {
    const bookmarks = [
      { id: 'own', freqHz: 99_975_000, mode: 'nfm', name: 'Own', bandwidthHz: null, includeInScan: true },
      { id: 'mode', freqHz: 100_000_000, mode: 'am', name: 'Mode', bandwidthHz: null, includeInScan: true },
      { id: 'scan', freqHz: 100_050_000, mode: 'usb', name: 'Scan', bandwidthHz: null, includeInScan: true },
    ];
    const built = buildChannels({ source: 'bookmarks', group: null, stepHz: 12_500 }, bookmarks).channels;
    const channels = built.map(c => (c.bookmarkId === 'own' ? { ...c, levelBwHz: 100_000 } : c));
    const p = { channels, ...planWindows(channels, { rateHz: RATE, captureCentreHz: CENTRE }) };
    const { engine } = harness();
    // Noise −50 dBFS over 240 kHz: 100 kHz of meter reads −53.8, 30 kHz −59.0.
    engine.start(p, {
      ...OPTIONS, onSignal: 'log', threshold: { dbfs: -56.4 }, levelBwHz: 30_000, levelBwHzByMode: { nfm: 30_000, am: 100_000 },
    });
    const src = iqSource({ rate: RATE, noiseDbfs: -50, seed: 41 });
    for (let fed = 0; fed < RATE; fed += 4096) { const { I, Q } = src.next(4096); engine.feed(I, Q, RATE); }
    expect([...new Set(engine.hits().map(h => h.bookmarkId))].sort()).toEqual(['mode', 'own']);
  });

  it('a hit callback that restarts the scan leaves the old frame behind', () => {
    const log = [];
    let restarted = false;
    const engine = new ScanEngine({
      hop: async () => {},
      onHold: ch => log.push(['hold', ch.freqHz]),
      onHits: () => {
        if (restarted) return;
        restarted = true;
        engine.start(plan(99_950_000, 100_050_000), { ...OPTIONS, onSignal: 'listen' });
      },
    });
    engine.start(plan(), { ...OPTIONS, onSignal: 'log' });
    const src = iqSource({ rate: RATE, noiseDbfs: -50, tones: [{ offsetHz: 37_500, dbfs: -30 }] });
    const { I, Q } = src.next(RATE * 0.06); // the frame at 50 ms logs the hit
    engine.feed(I, Q, RATE);
    expect(restarted).toBe(true);
    // The old frame's strongest channel is an index into the OLD plan.
    expect(log).toEqual([]);
  });

  it('compares a window\'s edge channel with its plan neighbour in the next window', async () => {
    const rate = 2_400_000;
    const { channels } = buildChannels({ source: 'range', fromHz: 144_000_000, toHz: 145_500_000, stepHz: 1_000, group: null, list: [] }, []);
    const twoWindows = { channels, ...planWindows(channels, { rateHz: rate, captureCentreHz: 144_000_000 }) };
    // The first window sits 2.5 kHz below 144.000 (half a channel and the
    // 2 kHz guard, 8192 points) and holds up to 0.75 × 1.2 MHz above that,
    // less half a channel: 144.897 is its last channel.
    expect(twoWindows.windows.map(w => [channels[w.from].freqHz, channels[w.to - 1].freqHz]))
      .toEqual([[144_000_000, 144_897_000], [144_898_000, 145_500_000]]);
    // One carrier on the first window's last channel, heard from both
    // captures (each window's capture sees it at its own offset). Each run
    // goes until the fourth hop: both windows measured twice.
    const BLOCK = 32_768;
    const I = new Float32Array(BLOCK);
    const Q = new Float32Array(BLOCK);
    const scan = async (options, eachBlock, carrierHz = 144_897_000) => {
      const noise = sharedNoise();
      let centre = null;
      let tone = null;
      const h = harness({ hop: async c => { centre = c; h.log.push(['hop', c]); } });
      h.engine.start(twoWindows, options);
      const hops = () => h.log.filter(([k]) => k === 'hop').length;
      for (let pos = 0; pos + BLOCK <= noise.I.length && hops() < 4; pos += BLOCK) {
        if (tone?.centre !== centre) tone = { centre, list: carriers(rate, [{ offsetHz: carrierHz - (centre ?? carrierHz), dbfs: -30 }]) };
        mixInto(noise, pos, I, Q, rate, tone.list);
        h.engine.feed(I, Q, rate);
        eachBlock?.(h.engine);
        for (let k = 0; k < 4; k++) await Promise.resolve();
      }
      expect(hops()).toBe(4);
      return h;
    };
    const logged = await scan({ ...OPTIONS, onSignal: 'log' });
    expect(new Set(logged.log.filter(([k]) => k === 'hop').map(([, c]) => c)).size).toBe(2); // both windows swept
    expect(logged.engine.hits().map(h => h.freqHz)).toEqual([144_897_000]);
    expect(logged.engine.activity().rows.map(r => r.freqHz)).toEqual([144_897_000]);
    // The other way round: a carrier on the second window's first channel
    // does not open the first window's last one.
    const mirrored = await scan({ ...OPTIONS, onSignal: 'log' }, null, 144_898_000);
    expect(mirrored.engine.hits().map(h => h.freqHz)).toEqual([144_898_000]);
    expect(mirrored.engine.activity().rows.map(r => r.freqHz)).toEqual([144_898_000]);
    // "stay": the hold on 144.897 is skipped; the next window must not
    // then hold its neighbour 144.898 on the same carrier.
    const stayed = await scan({ ...OPTIONS, onSignal: 'stay' }, engine => {
      if (engine.snapshot().state === 'holding') engine.skip();
    });
    expect(stayed.log.filter(([k]) => k === 'hold')).toEqual([['hold', 144_897_000]]);
  }, 10_000);

  it('measures with the FFT size the plan chose (three 25 kHz channels, one window at 2048 points)', async () => {
    const rate = 2_400_000;
    // 1.755 MHz end to end, 1.78 MHz with the passbands: inside the usable
    // 1.8 MHz (0.75 of 2.4 MS/s) only from centres within 10 kHz of
    // the middle channel. At 1024 points the guard (11.7 kHz) rules all of
    // those out, at 2048 points (5.86 kHz) they fit: the plan takes 2048.
    const list = [144_100_000, 144_977_500, 145_855_000].map(freqHz => ({ freqHz, bandwidthHz: 25_000 }));
    const { channels } = buildChannels({ source: 'list', list, stepHz: 25_000 }, []);
    const oneWindow = { channels, ...planWindows(channels, { rateHz: rate, captureCentreHz: 145_000_000 }) };
    expect(oneWindow).toMatchObject({ ok: true, hops: false, recentre: true, fftSize: 2048 });
    const centre = oneWindow.windows[0].centreHz;
    // The middle channel sits 10 kHz from that centre: 8.5 bins of 1172 Hz,
    // clear of the mask; at 1024 points it would be 4.3 bins, beside it.
    expect(Math.abs(centre - 144_977_500)).toBe(10_000);
    let tunedTo = null;
    const { engine, log } = harness({ hop: async c => { tunedTo = c; } });
    engine.start(oneWindow, OPTIONS);
    await Promise.resolve();
    await Promise.resolve();
    expect(tunedTo).toBe(centre);
    const src = iqSource({ rate, noiseDbfs: -45, tones: [{ offsetHz: 144_977_500 - centre, dbfs: -40 }] });
    for (let fed = 0; fed < rate * 0.12; fed += 32_768) { const { I, Q } = src.next(32_768); engine.feed(I, Q, rate); }
    expect(log).toEqual([['hold', 144_977_500]]);
    expect(Math.abs(engine.snapshot().hold.dbfs + 40)).toBeLessThanOrEqual(0.5);
  });

  it('reads a carrier on a channel exactly at the DC guard within 0.5 dB', () => {
    const rate = 2_400_000;
    const guard = DC_GUARD_BINS * (rate / 2048);
    const ch = { key: '145000000', freqHz: 145_000_000, mode: null, bandwidthHz: null, label: null, bookmarkId: null, widthHz: 12_500 };
    const atGuard = { channels: [ch], windows: [{ centreHz: 145_000_000 - guard, from: 0, to: 1 }], hops: false, recentre: false, fftSize: 2048 };
    const { engine, log } = harness();
    engine.start(atGuard, OPTIONS);
    const src = iqSource({ rate, noiseDbfs: -45, tones: [{ offsetHz: guard, dbfs: -40 }] });
    for (let fed = 0; fed < rate * 0.12; fed += 32_768) { const { I, Q } = src.next(32_768); engine.feed(I, Q, rate); }
    expect(log).toEqual([['hold', 145_000_000]]);
    expect(Math.abs(engine.snapshot().hold.dbfs + 40)).toBeLessThanOrEqual(0.5);
  });

  it('hears a carrier anywhere across a window boundary, and once when it sits on a channel', async () => {
    // Each window measures the boundary pair on its own bin grid, so the two
    // can disagree on which channel holds a carrier between them by up to a
    // bin. An out-of-window neighbour therefore takes the peak only when it
    // reads 3 dB higher: no carrier falls between the two decisions.
    const { channels } = buildChannels({ source: 'range', fromHz: 144_000_000, toHz: 145_999_000, stepHz: 1_000, group: null, list: [] }, []);
    const BLOCK = 32_768;
    const I = new Float32Array(BLOCK);
    const Q = new Float32Array(BLOCK);
    // The shared noise record serves every rate (every run reaches its third
    // hop within its first 0.41 s at 3.2 MS/s). Each run adds its own carrier
    // (a phasor: fast and continuous).
    const noise = sharedNoise();
    const missed = [];
    let runs = 0;
    for (const [rate, dbfs] of [[1_800_000, -30], [2_400_000, -30], [2_560_000, -30], [3_200_000, -30], [3_200_000, -60]]) {
      const sweepPlan = { channels, ...planWindows(channels, { rateHz: rate, captureCentreHz: 144_000_000 }) };
      expect(sweepPlan).toMatchObject({ ok: true, hops: true, fftSize: 8192 });
      const lastHz = channels[sweepPlan.windows[0].to - 1].freqHz;
      const amp = 10 ** (dbfs / 20);
      // The two grids disagree within a bin of the midpoint between the
      // channels: those offsets, every 25 Hz, and the two channels themselves.
      const binHz = rate / 8192;
      const offsets = [0, 1_000];
      for (let offsetHz = 25; offsetHz < 1_000; offsetHz += 25) if (Math.abs(offsetHz - 500) <= binHz) offsets.push(offsetHz);
      for (const offsetHz of offsets) {
        runs++;
        const carrierHz = lastHz + offsetHz;
        let centre = null;
        const hops = [];
        const engine = new ScanEngine({ hop: async c => { centre = c; hops.push(c); } });
        engine.start(sweepPlan, { ...OPTIONS, onSignal: 'log' });
        let re = 1;
        let im = 0;
        let stepRe = 1;
        let stepIm = 0;
        let toneFor;
        // Until the third hop: the first window and the second both measured.
        for (let pos = 0; pos + BLOCK <= noise.I.length && hops.length < 3; pos += BLOCK) {
          if (centre !== toneFor) {
            toneFor = centre;
            const w = (2 * Math.PI * (carrierHz - (centre ?? carrierHz))) / rate;
            stepRe = Math.cos(w);
            stepIm = Math.sin(w);
          }
          for (let n = 0; n < BLOCK; n++) {
            I[n] = noise.I[pos + n] + amp * re;
            Q[n] = noise.Q[pos + n] + amp * im;
            const next = re * stepRe - im * stepIm;
            im = re * stepIm + im * stepRe;
            re = next;
          }
          const norm = 1 / Math.hypot(re, im);
          re *= norm;
          im *= norm;
          engine.feed(I, Q, rate);
          for (let k = 0; k < 4; k++) await Promise.resolve();
        }
        const label = `${rate / 1e6} MS/s ${dbfs} dBFS +${offsetHz} Hz`;
        expect(hops.length, label).toBeGreaterThanOrEqual(3);
        const heard = engine.hits().map(h => h.freqHz);
        if (heard.length === 0) missed.push(label);
        for (const hz of heard) expect([lastHz, lastHz + 1_000], label).toContain(hz);
        if (offsetHz === 0 || offsetHz === 1_000) expect(heard, label).toEqual([carrierHz]);
      }
    }
    expect(runs).toBe(137);
    expect(missed).toEqual([]);
  }, 20_000);

  it('refuses a plan whose fftSize is not a power of two in range', () => {
    const { engine } = harness();
    const p = plan();
    expect(p.fftSize).toBe(1024);
    expect(engine.start({ ...p, fftSize: 3000 }, OPTIONS)).toBe(false);
    expect(engine.start({ ...p, fftSize: 16_384 }, OPTIONS)).toBe(false);
    expect(engine.start({ ...p, fftSize: 512 }, OPTIONS)).toBe(false);
    expect(engine.active).toBe(false);
    expect(engine.start({ ...p, fftSize: 2048 }, OPTIONS)).toBe(true);
    // A hand-built plan without one gets the minimum.
    expect(engine.start({ ...p, fftSize: undefined }, OPTIONS)).toBe(true);
  });

  describe('measures out-of-window neighbours only inside the capture', () => {
    // N ends window 0 (centred 1 MHz below it, so N sits 1.0 MHz up its
    // 1.2 MHz half). W, 400 Hz above N and 450 kHz wide, pokes past that
    // capture's edge; M, 900 Hz above N, does not. Window 1 holds W and M.
    const rate = 2_400_000;
    const f0 = 145_000_000;
    const ch = (freqHz, widthHz) => ({ key: String(freqHz), freqHz, mode: null, bandwidthHz: null, label: null, bookmarkId: null, widthHz });
    const edge = {
      channels: [ch(f0, 1_000), ch(f0 + 400, 450_000), ch(f0 + 900, 1_000)],
      windows: [{ centreHz: f0 - 1_000_000, from: 0, to: 1 }, { centreHz: f0 + 100_000, from: 1, to: 3 }],
      hops: true, recentre: false, fftSize: 8192,
    };
    const sweep = async tones => {
      let centre = edge.windows[0].centreHz;
      const hops = [];
      const engine = new ScanEngine({ hop: async c => { centre = c; hops.push(c); } });
      engine.start(edge, { ...OPTIONS, onSignal: 'log' });
      const sources = new Map(edge.windows.map(w => [w.centreHz, iqSource({
        rate, noiseDbfs: -45, seed: 71, tones: tones.map(([hz, dbfs]) => ({ offsetHz: hz - w.centreHz, dbfs })),
      })]));
      for (let fed = 0; fed < rate * 0.6 && hops.length < 2; fed += 16_384) {
        const { I, Q } = sources.get(centre).next(16_384);
        engine.feed(I, Q, rate);
        for (let k = 0; k < 4; k++) await Promise.resolve();
      }
      expect(hops.length).toBe(2);
      return engine.hits().map(h => h.freqHz);
    };

    it('a neighbour poking past the capture is not measured (it would read a carrier the clamped bins catch)', async () => {
      // A −20 dBFS carrier inside W's passband, 1.1 MHz up window 0: W,
      // measured there, would read it and take N's peak.
      const heard = await sweep([[f0, -30], [f0 + 100_400, -20]]);
      expect(heard).toContain(f0);
    });

    it('a neighbour beyond it is still measured (the span skips, it does not stop)', async () => {
      // A carrier on M: N reads its main lobe, and only M can tell window 0
      // that N is not the peak.
      const heard = await sweep([[f0 + 900, -30]]);
      expect(heard).not.toContain(f0);
    });
  });
});

// Seen on the real stick: a scan of 92.2–93.8 MHz at 100 kHz on the real stick
// listed RMF FM on 93.0 MHz and its own sidebands on 92.7–93.1 as five
// stations. A channel counts only as the local maximum among plan
// neighbours closer than its bandwidth (the scan VFO's for a range, the
// channel's own for a bookmark), as the Signals grid merges by mode.
describe('one station, one hit: neighbours within the channel bandwidth', () => {
  const rate = 2_400_000;
  const CAPTURE = 93_050_000;
  // A WFM-like station: 75 kHz peak deviation by a programme tone, the
  // 19 kHz pilot and a 38 kHz stereo-like subcarrier (≈ 2 × (75 + 41) kHz
  // wide by Carson's rule), −20 dBFS, on 93.0 MHz.
  function wfmStation(stationHz, seconds, { dbfs = -20, noiseDbfs = -50 } = {}) {
    const noise = iqSource({ rate, noiseDbfs, seed: 19 });
    const count = Math.round(rate * seconds);
    const { I, Q } = noise.next(count);
    const a = 10 ** (dbfs / 20);
    let phase = 0;
    const offset = stationHz - CAPTURE;
    for (let n = 0; n < count; n++) {
      const t = n / rate;
      const m = 0.55 * Math.sin(2 * Math.PI * 1_000 * t) + 0.1 * Math.sin(2 * Math.PI * 19_000 * t)
        + 0.35 * Math.sin(2 * Math.PI * 38_000 * t) * Math.sin(2 * Math.PI * 3_000 * t);
      phase += (2 * Math.PI * (offset + 75_000 * m)) / rate;
      I[n] += a * Math.cos(phase);
      Q[n] += a * Math.sin(phase);
    }
    return { I, Q };
  }
  let signal;
  beforeAll(() => { signal = wfmStation(93_000_000, 0.4); });
  const scanWith = (p, options) => {
    const { engine } = harness();
    engine.start(p, { ...OPTIONS, onSignal: 'log', ...options });
    for (let at = 0; at + 32_768 <= signal.I.length; at += 32_768) {
      engine.feed(signal.I.subarray(at, at + 32_768), signal.Q.subarray(at, at + 32_768), rate);
    }
    return engine.hits().map(h => h.freqHz).sort((x, y) => x - y);
  };

  it('should hit only the carrier of a 200 kHz station at 100 kHz steps with the scan VFO in WFM', () => {
    const { channels } = buildChannels({ source: 'range', fromHz: 92_200_000, toHz: 93_800_000, stepHz: 100_000, group: null, list: [] }, []);
    const p = { channels, ...planWindows(channels, { rateHz: rate, captureCentreHz: CAPTURE }) };
    expect(p).toMatchObject({ ok: true, hops: false, recentre: false });
    expect(scanWith(p, { bandwidthHz: 200_000 })).toEqual([93_000_000]);
  });

  it('should hit only the carrier of a WFM bookmark among its neighbours (the channel\'s own bandwidth)', () => {
    const bookmarks = [92_900_000, 93_000_000, 93_100_000].map((freqHz, k) => ({
      id: `b${k}`, freqHz, mode: 'wfm', name: `B${k}`, bandwidthHz: null, includeInScan: true,
    }));
    const { channels } = buildChannels({ source: 'bookmarks', group: null, stepHz: 100_000 }, bookmarks);
    expect(channels.map(c => c.widthHz)).toEqual([200_000, 200_000, 200_000]);
    const p = { channels, ...planWindows(channels, { rateHz: rate, captureCentreHz: CAPTURE }) };
    expect(scanWith(p, {})).toEqual([93_000_000]);
  });

  it('should keep two NFM carriers 25 kHz apart as two hits with a 12.5 kHz scan VFO', () => {
    const { channels } = buildChannels({ source: 'range', fromHz: 144_900_000, toHz: 145_100_000, stepHz: 12_500, group: null, list: [] }, []);
    const p = { channels, ...planWindows(channels, { rateHz: rate, captureCentreHz: 145_006_250 }) };
    const { engine } = harness();
    engine.start(p, { ...OPTIONS, onSignal: 'log', bandwidthHz: 12_500 });
    const src = iqSource({ rate, noiseDbfs: -50, tones: [{ offsetHz: 145_025_000 - 145_006_250, dbfs: -40 }, { offsetHz: 145_050_000 - 145_006_250, dbfs: -34 }] });
    for (let fed = 0; fed < rate * 0.3; fed += 32_768) { const { I, Q } = src.next(32_768); engine.feed(I, Q, rate); }
    expect(engine.hits().map(h => h.freqHz).sort((x, y) => x - y)).toEqual([145_025_000, 145_050_000]);
  });

  it('should follow a change of the scan VFO\'s bandwidth mid-scan, and forget it on a start that names none', () => {
    const { channels } = buildChannels({ source: 'range', fromHz: 92_200_000, toHz: 93_800_000, stepHz: 100_000, group: null, list: [] }, []);
    const p = { channels, ...planWindows(channels, { rateHz: rate, captureCentreHz: CAPTURE }) };
    const { engine } = harness();
    const feed = (from, to) => {
      for (let at = from; at + 32_768 <= to; at += 32_768) {
        engine.feed(signal.I.subarray(at, at + 32_768), signal.Q.subarray(at, at + 32_768), rate);
      }
    };
    engine.start(p, { ...OPTIONS, onSignal: 'log', bandwidthHz: 200_000 });
    feed(0, 65_536);
    // The VFO goes to NFM 12.5 kHz: the sidebands are channels of their own again.
    engine.setOptions({ bandwidthHz: 12_500 });
    feed(65_536, signal.I.length);
    expect(engine.hits().map(h => h.freqHz).sort((x, y) => x - y)).toEqual([92_900_000, 93_000_000]);
    engine.start(p, { ...OPTIONS, onSignal: 'log', bandwidthHz: 200_000 });
    engine.start(p, { ...OPTIONS, onSignal: 'log' });
    expect(engine.bandwidthHz).toBe(0);
  });

  // A window measures its plan neighbours OUTSIDE it as far
  // as its widest channel reaches, so a station just across a boundary
  // still suppresses its own sideband in the window it is not in.
  it('should hit a station once when it sits on either side of a window boundary', async () => {
    const { channels } = buildChannels({ source: 'range', fromHz: 92_000_000, toHz: 94_400_000, stepHz: 100_000, group: null, list: [] }, []);
    const p = { channels, ...planWindows(channels, { rateHz: rate, captureCentreHz: 90_000_000 }) };
    expect(p).toMatchObject({ ok: true, hops: true });
    expect(p.windows).toHaveLength(2);
    const lastOf0 = channels[p.windows[0].to - 1].freqHz;
    const firstOf1 = channels[p.windows[1].from].freqHz;
    expect(firstOf1 - lastOf0).toBe(100_000);
    const BLOCK = 32_768;
    const sweep = async stationHz => {
      // The station regenerated against whatever the stick is tuned to.
      const noise = iqSource({ rate, noiseDbfs: -50, seed: 23 });
      let centre = null;
      let phase = 0;
      let n = 0;
      const hops = [];
      const engine = new ScanEngine({ hop: async c => { centre = c; hops.push(c); } });
      engine.start(p, { ...OPTIONS, onSignal: 'log', bandwidthHz: 200_000 });
      // Both windows measured twice (the recentre to window 0 is the first hop).
      for (let block = 0; block < 400 && hops.length < 5; block++) {
        const { I, Q } = noise.next(BLOCK);
        if (centre !== null) {
          const offset = stationHz - centre;
          for (let i = 0; i < BLOCK; i++, n++) {
            const t = n / rate;
            const m = 0.55 * Math.sin(2 * Math.PI * 1_000 * t) + 0.1 * Math.sin(2 * Math.PI * 19_000 * t)
              + 0.35 * Math.sin(2 * Math.PI * 38_000 * t) * Math.sin(2 * Math.PI * 3_000 * t);
            phase += (2 * Math.PI * (offset + 75_000 * m)) / rate;
            I[i] += 0.1 * Math.cos(phase);
            Q[i] += 0.1 * Math.sin(phase);
          }
        }
        engine.feed(I, Q, rate);
        for (let k = 0; k < 4; k++) await Promise.resolve();
      }
      expect(hops.length).toBeGreaterThanOrEqual(5);
      return engine.hits().map(h => h.freqHz).sort((x, y) => x - y);
    };
    expect(await sweep(firstOf1)).toEqual([firstOf1]);
    expect(await sweep(lastOf0)).toEqual([lastOf0]);
  }, 30_000);

  // Auto's noise floor is the median of the usable middle
  // of the capture (0.75 of the rate): energy between 0.75
  // and 0.85 of the capture, where the edges roll off on the real stick,
  // must not raise it. Read from the engine's own frame floor
  // (level.floorPerBin, what Auto's threshold is built from).
  it('should leave Auto\'s noise floor alone with strong signals between 0.75 and 0.85 of the capture', () => {
    const { channels } = buildChannels({ source: 'range', fromHz: 144_200_000, toHz: 145_800_000, stepHz: 12_500, group: null, list: [] }, []);
    const p = { channels, ...planWindows(channels, { rateHz: rate, captureCentreHz: 145_006_250 }) };
    expect(p).toMatchObject({ ok: true, hops: false, recentre: false, fftSize: 2048 });
    const FRAME = rate * 0.025;
    const floorWith = list => {
      const { engine } = harness();
      engine.start(p, { ...OPTIONS, onSignal: 'log' });
      const I = new Float32Array(FRAME);
      const Q = new Float32Array(FRAME);
      mixInto(sharedNoise(), 0, I, Q, rate, list);
      engine.feed(I, Q, rate);
      return 10 * Math.log10(engine.level.floorPerBin);
    };
    // A carrier every 2 kHz from 910 to 1014 kHz off centre on both sides,
    // −30 dBFS each: 0.758–0.845 of the rate, about a tenth of the bins.
    const strip = [];
    for (let hz = 910_000; hz < 1_015_000; hz += 2_000) strip.push({ offsetHz: hz, dbfs: -30 }, { offsetHz: -hz, dbfs: -30 });
    const quiet = floorWith(carriers(rate, []));
    const loud = floorWith(carriers(rate, strip));
    expect(Math.abs(loud - quiet)).toBeLessThan(0.1);
  });
});
