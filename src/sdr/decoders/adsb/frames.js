// Clean-room implementation of ADS-B / Mode S decoding, written
// from a specification built on ICAO Annex 10 Vol. IV and Doc 9871
// and textbooks. No GPL/LGPL decoder source was consulted.
// Spec: the ADS-B clean-room specification.
// Field maps of the downlink formats kept (DF 0/4/5/11/16/17/18/20/21),
// the 13-bit altitude (AC, Q bit, Gillham), the 13-bit identity (squawk),
// and the extended squitter ME by type code: identification (TC 1–4),
// airborne (9–18, 20–22) and surface (5–8) position fields, velocity
// (TC 19 subtypes 1–4), aircraft status (TC 28). CPR is part B.

/** The frame length of a kept DF, 0 for any other. */
export function frameBitsFor(df) {
  if (df === 0 || df === 4 || df === 5 || df === 11) return 56;
  if (df === 16 || df === 17 || df === 18 || df === 20 || df === 21) return 112;
  return 0;
}

/** Bits a … b (1-based, inclusive, at most 32 of them) of a frame, MSB first. */
export function bits(frame, a, b) {
  let v = 0;
  for (let k = a; k <= b; k++) v = (v * 2) + ((frame[(k - 1) >> 3] >>> (7 - ((k - 1) & 7))) & 1);
  return v;
}

/** The DF (bits 1–5). */
export const dfOf = frame => frame[0] >>> 3;

/** The 24-bit AA field (bits 9–32) of DF 11/17/18. */
export const addressOf = frame => (frame[1] << 16) | (frame[2] << 8) | frame[3];

/** Never a valid address. */
export const validAddress = a => a !== 0 && a !== 0xffffff;

const bit13 = (code, i) => (code >>> (13 - i)) & 1;

const GILLHAM_C = new Map([[1, 1], [3, 2], [2, 3], [6, 4], [4, 5]]); // (C1 C2 C4) as 3 bits → n100

/**
 * The 13-bit AC code (c1 = MSB) to feet, or null when
 * unavailable (all zero, metric M = 1, an illegal Gillham C group).
 */
export function decodeAc13(code) {
  if (code === 0) return null;
  const c = i => bit13(code, i);
  if (c(7) === 1) return null;
  if (c(9) === 1) {
    const n = (c(1) << 10) | (c(2) << 9) | (c(3) << 8) | (c(4) << 7) | (c(5) << 6) | (c(6) << 5)
      | (c(8) << 4) | (c(10) << 3) | (c(11) << 2) | (c(12) << 1) | c(13);
    return 25 * n - 1000;
  }
  // c1 … c13 = C1 A1 C2 A2 C4 A4 M B1 Q B2 D2 B4 D4.
  const [C1, A1, C2, A2, C4, A4, B1, B2, D2, B4, D4] = [c(1), c(2), c(3), c(4), c(5), c(6), c(8), c(10), c(11), c(12), c(13)];
  const gray = [D2, D4, A1, A2, A4, B1, B2, B4];
  let n500 = 0;
  let prev = 0;
  for (const g of gray) {
    prev ^= g;
    n500 = (n500 << 1) | prev;
  }
  let n100 = GILLHAM_C.get((C1 << 2) | (C2 << 1) | C4);
  if (n100 === undefined) return null;
  if (n500 & 1) n100 = 6 - n100;
  return 500 * n500 + 100 * n100 - 1300;
}

/** The 12-bit ME altitude field (M removed) back to AC13, then decodeAc13. */
export function decodeAlt12(alt12) {
  if (alt12 === 0) return null;
  return decodeAc13(((alt12 >>> 6) << 7) | (alt12 & 0x3f));
}

/** The 13-bit ID field (C1 A1 C2 A2 C4 A4 X B1 D1 B2 D2 B4 D4) as the four-digit squawk. */
export function decodeId13(code) {
  const c = i => bit13(code, i);
  const A = 4 * c(6) + 2 * c(4) + c(2);
  const B = 4 * c(12) + 2 * c(10) + c(8);
  const C = 4 * c(5) + 2 * c(3) + c(1);
  const D = 4 * c(13) + 2 * c(11) + c(9);
  return `${A}${B}${C}${D}`;
}

/** Annex 10 Vol. IV Table 3-8: a 6-bit character, or null when not assigned. */
export function charOf(v) {
  if (v >= 1 && v <= 26) return String.fromCharCode(64 + v);
  if (v === 32) return ' ';
  if (v >= 48 && v <= 57) return String.fromCharCode(v);
  return null;
}

const CATEGORY_SET = Object.freeze({ 4: 'A', 3: 'B', 2: 'C', 1: 'D' });

/** ME bit j (1 … 56) of an extended squitter is frame bit 32 + j. */
const me = (frame, a, b) => bits(frame, 32 + a, 32 + b);

/** Velocity magnitude: v = 0 is no information; otherwise (v − 1) × unit. */
const magnitude = (v, unit) => (v === 0 ? null : (v - 1) * unit);

function identification(frame, tc) {
  let call = '';
  for (let i = 0; i < 8; i++) {
    const ch = charOf(me(frame, 9 + 6 * i, 14 + 6 * i));
    if (ch === null) return { type: 'badCall' };
    call += ch;
  }
  call = call.replace(/ +$/, '');
  return { type: 'ident', tc, set: CATEGORY_SET[tc], category: me(frame, 6, 8), call: call === '' ? null : call };
}

