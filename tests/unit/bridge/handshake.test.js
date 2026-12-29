// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { toBase64url } from '@/bridge/bytes';
import { createGuestHandshake, createHostHandshake } from '@/bridge/handshake';

const ROOM = 'Usxh8pRpCcE4iSik0cXOTw';
const PW = 'k7m2q9xd4tpew8hn';
const OFFER = 'v=0\r\na=fingerprint:sha-256 AA:BB\r\n';
const ANSWER = 'v=0\r\na=fingerprint:sha-256 CC:DD\r\n';

function pair(guestPassword = PW) {
  const host = createHostHandshake({ password: PW, roomId: ROOM });
  const guest = createGuestHandshake({ password: guestPassword, roomId: ROOM });
  expect(guest.acceptCpace1(host.cpace1())).toEqual({ ok: true });
  return { host, guest };
}

describe('join handshake', () => {
  it('MACs exactly the SDP that travels (rtc.js sdpMac), so the guest’s own frames verify', () => {
    const { host, guest } = pair();
    const c2 = guest.cpace2(OFFER);
    expect(host.acceptCpace2(c2).ok).toBe(true);
    const c3 = host.cpace3(ANSWER);
    expect(Object.keys(c3).sort()).toEqual(['mac', 'sdp', 't']);
    expect(c3.sdp).toBe(ANSWER);
  });

  it('carries every byte field as base64url of the right length', () => {
    const { host, guest } = pair();
    const c1 = host.cpace1();
    expect(c1.sid).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(c1.yHost).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const c2 = guest.cpace2(OFFER);
    expect(Object.keys(c2).sort()).toEqual(['mac', 'sdp', 't', 'yGuest']);
    expect(c2.mac).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it('admits the right password and binds both SDPs', () => {
    const { host, guest } = pair();
    expect(host.acceptCpace2(guest.cpace2(OFFER))).toEqual({ ok: true, sdp: OFFER });
    expect(host.verified).toBe(true);
    expect(guest.acceptCpace3(host.cpace3(ANSWER))).toEqual({ ok: true, sdp: ANSWER });
  });

  it('refuses a wrong password as "password" and a swapped SDP the same way', () => {
    const wrong = pair('k7m2q9xd4tpew8hX');
    expect(wrong.host.acceptCpace2(wrong.guest.cpace2(OFFER))).toEqual({ ok: false, reason: 'password' });
    const swapped = pair();
    const c2 = swapped.guest.cpace2(OFFER);
    expect(swapped.host.acceptCpace2({ ...c2, sdp: OFFER.replace('AA', 'EE') })).toEqual({ ok: false, reason: 'password' });
  });

  it('allows one guess per handshake', () => {
    const { host, guest } = pair();
    const c2 = guest.cpace2(OFFER);
    expect(host.acceptCpace2({ ...c2, mac: toBase64url(new Uint8Array(32)) }).reason).toBe('password');
    expect(host.acceptCpace2(c2)).toEqual({ ok: false, reason: 'used' });
  });

  it('turns junk into a failed join, never an exception', () => {
    for (const junk of [
      null, 'cpace2', { t: 'cpace2' }, { t: 'cpace2', yGuest: '!!', sdp: OFFER, mac: 'x' },
      { t: 'cpace2', yGuest: 'A'.repeat(43), sdp: OFFER, mac: 'A'.repeat(42) },
      { t: 'cpace2', yGuest: 'A'.repeat(43), sdp: '', mac: 'A'.repeat(43) },
      { t: 'cpace2', yGuest: 'A'.repeat(43), sdp: 'x'.repeat(60001), mac: 'A'.repeat(43) },
      { t: 'cpace2', yGuest: 'A'.repeat(43), sdp: OFFER, mac: 'A'.repeat(43), extra: 1 },
    ]) {
      const host = createHostHandshake({ password: PW, roomId: ROOM });
      expect(host.acceptCpace2(junk).ok).toBe(false);
    }
    const host = createHostHandshake({ password: PW, roomId: ROOM });
    expect(host.acceptCpace2({ t: 'cpace2', yGuest: toBase64url(new Uint8Array(32)), sdp: OFFER, mac: 'A'.repeat(43) })).toEqual({ ok: false, reason: 'password' });
  });

  it('uses a new sid and share for every join', () => {
    const a = createHostHandshake({ password: PW, roomId: ROOM }).cpace1();
    const b = createHostHandshake({ password: PW, roomId: ROOM }).cpace1();
    expect(a.sid).not.toBe(b.sid);
    expect(a.yHost).not.toBe(b.yHost);
  });

  it('refuses to start with a password the policy refuses', () => {
    expect(() => createHostHandshake({ password: 'short', roomId: ROOM })).toThrow();
  });

  it('guest refuses a malformed cpace1 and a tampered cpace3', () => {
    const guest = createGuestHandshake({ password: PW, roomId: ROOM });
    expect(guest.acceptCpace1({ t: 'cpace1', sid: 'x', yHost: 'y' })).toEqual({ ok: false, reason: 'shape' });
    expect(guest.acceptCpace1({ t: 'cpace1', sid: 'A'.repeat(22), yHost: toBase64url(new Uint8Array(32)) })).toEqual({ ok: false, reason: 'shape' });
    const { host, guest: g } = pair();
    host.acceptCpace2(g.cpace2(OFFER));
    const c3 = host.cpace3(ANSWER);
    expect(g.acceptCpace3({ ...c3, sdp: ANSWER.replace('CC', 'EE') })).toEqual({ ok: false, reason: 'mac' });
  });
});

describe('ICE restart (reoffer / reanswer)', () => {
  it('verifies both directions after the join', () => {
    const { host, guest } = pair();
    host.acceptCpace2(guest.cpace2(OFFER));
    const re = guest.reoffer(OFFER + 'a=ice-ufrag:new\r\n');
    expect(host.acceptReoffer(re)).toEqual({ ok: true, sdp: re.sdp });
    const ans = host.reanswer(ANSWER + 'a=ice-ufrag:new2\r\n');
    expect(guest.acceptReanswer(ans)).toEqual({ ok: true, sdp: ans.sdp });
  });

  it('refuses a reoffer before the join, MAC’d with the host key, or with a mac that is not base64url', () => {
    const { host, guest } = pair();
    expect(host.acceptReoffer(guest.reoffer(OFFER))).toEqual({ ok: false, reason: 'shape' });
    host.acceptCpace2(guest.cpace2(OFFER));
    const forged = host.reanswer(OFFER);
    expect(host.acceptReoffer({ t: 'reoffer', sdp: forged.sdp, mac: forged.mac })).toEqual({ ok: false, reason: 'mac' });
    expect(host.acceptReoffer({ t: 'reoffer', sdp: OFFER, mac: '%%%' })).toEqual({ ok: false, reason: 'mac' });
    expect(host.acceptReoffer({ t: 'reoffer', sdp: OFFER })).toEqual({ ok: false, reason: 'shape' });
  });

  it('a relabelled frame never passes: the MAC carries the message type', () => {
    const { host, guest } = pair();
    const c2 = guest.cpace2(`${OFFER}a=ice-ufrag:u0\r\n`);
    expect(host.acceptCpace2(c2).ok).toBe(true);
    // The room holds the guest's cpace2 (same key, same transcript): relabelled, it is no reoffer.
    expect(host.acceptReoffer({ t: 'reoffer', sdp: c2.sdp, mac: c2.mac })).toEqual({ ok: false, reason: 'mac' });
    const c3 = host.cpace3(ANSWER);
    expect(guest.acceptReanswer({ t: 'reanswer', sdp: c3.sdp, mac: c3.mac })).toEqual({ ok: false, reason: 'mac' });
    const ra = host.reanswer(ANSWER);
    expect(guest.acceptCpace3({ t: 'cpace3', sdp: ra.sdp, mac: ra.mac })).toEqual({ ok: false, reason: 'mac' });
    // The genuine frames still verify.
    expect(guest.acceptCpace3(c3)).toEqual({ ok: true, sdp: ANSWER });
    expect(guest.acceptReanswer(ra)).toEqual({ ok: true, sdp: ANSWER });
    expect(host.acceptReoffer(guest.reoffer(`${OFFER}a=ice-ufrag:u1\r\n`)).ok).toBe(true);
  });
});
