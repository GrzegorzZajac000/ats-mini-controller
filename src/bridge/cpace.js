// CPace (draft-irtf-cfrg-cpace-21), ciphersuite CPACE-RISTR255-SHA512, in the
// initiator-responder setting: the host is the initiator (its share is the
// draft's Ya, here yHost), the guest the responder (Yb, here yGuest).
//
// Our own protocol layer on audited primitives (@noble/curves ristretto255,
// @noble/hashes SHA-512 / HKDF / HMAC). It MUST keep passing the draft's
// test vectors (tests/unit/bridge/cpace.test.js). Browser-only: the Worker
// never imports this file.
import { ristretto255, ristretto255_hasher } from '@noble/curves/ed25519.js';
import { sha256, sha512 } from '@noble/hashes/sha2.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { hmac } from '@noble/hashes/hmac.js';
import { concatBytes, equalBytes, lvCat, prependLen, randomBytes as defaultRandom, utf8 } from './bytes.js';
import { CPACE_CI_LABEL } from './protocol.js';

const Point = ristretto255.Point;
const DSI = utf8('CPaceRistretto255');
const DSI_ISK = utf8('CPaceRistretto255_ISK');
const SHA512_BLOCK = 128;
export const AD_HOST = utf8('host');
export const AD_GUEST = utf8('guest');
export const SID_BYTES = 16;

export class CPaceError extends Error {}

/** generator_string() + element derivation (draft section 8.1, 8.3). */
export function calculateGenerator(prs, ci, sid) {
  const zpad = Math.max(0, SHA512_BLOCK - prependLen(prs).length - prependLen(DSI).length - 1);
  const genStr = lvCat(DSI, prs, new Uint8Array(zpad), ci, sid);
  return ristretto255_hasher.deriveToCurve(sha512(genStr));
}

const leToBigInt = bytes => bytes.reduceRight((n, b) => (n << 8n) | BigInt(b), 0n);

/** sample_scalar(): 32 random bytes with the bits above 252 cleared, never zero. */
export function sampleScalar(random = defaultRandom) {
  for (;;) {
    const bytes = random(32);
    bytes[31] &= 0x0f;
    const scalar = leToBigInt(bytes);
    if (scalar !== 0n) return scalar;
  }
}

/** scalar_mult_vfy(): decode the peer's share; a bad encoding or the identity aborts. */
export function scalarMultVfy(scalar, encoded) {
  let point;
  try { point = Point.fromBytes(encoded); } catch { throw new CPaceError('invalid share'); }
  const k = point.multiply(scalar);
  if (k.equals(Point.ZERO)) throw new CPaceError('identity share');
  return k.toBytes();
}

/** ISK = SHA-512(lv_cat(DSI_ISK, sid, K) || transcript_ir(Ya, ADa, Yb, ADb)). */
export function deriveIsk({ sid, k, ya, ada, yb, adb }) {
  return sha512(concatBytes(lvCat(DSI_ISK, sid, k), lvCat(ya, ada), lvCat(yb, adb)));
}

export const channelIdentifier = roomId => lvCat(utf8(CPACE_CI_LABEL), utf8(roomId));
const prsOf = password => utf8(password.normalize('NFC'));

/** Host side, step 1: { sid, yHost } to send, and finish(yGuest) → ISK. */
export function startInitiator({ password, roomId, random = defaultRandom }) {
  const sid = random(SID_BYTES);
  const g = calculateGenerator(prsOf(password), channelIdentifier(roomId), sid);
  const y = sampleScalar(random);
  const yHost = g.multiply(y).toBytes();
  return {
    sid,
    yHost,
    finish(yGuest) {
      const k = scalarMultVfy(y, yGuest);
      return deriveIsk({ sid, k, ya: yHost, ada: AD_HOST, yb: yGuest, adb: AD_GUEST });
    },
  };
}

/** Guest side: answer the host's { sid, yHost } with yGuest and get the ISK at once. */
export function respond({ password, roomId, sid, yHost, random = defaultRandom }) {
  const g = calculateGenerator(prsOf(password), channelIdentifier(roomId), sid);
  const y = sampleScalar(random);
  const yGuest = g.multiply(y).toBytes();
  const k = scalarMultVfy(y, yHost);
  return { yGuest, isk: deriveIsk({ sid, k, ya: yHost, ada: AD_HOST, yb: yGuest, adb: AD_GUEST }) };
}

/** Separate confirmation keys per direction, so one side's tag cannot be replayed as the other's. */
export function confirmationKeys(isk) {
  const derive = label => hkdf(sha256, isk, undefined, utf8(`ats-mini-bridge/v1 ${label}`), 32);
  return { guestKey: derive('guest-confirm'), hostKey: derive('host-confirm') };
}

/**
 * The message type every SDP MAC is bound to: the first
 * part of the MAC input, so one message can never be relabelled as another
 * (a guest's cpace2 replayed as a reoffer, a host's cpace3 as a reanswer).
 */
export const MAC_LABEL_CPACE2 = 'cpace2';
export const MAC_LABEL_CPACE3 = 'cpace3';
export const MAC_LABEL_REOFFER = 'reoffer';
export const MAC_LABEL_REANSWER = 'reanswer';
export const MAC_LABELS = Object.freeze([MAC_LABEL_CPACE2, MAC_LABEL_CPACE3, MAC_LABEL_REOFFER, MAC_LABEL_REANSWER]);

/**
 * HMAC-SHA-256 over lv_cat(label, sid, yHost, yGuest, SDP), `label` one of
 * MAC_LABELS (anything else throws: a tag without its type must never be
 * made). The SDP carries the DTLS fingerprint.
 */
export function confirmationTag(key, { label, sid, yHost, yGuest, sdp }) {
  if (!MAC_LABELS.includes(label)) throw new TypeError('unknown MAC label');
  return hmac(sha256, key, lvCat(utf8(label), sid, yHost, yGuest, utf8(sdp)));
}

/** False (never throws) for a tag that is not bytes or a label that is not one of MAC_LABELS. */
export function verifyConfirmation(key, data, tag) {
  return tag instanceof Uint8Array && MAC_LABELS.includes(data?.label) && equalBytes(confirmationTag(key, data), tag);
}
