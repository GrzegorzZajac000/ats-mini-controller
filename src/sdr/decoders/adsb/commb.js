// Clean-room implementation of ADS-B / Mode S decoding, written
// from a specification built on ICAO Annex 10 Vol. IV and Doc 9871
// and textbooks. No GPL/LGPL decoder source was consulted.
// Spec: the ADS-B clean-room specification
// (Comm-B layouts BDS 2,0 / 4,0 / 5,0 / 6,0, inference rules R1–R5
// and the decision, ISA and airspeed formulae). The address
// recovery is aircraft.js's: it knows the known-address set.
import { bits, charOf } from './frames.js';

/** MB bits a … b (1 … 56) of a DF 20/21 frame (MB bit 1 is frame bit 33). */
const mb = (f, a, b) => bits(f, 32 + a, 32 + b);
/** A two's complement value over the sign bit s and the bits up to e. */
function signed(f, s, e) {
  const w = e - s + 1;
  const v = mb(f, s, e);
  return v >= 2 ** (w - 1) ? v - 2 ** w : v;
}
const toHeading = d => (d < 0 ? d + 360 : d);
const angleDiff = (a, b) => Math.abs(((a - b + 540) % 360) - 180);

// ICAO Standard Atmosphere (h ft, p Pa, speeds kt).
const pressure = h => (h <= 36_089 ? 101_325 * (1 - 6.87559e-6 * h) ** 5.25588 : 22_632.06 * Math.exp(-(h - 36_089.24) / 20_805.8));
/** a(h), the ISA speed of sound in kt. */
export const soundKn = h => 38.967854 * Math.sqrt(h <= 36_089 ? 288.15 - 0.0019812 * h : 216.65);
/** M_ISA(CAS, h), subsonic. */
export function machIsa(cas, h) {
  const qc = 101_325 * ((1 + 0.2 * (cas / 661.4786) ** 2) ** 3.5 - 1);
  return Math.sqrt(5 * ((qc / pressure(h) + 1) ** (2 / 7) - 1));
}
const tasMin = h => (h < 10_000 ? 80 : h < 20_000 ? 150 : 250);

/** A field: its status bit, then value bits a … b; status 0 must leave them all zero. */
function field(f, st, a, b, read) {
  if (mb(f, st, st) === 0) return mb(f, a, b) === 0 ? null : undefined;
  return read();
}

/** R1: BDS 2,0 → { call } or null. */
export function bds20(f) {
  if (mb(f, 1, 8) !== 0x20) return null;
  let call = '';
  for (let i = 0; i < 8; i++) {
    const ch = charOf(mb(f, 9 + 6 * i, 14 + 6 * i));
    if (ch === null) return null;
    call += ch;
  }
  call = call.replace(/ +$/, '');
  return call === '' ? null : { call };
}

/** R2 (a–f): BDS 4,0 → { mcpFt, fmsFt, baroMb } (null = not valid), or null. */
export function bds40(f) {
  if (mb(f, 40, 47) !== 0 || mb(f, 52, 53) !== 0) return null;
  if (mb(f, 48, 48) === 0 && mb(f, 49, 51) !== 0) return null;
  if (mb(f, 54, 54) === 0 && mb(f, 55, 56) !== 0) return null;
  const mcpFt = field(f, 1, 2, 13, () => mb(f, 2, 13) * 16);
  const fmsFt = field(f, 14, 15, 26, () => mb(f, 15, 26) * 16);
  const baroMb = field(f, 27, 28, 39, () => 800 + mb(f, 28, 39) * 0.1);
  if (mcpFt === undefined || fmsFt === undefined || baroMb === undefined) return null;
  if (mcpFt === null && fmsFt === null && baroMb === null) return null;
  if ((mcpFt ?? 0) > 50_000 || (fmsFt ?? 0) > 50_000) return null;
  if (baroMb !== null && (baroMb < 850 || baroMb > 1100)) return null;
  return { mcpFt, fmsFt, baroMb };
}

const countValid = o => Object.values(o).filter(v => v !== null).length;
const hasUndefined = o => Object.values(o).includes(undefined);

