// Ported from shashwatak/satellite-js (MIT licence) src/constants.ts, src/propagation/{initl,sgp4init,sgp4}.ts @6abedb0.
// Copyright (C) 2013 Shashwat Kandadai, UCSC Jack Baskin School of Engineering
// Copyright © 2012–2016 Brandon Rhodes
// Modified by Grzegorz Zając for ATS Mini Controller (2026): TypeScript to plain JS; the near-earth path only (the deep-space branch and its files are not ported: a period of 225 min or more is refused); the improved operation mode only (no 'a' mode); errors returned as names; propagate() is the app's own wrapper (satellite.js propagate.ts is not used).
// SGP4 after Vallado, Crawford, Hujsak and Kelso, AIAA 2006-6753 (https://celestrak.org/publications/AIAA/2006-6753/).
import { gstime } from './frames.js';

// constants.ts (WGS-72, as SGP4 is defined)
export const pi = Math.PI;
export const twoPi = pi * 2;
export const deg2rad = pi / 180.0;
export const minutesPerDay = 1440.0;
const mu = 398600.8; // km3 / s2
export const earthRadius = 6378.135; // km
const xke = 60.0 / Math.sqrt((earthRadius * earthRadius * earthRadius) / mu);
const vkmpersec = (earthRadius * xke) / 60.0;
const tumin = 1.0 / xke;
const j2 = 0.001082616;
const j3 = -0.00000253881;
const j4 = -0.00000165597;
const j3oj2 = j3 / j2;
const x2o3 = 2.0 / 3.0;
export const xpdotp = 1440.0 / (2.0 * pi);

/** The near-earth limit: SGP4 switches to SDP4 (not ported) from this period, in minutes. */
export const DEEP_SPACE_PERIOD_MIN = 225;

// initl.ts (opsmode 'i'): un-Kozai the mean motion, the epoch quantities.
function initl(ecco, epoch, inclo, noIn) {
  let no = noIn;
  const eccsq = ecco * ecco;
  const omeosq = 1.0 - eccsq;
  const rteosq = Math.sqrt(omeosq);
  const cosio = Math.cos(inclo);
  const cosio2 = cosio * cosio;

  const ak = (xke / no) ** x2o3;
  const d1 = (0.75 * j2 * (3.0 * cosio2 - 1.0)) / (rteosq * omeosq);
  let delPrime = d1 / (ak * ak);
  const adel = ak * (1.0 - delPrime * delPrime - delPrime * (1.0 / 3.0 + (134.0 * delPrime * delPrime) / 81.0));
  delPrime = d1 / (adel * adel);
  no /= 1.0 + delPrime;

  const ao = (xke / no) ** x2o3;
  const sinio = Math.sin(inclo);
  const po = ao * omeosq;
  const con42 = 1.0 - 5.0 * cosio2;
  const con41 = -con42 - cosio2 - cosio2;
  const posq = po * po;
  const rp = ao * (1.0 - ecco);
  const gsto = gstime(epoch + 2433281.5);
  return { no, ao, con41, con42, cosio, cosio2, omeosq, posq, rp, rteosq, sinio, gsto };
}

/**
 * sgp4init.ts, near-earth: fills `satrec` (which carries bstar, ecco,
 * argpo, inclo, mo, no, nodeo, jdsatepoch) for sgp4(). Returns false and
 * sets `satrec.deepSpace` for a period of DEEP_SPACE_PERIOD_MIN or more,
 * which this port refuses.
 * @param {object} satrec
 * @param {number} epoch days from 0 Jan 1950, 0 h
 */
