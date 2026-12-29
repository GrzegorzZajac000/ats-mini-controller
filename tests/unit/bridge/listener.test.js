// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { applyCtl, applyState, canCommand, initialListener, leaseOf } from '@/bridge/guest/listenerModel';
import { RESULT_TIMEOUT_MS, createIntents, refusalKey } from '@/bridge/guest/intents';

const SESSION = { t: 'session', protocol: 1, device: { label: 'ATS Mini', firmware: '2.42' }, control: true, commands: ['left', 'right', 'nextBand'], bands: ['31 m'], modes: ['AM', 'FM'] };
const frame = (seq, hz = 9580000) => ({ t: 'state', seq, frequencyHz: hz, mode: 'AM', bandName: '31 m', stepIdx: '5k', bandwidthIdx: '4.0k', agcIdx: 0, rssi: 42, snr: 18 });
const apply = (model, ...msgs) => msgs.reduce((m, msg) => applyCtl(m, msg).model, model);

describe('listener model', () => {
  it('keeps the newest state snapshot and drops late ones from the unordered channel', () => {
    let m = applyState(initialListener(), frame(5));
    m = applyState(m, frame(4, 1));
    expect(m.state.frequencyHz).toBe(9580000);
    m = applyState(m, frame(6, 7200000));
    expect(m).toMatchObject({ seq: 6, state: { frequencyHz: 7200000 } });
  });

  it('takes the session, sorts the slots, and tells whether a command is offered', () => {
    const m = apply(initialListener(), SESSION, { t: 'slots', slots: [{ slotNumber: 3, band: 'LW', frequency: 225000, mode: 'AM', name: 'PR1' }, { slotNumber: 1, band: '31 m', frequency: 9580000, mode: 'AM', name: '' }] });
    expect(m.session.device).toEqual({ label: 'ATS Mini', firmware: '2.42' });
    expect(m.slots.map(s => s.slotNumber)).toEqual([1, 3]);
    expect(canCommand(m, 'nextBand')).toBe(true);
    expect(canCommand(m, 'agcUp')).toBe(false);
  });

  it('derives the lease from the guest’s own id', () => {
    let m = apply(initialListener(), SESSION);
    expect(leaseOf(m, 'me000001')).toBe('free');
    m = apply(m, { t: 'lease', holder: 'me000001' });
    expect(leaseOf(m, 'me000001')).toBe('mine');
    m = apply(m, { t: 'lease', holder: 'other0001', holderNumber: 2 });
    expect(leaseOf(m, 'me000001')).toBe('other');
    expect(m.lease.number).toBe(2);
    expect(leaseOf(apply(m, { t: 'lease', holder: 'other0001' }), 'me000001')).toBe('other');
    expect(apply(m, { t: 'lease', holder: 'other0001' }).lease.number).toBe(null);
  });

  it('turns control off: no slots, no lease, and says so', () => {
    const m = apply(initialListener(), SESSION, { t: 'slots', slots: [{ slotNumber: 1, band: 'x', frequency: 1, mode: 'AM', name: '' }] }, { t: 'lease', holder: 'me000001' });
    const { model, events } = applyCtl(m, { t: 'notice', kind: 'controlOff' });
    expect(leaseOf(model, 'me000001')).toBe('off');
    expect(model.slots).toEqual([]);
    expect(model.lease.holder).toBe(null);
    expect(events).toEqual([{ type: 'notice', kind: 'controlOff' }]);
  });

  it('an empty slot list means "none" only once the host sent it after control was allowed', () => {
    let m = apply(initialListener(), SESSION);
    expect(m).toMatchObject({ slots: [], slotsKnown: false }); // the host reads the radio first
    m = apply(m, { t: 'slots', slots: [] });
    expect(m.slotsKnown).toBe(true);
    // What the host sends: controlOff, then the withdrawal `slots: []`; later controlOn, and the slots only after its read.
    m = apply(m, { t: 'notice', kind: 'controlOff' }, { t: 'slots', slots: [] });
    expect(m).toMatchObject({ slots: [], slotsKnown: false });
    m = apply(m, { t: 'notice', kind: 'controlOn' });
    expect(m).toMatchObject({ slots: [], slotsKnown: false }); // no "none" before the host's read is in
    m = apply(m, { t: 'slots', slots: [{ slotNumber: 1, band: 'x', frequency: 1, mode: 'AM', name: '' }] });
    expect(m).toMatchObject({ slotsKnown: true, slots: [{ slotNumber: 1 }] });
    expect(apply(m, { ...SESSION, control: false }).slotsKnown).toBe(false);
  });

  it('tracks radio and audio loss and passes the session-level notices on', () => {
    let m = apply(initialListener(), SESSION, { t: 'notice', kind: 'radioLost' }, { t: 'notice', kind: 'audioLost' });
    expect(m).toMatchObject({ radioLost: true, audioLost: true });
    m = apply(m, { t: 'notice', kind: 'radioBack' }, { t: 'notice', kind: 'audioBack' });
    expect(m).toMatchObject({ radioLost: false, audioLost: false });
    expect(applyCtl(m, { t: 'notice', kind: 'stopping' }).events).toEqual([{ type: 'stopped' }]);
    expect(applyCtl(m, { t: 'notice', kind: 'kicked' }).events).toEqual([{ type: 'kicked' }]);
    expect(applyCtl(m, { t: 'result', id: 1, ok: true }).events).toEqual([{ type: 'result', msg: { t: 'result', id: 1, ok: true } }]);
    expect(applyCtl(m, { t: 'notice', kind: 'toString' }).events).toEqual([]);
  });
});