function velocity(frame) {
  const subtype = me(frame, 6, 8);
  if (subtype < 1 || subtype > 4) return { type: 'other', tc: 19 };
  const unit = subtype === 2 || subtype === 4 ? 4 : 1;
  const vrV = me(frame, 38, 46);
  const vrFpm = vrV === 0 ? null : (me(frame, 37, 37) ? -1 : 1) * (vrV - 1) * 64;
  const out = { type: 'velocity', subtype, vrFpm, vrBaro: me(frame, 36, 36) === 1, gsKn: null, trackDeg: null, exceeds: false };
  if (vrV === 511) out.exceeds = true;
  if (subtype <= 2) {
    const ewV = me(frame, 15, 24);
    const nsV = me(frame, 26, 35);
    if (ewV === 1023 || nsV === 1023) out.exceeds = true;
    const ew = magnitude(ewV, unit);
    const ns = magnitude(nsV, unit);
    if (ew !== null && ns !== null) {
      const vew = me(frame, 14, 14) ? -ew : ew;
      const vns = me(frame, 25, 25) ? -ns : ns;
      out.gsKn = Math.hypot(vew, vns);
      out.trackDeg = ((Math.atan2(vew, vns) * 180) / Math.PI + 360) % 360;
    }
  } else {
    const hdV = me(frame, 15, 24);
    out.headingDeg = me(frame, 14, 14) ? (hdV * 360) / 1024 : null;
    const asV = me(frame, 26, 35);
    if (asV === 1023) out.exceeds = true;
    out.airspeedKn = magnitude(asV, unit);
    out.airspeedType = me(frame, 25, 25) ? 'tas' : 'ias';
  }
  return out;
}

function airbornePosition(frame, tc) {
  return {
    type: 'airbornePosition',
    tc,
    ss: me(frame, 6, 7),
    // The GNSS height of TC 20–22 is not decoded.
    altFt: tc <= 18 ? decodeAlt12(me(frame, 9, 20)) : null,
    t: me(frame, 21, 21),
    f: me(frame, 22, 22),
    latCpr: me(frame, 23, 39),
    lonCpr: me(frame, 40, 56),
  };
}

/** MOV to knots at the low edge of its step (124 = "> 175"); null for none or reserved. */
export function movementKn(v) {
  if (v === 0 || v >= 125) return null;
  if (v === 1) return 0;
  if (v <= 8) return 0.125 * (v - 1);
  if (v <= 12) return 1 + 0.25 * (v - 9);
  if (v <= 38) return 2 + 0.5 * (v - 13);
  if (v <= 93) return 15 + (v - 39);
  if (v <= 108) return 70 + 2 * (v - 94);
  if (v <= 123) return 100 + 5 * (v - 109);
  return 175;
}

function surfacePosition(frame, tc) {
  const mov = me(frame, 6, 12);
  return {
    type: 'surfacePosition',
    tc,
    gsKn: movementKn(mov),
    exceeds: mov === 124,
    trackDeg: me(frame, 13, 13) ? (me(frame, 14, 20) * 360) / 128 : null,
    t: me(frame, 21, 21),
    f: me(frame, 22, 22),
    latCpr: me(frame, 23, 39),
    lonCpr: me(frame, 40, 56),
  };
}

function isZeroMe(frame) {
  for (let i = 4; i < 11; i++) if (frame[i] !== 0) return false;
  return true;
}

/** An extended squitter's ME by type code. */
export function decodeMe(frame) {
  if (isZeroMe(frame)) return { type: 'empty' };
  const tc = me(frame, 1, 5);
  if (tc >= 1 && tc <= 4) return identification(frame, tc);
  if (tc === 0) return { type: 'altitude', tc, altFt: decodeAlt12(me(frame, 9, 20)) };
  if (tc >= 5 && tc <= 8) return surfacePosition(frame, tc);
  if ((tc >= 9 && tc <= 18) || (tc >= 20 && tc <= 22)) return airbornePosition(frame, tc);
  if (tc === 19) return velocity(frame);
  if (tc === 28) {
    const subtype = me(frame, 6, 8);
    return subtype === 1 ? { type: 'status', tc, subtype, emergency: me(frame, 9, 11) } : { type: 'status', tc, subtype, emergency: null };
  }
  return { type: 'other', tc };
}

/** CA 4 on the ground, 5 airborne, otherwise unknown. */
export const onGroundFromCa = ca => (ca === 4 ? true : ca === 5 ? false : null);

/** FS 1 and 3 on the ground, 0 and 2 airborne, otherwise unknown. */
export const onGroundFromFs = fs => (fs === 1 || fs === 3 ? true : fs === 0 || fs === 2 ? false : null);

/** The 13-bit AC/ID field (bits 20–32) of DF 0/4/5/16/20/21. */
export const code13 = frame => bits(frame, 20, 32);

/** Frame bytes as upper-case hex. */
export function frameHex(frame, nBits) {
  let s = '';
  for (let i = 0; i < nBits / 8; i++) s += frame[i].toString(16).padStart(2, '0');
  return s.toUpperCase();
}