/** R3 (a–f): BDS 5,0 → { rollDeg, trackDeg, gsKn, rateDegS, tasKn }, or null. `h` = altitude ft or null. */
export function bds50(f, h) {
  const r = {
    rollDeg: field(f, 1, 2, 11, () => signed(f, 2, 11) * (45 / 256)),
    trackDeg: field(f, 12, 13, 23, () => toHeading(signed(f, 13, 23) * (90 / 512))),
    gsKn: field(f, 24, 25, 34, () => mb(f, 25, 34) * 2),
    rateDegS: field(f, 35, 36, 45, () => signed(f, 36, 45) * (8 / 256)),
    tasKn: field(f, 46, 47, 56, () => mb(f, 47, 56) * 2),
  };
  if (hasUndefined(r) || countValid(r) < 3) return null;
  const { rollDeg, gsKn, rateDegS, tasKn } = r;
  if (rollDeg !== null && Math.abs(rollDeg) > 50) return null;
  if (gsKn !== null && (gsKn < 50 || gsKn > 700)) return null;
  if (rateDegS !== null && Math.abs(rateDegS) > 5) return null;
  if (tasKn !== null && (tasKn < 80 || tasKn > 600)) return null;
  if (gsKn !== null && tasKn !== null && Math.abs(gsKn - tasKn) > 200) return null;
  if (tasKn !== null && h !== null && (tasKn < tasMin(h) || tasKn / soundKn(h) > 0.95)) return null;
  if (rollDeg !== null && rateDegS !== null && tasKn !== null
    && Math.abs(rateDegS - (1091 * Math.tan((rollDeg * Math.PI) / 180)) / tasKn) > 1.5) return null;
  return r;
}

/** R4 (a–e): BDS 6,0 → { headingDeg, iasKn, mach, baroFpm, ivvFpm }, or null. */
export function bds60(f, h) {
  const r = {
    headingDeg: field(f, 1, 2, 12, () => toHeading(signed(f, 2, 12) * (90 / 512))),
    iasKn: field(f, 13, 14, 23, () => mb(f, 14, 23)),
    mach: field(f, 24, 25, 34, () => mb(f, 25, 34) * 0.004),
    baroFpm: field(f, 35, 36, 45, () => signed(f, 36, 45) * 32),
    ivvFpm: field(f, 46, 47, 56, () => signed(f, 47, 56) * 32),
  };
  if (hasUndefined(r) || countValid(r) < 3) return null;
  const { iasKn, mach, baroFpm, ivvFpm } = r;
  if (iasKn !== null && (iasKn < 60 || iasKn > 500)) return null;
  if (mach !== null && (mach < 0.1 || mach > 0.95)) return null;
  if (baroFpm !== null && Math.abs(baroFpm) > 6000) return null;
  if (ivvFpm !== null && Math.abs(ivvFpm) > 6000) return null;
  if (baroFpm !== null && ivvFpm !== null && Math.abs(baroFpm - ivvFpm) > 2000) return null;
  if (h !== null && iasKn !== null && mach !== null && Math.abs(machIsa(iasKn, h) - mach) > 0.08) return null;
  return r;
}

/** R5: does a candidate agree with the aircraft's fresh ADS-B state { gsKn, trackDeg, vrFpm }? */
function agrees(bds, r, adsb) {
  if (bds === 0x50) {
    if (r.gsKn !== null && adsb.gsKn !== null && Math.abs(r.gsKn - adsb.gsKn) > 30) return false;
    if (r.trackDeg !== null && adsb.trackDeg !== null && angleDiff(r.trackDeg, adsb.trackDeg) > 10) return false;
  } else if (bds === 0x60) {
    if (r.headingDeg !== null && adsb.trackDeg !== null && angleDiff(r.headingDeg, adsb.trackDeg) > 45) return false;
    if (r.baroFpm !== null && adsb.vrFpm !== null && Math.abs(r.baroFpm - adsb.vrFpm) > 1500) return false;
  }
  return true;
}

const PARSE = { 0x40: f => bds40(f), 0x50: bds50, 0x60: bds60 };

/**
 * The Comm-B decision on a DF 20/21 frame. `h`: altitude ft or null; `adsb`: the
 * aircraft's ADS-B state under 10 s old, or null; `known`: the register
 * when DP named it, else undefined.
 * → { bds, ...fields } | 'ambiguous' | null (no candidate).
 */
export function inferCommB(f, { h = null, adsb = null, known } = {}) {
  if (known !== undefined) {
    const r = known === 0x20 ? bds20(f) : PARSE[known]?.(f, h);
    return r ? { bds: known, ...r } : null;
  }
  const id = bds20(f);
  if (id) return { bds: 0x20, ...id };
  let found = null;
  let count = 0;
  for (const bds of [0x40, 0x50, 0x60]) {
    const r = PARSE[bds](f, h);
    if (!r || (adsb && !agrees(bds, r, adsb))) continue;
    count += 1;
    found = { bds, ...r };
  }
  if (count > 1) return 'ambiguous';
  return found;
}
