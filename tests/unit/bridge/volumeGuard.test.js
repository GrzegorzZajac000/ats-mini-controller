// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createVolumeGuard, DRIFT_QUIET_MS, rampVolume } from '@/bridge/host/volumeGuard';

// A radio that applies volume presses when it sends its next status frame
// (every 500 ms of fake time), optionally losing the first `lose` presses.
function fakeRadio(start, { lose = 0, silent = false } = {}) {
  let volume = start;
  let pending = 0;
  let lost = lose;
  let t = 0;
  const sent = [];
  return {
    sent,
    now: () => t,
    send: name => { sent.push(name); if (lost > 0) { lost -= 1; return; } pending += name === 'volumeUp' ? 1 : -1; },
    frames: {
      latest: () => (silent ? null : { volume }),
      next: async () => {
        t += 500;
        if (silent) return null;
        volume = Math.max(0, Math.min(63, volume + pending));
        pending = 0;
        return { volume };
      },
    },
    set volume(v) { volume = v; },
  };
}

describe('volume ramp', () => {
  it('ramps up to 47 in one burst and reports progress', async () => {
    const r = fakeRadio(35);
    const progress = [];
    expect(await rampVolume({ target: 47, send: r.send, frames: r.frames, now: r.now, onProgress: v => progress.push(v) })).toEqual({ ok: true, volume: 47 });
    expect(r.sent).toEqual(Array(12).fill('volumeUp'));
    expect(progress).toEqual([35, 47]);
  });

  it('ramps down, and needs no press at the target', async () => {
    const r = fakeRadio(63);
    expect(await rampVolume({ target: 47, send: r.send, frames: r.frames, now: r.now })).toEqual({ ok: true, volume: 47 });
    expect(r.sent.every(n => n === 'volumeDown')).toBe(true);
    const at = fakeRadio(47);
    expect(await rampVolume({ target: 47, send: at.send, frames: at.frames, now: at.now })).toEqual({ ok: true, volume: 47 });
    expect(at.sent).toEqual([]);
  });

  it('measures again and sends the rest when presses were lost', async () => {
    const r = fakeRadio(40, { lose: 3 });
    expect(await rampVolume({ target: 47, send: r.send, frames: r.frames, now: r.now })).toEqual({ ok: true, volume: 47 });
    expect(r.sent).toHaveLength(10);
  });

  it('gives up without frames, and stops when aborted', async () => {
    const silent = fakeRadio(0, { silent: true });
    expect(await rampVolume({ target: 47, send: silent.send, frames: silent.frames, now: silent.now })).toEqual({ ok: false, reason: 'noFrames', volume: null });
    const r = fakeRadio(10);
    const ctl = new AbortController();
    ctl.abort();
    expect((await rampVolume({ target: 47, send: r.send, frames: r.frames, now: r.now, signal: ctl.signal })).reason).toBe('aborted');
  });

  it('reports stuck when the radio never reaches the target', async () => {
    const r = fakeRadio(40);
    r.send = () => {};
    expect((await rampVolume({ target: 47, send: r.send, frames: r.frames, now: r.now })).reason).toBe('stuck');
  });
});

// A command queue that writes one press per second (a hidden tab's clamped
// timers; BLE is slower still): sendCommand resolves when its press was
// written, and the radio applies a press only then. Status every 500 ms.
function slowRadio(start, { writeMs = 1000 } = {}) {
  const radio = { volume: start, sent: [] };
  let free = 0;
  radio.send = name => {
    radio.sent.push(name);
    free = Math.max(Date.now(), free) + writeMs;
    return new Promise((resolve, reject) => {
      setTimeout(() => {
        if (radio.reject?.(name)) { reject(new Error('write failed')); return; }
        radio.volume += name === 'volumeUp' ? 1 : -1;
        resolve(true);
      }, free - Date.now());
    });
  };
  radio.frames = {
    latest: () => ({ volume: radio.volume }),
    next: timeoutMs => new Promise(resolve => { setTimeout(() => resolve({ volume: radio.volume }), Math.min(500, timeoutMs)); }),
  };
  return radio;
}

