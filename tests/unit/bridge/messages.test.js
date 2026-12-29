// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { GUEST_COMMANDS, guestCommandsFor } from '@/bridge/commands';
import { getDevice } from '@/devices/registry';
import parseSerialLog from '@/functions/parseSerialLog';
import { validateGuestCtl, validateHostCtl, validateSignal, validateState } from '@/bridge/messages';

const j = o => JSON.stringify(o);

describe('guest commands', () => {
  it('never include volume, backlight, sleep, encoder clicks, calibration or log toggling', () => {
    for (const forbidden of ['volumeUp', 'volumeDown', 'backlightUp', 'backlightDown', 'sleepOn', 'sleepOff', 'ok', 'encoderShortPress', 'calibrationUp', 'calibrationDown', 'toggleLog', 'screenshot', 'setTheme']) {
      expect(GUEST_COMMANDS).not.toContain(forbidden);
    }
  });

  it('are intersected with what the profile supports', () => {
    const profile = { supportsCommand: name => name !== 'agcDown' };
    expect(guestCommandsFor(profile)).toEqual(GUEST_COMMANDS.filter(n => n !== 'agcDown'));
    expect(guestCommandsFor(null)).toEqual([]);
  });
});

describe('guest → host ctl messages', () => {
  it('accept the five intent shapes', () => {
    for (const m of [{ t: 'tune', id: 1, hz: 9580000 }, { t: 'tune', id: 2, hz: 7074000, mode: 'USB' }, { t: 'cmd', id: 3, name: 'nextBand' }, { t: 'recall', id: 4, slotNumber: 12 }, { t: 'release' }, { t: 'reoffer', sdp: 'v=0', mac: 'abc_-1' }]) {
      expect(validateGuestCtl(j(m))).toEqual({ ok: true, msg: m });
    }
  });

  it('refuse forbidden commands, extra keys, bad numbers, unknown types and non-JSON', () => {
    expect(validateGuestCtl(j({ t: 'cmd', id: 1, name: 'volumeUp' })).reason).toBe('badShape');
    expect(validateGuestCtl(j({ t: 'tune', id: 1, hz: 9580000, raw: 'F9580\r' })).reason).toBe('badShape');
    expect(validateGuestCtl(j({ t: 'tune', id: 1, hz: 9.5 })).reason).toBe('badShape');
    expect(validateGuestCtl(j({ t: 'tune', id: -1, hz: 9580000 })).reason).toBe('badShape');
    expect(validateGuestCtl(j({ t: 'tune', id: 1, hz: 9580000, mode: 'CW' })).reason).toBe('badShape');
    expect(validateGuestCtl(j({ t: 'recall', id: 1, slotNumber: 100 })).reason).toBe('badShape');
    expect(validateGuestCtl(j({ t: 'setVolume', id: 1 })).reason).toBe('unknownType');
    expect(validateGuestCtl('{"t":').reason).toBe('notJson');
    expect(validateGuestCtl(j([1, 2])).reason).toBe('notMessage');
    expect(validateGuestCtl(42).reason).toBe('notText');
    expect(validateGuestCtl(j({ t: 'release', pad: 'x'.repeat(17000) })).reason).toBe('tooLarge');
  });

  it('refuse a host-only message from a guest', () => {
    expect(validateGuestCtl(j({ t: 'lease', holder: null })).reason).toBe('unknownType');
  });
});