export function sgp4init(satrec, epoch) {
  const temp4 = 1.5e-12;
  satrec.isimp = 0;
  satrec.aycof = 0.0;
  satrec.con41 = 0.0;
  satrec.cc1 = 0.0;
  satrec.cc4 = 0.0;
  satrec.cc5 = 0.0;
  satrec.d2 = 0.0;
  satrec.d3 = 0.0;
  satrec.d4 = 0.0;
  satrec.delmo = 0.0;
  satrec.eta = 0.0;
  satrec.argpdot = 0.0;
  satrec.omgcof = 0.0;
  satrec.sinmao = 0.0;
  satrec.t = 0.0;
  satrec.t2cof = 0.0;
  satrec.t3cof = 0.0;
  satrec.t4cof = 0.0;
  satrec.t5cof = 0.0;
  satrec.x1mth2 = 0.0;
  satrec.x7thm1 = 0.0;
  satrec.mdot = 0.0;
  satrec.nodedot = 0.0;
  satrec.xlcof = 0.0;
  satrec.xmcof = 0.0;
  satrec.nodecf = 0.0;
  satrec.nokozai = satrec.no;

  const ss = 78.0 / earthRadius + 1.0;
  const qzms2ttemp = (120.0 - 78.0) / earthRadius;
  const qzms2t = qzms2ttemp * qzms2ttemp * qzms2ttemp * qzms2ttemp;

  const init = initl(satrec.ecco, epoch, satrec.inclo, satrec.no);
  const { ao, con42, cosio, cosio2, omeosq, posq, rp, rteosq, sinio } = init;
  satrec.no = init.no;
  satrec.con41 = init.con41;
  satrec.gsto = init.gsto;
  satrec.a = (satrec.no * tumin) ** (-2.0 / 3.0);
  satrec.alta = satrec.a * (1.0 + satrec.ecco) - 1.0;
  satrec.altp = satrec.a * (1.0 - satrec.ecco) - 1.0;

  if ((2 * pi) / satrec.no >= DEEP_SPACE_PERIOD_MIN) {
    satrec.deepSpace = true;
    return false;
  }
  satrec.deepSpace = false;

  if (omeosq >= 0.0 || satrec.no >= 0.0) {
    if (rp < 220.0 / earthRadius + 1.0) satrec.isimp = 1;
    let sfour = ss;
    let qzms24 = qzms2t;
    const perige = (rp - 1.0) * earthRadius;
    // perigees below 156 km: s and qoms2t are altered
    if (perige < 156.0) {
      sfour = perige - 78.0;
      if (perige < 98.0) sfour = 20.0;
      const qzms24temp = (120.0 - sfour) / earthRadius;
      qzms24 = qzms24temp * qzms24temp * qzms24temp * qzms24temp;
      sfour = sfour / earthRadius + 1.0;
    }
    const pinvsq = 1.0 / posq;
    const tsi = 1.0 / (ao - sfour);
    satrec.eta = ao * satrec.ecco * tsi;
    const etasq = satrec.eta * satrec.eta;
    const eeta = satrec.ecco * satrec.eta;
    const psisq = Math.abs(1.0 - etasq);
    const coef = qzms24 * tsi ** 4.0;
    const coef1 = coef / psisq ** 3.5;
    const cc2 = coef1 * satrec.no * (ao * (1.0 + 1.5 * etasq + eeta * (4.0 + etasq)) + ((0.375 * j2 * tsi) / psisq) * satrec.con41 * (8.0 + 3.0 * etasq * (8.0 + etasq)));
    satrec.cc1 = satrec.bstar * cc2;
    let cc3 = 0.0;
    if (satrec.ecco > 1.0e-4) cc3 = (-2.0 * coef * tsi * j3oj2 * satrec.no * sinio) / satrec.ecco;
    satrec.x1mth2 = 1.0 - cosio2;
    satrec.cc4 = 2.0 * satrec.no * coef1 * ao * omeosq * (satrec.eta * (2.0 + 0.5 * etasq) + satrec.ecco * (0.5 + 2.0 * etasq)
      - ((j2 * tsi) / (ao * psisq)) * (-3.0 * satrec.con41 * (1.0 - 2.0 * eeta + etasq * (1.5 - 0.5 * eeta))
        + 0.75 * satrec.x1mth2 * (2.0 * etasq - eeta * (1.0 + etasq)) * Math.cos(2.0 * satrec.argpo)));
    satrec.cc5 = 2.0 * coef1 * ao * omeosq * (1.0 + 2.75 * (etasq + eeta) + eeta * etasq);
    const cosio4 = cosio2 * cosio2;
    const temp1 = 1.5 * j2 * pinvsq * satrec.no;
    const temp2 = 0.5 * temp1 * j2 * pinvsq;
    const temp3 = -0.46875 * j4 * pinvsq * pinvsq * satrec.no;
    satrec.mdot = satrec.no + 0.5 * temp1 * rteosq * satrec.con41 + 0.0625 * temp2 * rteosq * (13.0 - 78.0 * cosio2 + 137.0 * cosio4);
    satrec.argpdot = -0.5 * temp1 * con42 + 0.0625 * temp2 * (7.0 - 114.0 * cosio2 + 395.0 * cosio4) + temp3 * (3.0 - 36.0 * cosio2 + 49.0 * cosio4);
    const xhdot1 = -temp1 * cosio;
    satrec.nodedot = xhdot1 + (0.5 * temp2 * (4.0 - 19.0 * cosio2) + 2.0 * temp3 * (3.0 - 7.0 * cosio2)) * cosio;
    satrec.omgcof = satrec.bstar * cc3 * Math.cos(satrec.argpo);
    satrec.xmcof = 0.0;
    if (satrec.ecco > 1.0e-4) satrec.xmcof = (-x2o3 * coef * satrec.bstar) / eeta;
    satrec.nodecf = 3.5 * omeosq * xhdot1 * satrec.cc1;
    satrec.t2cof = 1.5 * satrec.cc1;
    // divide by zero with xinco = 180 deg
    if (Math.abs(cosio + 1.0) > 1.5e-12) satrec.xlcof = (-0.25 * j3oj2 * sinio * (3.0 + 5.0 * cosio)) / (1.0 + cosio);
    else satrec.xlcof = (-0.25 * j3oj2 * sinio * (3.0 + 5.0 * cosio)) / temp4;
    satrec.aycof = -0.5 * j3oj2 * sinio;
    const delmotemp = 1.0 + satrec.eta * Math.cos(satrec.mo);
    satrec.delmo = delmotemp * delmotemp * delmotemp;
    satrec.sinmao = Math.sin(satrec.mo);
    satrec.x7thm1 = 7.0 * cosio2 - 1.0;

    if (satrec.isimp !== 1) {
      const cc1sq = satrec.cc1 * satrec.cc1;
      satrec.d2 = 4.0 * ao * tsi * cc1sq;
      const temp = (satrec.d2 * tsi * satrec.cc1) / 3.0;
      satrec.d3 = (17.0 * ao + sfour) * temp;
      satrec.d4 = 0.5 * temp * ao * tsi * (221.0 * ao + 31.0 * sfour) * satrec.cc1;
      satrec.t3cof = satrec.d2 + 2.0 * cc1sq;
      satrec.t4cof = 0.25 * (3.0 * satrec.d3 + satrec.cc1 * (12.0 * satrec.d2 + 10.0 * cc1sq));
      satrec.t5cof = 0.2 * (3.0 * satrec.d4 + 12.0 * satrec.cc1 * satrec.d3 + 6.0 * satrec.d2 * satrec.d2 + 15.0 * cc1sq * (2.0 * satrec.d2 + cc1sq));
    }
  }
  return true;
}