describe('volume ramp behind a slow command queue', () => {
  afterEach(() => vi.useRealTimers());

  it('waits until every press of a burst was written before its settle window starts: no second burst, no overshoot', async () => {
    vi.useFakeTimers();
    const r = slowRadio(35);
    let result;
    rampVolume({ target: 47, send: r.send, frames: r.frames, now: () => Date.now() }).then(x => { result = x; });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(result).toEqual({ ok: true, volume: 47 });
    expect(r.sent).toHaveLength(12);
    expect(r.volume).toBe(47);
  });

  it('a press whose promise rejects is a lost press, measured again, never an unhandled rejection', async () => {
    vi.useFakeTimers();
    const r = slowRadio(44, { writeMs: 50 });
    let failures = 1;
    r.reject = () => failures-- > 0;
    let result;
    rampVolume({ target: 47, send: r.send, frames: r.frames, now: () => Date.now() }).then(x => { result = x; });
    await vi.advanceTimersByTimeAsync(20_000);
    expect(result).toEqual({ ok: true, volume: 47 });
    expect(r.sent).toHaveLength(4);
  });

  it('release() ends a ramp still waiting for its presses to be written', async () => {
    vi.useFakeTimers();
    const r = slowRadio(20);
    const s = { lockVolume: vi.fn(() => ({ k: 1 })), unlockVolume: vi.fn(() => true), sendCommand: vi.fn(name => r.send(name)) };
    const guard = createVolumeGuard({ serial: s, frames: r.frames, now: () => Date.now() });
    let result;
    guard.ramp().then(x => { result = x; });
    await vi.advanceTimersByTimeAsync(2000);
    expect(result).toBeUndefined();
    guard.release();
    await vi.advanceTimersByTimeAsync(0);
    expect(result).toMatchObject({ ok: false, reason: 'aborted' });
    expect(guard.ramping).toBe(false);
  });
});

