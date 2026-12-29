// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { STUN_ONLY } from '@/bridge/protocol';
import { STUN_ONLY as SERVER_STUN_ONLY } from '@/bridge/server/turn';
import { validateHostCtl, validateState } from '@/bridge/messages';

// What the host sends that the protocol's first draft refused: the status
// frame's step and bandwidth are the firmware's own strings; `notice
// iceRestart`; and `lease.holderNumber`, the "Guest 2" the other guests show
// (the guest reads it).
const j = o => JSON.stringify(o);
const state = { t: 'state', seq: 1, frequencyHz: 7074000, mode: 'USB', bandName: '40M', stepIdx: '5k', bandwidthIdx: '4.0k', agcIdx: 2, rssi: 30, snr: 12 };

describe('protocol amendments the host relies on', () => {
  // The first two are tripwires pinning the shared contract (label strings, iceRestart) for the host and the guest.
  it('state carries step and bandwidth labels as strings or null', () => {
    expect(validateState(j(state))).toEqual({ ok: true, msg: state });
    expect(validateState(j({ ...state, stepIdx: null, bandwidthIdx: null })).ok).toBe(true);
    expect(validateState(j({ ...state, bandwidthIdx: 'x'.repeat(17) })).ok).toBe(false);
  });

  it('notice accepts iceRestart', () => {
    expect(validateHostCtl(j({ t: 'notice', kind: 'iceRestart' })).ok).toBe(true);
  });

  it('lease may carry the holder’s guest number', () => {
    expect(validateHostCtl(j({ t: 'lease', holder: 'Ab3dEf7h', holderNumber: 2 })).ok).toBe(true);
    expect(validateHostCtl(j({ t: 'lease', holder: 'Ab3dEf7h' })).ok).toBe(true);
    expect(validateHostCtl(j({ t: 'lease', holder: null, holderNumber: 2 })).ok).toBe(false);
    expect(validateHostCtl(j({ t: 'lease', holder: 'Ab3dEf7h', holderNumber: 100 })).ok).toBe(false);
    expect(validateHostCtl(j({ t: 'lease', holder: 'Ab3dEf7h', holderNumber: 'Guest 2' })).ok).toBe(false);
  });
});

describe('STUN_ONLY', () => {
  it('lives in protocol.js; the TURN module re-exports the same list', () => {
    expect(STUN_ONLY).toEqual([{ urls: ['stun:stun.cloudflare.com:3478'] }]);
    expect(SERVER_STUN_ONLY).toBe(STUN_ONLY);
  });

  it('is not read from the TURN-minting module by the guest graph', () => {
    const source = readFileSync(new URL('../../../src/bridge/guest/signal.js', import.meta.url), 'utf8');
    expect(source).not.toMatch(/server\/turn/);
  });
});
