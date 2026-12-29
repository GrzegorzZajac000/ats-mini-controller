// Ported from shashwatak/satellite-js (MIT licence) src/io.ts, src/ext.ts @6abedb0.
// Copyright (C) 2013 Shashwat Kandadai, UCSC Jack Baskin School of Engineering
// Copyright © 2012–2016 Brandon Rhodes
// Modified by Grzegorz Zając for ATS Mini Controller (2026): TypeScript to plain JS; twoline2satrec with days2mdhms and jday only (no OMM / json2satrec, no invjday); parseTle() around it is the app's own: several sets in one text, optional name lines, the shape and mod-10 checksum checks of the NORAD/CelesTrak TLE format description, per-set errors, and the deep-space refusal.
// SGP4 after Vallado, Crawford, Hujsak and Kelso, AIAA 2006-6753 (https://celestrak.org/publications/AIAA/2006-6753/).
import { deg2rad, sgp4init, xpdotp } from './sgp4.js';

/** ext.ts days2mdhms: the day of the year (1-based, with fraction) as month, day, h, min, s. */
function days2mdhms(year, days) {
  const lmonth = [31, year % 4 === 0 ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  const dayofyr = Math.floor(days);
  let i = 1;
  let inttemp = 0;
  while (dayofyr > inttemp + lmonth[i - 1] && i < 12) {
    inttemp += lmonth[i - 1];
    i += 1;
  }
  const mon = i;
  const day = dayofyr - inttemp;
  let temp = (days - dayofyr) * 24.0;
  const hr = Math.floor(temp);
  temp = (temp - hr) * 60.0;
  const minute = Math.floor(temp);
  const sec = (temp - minute) * 60.0;
  return { mon, day, hr, minute, sec };
}

/** ext.ts jday: the Julian date of a UTC calendar time. */
function jday(year, mon, day, hr, minute, sec) {
  return 367.0 * year - Math.floor(7 * (year + Math.floor((mon + 9) / 12.0)) * 0.25) + Math.floor((275 * mon) / 9.0) + day + 1721013.5 + ((sec / 60.0 + minute) / 60.0 + hr) / 24.0;
}

/** io.ts twoline2satrec (improved mode): the SGP4 record of one set, or null for a deep-space orbit. */
function twoline2satrec(longstr1, longstr2) {
  const epochyr = parseInt(longstr1.substring(18, 20), 10);
  const epochdays = parseFloat(longstr1.substring(20, 32));
  let ndot = parseFloat(longstr1.substring(33, 43));
  let nddot = parseFloat(`${longstr1.substring(44, 45)}.${longstr1.substring(45, 50)}E${longstr1.substring(50, 52)}`);
  const bstar = parseFloat(`${longstr1.substring(53, 54)}.${longstr1.substring(54, 59)}E${longstr1.substring(59, 61)}`);
  const inclo = parseFloat(longstr2.substring(8, 16)) * deg2rad;
  const nodeo = parseFloat(longstr2.substring(17, 25)) * deg2rad;
  const ecco = parseFloat(`.${longstr2.substring(26, 33).replace(/\s/g, '0')}`);
  const argpo = parseFloat(longstr2.substring(34, 42)) * deg2rad;
  const mo = parseFloat(longstr2.substring(43, 51)) * deg2rad;
  const no = parseFloat(longstr2.substring(52, 63)) / xpdotp;
  ndot /= xpdotp * 1440.0;
  nddot /= xpdotp * 1440.0 * 1440;
  // years 1957-2056 (two-digit years in the TLE)
  const year = epochyr < 57 ? epochyr + 2000 : epochyr + 1900;
  const { mon, day, hr, minute, sec } = days2mdhms(year, epochdays);
  const jdsatepoch = jday(year, mon, day, hr, minute, sec);
  const satrec = { satnum: longstr1.substring(2, 7), epochyr, epochdays, ndot, nddot, bstar, inclo, nodeo, ecco, argpo, mo, no, jdsatepoch };
  if (![epochyr, epochdays, ndot, nddot, bstar, inclo, nodeo, ecco, argpo, mo, no].every(Number.isFinite) || !(no > 0)) return { shape: true };
  return sgp4init(satrec, jdsatepoch - 2433281.5) ? satrec : null;
}

// App code (not a port) from here: the text around the sets.

const PRINTABLE = /^[\x20-\x7e]+$/;

/** Columns 1–68: digits count their value, a minus sign 1, anything else 0; modulo 10. */
function checksumOk(line) {
  let sum = 0;
  for (let i = 0; i < 68; i++) {
    const c = line.charCodeAt(i);
    if (c >= 48 && c <= 57) sum += c - 48;
    else if (c === 45) sum += 1;
  }
  return line.charCodeAt(68) - 48 === sum % 10;
}

const lineOk = (line, n) => line.length === 69 && line[0] === n && line[1] === ' ' && PRINTABLE.test(line);

/**
 * Every element set in a text: an optional name line (a leading "0 " is
 * dropped), then lines 1 and 2. A set with a broken shape is `shape`, a
 * wrong checksum `checksum`, a period of 225 min or more `deepSpace`; each
 * error names the 1-based text line of the set's line 1 (or of the stray
 * line). Never throws.
 * @returns {{ sats: Array<{ name: string|null, noradId: number, epochMs: number, satrec: object }>, errors: Array<{ line: number, reason: 'shape'|'checksum'|'deepSpace' }> }}
 */
export function parseTle(text) {
  const sats = [];
  const errors = [];
  if (typeof text !== 'string') return { sats, errors };
  const lines = text.split(/\r\n?|\n/).map(l => l.replace(/\s+$/, ''));
  let name = null;
  let nameAt = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line === '') {
      if (name !== null) errors.push({ line: nameAt, reason: 'shape' });
      name = null;
      continue;
    }
    if (line.startsWith('1 ') && (lines[i + 1] ?? '').startsWith('2 ')) {
      const l1 = line;
      const l2 = lines[i + 1];
      const at = i + 1;
      i += 1;
      const setName = name;
      name = null;
      if (!lineOk(l1, '1') || !lineOk(l2, '2') || !/^[0-9]{5}$/.test(l1.slice(2, 7)) || l1.slice(2, 7) !== l2.slice(2, 7)) {
        errors.push({ line: at, reason: 'shape' });
        continue;
      }
      if (!checksumOk(l1) || !checksumOk(l2)) {
        errors.push({ line: at, reason: 'checksum' });
        continue;
      }
      const satrec = twoline2satrec(l1, l2);
      if (satrec === null) errors.push({ line: at, reason: 'deepSpace' });
      else if (satrec.shape) errors.push({ line: at, reason: 'shape' });
      else sats.push({ name: setName, noradId: Number(l1.slice(2, 7)), epochMs: (satrec.jdsatepoch - 2440587.5) * 86_400_000, satrec });
      continue;
    }
    if (name !== null || /^[12] /.test(line)) errors.push({ line: name !== null ? nameAt : i + 1, reason: 'shape' });
    name = /^[12] /.test(line) ? null : line.replace(/^0 /, '').trim() || null;
    nameAt = i + 1;
  }
  if (name !== null) errors.push({ line: nameAt, reason: 'shape' });
  return { sats, errors };
}
