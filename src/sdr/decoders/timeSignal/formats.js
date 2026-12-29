// App code (not a port).
// The one-second codes, each read from its broadcaster's own description:
// WWVB (NIST SP 432, 2002, table of figure 2.6), WWV/WWVH (SP 432, table 3.13),
// MSF (NPL, "MSF 60 kHz Time and Date Code", 2019), JJY (NICT, "The JJY
// Signal"), DCF77 (Meinberg and NTP PARSE descriptions of the PTB code).
// A format turns a second's level profile into a symbol (`classify`), and the
// last symbols into one decoded minute (`frame`). `edge` is the transition that
// marks the second; `edgeShiftMs` how long after the true second it comes.
const bcd = (bits, pairs) => pairs.reduce((sum, [at, weight]) => sum + (bits[at] === 1 ? weight : 0), 0);
const allBits = (bits, from, to) => {
  for (let i = from; i <= to; i++) if (bits[i] !== 0 && bits[i] !== 1) return false;
  return true;
};
const even = (bits, from, to) => {
  let sum = 0;
  for (let i = from; i <= to; i++) sum += bits[i];
  return sum % 2 === 0;
};

function dateUtc(year, month, day, hour, minute) {
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) return null;
  const ms = Date.UTC(year, month - 1, day, hour, minute);
  const d = new Date(ms);
  return d.getUTCDate() === day ? ms : null; // the 31st of a short month
}

function dayOfYearUtc(year, dayOfYear, hour, minute) {
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  if (dayOfYear < 1 || dayOfYear > (leap ? 366 : 365) || hour > 23 || minute > 59) return null;
  return Date.UTC(year, 0, 1, hour, minute) + (dayOfYear - 1) * 86_400_000;
}

const markerAt = (vals, j, marks) => marks.every(s => vals[j + s] === 'P');

const DCF77 = {
  label: 'DCF77',
  edge: 'fall',
  edgeShiftMs: 0,
  classify(mean) {
    if (mean(10, 70) > 0.5) return 'none';
    return mean(120, 180) < 0.5 ? 1 : 0;
  },
  frame(vals, edges) {
    const i = vals.length - 1;
    if (vals[i] !== 'none' || i < 59) return null;
    const bits = vals.slice(i - 59, i);
    if (!allBits(bits, 0, 58) || bits[0] !== 0 || bits[20] !== 1) return null;
    if (!even(bits, 21, 28) || !even(bits, 29, 35) || !even(bits, 36, 58)) return null;
    if (bits[17] === bits[18]) return null;
    const minute = bcd(bits, [[21, 1], [22, 2], [23, 4], [24, 8], [25, 10], [26, 20], [27, 40]]);
    const hour = bcd(bits, [[29, 1], [30, 2], [31, 4], [32, 8], [33, 10], [34, 20]]);
    const day = bcd(bits, [[36, 1], [37, 2], [38, 4], [39, 8], [40, 10], [41, 20]]);
    const month = bcd(bits, [[45, 1], [46, 2], [47, 4], [48, 8], [49, 10]]);
    const year = bcd(bits, [[50, 1], [51, 2], [52, 4], [53, 8], [54, 10], [55, 20], [56, 40], [57, 80]]);
    const local = dateUtc(2000 + year, month, day, hour, minute);
    if (local === null) return null;
    const offsetH = bits[17] === 1 ? 2 : 1; // Z1 summer time, Z2 winter time
    // The code gives the minute that begins at the next mark.
    return { utcMs: local - offsetH * 3_600_000, refAtMs: edges[i] + 1000, zoneH: offsetH, leapSoon: bits[19] === 1, dstSoon: bits[16] === 1 };
  },
};