describe('intents', () => {
  afterEach(() => vi.useRealTimers());

  it('numbers requests, sends exactly the protocol’s shapes and resolves on the result', async () => {
    const sent = [];
    const intents = createIntents({ send: msg => { sent.push(msg); return true; } });
    const tune = intents.tune(9580000, 'AM');
    const cmd = intents.command('nextBand');
    const recall = intents.recall(4);
    intents.release();
    expect(sent).toEqual([{ t: 'tune', hz: 9580000, mode: 'AM', id: 1 }, { t: 'cmd', name: 'nextBand', id: 2 }, { t: 'recall', slotNumber: 4, id: 3 }, { t: 'release' }]);
    expect(intents.tune(7200000)).toBeInstanceOf(Promise);
    expect(sent.at(-1)).toEqual({ t: 'tune', hz: 7200000, id: 4 });
    expect(intents.handleResult({ t: 'result', id: 2, ok: false, reason: 'lease' })).toBe(true);
    expect(intents.handleResult({ t: 'result', id: 99, ok: true })).toBe(false);
    intents.handleResult({ t: 'result', id: 1, ok: true });
    intents.handleResult({ t: 'result', id: 3, ok: false });
    expect(await tune).toEqual({ ok: true, reason: null });
    expect(await cmd).toEqual({ ok: false, reason: 'lease' });
    expect(await recall).toEqual({ ok: false, reason: 'unknown' });
  });

  it('fails at once on a closed channel and after the timeout without an answer', async () => {
    vi.useFakeTimers();
    const closed = createIntents({ send: () => false });
    expect(await closed.tune(1000)).toEqual({ ok: false, reason: 'disconnected' });
    const silent = createIntents({ send: () => true });
    const p = silent.command('left');
    vi.advanceTimersByTime(RESULT_TIMEOUT_MS);
    expect(await p).toEqual({ ok: false, reason: 'timeout' });
    expect(silent.pending).toBe(0);
  });

  it('cancels everything still waiting when the link goes', async () => {
    const intents = createIntents({ send: () => true });
    const a = intents.tune(1000);
    const b = intents.recall(1);
    intents.cancelAll();
    expect(await Promise.all([a, b])).toEqual([{ ok: false, reason: 'disconnected' }, { ok: false, reason: 'disconnected' }]);
  });

  it('maps refusal reasons to message keys, silences a superseded tune and never reads the prototype', () => {
    expect(refusalKey('lease')).toBe('lease');
    expect(refusalKey('out-of-range')).toBe('outOfRange');
    expect(refusalKey('no-status')).toBe('notReady');
    expect(refusalKey('range')).toBe('outOfRange');
    expect(refusalKey('command')).toBe('command');
    expect(refusalKey('unknown')).toBe('unknown');
    expect(refusalKey('superseded')).toBe(null);
    expect(refusalKey('constructor')).toBe('unknown');
    expect(refusalKey('reboot')).toBe('unknown');
  });
});
