// App code (not a port). The IqSource contract: one suite
// every driver passes, run for the fake source the service tests use
// (tests/contract/fakeIqSource.test.js) and for the RTL stick's adapter over
// the e2e fake stick in jsdom (tests/contract/rtlSdrSource.test.js), and
// later for each new driver. It asks only what SdrService relies on:
//
// - the capabilities are a valid, frozen descriptor, the same object on
//   every read while nothing changes;
// - start() emits 'started', then 'samples' (float32 I/Q) at the rate the
//   source reports, within 2 % over at least 1 s of its own time;
// - a tunable source: setFrequency inside the ranges resolves to the
//   frequency programmed, outside them rejects with SourceError
//   'out-of-range'; an untunable one (an IQ file) refuses every
//   setFrequency as 'unsupported';
// - setSampleRate takes only the offered rates ('invalid' otherwise);
// - gain, settings and tools as the capabilities say: setGain(null) only
//   with a hardware AGC, a manual gain inside its range, each listed stage,
//   no unknown stage, no setting nobody offers, no unknown tool;
// - pause tokens park the stream, and only the last one released resumes it;
// - getStats() counts up while streaming, and its controlEpoch moves on a
//   deliberate interruption (a retune; for an untunable source a rate
//   change, or with one rate a pause);
// - stop() emits 'stopped' once and may be called again;
// - a recorded source (capabilities.playback set, an IQ file) has a
//   transport: only the listed speeds, seek, loop and pause park and resume
//   the samples, and the end of the file without loop keeps the source
//   running with no more samples;
// - an unplug emits exactly one 'error' (a source that cannot be unplugged,
//   a file, passes no `unplug` and skips this).
//
// On the fake clock: vitest's fake timers with `performance` and `Date`
// faked too, advanced a millisecond at a time with the promise jobs run in
// between. Both fakes pace their streams on that clock (the RTL fake stick
// on target.performance and setTimeout, the fake source on performance.now
// and setTimeout), so "1 s" is a second of the source's own time, the same
// on a busy machine as on an idle one: a real-time measurement under load
// only measured the machine.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { validateCapabilities } from '@/sdr/sources/capabilities.js';
import { toSourceError } from '@/sdr/sources/sourceErrors.js';

const FAKED = ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance', 'Date'];

/** Let `ms` of fake time pass, a millisecond at a time. */
async function sleep(ms) {
  for (let i = 0; i < ms; i++) await vi.advanceTimersByTimeAsync(1);
}

/** Await a source call while the fake clock runs (its own timers settle it). */
async function settle(promise, timeoutMs = 10_000) {
  let done = false;
  let value;
  let error;
  promise.then(v => { done = true; value = v; }, e => { done = true; error = e; });
  for (let i = 0; i < timeoutMs && !done; i++) await vi.advanceTimersByTimeAsync(1);
  if (!done) throw new Error(`a call did not settle in ${timeoutMs} ms of fake time`);
  if (error) throw error;
  return value;
}

async function waitFor(predicate, timeoutMs, what) {
  for (let i = 0; i < timeoutMs && !predicate(); i++) await vi.advanceTimersByTimeAsync(1);
  if (!predicate()) throw new Error(`timed out waiting for ${what}`);
}

const refusal = promise => settle(promise).then(() => null, e => e);

/** Every 'radio' event of a source, with its arrival time and sample count. */
function record(source) {
  const events = [];
  source.addEventListener('radio', event => {
    const { type, I, Q, error } = event.detail;
    events.push({ type, t: performance.now(), n: type === 'samples' ? I.length : 0, I, Q, error });
  });
  return {
    events,
    of: type => events.filter(e => e.type === type),
    samplesSince: t => events.filter(e => e.type === 'samples' && e.t > t),
  };
}

/**
 * @param {string} name
 * @param {() => Promise<{
 *   Source: { staticCapabilities(): Object },
 *   source: Object,       a stopped source of that class
 *   target: *,            what its start() takes
 *   unplug?: () => *,     takes the device away mid-stream (absent: nothing to unplug)
 *   cleanup?: () => *,
 *   tuneHz?: number,      an in-range frequency to retune to (default: the middle of the top range)
 * }>} setup
 */
