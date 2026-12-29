// Clean-room implementation of Oregon Scientific ISM sensor decoding, written
// from a specification built on the 2011 "Oregon Scientific RF Protocol Description"
// and textbooks. No GPL/LGPL decoder source was consulted.
// The `oregon` ISM protocol:
// v2.1 and v3.0 sensors 1D20, F824, F8B4 (temperature +
// humidity) and EC40 (temperature). Input: the analyser's train (marks =
// RF-on µs, spaces = the RF-off µs after each mark, in time order). The
// intervals become half-bit periods (by thresholds), Manchester bits are read
// in both half-period phases, the preamble + sync is searched, and
// each message found is checked. Never throws.

const HALF_US = 1e6 / 2048;
/** Classification: [shortMin, longMin, longMax] µs per RF state. */
const ON_US = [200, 615, 1100];
const OFF_US = [400, 850, 1400];
/**
 * A preamble counts from 16 of v3.0's 24 one bits, and from 8
 * of v2.1's 16 doubled ones: the envelope may miss a train's first pulses.
 */
export const V3_MIN_PREAMBLE = 16;
export const V21_MIN_PREAMBLE = 8;
/** v2.1's repeated copy (a second train ~0.2 s later) gives no second row. */
export const REPEAT_MS = 400;

/** Nibble count (incl. the checksum) and whether humidity follows. */
const SENSORS = Object.freeze({
  '1D20': { n: 17, hum: true },
  F824: { n: 17, hum: true },
  F8B4: { n: 17, hum: true },
  EC40: { n: 14, hum: false },
});

const HEX = '0123456789ABCDEF';

/** Intervals → half-period levels (1 = ON), cut into segments at invalid intervals. */
function halfSegments(marks, spaces) {
  const segs = [];
  let cur = [];
  const close = () => {
    if (cur.length) segs.push(cur);
    cur = [];
  };
  const add = (us, level, [sMin, lMin, lMax]) => {
    if (!(us >= sMin && us <= lMax)) {
      close();
      return;
    }
    cur.push(level);
    if (us > lMin) cur.push(level);
  };
  for (let i = 0; i < marks.length; i++) {
    add(marks[i], 1, ON_US);
    if (i < spaces.length) add(spaces[i], 0, OFF_US);
  }
  // The silence after the last mark holds the last bit's low half.
  cur.push(0);
  close();
  return segs;
}

/** Bits (0/1, or -1 at a Manchester violation) read from `halves` starting at `phase`. */
function readBits(halves, phase) {
  const bits = [];
  for (let i = phase; i + 1 < halves.length; i += 2) bits.push(halves[i] === halves[i + 1] ? -1 : halves[i]);
  return bits;
}

/** Nibbles from data bits (LSB first), stopping at the first invalid bit. */
function nibblesOf(bits) {
  const out = [];
  for (let i = 0; i + 3 < bits.length; i += 4) {
    let v = 0;
    for (let k = 0; k < 4; k++) {
      const b = bits[i + k];
      if (b !== 0 && b !== 1) return out;
      v |= b << k;
    }
    out.push(v);
  }
  return out;
}

/** The sensor fields of a nibble sequence, or null. */
export function parseNibbles(nib) {
  if (nib.length < 4) return null;
  const model = nib.slice(0, 4).map(v => HEX[v]).join('');
  const sensor = SENSORS[model];
  if (!sensor || nib.length < sensor.n) return null;
  const n = sensor.n;
  let sum = 0;
  for (let i = 0; i <= n - 3; i++) sum += nib[i];
  if ((sum & 0xff) !== nib[n - 2] + 16 * nib[n - 1]) return null;
  const bcd = sensor.hum ? [8, 9, 10, 12, 13] : [8, 9, 10];
  if (bcd.some(i => nib[i] > 9)) return null;
  const magnitude = 10 * nib[10] + nib[9] + nib[8] / 10;
  const tempC = Math.round((nib[11] ? -magnitude : magnitude) * 10) / 10;
  if (tempC < -50 || tempC > 70) return null;
  const ch = nib[4];
  const out = {
    model,
    sensorId: `${model}:${HEX[nib[5]]}${HEX[nib[6]]}`,
    channel: ch === 1 ? 1 : ch === 2 ? 2 : ch === 4 ? 3 : ch,
    tempC,
    battLow: (nib[7] & 0x4) !== 0,
  };
  if (sensor.hum) {
    const humPct = 10 * nib[13] + nib[12];
    if (humPct > 100) return null;
    out.humPct = humPct;
  }
  return out;
}

/** Data bits after each v3.0 preamble + sync in `bits`. */
function v3Messages(bits, found) {
  let ones = 0;
  for (let i = 0; i + 3 < bits.length; i++) {
    if (bits[i] === 1) {
      ones += 1;
      continue;
    }
    if (ones >= V3_MIN_PREAMBLE && bits[i] === 0 && bits[i + 1] === 1 && bits[i + 2] === 0 && bits[i + 3] === 1) {
      found.push(bits.slice(i + 4));
    }
    ones = 0;
  }
}

/** Data bits (pairs undoubled: the second bit; `00`/`11` invalid) after each v2.1 preamble + doubled sync. */
function v21Messages(bits, found) {
  const SYNC = [1, 0, 0, 1, 1, 0, 0, 1];
  for (let j = 2 * V21_MIN_PREAMBLE; j + SYNC.length <= bits.length; j++) {
    let ok = true;
    for (let k = 0; k < SYNC.length && ok; k++) ok = bits[j + k] === SYNC[k];
    if (!ok) continue;
    let pairs = 0;
    while (j - 2 * pairs - 2 >= 0 && bits[j - 2 * pairs - 2] === 0 && bits[j - 2 * pairs - 1] === 1) pairs += 1;
    if (pairs < V21_MIN_PREAMBLE) continue;
    const data = [];
    for (let i = j + SYNC.length; i + 1 < bits.length; i += 2) {
      const a = bits[i];
      const b = bits[i + 1];
      data.push(a >= 0 && b >= 0 && a !== b ? b : -1);
    }
    found.push(data);
  }
}

let last = null;

/** @param {{ modulation?: string, marks?: number[], spaces?: number[], atMs?: number }} train */
export function tryDecode(train) {
  try {
    if (!train || train.modulation !== 'ook' || !Array.isArray(train.marks) || !Array.isArray(train.spaces)) return null;
    const found = [];
    for (const halves of halfSegments(train.marks, train.spaces)) {
      for (const phase of [0, 1]) {
        const bits = readBits(halves, phase);
        v3Messages(bits, found);
        v21Messages(bits, found);
      }
    }
    for (const data of found) {
      const fields = parseNibbles(nibblesOf(data));
      if (!fields) continue;
      const key = JSON.stringify(fields);
      const at = Number.isFinite(train.atMs) ? train.atMs : null;
      if (last && at !== null && last.key === key && at >= last.at && at - last.at <= REPEAT_MS) return null;
      last = at === null ? null : { key, at };
      return fields;
    }
    return null;
  } catch {
    return null;
  }
}

/** Tests: forget the last message (the repeat suppression). */
export function resetOregon() {
  last = null;
}

export const oregon = Object.freeze({ id: 'oregon', titleKey: 'SdrDecoderIsm.settings.protocolsValues.oregon', tryDecode });
