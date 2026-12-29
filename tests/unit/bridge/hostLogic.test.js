// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { GUEST_COMMANDS } from '@/bridge/commands';
import { createAdmission, delayAfter, LOCK_AFTER } from '@/bridge/host/admission';
import { checkIntent } from '@/bridge/host/intents';
import { firmwareLabel, sessionMessage, slotsMessage, stateMessage } from '@/bridge/host/stateFrames';
import { createLease } from '@/bridge/lease';
import { validateHostCtl, validateState } from '@/bridge/messages';
import { createTokenBucket } from '@/bridge/tokenBucket';

describe('admission backoff', () => {
  it('waits 1, 2, 4 … 60 s from the fifth consecutive failure', () => {
    expect([1, 4, 5, 6, 7, 10, 11, 50].map(delayAfter)).toEqual([0, 0, 1, 2, 4, 32, 60, 60]);
  });

  it('refuses joins inside the wait with busy + retryAfter, and a success resets it', () => {
    const a = createAdmission();
    for (let i = 0; i < 4; i += 1) expect(a.fail(0)).toEqual({ locked: false });
    expect(a.check(0)).toEqual({ ok: true });
    expect(a.fail(1000)).toEqual({ locked: false, retryAfter: 1 });
    expect(a.check(1500)).toEqual({ ok: false, reason: 'busy', retryAfter: 1 });
    expect(a.check(2000)).toEqual({ ok: true });
    expect(a.fail(2000)).toEqual({ locked: false, retryAfter: 2 });
    a.succeed();
    expect(a.failures).toBe(0);
    expect(a.check(2001)).toEqual({ ok: true });
  });

  it('locks the room after 100 consecutive failures', () => {
    const a = createAdmission();
    let last;
    for (let i = 0; i < LOCK_AFTER; i += 1) last = a.fail(i * 100_000);
    expect(last.locked).toBe(true);
    expect(a.locked).toBe(true);
    expect(a.check(10 ** 12)).toEqual({ ok: false, reason: 'full', locked: true });
  });
});

describe('guest intents', () => {
  const bands = [{ name: 'VHF', minHz: 64_000_000, maxHz: 108_000_000 }, { name: 'ALL', minHz: 150_000, maxHz: 30_000_000 }];
  const slots = [{ slotNumber: 3, band: '31M', frequency: 9_580_000, mode: 'AM', name: 'R Australia' }, { slotNumber: 4, band: 'VHF', frequency: 0, mode: 'FM', name: '' }];
  const ctx = (over = {}) => ({ guestId: 'g1', now: 0, control: true, lease: createLease(), bucket: createTokenBucket(), commands: [...GUEST_COMMANDS], bands, slots, ...over });

  it('turns a valid tune, command and recall into actions and takes the lease', () => {
    const c = ctx();
    expect(checkIntent({ t: 'tune', id: 1, hz: 9_580_000, mode: 'AM' }, c)).toEqual({ ok: true, action: { kind: 'tune', hz: 9_580_000, mode: 'AM' }, took: true });
    expect(checkIntent({ t: 'cmd', id: 2, name: 'nextBand' }, c)).toEqual({ ok: true, action: { kind: 'cmd', name: 'nextBand' }, took: false });
    expect(checkIntent({ t: 'recall', id: 3, slotNumber: 3 }, c).action).toEqual({ kind: 'recall', slot: slots[0] });
    expect(c.lease.holder(0)).toBe('g1');
  });

  it('refuses with control off, over the rate limit and while another guest holds the lease', () => {
    expect(checkIntent({ t: 'cmd', id: 1, name: 'left' }, ctx({ control: false }))).toEqual({ ok: false, reason: 'control' });
    const c = ctx();
    for (let i = 0; i < 10; i += 1) checkIntent({ t: 'cmd', id: i, name: 'left' }, c);
    expect(checkIntent({ t: 'cmd', id: 11, name: 'left' }, c)).toEqual({ ok: false, reason: 'rate' });
    const lease = createLease();
    lease.claim('g2', 0);
    expect(checkIntent({ t: 'cmd', id: 1, name: 'left' }, ctx({ lease }))).toEqual({ ok: false, reason: 'lease', holder: 'g2' });
  });

  it('refuses an out-of-band tune without counting it, counts unknown commands and missing slots as invalid, and none takes the lease', () => {
    const c = ctx({ commands: ['left'] });
    expect(checkIntent({ t: 'tune', id: 1, hz: 50_000_000 }, c)).toEqual({ ok: false, reason: 'range' });
    expect(checkIntent({ t: 'cmd', id: 2, name: 'agcUp' }, c)).toEqual({ ok: false, reason: 'command', invalid: true });
    expect(checkIntent({ t: 'recall', id: 3, slotNumber: 4 }, c)).toEqual({ ok: false, reason: 'slot', invalid: true });
    expect(checkIntent({ t: 'recall', id: 4, slotNumber: 9 }, c).reason).toBe('slot');
    expect(c.lease.holder(0)).toBe(null);
  });

  it('release frees the lease only for its holder, and an idled-out holder is expired first', () => {
    const c = ctx();
    checkIntent({ t: 'cmd', id: 1, name: 'left' }, c);
    expect(checkIntent({ t: 'release' }, { ...c, guestId: 'g2' })).toEqual({ ok: true, action: { kind: 'release', released: false } });
    expect(checkIntent({ t: 'release' }, c)).toEqual({ ok: true, action: { kind: 'release', released: true } });
    checkIntent({ t: 'cmd', id: 2, name: 'left' }, { ...c, now: 1000 });
    expect(checkIntent({ t: 'release' }, { ...c, now: 1000 + 2 * 60 * 1000 }).action.released).toBe(false);
  });
});

