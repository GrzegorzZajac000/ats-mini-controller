// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { MAX_SDP_CHARS } from '@/bridge/messages';
import { toBase64url } from '@/bridge/bytes';
import { BACKOFF_MS, BUSY_WAIT_MS, HOST_RETRY_MS, HOST_WAIT_MS, MAX_ATTEMPTS, initialGuestState, reduceGuest } from '@/bridge/guest/guestState';
import { parseRoomFrame, readCpace1, readSdpPayload } from '@/bridge/guest/frames';

const j = o => JSON.stringify(o);
const run = (state, ...events) => events.reduce(reduceGuest, state);
const start = () => run(initialGuestState(true), { type: 'connect' }, { type: 'attemptStart' });

describe('room frames the guest accepts', () => {
  it('accepts every DO → guest frame and ignores keys added by a newer server', () => {
    for (const m of [
      { t: 'hello', version: 'v1', protocol: 1, guestId: 'Ab3dEf7hIj' },
      { t: 'hello', version: null, protocol: 1, guestId: 'Ab3dEf7hIj', region: 'EEUR' },
      { t: 'from-host', payload: { t: 'cpace1', sid: 'x', yHost: 'y' } },
      { t: 'admitted' }, { t: 'rejected', reason: 'password', retryAfter: 8 }, { t: 'rejected', reason: 'busy' },
      { t: 'turn', iceServers: [{ urls: ['turn:turn.cloudflare.com:3478?transport=udp'], username: 'u', credential: 'c' }] },
      { t: 'host-offline' }, { t: 'ended' }, { t: 'error', code: 'turn-limit' },
    ]) expect(parseRoomFrame(j(m))).toEqual({ ok: true, msg: m });
  });

  it('drops junk, unknown types, bad shapes and host-only messages', () => {
    expect(parseRoomFrame(42).reason).toBe('notText');
    expect(parseRoomFrame('{"t":').reason).toBe('notJson');
    expect(parseRoomFrame(j([1])).reason).toBe('notMessage');
    expect(parseRoomFrame(j({ t: 'join', guestId: 'Ab3dEf7hIj', protocol: 1 })).reason).toBe('unknownType');
    expect(parseRoomFrame(j({ t: 'hello', protocol: 1, guestId: 'a b' })).reason).toBe('badShape');
    expect(parseRoomFrame(j({ t: 'rejected', reason: 'banned' })).reason).toBe('badShape');
    expect(parseRoomFrame(j({ t: 'rejected', reason: 'password', retryAfter: -1 })).reason).toBe('badShape');
    expect(parseRoomFrame(j({ t: 'from-host', payload: { t: 'shell' } })).reason).toBe('badShape');
    expect(parseRoomFrame(j({ t: 'turn', iceServers: [{ urls: ['http://evil.example'] }] })).reason).toBe('badShape');
    expect(parseRoomFrame('x'.repeat(70 * 1024)).reason).toBe('tooLarge');
  });

  it('accepts the rate refusal, refuses a retryAfter above an hour and non-messages', () => {
    expect(parseRoomFrame(j({ t: 'rejected', reason: 'rate', retryAfter: 3600 })).ok).toBe(true);
    expect(parseRoomFrame(j({ t: 'rejected', reason: 'rate', retryAfter: 3601 })).reason).toBe('badShape');
    expect(parseRoomFrame(j({ t: 5 })).reason).toBe('notMessage');
    expect(parseRoomFrame('null').reason).toBe('notMessage');
  });

  it('never reaches Object.prototype through a type name', () => {
    for (const t of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) {
      expect(parseRoomFrame(j({ t })).reason).toBe('unknownType');
    }
  });

  it('decodes the host’s CPace share and SDP payloads, refusing wrong lengths and broken base64url', () => {
    const sid = new Uint8Array(16).fill(1);
    const yHost = new Uint8Array(32).fill(2);
    expect(readCpace1({ t: 'cpace1', sid: toBase64url(sid), yHost: toBase64url(yHost) })).toEqual({ sid, yHost });
    expect(readCpace1({ sid: toBase64url(new Uint8Array(15)), yHost: toBase64url(yHost) })).toBe(null);
    expect(readCpace1({ sid: '@@@', yHost: toBase64url(yHost) })).toBe(null);
    expect(readCpace1({ sid: 'A', yHost: toBase64url(yHost) })).toBe(null);
    expect(readCpace1(null)).toBe(null);
    expect(readCpace1({ t: 'cpace1', sid: toBase64url(sid), yHost: toBase64url(yHost), extra: 1 })).toBe(null);
    const mac = toBase64url(new Uint8Array(32).fill(3));
    expect(readSdpPayload({ t: 'cpace3', sdp: 'v=0\r\n', mac })).toEqual({ sdp: 'v=0\r\n', mac });
    expect(readSdpPayload({ sdp: '', mac })).toBe(null);
    expect(readSdpPayload({ sdp: 'v=0', mac: 'short' })).toBe(null);
    expect(readSdpPayload({ sdp: 'v=0', mac, ice: 'x' })).toBe(null);
    expect(readSdpPayload({ sdp: 42, mac })).toBe(null);
    expect(readSdpPayload({ sdp: 'v'.repeat(MAX_SDP_CHARS + 1), mac })).toBe(null);
    expect(readSdpPayload({ sdp: 'v'.repeat(MAX_SDP_CHARS), mac })).not.toBe(null);
    expect(readSdpPayload({ sdp: 'v=0', mac: toBase64url(new Uint8Array(31)) })).toBe(null);
    expect(readSdpPayload({ sdp: 'v=0', mac: toBase64url(new Uint8Array(33)) })).toBe(null);
  });
});

