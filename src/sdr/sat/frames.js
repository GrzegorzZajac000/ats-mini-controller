// Ported from shashwatak/satellite-js (MIT licence) src/propagation/gstime.ts, src/transforms.ts @6abedb0.
// Copyright (C) 2013 Shashwat Kandadai, UCSC Jack Baskin School of Engineering
// Copyright © 2012–2016 Brandon Rhodes
// Modified by Grzegorz Zając for ATS Mini Controller (2026): TypeScript to plain JS; gstime from a Julian date only; geodetic → ECF, ECI → ECF and the topocentric look angles kept (the other transforms are not ported); vectors as [x, y, z] arrays; lookAngles takes the observer in degrees and returns degrees; gmstAt() is the app's own.
// SGP4 after Vallado, Crawford, Hujsak and Kelso, AIAA 2006-6753 (https://celestrak.org/publications/AIAA/2006-6753/).

const PI = Math.PI;
const TWO_PI = PI * 2;
const DEG = PI / 180;

/** gstime.ts: Greenwich mean sidereal time (rad, 0 … 2π) for a Julian date in UT1. */
export function gstime(jdut1) {
  const tut1 = (jdut1 - 2451545.0) / 36525.0;
  let temp = -6.2e-6 * tut1 * tut1 * tut1 + 0.093104 * tut1 * tut1 + (876600.0 * 3600 + 8640184.812866) * tut1 + 67310.54841; // s
  temp = ((temp * DEG) / 240.0) % TWO_PI; // 360/86400 = 1/240, to deg, to rad
  if (temp < 0.0) temp += TWO_PI;
  return temp;
}

// App code (not a port): UTC epoch milliseconds as a Julian date (UTC taken for UT1).
/** GMST (rad) at `atMs`, epoch milliseconds. */
export const gmstAt = atMs => gstime(atMs / 86_400_000 + 2440587.5);

/** transforms.ts geodeticToEcf (WGS-84 ellipsoid): latitude and longitude in radians, height in km. */
export function geodeticToEcf(latitude, longitude, height) {
  const a = 6378.137;
  const b = 6356.7523142;
  const f = (a - b) / a;
  const e2 = 2 * f - f * f;
  const normal = a / Math.sqrt(1 - e2 * (Math.sin(latitude) * Math.sin(latitude)));
  return [
    (normal + height) * Math.cos(latitude) * Math.cos(longitude),
    (normal + height) * Math.cos(latitude) * Math.sin(longitude),
    (normal * (1 - e2) + height) * Math.sin(latitude),
  ];
}

/** transforms.ts eciToEcf: a rotation by GMST about z. */
export function eciToEcf(eci, gmst) {
  return [
    eci[0] * Math.cos(gmst) + eci[1] * Math.sin(gmst),
    eci[0] * -Math.sin(gmst) + eci[1] * Math.cos(gmst),
    eci[2],
  ];
}

/**
 * transforms.ts topocentric + topocentricToLookAngles (T.S. Kelso's
 * method, in the ECF frame): azimuth (0 … 360°, from north through east),
 * elevation (°) and range (km) of a TEME position `r` from the observer.
 * @param {number[]} r km, TEME
 * @param {number} gmst rad
 * @param {{ latDeg: number, lonDeg: number, hKm?: number }} observer
 */
export function lookAngles(r, gmst, { latDeg, lonDeg, hKm = 0 }) {
  const latitude = latDeg * DEG;
  const longitude = lonDeg * DEG;
  const sat = eciToEcf(r, gmst);
  const obs = geodeticToEcf(latitude, longitude, hKm);
  const rx = sat[0] - obs[0];
  const ry = sat[1] - obs[1];
  const rz = sat[2] - obs[2];
  const topS = Math.sin(latitude) * Math.cos(longitude) * rx + Math.sin(latitude) * Math.sin(longitude) * ry - Math.cos(latitude) * rz;
  const topE = -Math.sin(longitude) * rx + Math.cos(longitude) * ry;
  const topZ = Math.cos(latitude) * Math.cos(longitude) * rx + Math.cos(latitude) * Math.sin(longitude) * ry + Math.sin(latitude) * rz;
  const rangeKm = Math.sqrt(topS * topS + topE * topE + topZ * topZ);
  const el = Math.asin(topZ / rangeKm);
  const az = Math.atan2(-topE, topS) + PI;
  const azDeg = az / DEG;
  return { azDeg: azDeg >= 360 ? azDeg - 360 : azDeg, elDeg: el / DEG, rangeKm };
}
