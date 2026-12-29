// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { ristretto255 } from '@noble/curves/ed25519.js';
import { fromHex, toHex, utf8 } from '@/bridge/bytes';
import {
  CPaceError, MAC_LABELS, MAC_LABEL_CPACE2, MAC_LABEL_CPACE3, MAC_LABEL_REANSWER, MAC_LABEL_REOFFER, calculateGenerator, confirmationKeys,
  confirmationTag, deriveIsk, respond, scalarMultVfy, startInitiator, verifyConfirmation,
} from '@/bridge/cpace';

// draft-irtf-cfrg-cpace-21, appendix B.3 (ristretto255 + SHA-512).
const V = {
  prs: utf8('Password'),
  ci: fromHex('0b415f696e69746961746f720b425f726573706f6e646572'),
  sid: fromHex('7e4b4791d6a8ef019b936c79fb7f2c57'),
  g: '222b6b195fe84b1652badb6f6a3ae3d24341e7306967f0b8115b40d5698c7e56',
  ya: 'da3d23700a9e5699258aef94dc060dfda5ebb61f02a5ea77fad53f4ff0976d08',
  Ya: 'd6bac480f2c386c394efc7c47adb9925dcd2630b64f240c50f8d0eec482b9157',
  yb: 'd2316b454718c35362d83d69df6320f38578ed5984651435e2949762d900b80d',
  Yb: '3ea7e0b19560d7c0b0f5734f63b955286dfa8232b5ebe63324e2d9e7433f7258',
  K: '80b69a8a76457ab6a4d7f887a4bf6b55a2f80ac19c333f917a05fc9887c8b40f',
  isk: 'b69effbf61b51d56401c0f65601abe428de8206feaaf0e32198896dcae7b35cd2b38950a39dfd5d4a79164614c2984f7daa460b588c1e80c3fa2068af7900447',
};
const le = hex => fromHex(hex).reduceRight((n, b) => (n << 8n) | BigInt(b), 0n);
const N = ristretto255.Point.Fn.ORDER;

describe('CPace against the draft-21 ristretto255 vectors', () => {
  it('calculates the generator', () => {
    expect(toHex(calculateGenerator(V.prs, V.ci, V.sid).toBytes())).toBe(V.g);
  });

  it('produces Ya, Yb, K and the initiator-responder ISK', () => {
    const g = calculateGenerator(V.prs, V.ci, V.sid);
    const Ya = g.multiply(le(V.ya) % N).toBytes();
    const Yb = g.multiply(le(V.yb) % N).toBytes();
    expect(toHex(Ya)).toBe(V.Ya);
    expect(toHex(Yb)).toBe(V.Yb);
    const k = scalarMultVfy(le(V.ya) % N, Yb);
    expect(toHex(k)).toBe(V.K);
    expect(toHex(scalarMultVfy(le(V.yb) % N, Ya))).toBe(V.K);
    expect(toHex(deriveIsk({ sid: V.sid, k, ya: Ya, ada: utf8('ADa'), yb: Yb, adb: utf8('ADb') }))).toBe(V.isk);
  });
});