describe('messages built from the radio', () => {
  const frame = { frequencyHz: 9_580_000, mode: 'AM', bandName: '31M', stepIdx: '5k', bandwidthIdx: '4.0k', agcIdx: 0, volume: 47, rssi: 42, snr: 18, voltage: '4.02' };

  it('state forwards the status frame, labels included, and passes the validator', () => {
    const msg = stateMessage(frame, 7);
    expect(msg).toEqual({ t: 'state', seq: 7, frequencyHz: 9_580_000, mode: 'AM', bandName: '31M', stepIdx: '5k', bandwidthIdx: '4.0k', agcIdx: 0, rssi: 42, snr: 18 });
    expect(validateState(JSON.stringify(msg)).ok).toBe(true);
    const sparse = stateMessage({ frequencyHz: 7_074_000.4, mode: null, bandName: null, stepIdx: '', agcIdx: -1, rssi: NaN }, 8);
    expect(sparse).toMatchObject({ frequencyHz: 7_074_000, mode: '', bandName: '', stepIdx: null, agcIdx: null, rssi: null });
    expect(validateState(JSON.stringify(sparse)).ok).toBe(true);
    expect(stateMessage(null, 1)).toBe(null);
  });

  it('session and slots pass the validator', () => {
    const session = sessionMessage({ firmware: firmwareLabel('official', '2.42'), control: false, commands: ['left', 'right'], bands: [{ name: 'VHF' }, { name: '15M' }, { name: '15M' }] });
    expect(session).toEqual({ t: 'session', protocol: 1, device: { label: 'ATS Mini', firmware: '2.42' }, control: false, commands: ['left', 'right'], bands: ['VHF', '15M'], modes: ['AM', 'LSB', 'USB', 'FM'] });
    expect(validateHostCtl(JSON.stringify(session)).ok).toBe(true);
    const slots = slotsMessage([{ slotNumber: 1, band: 'VHF', frequency: 145_500_000, mode: 'FM', name: 'Repeater' }, { slotNumber: 2, band: 'VHF', frequency: 0, mode: 'FM' }, null, { slotNumber: 3, band: '31M', frequency: 9_580_000, mode: 'AM', name: 'A very long station name' }]);
    expect(slots.slots.map(s => s.slotNumber)).toEqual([1, 3]);
    expect(slots.slots[1].name).toBe('A very long stat');
    expect(validateHostCtl(JSON.stringify(slots)).ok).toBe(true);
    expect(firmwareLabel('monster', '2.33')).toBe('Monster 2.33');
    expect(firmwareLabel('official', null)).toBe('');
  });
});