const MSF = {
  label: 'MSF',
  edge: 'fall',
  edgeShiftMs: 0,
  classify(mean) {
    if (mean(10, 80) > 0.5) return null;
    if (mean(330, 470) < 0.5) return 'M';
    return { a: mean(120, 180) < 0.5 ? 1 : 0, b: mean(220, 280) < 0.5 ? 1 : 0 };
  },
  frame(vals, edges) {
    const m1 = vals.length - 1;
    if (vals[m1] !== 'M' || m1 < 60 || vals[m1 - 60] !== 'M') return null;
    const a = [undefined];
    const b = [undefined];
    for (let s = 1; s <= 59; s++) {
      const v = vals[m1 - 60 + s];
      if (!v || typeof v !== 'object') return null;
      a.push(v.a);
      b.push(v.b);
    }
    if (a[52] !== 0 || a[59] !== 0 || [53, 54, 55, 56, 57, 58].some(s => a[s] !== 1)) return null;
    const odd = (parity, from, to) => {
      let sum = b[parity];
      for (let s = from; s <= to; s++) sum += a[s];
      return sum % 2 === 1;
    };
    if (!odd(54, 17, 24) || !odd(55, 25, 35) || !odd(56, 36, 38) || !odd(57, 39, 51)) return null;
    const year = bcd(a, [[17, 80], [18, 40], [19, 20], [20, 10], [21, 8], [22, 4], [23, 2], [24, 1]]);
    const month = bcd(a, [[25, 10], [26, 8], [27, 4], [28, 2], [29, 1]]);
    const day = bcd(a, [[30, 20], [31, 10], [32, 8], [33, 4], [34, 2], [35, 1]]);
    const hour = bcd(a, [[39, 20], [40, 10], [41, 8], [42, 4], [43, 2], [44, 1]]);
    const minute = bcd(a, [[45, 40], [46, 20], [47, 10], [48, 8], [49, 4], [50, 2], [51, 1]]);
    const local = dateUtc(2000 + year, month, day, hour, minute);
    if (local === null) return null;
    const offsetH = b[58] === 1 ? 1 : 0;
    // "Relates to the minute following that in which it is transmitted."
    return { utcMs: local - offsetH * 3_600_000, refAtMs: edges[m1], zoneH: offsetH, leapSoon: false, dstSoon: b[53] === 1 };
  },
};

const WWVB = {
  label: 'WWVB',
  edge: 'fall',
  edgeShiftMs: 0,
  classify(mean) {
    if (mean(10, 150) > 0.5) return null;
    const at300 = mean(250, 450) < 0.5;
    const at650 = mean(550, 750) < 0.5;
    if (at300 && at650) return 'P';
    return at300 ? 1 : 0;
  },
  frame(vals, edges) {
    const i = vals.length - 1;
    const j = i - 59;
    if (j < 1 || vals[j] !== 'P' || vals[j - 1] !== 'P' || !markerAt(vals, j, [9, 19, 29, 39, 49, 59])) return null;
    const bits = vals.slice(j, i + 1);
    for (const s of [4, 10, 11, 14, 20, 21, 24, 34, 35, 44, 54]) if (bits[s] !== 0) return null;
    const dataSeconds = [[1, 8], [12, 18], [22, 28], [30, 33], [40, 43], [45, 48], [50, 53], [55, 58]];
    if (dataSeconds.some(([from, to]) => !allBits(bits, from, to))) return null;
    const minute = bcd(bits, [[1, 40], [2, 20], [3, 10], [5, 8], [6, 4], [7, 2], [8, 1]]);
    const hour = bcd(bits, [[12, 20], [13, 10], [15, 8], [16, 4], [17, 2], [18, 1]]);
    const day = bcd(bits, [[22, 200], [23, 100], [25, 80], [26, 40], [27, 20], [28, 10], [30, 8], [31, 4], [32, 2], [33, 1]]);
    const year = bcd(bits, [[45, 80], [46, 40], [47, 20], [48, 10], [50, 8], [51, 4], [52, 2], [53, 1]]);
    const utcMs = dayOfYearUtc(2000 + year, day, hour, minute);
    if (utcMs === null) return null;
    return { utcMs, refAtMs: edges[j], zoneH: 0, leapSoon: bits[56] === 1, dstSoon: bits[57] !== bits[58] };
  },
};