describe('host → guest messages', () => {
  it('accept session, slots, lease, result, notice and state', () => {
    const ok = [
      { t: 'session', protocol: 1, device: { label: 'ATS Mini', firmware: '2.42' }, control: true, commands: ['left', 'right'], bands: ['31 m', 'VHF'], modes: ['AM', 'FM'] },
      { t: 'slots', slots: [{ slotNumber: 1, band: '31 m', frequency: 9580000, mode: 'AM', name: 'R Australia' }] },
      { t: 'lease', holder: 'Ab3dEf7h' }, { t: 'lease', holder: null },
      { t: 'result', id: 3, ok: false, reason: 'lease' }, { t: 'notice', kind: 'radioLost' },
    ];
    for (const m of ok) expect(validateHostCtl(j(m)).ok).toBe(true);
    const state = { t: 'state', seq: 7, frequencyHz: 9580000, mode: 'AM', bandName: '31 m', stepIdx: '5k', bandwidthIdx: '4.0k', agcIdx: 0, rssi: 42, snr: null };
    expect(validateState(j(state))).toEqual({ ok: true, msg: state });
  });

  it('accept the iceRestart notice exactly and still refuse a host-sent reoffer', () => {
    expect(validateHostCtl(j({ t: 'notice', kind: 'iceRestart' }))).toEqual({ ok: true, msg: { t: 'notice', kind: 'iceRestart' } });
    expect(validateHostCtl(j({ t: 'notice', kind: 'iceRestart', x: 1 })).reason).toBe('badShape');
    expect(validateHostCtl(j({ t: 'reoffer', sdp: 'v=0', mac: 'abc_-1' })).reason).toBe('unknownType');
  });

  it('refuse a session that offers a forbidden command and an unknown notice', () => {
    expect(validateHostCtl(j({ t: 'session', protocol: 1, device: { label: 'x', firmware: 'y' }, control: true, commands: ['volumeUp'], bands: [], modes: [] })).ok).toBe(false);
    expect(validateHostCtl(j({ t: 'notice', kind: 'reboot' })).ok).toBe(false);
  });
});

describe('state snapshots', () => {
  const base = { t: 'state', seq: 1, frequencyHz: 9580000, mode: 'AM', bandName: '31M', stepIdx: '5k', bandwidthIdx: '4.0k', agcIdx: 0, rssi: 42, snr: 18 };

  it('take stepIdx and bandwidthIdx as a 1–16 character label, an integer 0–255 or null', () => {
    for (const v of ['5k', '100k', '4.0k', 'Auto', 'x'.repeat(16), 0, 255, null]) {
      expect(validateState(j({ ...base, stepIdx: v })).ok, String(v)).toBe(true);
      expect(validateState(j({ ...base, bandwidthIdx: v })).ok, String(v)).toBe(true);
    }
  });

  it('refuse an over-long or empty label, an out-of-range number and an object', () => {
    for (const v of ['x'.repeat(17), '', 256, -1, 1.5, { label: '5k' }, ['5k'], true]) {
      expect(validateState(j({ ...base, stepIdx: v })).reason, JSON.stringify(v)).toBe('badShape');
      expect(validateState(j({ ...base, bandwidthIdx: v })).reason, JSON.stringify(v)).toBe('badShape');
    }
  });

  // Producer contract: the host maps parseSerialLog()'s object onto the nine
  // state fields; seq is the host's own snapshot counter (Berndt frames carry
  // no seqNum). If this fails, the guest would never see a real status frame.
  const toState = (parsed, seq) => ({
    t: 'state', seq, frequencyHz: parsed.frequencyHz, mode: parsed.mode, bandName: parsed.bandName,
    stepIdx: parsed.stepIdx, bandwidthIdx: parsed.bandwidthIdx, agcIdx: parsed.agcIdx, rssi: parsed.rssi, snr: parsed.snr,
  });

  it('accept what parseSerialLog makes of real AM and FM status frames', () => {
    const am = parseSerialLog('242,9580,0,0,31M,AM,5k,4.0k,0,47,42,18,0,4.02,7');
    const fm = parseSerialLog('242,10170,0,0,VHF,FM,100k,Auto,0,47,30,12,0,4.01,8');
    expect(am).toMatchObject({ frequencyHz: 9580000, stepIdx: '5k', bandwidthIdx: '4.0k' });
    expect(fm).toMatchObject({ frequencyHz: 101700000, stepIdx: '100k', bandwidthIdx: 'Auto' });
    for (const [i, parsed] of [am, fm].entries()) {
      const state = toState(parsed, i + 1);
      expect(validateState(j(state))).toEqual({ ok: true, msg: state });
    }
  });
});