describe('guest phases', () => {
  it('starts on the form, or on “Invalid link” which nothing leaves', () => {
    expect(initialGuestState(true).phase).toBe('password');
    const invalid = initialGuestState(false);
    expect(invalid.phase).toBe('invalid');
    expect(reduceGuest(invalid, { type: 'connect' })).toBe(invalid);
  });

  it('walks the connecting steps and lands on listening', () => {
    let s = start();
    expect(s).toMatchObject({ phase: 'connecting', step: 'server', attempt: 1 });
    s = run(s, { type: 'step', step: 'password' }, { type: 'step', step: 'radio' });
    expect(s.step).toBe('radio');
    s = reduceGuest(s, { type: 'connected' });
    expect(s).toMatchObject({ phase: 'listening', attempt: 0, connectedOnce: true, error: null });
  });

  it('shows a wrong password on the form with the host’s wait, or none', () => {
    const s = reduceGuest(start(), { type: 'attemptFailed', kind: 'password', retryAfter: 8, now: 1000 });
    expect(s).toMatchObject({ phase: 'password', error: { kind: 'password', retryAt: 9000, seconds: 8 } });
    expect(reduceGuest(start(), { type: 'attemptFailed', kind: 'password', now: 1000 }).error).toEqual({ kind: 'password', retryAt: null, seconds: null });
  });

  it('maps refusals to their screens', () => {
    expect(reduceGuest(start(), { type: 'attemptFailed', kind: 'protocol', now: 0 })).toMatchObject({ phase: 'error', error: { kind: 'version' } });
    expect(reduceGuest(start(), { type: 'attemptFailed', kind: 'full', now: 0 })).toMatchObject({ phase: 'error', error: { kind: 'full' } });
    expect(reduceGuest(start(), { type: 'attemptFailed', kind: 'ended', now: 0 }).phase).toBe('ended');
    expect(reduceGuest(start(), { type: 'attemptFailed', kind: 'auth', now: 0 })).toMatchObject({ phase: 'error', error: { kind: 'failed' } });
  });

  it('retries transient failures with backoff or the server’s wait, three attempts in all', () => {
    let s = reduceGuest(start(), { type: 'attemptFailed', kind: 'dropped', now: 0 });
    expect(s).toMatchObject({ phase: 'connecting', retryAt: BACKOFF_MS[0] });
    s = run(s, { type: 'attemptStart' }, { type: 'attemptFailed', kind: 'dropped', retryAfter: 2, now: 10 });
    expect(s.retryAt).toBe(2010);
    s = run(s, { type: 'attemptStart' });
    expect(s.attempt).toBe(MAX_ATTEMPTS);
    expect(reduceGuest(s, { type: 'attemptFailed', kind: 'server', now: 20 })).toMatchObject({ phase: 'error', error: { kind: 'server' } });
    expect(reduceGuest(s, { type: 'attemptFailed', kind: 'timeout', now: 20 })).toMatchObject({ phase: 'error', error: { kind: 'failed' } });
  });

  it.each(['busy', 'rate'])('keeps retrying %s without using up an attempt, for a bounded time', kind => {
    let s = start();
    for (let i = 0; i < 6; i += 1) {
      s = reduceGuest(s, { type: 'attemptFailed', kind, now: i * 1000 });
      expect(s).toMatchObject({ phase: 'connecting', error: null });
      expect(s.retryAt).toBeGreaterThan(i * 1000);
      s = reduceGuest(s, { type: 'attemptStart' });
    }
    // A later transient failure still has its own attempts.
    expect(reduceGuest(s, { type: 'attemptFailed', kind: 'dropped', now: 7000 })).toMatchObject({ phase: 'connecting' });
    // Server waits are honoured (capped at a minute), then the bound ends it.
    expect(reduceGuest(s, { type: 'attemptFailed', kind, retryAfter: 3, now: 7000 }).retryAt).toBe(10000);
    expect(reduceGuest(s, { type: 'attemptFailed', kind, now: BUSY_WAIT_MS })).toMatchObject({ phase: 'error', error: { kind: 'busy' } });
  });

  it('a successful connection or a new connect starts the busy clock afresh', () => {
    let s = reduceGuest(start(), { type: 'attemptFailed', kind: 'busy', now: 0 });
    s = run(s, { type: 'attemptStart' }, { type: 'connected' }, { type: 'lost', now: 500000 }, { type: 'attemptStart' });
    expect(reduceGuest(s, { type: 'attemptFailed', kind: 'busy', now: 500000 }).phase).toBe('reconnecting');
  });

  it('keeps the re-join rule for a failed connection through a wait for the host', () => {
    let s = run(start(), { type: 'connected' }, { type: 'lost', now: 0 }, { type: 'attemptStart' }, { type: 'attemptFailed', kind: 'hostOffline', now: 10 });
    expect(s.phase).toBe('waitingHost');
    s = run(s, { type: 'attemptStart' }, { type: 'attemptFailed', kind: 'failed', now: 20 });
    expect(s).toMatchObject({ phase: 'waitingHost', retryAt: 20 + BACKOFF_MS[0] });
    // A first join that passes through waitingHost does not get the rule.
    const first = run(start(), { type: 'attemptFailed', kind: 'hostOffline', now: 0 }, { type: 'attemptStart' });
    expect(reduceGuest(first, { type: 'attemptFailed', kind: 'failed', now: 20 }).phase).toBe('error');
    // And a manual retry after a stop is a first join again.
    const again = run(start(), { type: 'connected' }, { type: 'stopped' }, { type: 'connect' }, { type: 'attemptStart' });
    expect(reduceGuest(again, { type: 'attemptFailed', kind: 'failed', now: 0 }).phase).toBe('error');
  });

  it('does not retry a failed connection on the first join, but does while reconnecting', () => {
    expect(reduceGuest(start(), { type: 'attemptFailed', kind: 'failed', now: 0 }).phase).toBe('error');
    let s = run(start(), { type: 'connected' }, { type: 'lost', now: 50 });
    expect(s).toMatchObject({ phase: 'reconnecting', attempt: 0, retryAt: 50 });
    s = run(s, { type: 'attemptStart' }, { type: 'attemptFailed', kind: 'failed', now: 100 });
    expect(s).toMatchObject({ phase: 'reconnecting', retryAt: 100 + BACKOFF_MS[0] });
  });

  it('waits for an away host through the grace period, then ends', () => {
    let s = reduceGuest(start(), { type: 'attemptFailed', kind: 'hostOffline', now: 0 });
    expect(s).toMatchObject({ phase: 'waitingHost', hostAwaySince: 0, retryAt: HOST_RETRY_MS });
    s = run(s, { type: 'attemptStart' }, { type: 'attemptFailed', kind: 'hostOffline', now: 60000 });
    expect(s).toMatchObject({ phase: 'waitingHost', hostAwaySince: 0, attempt: 0 });
    s = run(s, { type: 'attemptStart' }, { type: 'attemptFailed', kind: 'hostOffline', now: HOST_WAIT_MS });
    expect(s.phase).toBe('ended');
  });

  it('says “stopped” rather than “ended” once the guest has listened', () => {
    const listened = run(start(), { type: 'connected' }, { type: 'lost', now: 0 }, { type: 'attemptStart' });
    expect(reduceGuest(listened, { type: 'attemptFailed', kind: 'ended', now: 1 }).phase).toBe('stopped');
    expect(reduceGuest(listened, { type: 'stopped' }).phase).toBe('stopped');
    expect(reduceGuest(listened, { type: 'kicked' }).phase).toBe('kicked');
  });

  it('goes back to the form on Cancel and Disconnect', () => {
    expect(reduceGuest(start(), { type: 'cancel' })).toMatchObject({ phase: 'password', attempt: 0, error: null });
    expect(run(start(), { type: 'connected' }, { type: 'disconnect' }).phase).toBe('password');
  });

  it('keeps terminal phases sticky against late events', () => {
    const base = start();
    const terminals = {
      kicked: run(base, { type: 'connected' }, { type: 'kicked' }),
      stopped: run(base, { type: 'connected' }, { type: 'stopped' }),
      ended: reduceGuest(base, { type: 'attemptFailed', kind: 'ended', now: 0 }),
      error: reduceGuest(base, { type: 'attemptFailed', kind: 'full', now: 0 }),
    };
    const late = [
      { type: 'attemptFailed', kind: 'dropped', now: 5 }, { type: 'attemptFailed', kind: 'hostOffline', now: 5 },
      { type: 'connected' }, { type: 'step', step: 'radio' }, { type: 'attemptStart' }, { type: 'lost', now: 5 },
      { type: 'stopped' }, { type: 'kicked' },
    ];
    for (const [phase, state] of Object.entries(terminals)) {
      expect(state.phase).toBe(phase);
      for (const event of late) expect(reduceGuest(state, event), `${phase} + ${event.type}`).toBe(state);
    }
    // and they still leave through the user's own actions
    expect(reduceGuest(terminals.kicked, { type: 'connect' }).phase).toBe('connecting');
    expect(reduceGuest(terminals.error, { type: 'cancel' }).phase).toBe('password');
  });

  it('ignores late events on the form and a missing event', () => {
    const form = initialGuestState(true);
    for (const event of [{ type: 'connected' }, { type: 'step', step: 'radio' }, { type: 'lost', now: 1 }, { type: 'attemptFailed', kind: 'dropped', now: 1 }]) {
      expect(reduceGuest(form, event)).toBe(form);
    }
    expect(reduceGuest(form, null)).toBe(form);
    expect(reduceGuest(form, undefined)).toBe(form);
  });

  it('caps a server wait at a minute', () => {
    expect(reduceGuest(start(), { type: 'attemptFailed', kind: 'busy', retryAfter: 3600, now: 100 }).retryAt).toBe(100 + 60000);
    expect(reduceGuest(start(), { type: 'attemptFailed', kind: 'password', retryAfter: 3600, now: 100 }).error).toMatchObject({ retryAt: 100 + 60000, seconds: 60 });
  });

  it('does not mutate frozen input', () => {
    const state = Object.freeze(start());
    const event = Object.freeze({ type: 'attemptFailed', kind: 'dropped', now: 0 });
    const next = reduceGuest(state, event);
    expect(next).not.toBe(state);
    expect(state.retryAt).toBe(null);
  });
});