const JJY = {
  label: 'JJY',
  edge: 'rise',
  edgeShiftMs: 0,
  classify(mean) {
    if (mean(10, 150) < 0.5) return null;
    const at300 = mean(250, 450) > 0.5;
    const at650 = mean(550, 750) > 0.5;
    if (at300 && at650) return 0;
    return at300 ? 1 : 'P';
  },
  frame(vals, edges, streamYear) {
    const i = vals.length - 1;
    const j = i - 59;
    if (j < 1 || vals[j] !== 'P' || vals[j - 1] !== 'P' || !markerAt(vals, j, [9, 19, 29, 39, 49, 59])) return null;
    const bits = vals.slice(j, i + 1);
    const data = [[1, 8], [10, 18], [20, 28], [30, 38]];
    if (data.some(([from, to]) => !allBits(bits, from, to))) return null;
    const minuteBits = [1, 2, 3, 5, 6, 7, 8];
    const hourBits = [12, 13, 15, 16, 17, 18];
    const parity = list => list.reduce((sum, s) => sum + bits[s], 0) % 2;
    if (parity(hourBits) !== bits[36] || parity(minuteBits) !== bits[37]) return null;
    const minute = bcd(bits, [[1, 40], [2, 20], [3, 10], [5, 8], [6, 4], [7, 2], [8, 1]]);
    const hour = bcd(bits, [[12, 20], [13, 10], [15, 8], [16, 4], [17, 2], [18, 1]]);
    const day = bcd(bits, [[22, 200], [23, 100], [25, 80], [26, 40], [27, 20], [28, 10], [30, 8], [31, 4], [32, 2], [33, 1]]);
    // Minutes 15 and 45 send the call sign in Morse where the year would be.
    const callSign = minute === 15 || minute === 45;
    let year = streamYear;
    if (!callSign) {
      if (!allBits(bits, 41, 48)) return null;
      year = 2000 + bcd(bits, [[41, 80], [42, 40], [43, 20], [44, 10], [45, 8], [46, 4], [47, 2], [48, 1]]);
    }
    const local = dayOfYearUtc(year, day, hour, minute);
    if (local === null) return null;
    return { utcMs: local - 9 * 3_600_000, refAtMs: edges[j], zoneH: 9, leapSoon: !callSign && bits[53] === 1, dstSoon: false };
  },
};

const WWV = {
  label: 'WWV/WWVH',
  edge: 'rise',
  edgeShiftMs: 30, // tone suppression deletes the first 30 ms of each pulse
  subcarrier: true,
  classify(mean) {
    if (mean(60, 170) < 0.5) return 'none';
    const at300 = mean(250, 450) > 0.5;
    const at650 = mean(560, 760) > 0.5;
    if (at300 && at650) return 'P';
    return at300 ? 1 : 0;
  },
  frame(vals, edges) {
    const i = vals.length - 1;
    const j = i - 59;
    if (j < 1 || vals[j] !== 'none' || vals[j - 1] !== 'P' || !markerAt(vals, j, [9, 19, 29, 39, 49, 59])) return null;
    const bits = vals.slice(j, i + 1);
    for (const s of [1, 8, 14, 18, 24, 27, 28, 34, 42, 43, 44, 45, 46, 47, 48]) if (bits[s] !== 0) return null;
    const dataSeconds = [[2, 7], [10, 13], [15, 17], [20, 23], [25, 26], [30, 33], [35, 38], [40, 41], [50, 58]];
    if (dataSeconds.some(([from, to]) => !allBits(bits, from, to))) return null;
    const minute = bcd(bits, [[10, 1], [11, 2], [12, 4], [13, 8], [15, 10], [16, 20], [17, 40]]);
    const hour = bcd(bits, [[20, 1], [21, 2], [22, 4], [23, 8], [25, 10], [26, 20]]);
    const day = bcd(bits, [[30, 1], [31, 2], [32, 4], [33, 8], [35, 10], [36, 20], [37, 40], [38, 80], [40, 100], [41, 200]]);
    const year = bcd(bits, [[4, 1], [5, 2], [6, 4], [7, 8], [51, 10], [52, 20], [53, 40], [54, 80]]);
    const utcMs = dayOfYearUtc(2000 + year, day, hour, minute);
    if (utcMs === null) return null;
    return { utcMs, refAtMs: edges[j], zoneH: 0, leapSoon: bits[3] === 1, dstSoon: bits[2] !== bits[55] };
  },
};

export const TIME_FORMATS = Object.freeze({ dcf77: DCF77, msf: MSF, wwvb: WWVB, jjy: JJY, wwv: WWV });
export const TIME_STATIONS = Object.freeze(['dcf77', 'msf', 'wwvb', 'jjy', 'wwv', 'eczas']);

const USUAL = Object.freeze([
  [77_500, ['dcf77']], [60_000, ['msf', 'wwvb', 'jjy']], [40_000, ['jjy']], [225_000, ['eczas']],
  [2_500_000, ['wwv']], [5_000_000, ['wwv']], [10_000_000, ['wwv']], [15_000_000, ['wwv']], [20_000_000, ['wwv']], [25_000_000, ['wwv']],
]);
const USUAL_REACH_HZ = 1500;

/** What `auto` listens for at a frequency: `[]` when nothing broadcasts there. */
export function stationsAt(freqHz) {
  if (!Number.isFinite(freqHz)) return [];
  return USUAL.find(([hz]) => Math.abs(hz - freqHz) <= USUAL_REACH_HZ)?.[1] ?? [];
}