describe('signaling frames', () => {
  const token = 'A'.repeat(43);
  it('accept each role’s own messages', () => {
    for (const m of [{ t: 'claim', hostToken: token }, { t: 'reclaim', hostToken: token }, { t: 'to', guestId: 'Ab3dEf7h', payload: { t: 'cpace1', sid: 'x', yHost: 'y' } }, { t: 'admit', guestId: 'Ab3dEf7h' }, { t: 'reject', guestId: 'Ab3dEf7h', reason: 'password', retryAfter: 8 }, { t: 'turn-refresh' }, { t: 'close' }]) {
      expect(validateSignal('host', j(m)).ok).toBe(true);
    }
    for (const m of [{ t: 'join', protocol: 1 }, { t: 'to-host', payload: { t: 'cpace2', yGuest: 'y', sdp: 'v=0', mac: 'm' } }, { t: 'turn' }]) {
      expect(validateSignal('guest', j(m)).ok).toBe(true);
    }
  });

  it('refuse the other role’s messages, short tokens, unknown payloads and oversized frames', () => {
    expect(validateSignal('guest', j({ t: 'admit', guestId: 'Ab3dEf7h' })).reason).toBe('unknownType');
    expect(validateSignal('host', j({ t: 'claim', hostToken: 'short' })).reason).toBe('badShape');
    expect(validateSignal('guest', j({ t: 'to-host', payload: { t: 'shell' } })).reason).toBe('badShape');
    expect(validateSignal('guest', j({ t: 'turn', pad: 'x'.repeat(2000) })).reason).toBe('tooLarge');
    expect(validateSignal('guest', j({ t: 'to-host', payload: { t: 'cand', c: 'x'.repeat(70 * 1024) } })).reason).toBe('tooLarge');
    expect(validateSignal('admin', j({ t: 'close' })).reason).toBe('unknownRole');
  });
});

describe('guest commands on the real profiles', () => {
  it('keeps the official firmware’s full allowlist and never offers volume', () => {
    const official = guestCommandsFor(getDevice('official'));
    expect(official).toContain('nextBand');
    expect(official).toContain('left');
    expect(official).not.toContain('volumeUp');
  });

  it('gives Monster all twelve guest commands and Berndt none', () => {
    expect(guestCommandsFor(getDevice('monster'))).toEqual([...GUEST_COMMANDS]);
    expect(GUEST_COMMANDS).toHaveLength(12);
    expect(guestCommandsFor(getDevice('berndt'))).toEqual([]);
  });
});

describe('hostile input never throws', () => {
  const validators = {
    guestCtl: validateGuestCtl,
    hostCtl: validateHostCtl,
    state: validateState,
    signalHost: raw => validateSignal('host', raw),
    signalGuest: raw => validateSignal('guest', raw),
    signalUnknownRole: raw => validateSignal('admin', raw),
    signalProtoRole: raw => validateSignal('__proto__', raw),
    signalCtorRole: raw => validateSignal('constructor', raw),
  };
  const inputs = [
    ...['__proto__', 'constructor', 'toString', 'hasOwnProperty', 'valueOf'].map(t => j({ t })),
    '{"t":"tune","__proto__":{"x":1},"id":1,"hz":9580000}',
    '{"t":"release","__proto__":{"t":"admit"}}',
    '{"t":"tune","id":1,"hz":1e999}',
    j({ t: 'tune', id: 1, hz: 'NaN' }),
    j({ t: 'state', seq: 1, frequencyHz: 1, mode: 'AM', bandName: 'x', stepIdx: null, bandwidthIdx: null, agcIdx: null, rssi: 'NaN', snr: null }),
    j([1, 2]), 'null', '42', '"str"', 'true', '{"t":', '', 42, null, undefined, {},
  ];

  for (const [name, validate] of Object.entries(validators)) {
    it(`${name} refuses every hostile input without throwing`, () => {
      for (const raw of inputs) {
        let result;
        expect(() => { result = validate(raw); }, String(raw)).not.toThrow();
        expect(result.ok, String(raw)).toBe(false);
        expect(typeof result.reason).toBe('string');
      }
    });
  }

  it('reports the precise reason for inherited-name types and roles', () => {
    expect(validateSignal('guest', j({ t: '__proto__' })).reason).toBe('unknownType');
    expect(validateSignal('guest', j({ t: 'constructor' })).reason).toBe('unknownType');
    expect(validateSignal('host', j({ t: 'toString' })).reason).toBe('unknownType');
    expect(validateSignal('__proto__', j({ t: 'toString' })).reason).toBe('unknownRole');
    expect(validateSignal('constructor', j({ t: 'name' })).reason).toBe('unknownRole');
    expect(validateGuestCtl('{"t":"tune","id":1,"hz":1e999}').reason).toBe('badShape');
  });
});