export function describeIqSourceContract(name, setup) {
  describe(`IqSource contract: ${name}`, () => {
    let rig = null;
    const open = async () => {
      rig = await setup();
      return rig;
    };
    const running = async () => {
      const r = await open();
      const rec = record(r.source);
      await settle(r.source.start(r.target));
      await waitFor(() => rec.of('samples').length > 0, 3000, 'the first samples');
      return { ...r, rec };
    };
    beforeEach(() => {
      vi.useFakeTimers({ toFake: FAKED, now: 1_000_000 });
    });
    afterEach(async () => {
      if (rig) {
        try {
          await settle(rig.source.stop());
        } catch {
          // A source that is gone already.
        }
        await rig.cleanup?.();
        rig = null;
      }
      vi.useRealTimers();
    });

    it('its capabilities are a valid descriptor, frozen and stable, before and after start', async () => {
      const { Source, source, target } = await open();
      const fixed = Source.staticCapabilities();
      expect(validateCapabilities(fixed)).toBe(fixed);
      expect(Object.isFrozen(fixed)).toBe(true);
      expect(validateCapabilities(source.capabilities)).toBe(source.capabilities);
      await settle(source.start(target));
      const caps = source.capabilities;
      expect(validateCapabilities(caps)).toBe(caps);
      expect(Object.isFrozen(caps) && Object.isFrozen(caps.ranges) && Object.isFrozen(caps.gain)).toBe(true);
      expect(source.capabilities).toBe(caps);
      expect(caps.driverId).toBe(fixed.driverId);
      expect(caps.sampleRates).toContain(source.getSampleRate());
    });

    it('start emits started, then float32 samples at the reported rate (within 2 % over 1 s)', async () => {
      const { source, rec } = await running();
      const types = rec.events.map(e => e.type);
      expect(types.indexOf('started')).toBeGreaterThanOrEqual(0);
      expect(types.indexOf('started')).toBeLessThan(types.indexOf('samples'));
      expect(source.isRunning()).toBe(true);
      const block = rec.of('samples')[0];
      expect(block.I).toBeInstanceOf(Float32Array);
      expect(block.Q).toBeInstanceOf(Float32Array);
      expect(block.Q).toHaveLength(block.I.length);
      // Past the start-up (a stick may hand over its FIFO at once), from
      // one block's arrival to another's at least 1 s later.
      await sleep(200);
      const first = rec.of('samples').at(-1);
      await sleep(1300);
      const after = rec.samplesSince(first.t);
      const last = after.at(-1);
      expect(last.t - first.t).toBeGreaterThanOrEqual(1000);
      const measured = (after.reduce((sum, e) => sum + e.n, 0) / (last.t - first.t)) * 1000;
      expect(Math.abs(measured / source.getSampleRate() - 1), `measured ${measured} vs ${source.getSampleRate()} S/s`).toBeLessThan(0.02);
    }, 15_000);

    it('setFrequency: inside the ranges resolves to the frequency programmed, outside rejects out-of-range; untunable refuses', async () => {
      const { source, tuneHz } = await running();
      const { ranges, maxTuneHz, tunable } = source.capabilities;
      if (!tunable) {
        const before = source.getFrequency();
        for (const hz of [tuneHz ?? before, before + 100_000, maxTuneHz + 1_000_000]) {
          expect(toSourceError(await refusal(source.setFrequency(hz))).code, String(hz)).toBe('unsupported');
        }
        expect(source.getFrequency()).toBe(before);
        return;
      }
      const top = ranges.at(-1);
      const hz = tuneHz ?? Math.round((top.fromHz + top.toHz) / 2);
      const real = await settle(source.setFrequency(hz));
      expect(Number.isFinite(real)).toBe(true);
      expect(Math.abs(real - hz)).toBeLessThan(1000);
      expect(source.getFrequency()).toBe(real);
      for (const outside of [maxTuneHz + 1_000_000, -1]) {
        const error = await refusal(source.setFrequency(outside));
        expect(toSourceError(error).code, String(outside)).toBe('out-of-range');
      }
      expect(source.getFrequency()).toBe(real);
    }, 15_000);

    it('setSampleRate takes only the offered rates', async () => {
      const { source } = await running();
      const { sampleRates } = source.capabilities;
      const other = sampleRates.find(r => r !== source.getSampleRate()) ?? sampleRates[0];
      const real = await settle(source.setSampleRate(other));
      expect(Math.abs(real / other - 1)).toBeLessThan(0.001);
      const before = source.getSampleRate();
      const error = await refusal(source.setSampleRate(sampleRates[0] + 1));
      expect(toSourceError(error).code).toBe('invalid');
      expect(source.getSampleRate()).toBe(before);
    }, 15_000);

    it('gain, settings and tools follow the capabilities', async () => {
      const { source } = await running();
      const { gain } = source.capabilities;
      const auto = await refusal(source.setGain(null));
      if (gain.auto) expect(auto).toBeNull();
      else expect(toSourceError(auto).code).toBe('unsupported');
      if (gain.manual) {
        const db = 'valuesDb' in gain.manual ? gain.manual.valuesDb[0] : (gain.manual.minDb + gain.manual.maxDb) / 2;
        expect(await refusal(source.setGain(db)), String(db)).toBeNull();
      }
      for (const stage of gain.stages) {
        expect(await refusal(source.setStageGain(stage.id, stage.defaultValue ?? stage.min)), stage.id).toBeNull();
      }
      expect(toSourceError(await refusal(source.setStageGain('nope', 1))).code).toBe('unsupported');
      for (const key of ['offsetTuning', 'nope']) {
        expect(toSourceError(await refusal(source.applySetting(key, true))).code, key).toBe('unsupported');
      }
      expect(source.tool('nope')).toBeNull();
      // The read twin of applySetting answers a key it does not know with null.
      expect(source.readSetting('nope')).toBeNull();
      // A software gain loop may be held and released for a reason; a source
      // without one answers false. The stream keeps going either way.
      expect(typeof source.holdGainLoop('contract', true)).toBe('boolean');
      expect(typeof source.holdGainLoop('contract', false)).toBe('boolean');
      expect(source.isRunning()).toBe(true);
    }, 15_000);

    it('pause tokens park the stream; it resumes only when the last one is released', async () => {
      const { source, rec } = await running();
      const a = source.pauseStreaming();
      const b = source.pauseStreaming();
      expect(await settle(source.whenParked())).toBe(true);
      let since = performance.now();
      await sleep(200);
      expect(rec.samplesSince(since)).toEqual([]);
      source.resumeStreaming(a);
      since = performance.now();
      await sleep(200);
      expect(rec.samplesSince(since)).toEqual([]);
      // An unknown token is a no-op.
      source.resumeStreaming(Symbol('stranger'));
      source.resumeStreaming(b);
      since = performance.now();
      await waitFor(() => rec.samplesSince(since).length > 0, 2000, 'samples after the last resume');
    }, 15_000);

    it('getStats counts up while streaming, and controlEpoch moves on a deliberate interruption', async () => {
      const { source, tuneHz } = await running();
      // A recorded source has no transfers to count (an IQ file):
      // getStats() stays null, which the health poll reads as "no verdict".
      if (source.getStats() === null) {
        expect(source.capabilities.transport).toBe('file');
        await sleep(200);
        expect(source.getStats()).toBeNull();
        return;
      }
      const s1 = source.getStats();
      for (const key of ['totalTransfers', 'droppedTransfers', 'totalBytes', 'controlEpoch']) {
        expect(Number.isFinite(s1[key]), key).toBe(true);
      }
      await sleep(200);
      const s2 = source.getStats();
      expect(s2.totalTransfers).toBeGreaterThan(s1.totalTransfers);
      expect(s2.totalBytes).toBeGreaterThan(s1.totalBytes);
      expect(s2.droppedTransfers).toBeGreaterThanOrEqual(s1.droppedTransfers);
      const { tunable, ranges, sampleRates } = source.capabilities;
      if (tunable) {
        const top = ranges.at(-1);
        await settle(source.setFrequency((tuneHz ?? Math.round((top.fromHz + top.toHz) / 2)) + 100_000));
      } else if (sampleRates.length > 1) {
        await settle(source.setSampleRate(sampleRates.find(r => r !== source.getSampleRate())));
      } else {
        const token = source.pauseStreaming();
        await settle(source.whenParked());
        source.resumeStreaming(token);
      }
      expect(source.getStats().controlEpoch).toBeGreaterThan(s2.controlEpoch);
    }, 15_000);

    it('stop emits stopped once, ends the samples and may be called again', async () => {
      const { source, rec } = await running();
      await settle(source.stop());
      await settle(source.stop());
      expect(source.isRunning()).toBe(false);
      const since = performance.now();
      await sleep(150);
      expect(rec.samplesSince(since)).toEqual([]);
      expect(rec.of('stopped')).toHaveLength(1);
      expect(rec.of('error')).toEqual([]);
    }, 15_000);

    it('an unplug emits exactly one error, and the stream ends', async ctx => {
      const { source, rec, unplug } = await running();
      if (!unplug) ctx.skip();
      await settle(Promise.resolve(unplug()));
      await waitFor(() => rec.of('error').length > 0, 5000, 'the error');
      await waitFor(() => !source.isRunning(), 3000, 'the stream to end');
      await sleep(300);
      const errors = rec.of('error');
      expect(errors).toHaveLength(1);
      expect(toSourceError(errors[0].error).code).toBe('transfer');
    }, 15_000);

    describe('playback (a recorded source)', () => {
      const playing = async ctx => {
        const r = await running();
        if (!r.source.capabilities.playback) ctx.skip();
        return r;
      };

      it('takes only the listed speeds', async ctx => {
        const { source } = await playing(ctx);
        const { speeds } = source.capabilities.playback;
        expect(speeds).toContain(1);
        for (const speed of speeds) expect(await settle(source.setSpeed(speed))).toBe(speed);
        for (const speed of [0, 3, -1, Math.max(...speeds) * 2]) {
          expect(toSourceError(await refusal(source.setSpeed(speed))).code, String(speed)).toBe('invalid');
        }
        await settle(source.setSpeed(1));
        expect(source.playbackState().speed).toBe(1);
      }, 15_000);

      it('pause parks the samples and play resumes them; the source keeps running', async ctx => {
        const { source, rec } = await playing(ctx);
        expect(source.pause()).toBe(true);
        let since = performance.now();
        await sleep(300);
        expect(rec.samplesSince(since)).toEqual([]);
        expect(source.isRunning()).toBe(true);
        expect(source.playbackState()).toMatchObject({ playing: false, ended: false });
        expect(source.play()).toBe(true);
        since = performance.now();
        await waitFor(() => rec.samplesSince(since).length > 0, 2000, 'samples after play');
      }, 15_000);

      it('seek moves the position, inside [0, duration)', async ctx => {
        const { source } = await playing(ctx);
        const { durationSec } = source.playbackState();
        const at = source.seek(durationSec / 2);
        expect(Math.abs(at - durationSec / 2)).toBeLessThan(0.001);
        expect(source.seek(durationSec * 2)).toBeLessThan(durationSec);
        expect(source.seek(-1)).toBe(0);
      }, 15_000);

      it('the end without loop: still running, no more samples; with loop the samples go on', async ctx => {
        const { source, rec } = await playing(ctx);
        const { durationSec } = source.playbackState();
        source.seek(Math.max(0, durationSec - 0.2));
        await waitFor(() => source.playbackState().ended, 3000, 'the end');
        expect(source.isRunning()).toBe(true);
        let since = performance.now();
        await sleep(400);
        expect(rec.samplesSince(since)).toEqual([]);
        expect(source.setLoop(true)).toBe(true);
        source.seek(Math.max(0, durationSec - 0.2));
        source.play();
        await sleep(600);
        since = performance.now();
        await waitFor(() => rec.samplesSince(since).length > 0, 2000, 'samples past the wrap');
        expect(source.playbackState().ended).toBe(false);
      }, 15_000);
    });
  });
}