describe('volume guard', () => {
  const serial = () => ({ lockVolume: vi.fn(() => ({ k: 1 })), unlockVolume: vi.fn(() => true), sendCommand: vi.fn() });

  it('locks once at 47 and ramps with the lock’s key', async () => {
    const r = fakeRadio(20);
    const s = serial();
    s.sendCommand.mockImplementation(name => r.send(name));
    const guard = createVolumeGuard({ serial: s, frames: r.frames, now: r.now });
    expect(await guard.ramp()).toEqual({ ok: true, volume: 47 });
    guard.lock();
    expect(s.lockVolume).toHaveBeenCalledTimes(1);
    expect(s.lockVolume).toHaveBeenCalledWith(47);
    expect(s.sendCommand).toHaveBeenCalledWith('volumeUp', { volumeKey: { k: 1 } });
    guard.release();
    expect(s.unlockVolume).toHaveBeenCalledWith({ k: 1 });
    expect(guard.locked).toBe(false);
  });

  afterEach(() => vi.useRealTimers());

  // Streams a status frame every 500 ms of fake time, as the radio does.
  const stream = async (guard, volumes) => { for (const v of volumes) { guard.frame({ volume: v }); await vi.advanceTimersByTimeAsync(500); } };
  const setup = (opts = {}) => {
    vi.useFakeTimers();
    const r = fakeRadio(47);
    const s = serial();
    s.sendCommand.mockImplementation(name => r.send(name));
    const onDrift = vi.fn();
    const onRestored = vi.fn();
    const guard = createVolumeGuard({ serial: s, frames: r.frames, now: r.now, onDrift, onRestored, ...opts });
    guard.lock();
    return { r, s, onDrift, onRestored, guard };
  };

  it('does not undo a knob that keeps turning, and undoes it DRIFT_QUIET_MS after the last change', async () => {
    const { r, s, onDrift, onRestored, guard } = setup();
    await stream(guard, [48, 49, 50, 51, 52, 53]); // 3 s of turning: a change every frame
    expect(onDrift).not.toHaveBeenCalled();
    r.volume = 53;
    // last change was frame 53, 500 ms ago; repeated frames at 53 must not restart the wait
    await stream(guard, [53]);
    expect(onDrift).not.toHaveBeenCalled();
    await stream(guard, [53]);
    expect(onDrift).toHaveBeenCalledWith(53);
    await vi.waitFor(() => expect(onRestored).toHaveBeenCalledWith({ ok: true, volume: 47 }));
    expect(s.sendCommand).toHaveBeenCalledTimes(6);
  });

  it('undoes a knob resting off target while frames keep arriving', async () => {
    const { r, onDrift, onRestored, guard } = setup();
    r.volume = 52;
    await stream(guard, Array(4).fill(52));
    expect(onDrift).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(onRestored).toHaveBeenCalledWith({ ok: true, volume: 47 }));
  });

  it('release mid-restore stops the presses and skips onRestored', async () => {
    vi.useFakeTimers();
    const s = serial();
    const frames = { latest: () => ({ volume: 20 }), next: () => new Promise(res => { setTimeout(() => res({ volume: 20 }), 500); }) };
    const onRestored = vi.fn();
    const guard = createVolumeGuard({ serial: s, frames, onRestored });
    guard.lock();
    guard.frame({ volume: 20 });
    await vi.advanceTimersByTimeAsync(DRIFT_QUIET_MS + 600);
    const before = s.sendCommand.mock.calls.length;
    expect(before).toBeGreaterThan(0);
    expect(guard.ramping).toBe(true);
    guard.release();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(s.sendCommand).toHaveBeenCalledTimes(before);
    expect(onRestored).not.toHaveBeenCalled();
    expect(guard.ramping).toBe(false);
  });

  it('settles a rejected restore through onRestored, and a failed restore is not retried or repeated', async () => {
    const { r, s, onDrift, onRestored, guard } = setup();
    r.volume = 30;
    s.sendCommand.mockImplementation(() => { throw new Error('port gone'); });
    await stream(guard, Array(5).fill(30));
    await vi.advanceTimersByTimeAsync(0);
    expect(onRestored).toHaveBeenCalledTimes(1);
    expect(onRestored).toHaveBeenCalledWith({ ok: false, reason: 'error', volume: null });
    await stream(guard, [31, 32, 33, 34, 35, 36, 37, 38]);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(onDrift).toHaveBeenCalledTimes(1);
    expect(onRestored).toHaveBeenCalledTimes(1);
    expect(s.sendCommand).toHaveBeenCalledTimes(1);
  });

  it('a stuck restore also stops automatic retries, and release lets a new share start fresh', async () => {
    const { r, s, onDrift, onRestored, guard } = setup();
    r.volume = 30;
    s.sendCommand.mockImplementation(() => {}); // presses go nowhere
    await stream(guard, Array(4).fill(30));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(onRestored).toHaveBeenCalledTimes(1);
    expect(onRestored.mock.calls[0][0].reason).toBe('stuck');
    await stream(guard, [31, 32, 33, 34, 35]);
    await vi.advanceTimersByTimeAsync(5000);
    expect(onDrift).toHaveBeenCalledTimes(1);
    guard.release();
    guard.lock();
    await stream(guard, [31, 31, 31, 31]);
    expect(onDrift).toHaveBeenCalledTimes(2);
  });

  it('ignores frames at the target, frames without a volume, and everything before the lock or after release', () => {
    vi.useFakeTimers();
    const onDrift = vi.fn();
    const guard = createVolumeGuard({ serial: serial(), frames: fakeRadio(47).frames, onDrift });
    guard.frame({ volume: 30 });
    guard.lock();
    guard.frame({ volume: 47 });
    guard.frame({ frequencyHz: 1 });
    guard.frame({ volume: 30 });
    guard.release();
    vi.advanceTimersByTime(DRIFT_QUIET_MS * 2);
    expect(onDrift).not.toHaveBeenCalled();
  });
});