/**
 * sgp4.ts, near-earth: position (km) and velocity (km/s) in TEME at
 * `tsince` minutes from the epoch, or `{ error }` (`eccentricity`,
 * `meanMotion`, `semiLatus`, `decayed`).
 */
export function sgp4(satrec, tsince) {
  const t = tsince;
  const xmdf = satrec.mo + satrec.mdot * t;
  const argpdf = satrec.argpo + satrec.argpdot * t;
  const nodedf = satrec.nodeo + satrec.nodedot * t;
  let argpm = argpdf;
  let mm = xmdf;
  const t2 = t * t;
  let nodem = nodedf + satrec.nodecf * t2;
  let tempa = 1.0 - satrec.cc1 * t;
  let tempe = satrec.bstar * satrec.cc4 * t;
  let templ = satrec.t2cof * t2;

  if (satrec.isimp !== 1) {
    const delomg = satrec.omgcof * t;
    const delmtemp = 1.0 + satrec.eta * Math.cos(xmdf);
    const delm = satrec.xmcof * (delmtemp * delmtemp * delmtemp - satrec.delmo);
    const temp = delomg + delm;
    mm = xmdf + temp;
    argpm = argpdf - temp;
    const t3 = t2 * t;
    const t4 = t3 * t;
    tempa = tempa - satrec.d2 * t2 - satrec.d3 * t3 - satrec.d4 * t4;
    tempe += satrec.bstar * satrec.cc5 * (Math.sin(mm) - satrec.sinmao);
    templ = templ + satrec.t3cof * t3 + t4 * (satrec.t4cof + t * satrec.t5cof);
  }
  let nm = satrec.no;
  let em = satrec.ecco;
  const inclm = satrec.inclo;
  if (!(nm > 0.0)) return { error: 'meanMotion' };

  const am = (xke / nm) ** x2o3 * tempa * tempa;
  nm = xke / am ** 1.5;
  em -= tempe;
  if (!(em < 1.0 && em >= -0.001)) return { error: 'eccentricity' };
  if (em < 1.0e-6) em = 1.0e-6;
  mm += satrec.no * templ;
  let xlm = mm + argpm + nodem;
  nodem %= twoPi;
  argpm %= twoPi;
  xlm %= twoPi;
  mm = (xlm - argpm - nodem) % twoPi;

  const sinip = Math.sin(inclm);
  const cosip = Math.cos(inclm);
  const ep = em;
  const xincp = inclm;
  const argpp = argpm;
  const nodep = nodem;
  const mp = mm;

  // long period periodics
  const axnl = ep * Math.cos(argpp);
  let temp = 1.0 / (am * (1.0 - ep * ep));
  const aynl = ep * Math.sin(argpp) + temp * satrec.aycof;
  const xl = mp + argpp + nodep + temp * satrec.xlcof * axnl;

  // Kepler's equation
  const u = (xl - nodep) % twoPi;
  let eo1 = u;
  let tem5 = 9999.9;
  let ktr = 1;
  let sineo1 = 0;
  let coseo1 = 0;
  while (Math.abs(tem5) >= 1.0e-12 && ktr <= 10) {
    sineo1 = Math.sin(eo1);
    coseo1 = Math.cos(eo1);
    tem5 = 1.0 - coseo1 * axnl - sineo1 * aynl;
    tem5 = (u - aynl * coseo1 + axnl * sineo1 - eo1) / tem5;
    if (Math.abs(tem5) >= 0.95) tem5 = tem5 > 0.0 ? 0.95 : -0.95;
    eo1 += tem5;
    ktr += 1;
  }

  // short period preliminary quantities
  const ecose = axnl * coseo1 + aynl * sineo1;
  const esine = axnl * sineo1 - aynl * coseo1;
  const el2 = axnl * axnl + aynl * aynl;
  const pl = am * (1.0 - el2);
  if (!(pl >= 0.0)) return { error: 'semiLatus' };

  const rl = am * (1.0 - ecose);
  const rdotl = (Math.sqrt(am) * esine) / rl;
  const rvdotl = Math.sqrt(pl) / rl;
  const betal = Math.sqrt(1.0 - el2);
  temp = esine / (1.0 + betal);
  const sinu = (am / rl) * (sineo1 - aynl - axnl * temp);
  const cosu = (am / rl) * (coseo1 - axnl + aynl * temp);
  let su = Math.atan2(sinu, cosu);
  const sin2u = (cosu + cosu) * sinu;
  const cos2u = 1.0 - 2.0 * sinu * sinu;
  temp = 1.0 / pl;
  const temp1 = 0.5 * j2 * temp;
  const temp2 = temp1 * temp;

  const mrt = rl * (1.0 - 1.5 * temp2 * betal * satrec.con41) + 0.5 * temp1 * satrec.x1mth2 * cos2u;
  if (!(mrt >= 1.0)) return { error: 'decayed' };

  su -= 0.25 * temp2 * satrec.x7thm1 * sin2u;
  const xnode = nodep + 1.5 * temp2 * cosip * sin2u;
  const xinc = xincp + 1.5 * temp2 * cosip * sinip * cos2u;
  const mvt = rdotl - (nm * temp1 * satrec.x1mth2 * sin2u) / xke;
  const rvdot = rvdotl + (nm * temp1 * (satrec.x1mth2 * cos2u + 1.5 * satrec.con41)) / xke;

  // orientation vectors
  const sinsu = Math.sin(su);
  const cossu = Math.cos(su);
  const snod = Math.sin(xnode);
  const cnod = Math.cos(xnode);
  const sini = Math.sin(xinc);
  const cosi = Math.cos(xinc);
  const xmx = -snod * cosi;
  const xmy = cnod * cosi;
  const ux = xmx * sinsu + cnod * cossu;
  const uy = xmy * sinsu + snod * cossu;
  const uz = sini * sinsu;
  const vx = xmx * cossu - cnod * sinsu;
  const vy = xmy * cossu - snod * sinsu;
  const vz = sini * cossu;

  return {
    r: [mrt * ux * earthRadius, mrt * uy * earthRadius, mrt * uz * earthRadius],
    v: [(mvt * ux + rvdot * vx) * vkmpersec, (mvt * uy + rvdot * vy) * vkmpersec, (mvt * uz + rvdot * vz) * vkmpersec],
  };
}

// App code (not a port): satellite.js propagate.ts is not used.
/**
 * The state `msSinceEpoch` milliseconds from the set's epoch (negative
 * before it). Never throws.
 * @returns {{ r: number[], v: number[] } | { error: string }}
 */
export function propagate(satrec, msSinceEpoch) {
  if (!satrec || satrec.deepSpace !== false) return { error: 'deepSpace' };
  if (!Number.isFinite(msSinceEpoch)) return { error: 'time' };
  return sgp4(satrec, msSinceEpoch / 60_000);
}