describe('CPace between a host and a guest', () => {
  const roomId = 'Usxh8pRpCcE4iSik0cXOTw';

  it('agrees on the ISK when the passwords match', () => {
    const host = startInitiator({ password: 'k7m2q9xd4tpew8hn', roomId });
    const guest = respond({ password: 'k7m2q9xd4tpew8hn', roomId, sid: host.sid, yHost: host.yHost });
    expect(toHex(host.finish(guest.yGuest))).toBe(toHex(guest.isk));
  });

  it('treats NFC and NFD spellings of one password as the same', () => {
    const host = startInitiator({ password: 'zażółć gęślą jaźń', roomId });
    const guest = respond({ password: 'zażółć gęślą jaźń'.normalize('NFD'), roomId, sid: host.sid, yHost: host.yHost });
    expect(toHex(host.finish(guest.yGuest))).toBe(toHex(guest.isk));
  });

  it('disagrees for a wrong password or another room', () => {
    const host = startInitiator({ password: 'k7m2q9xd4tpew8hn', roomId });
    const wrong = respond({ password: 'k7m2q9xd4tpew8hX', roomId, sid: host.sid, yHost: host.yHost });
    expect(toHex(host.finish(wrong.yGuest))).not.toBe(toHex(wrong.isk));
    const other = respond({ password: 'k7m2q9xd4tpew8hn', roomId: 'AAAAAAAAAAAAAAAAAAAAAA', sid: host.sid, yHost: host.yHost });
    expect(toHex(host.finish(other.yGuest))).not.toBe(toHex(other.isk));
  });

  it('aborts on an identity share or a string that is not a group element', () => {
    const host = startInitiator({ password: 'k7m2q9xd4tpew8hn', roomId });
    expect(() => host.finish(ristretto255.Point.ZERO.toBytes())).toThrow(CPaceError);
    expect(() => host.finish(new Uint8Array(32).fill(0xff))).toThrow(CPaceError);
    expect(() => respond({ password: 'x'.repeat(16), roomId, sid: host.sid, yHost: new Uint8Array(31) })).toThrow(CPaceError);
  });

  it('binds the SDP: a tag verifies only for the same key and the same SDP', () => {
    const host = startInitiator({ password: 'k7m2q9xd4tpew8hn', roomId });
    const guest = respond({ password: 'k7m2q9xd4tpew8hn', roomId, sid: host.sid, yHost: host.yHost });
    const { guestKey, hostKey } = confirmationKeys(guest.isk);
    const data = { label: MAC_LABEL_CPACE2, sid: host.sid, yHost: host.yHost, yGuest: guest.yGuest, sdp: 'v=0\r\na=fingerprint:sha-256 AA:BB\r\n' };
    const tag = confirmationTag(guestKey, data);
    const hostSide = confirmationKeys(host.finish(guest.yGuest));
    expect(verifyConfirmation(hostSide.guestKey, data, tag)).toBe(true);
    expect(verifyConfirmation(hostSide.hostKey, data, tag)).toBe(false);
    expect(verifyConfirmation(hostSide.guestKey, { ...data, sdp: data.sdp.replace('AA', 'CC') }, tag)).toBe(false);
    expect(verifyConfirmation(hostSide.guestKey, data, 'not bytes')).toBe(false);
    expect(hostKey).not.toEqual(guestKey);
  });

  it('binds the message type: a tag made for one label never verifies under another', () => {
    expect(MAC_LABELS).toEqual(['cpace2', 'cpace3', 'reoffer', 'reanswer']);
    expect([MAC_LABEL_CPACE2, MAC_LABEL_CPACE3, MAC_LABEL_REOFFER, MAC_LABEL_REANSWER]).toEqual(MAC_LABELS);
    const host = startInitiator({ password: 'k7m2q9xd4tpew8hn', roomId });
    const guest = respond({ password: 'k7m2q9xd4tpew8hn', roomId, sid: host.sid, yHost: host.yHost });
    const { guestKey } = confirmationKeys(guest.isk);
    const data = { sid: host.sid, yHost: host.yHost, yGuest: guest.yGuest, sdp: 'v=0\r\na=ice-ufrag:abcd\r\n' };
    for (const label of MAC_LABELS) {
      const tag = confirmationTag(guestKey, { ...data, label });
      for (const other of MAC_LABELS) expect(verifyConfirmation(guestKey, { ...data, label: other }, tag)).toBe(other === label);
    }
    // The label is length-prefixed like every other part: it cannot be shifted into the sid.
    expect(verifyConfirmation(guestKey, { ...data, label: 'cpace' }, confirmationTag(guestKey, { ...data, label: 'cpace2' }))).toBe(false);
    expect(() => confirmationTag(guestKey, data)).toThrow(TypeError);
    expect(() => confirmationTag(guestKey, { ...data, label: 'cpace4' })).toThrow(TypeError);
    expect(verifyConfirmation(guestKey, data, confirmationTag(guestKey, { ...data, label: 'cpace2' }))).toBe(false);
  });
});
