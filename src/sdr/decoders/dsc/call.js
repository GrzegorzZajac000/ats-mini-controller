// App code (not a port).
// Written from ITU-R M.493-15.
//
// The DSC call layer, one bit at a
// time (0 = B, 1 = Y), whatever the front end:
// - Phasing (§3.2, §3.3): DX positions carry 125 six times, RX positions
//   111, 110 … 104, alternately. Each bit tests one alignment: the bit
//   ends RX 104 (the 16th phasing slot). The call is phased when two DX
//   and one RX, two RX and one DX, or three RX are found at their places
//   (every rule has an RX, and an RX symbol names its own position, so a
//   match pins the alignment). The dot pattern before it (§3.4) is only
//   for the bit clock; character recognition decides (§3.1 Note 1).
// - Time diversity (§1.2.1): information character i is sent in DX slot
//   12 + 2i and again in RX slot 17 + 2i; `mergeCopies` picks the copy.
// - Format specifier (§4): sent twice; distress (112) and all ships (116)
//   need both copies to agree (§4.2), the others one.
// - Every call is read (2026-11-03: the former routine-call filter
//   that stopped routine calls after the category is gone); a category
//   symbol outside Table A1-3 is a broken call (`badCall`).
// - End of sequence (§9): EOS 117, 122 or 127, three times in DX, once in
//   RX; the ECC (§10.2) follows in DX and RX: the even vertical parity of
//   the information characters, one format specifier and one EOS.
// - Message contents (§5, §7, §8, Tables A1-4.1 to A1-4.7, A1-5, A1-6).
import { DX_PHASING, RX_PHASING_FIRST, NO_INFO, SYMBOL_OF, isEos, isKnownCall, mergeCopies } from './symbols.js';

/** The longest call content read (format ×2 … EOS); a longer one is dropped. */
export const MAX_CONTENT = 40;
const HIST = 256; // bits of symbol history (the phasing reaches 150 back)

const HUNT = 0;
const COLLECT = 1;

/**
 * createDscFramer({ onCall(call, content), counts }) → { bit(b), reset() }
 * `counts` (an object the caller owns) gains: syncs, badFormat,
 * eccFail, dxRxFail, badCall, incomplete, fromEcc.
 */
export function createDscFramer({ onCall, counts }) {
  const hist = new Int16Array(HIST);
  const dx = new Int16Array(MAX_CONTENT + 4);
  const rx = new Int16Array(MAX_CONTENT + 4);
  const c = new Int16Array(MAX_CONTENT + 4);
  let reg, pos, state, t0, format, category, decided, minEos, fixedEos, eosAt;

  function wipe() {
    dx.fill(-1);
    rx.fill(-1);
    c.fill(-1);
  }

  function reset() {
    hist.fill(-1);
    wipe();
    reg = 0;
    pos = 0;
    state = HUNT;
  }
  reset();

  const back = (t, n) => hist[(t - n) & (HIST - 1)];

  function phased(t) {
    let r = 0;
    for (let k = 0; k < 8; k++) if (back(t, 10 * (14 - 2 * k)) === RX_PHASING_FIRST - k) r += 1;
    if (r === 0) return false;
    let d = 0;
    for (let j = 0; j < 6; j++) if (back(t, 10 * (15 - 2 * j)) === DX_PHASING) d += 1;
    return (d >= 2 && r >= 1) || (r >= 2 && d >= 1) || r >= 3;
  }

  function hunt() {
    wipe();
    state = HUNT;
  }

  function begin(t) {
    counts.syncs += 1;
    state = COLLECT;
    t0 = t;
    dx[0] = back(t, 30); // DX slot 12
    dx[1] = back(t, 10); // DX slot 14
    format = -1;
    category = -1;
    decided = false;
    eosAt = -1;
  }

  function decideFormat() {
    const a = c[0];
    const b = c[1];
    let f = -1;
    if (a >= 0 && a === b) f = a;
    else if (a >= 0 && b >= 0) f = -1;
    else f = a >= 0 ? a : b;
    if (f === 112 || f === 116) {
      if (a !== f || b !== f) f = -1; // §4.2: both copies
    } else if (f !== 102 && f !== 114 && f !== 120 && f !== 123) {
      f = -1;
    }
    if (f < 0) {
      counts.badFormat += 1;
      hunt();
      return false;
    }
    format = f;
    return true;
  }

  // At once after the category (or the format, for 112).
  function decide() {
    decided = true;
    if (!isKnownCall(format, category)) {
      if (category < 0) counts.dxRxFail += 1;
      else counts.badCall += 1;
      hunt();
      return false;
    }
    // Where the EOS sits (Tables A1-4.1 to A1-4.7): fixed for the
    // distress kinds, after the second telecommand otherwise.
    const addr = format === 116 || format === 112 ? 0 : 5;
    if (format === 112) fixedEos = 16;
    else if (category === 112) fixedEos = (format === 116 ? 23 : 28);
    else fixedEos = -1;
    minEos = fixedEos >= 0 ? fixedEos : 2 + addr + 1 + 5 + 2;
    return true;
  }

  // Content character i is complete (its RX copy is in).
  function step(i) {
    c[i] = mergeCopies(dx[i], rx[i]);
    if (i === 1) {
      if (!decideFormat()) return;
      if (format === 112) {
        category = 112; // §6.1: the format gives the priority
        if (!decide()) return;
      }
      return;
    }
    if (!decided) {
      const catAt = format === 116 ? 2 : 7;
      if (i === catAt) {
        category = c[i];
        decide();
      }
      return;
    }
    if (eosAt >= 0) {
      if (i === eosAt + 1) finish(eosAt);
      return;
    }
    if (fixedEos >= 0 ? i === fixedEos : i >= minEos && isEos(c[i])) {
      eosAt = i;
      return;
    }
    if (i >= MAX_CONTENT - 1) {
      counts.incomplete += 1;
      hunt();
    }
  }

  function finish(e) {
    let eos = c[e];
    if (!isEos(eos)) {
      // The EOS also sits twice more in DX (§9).
      eos = dx[e + 2] === dx[e + 3] && isEos(dx[e + 2]) ? dx[e + 2] : -1;
      if (eos < 0) {
        if (c[e] < 0) counts.dxRxFail += 1;
        else counts.badCall += 1;
        hunt();
        return;
      }
      c[e] = eos;
    } else if (dx[e + 2] !== eos && dx[e + 3] !== eos) {
      counts.badCall += 1;
      hunt();
      return;
    }
    const ecc = mergeCopies(dx[e + 1], rx[e + 1]);
    c[0] = format;
    c[1] = format;
    let parity = format;
    let missing = -1;
    let gaps = 0;
    for (let i = 2; i <= e; i++) {
      if (c[i] < 0) {
        gaps += 1;
        missing = i;
      } else parity ^= c[i];
    }
    if (ecc < 0 || gaps > 1) {
      counts.dxRxFail += 1;
      hunt();
      return;
    }
    if (gaps === 1) {
      // §10.3/§10.4: the ECC settles one character whose two copies both
      // passed and differ; anything else is a failed call.
      const want = parity ^ ecc;
      if (want !== dx[missing] && want !== rx[missing]) {
        counts.dxRxFail += 1;
        hunt();
        return;
      }
      c[missing] = want;
      counts.fromEcc += 1;
    } else if (parity !== ecc) {
      counts.eccFail += 1;
      hunt();
      return;
    }
    const call = parseCall(c, e, format, category, eos);
    if (!call) counts.badCall += 1;
    else onCall(call, c.subarray(0, e + 1).join(','));
    hunt();
  }

  function bit(b) {
    reg = ((reg << 1) | (b & 1)) & 0x3ff;
    const t = pos++;
    hist[t & (HIST - 1)] = pos >= 10 ? SYMBOL_OF[reg] : -1;
    if (state === HUNT) {
      if (pos >= 160 && phased(t)) begin(t);
      return;
    }
    const d = t - t0;
    if (d % 10) return;
    const slot = 15 + d / 10;
    const v = hist[t & (HIST - 1)];
    if (slot % 2 === 0) {
      const i = (slot - 12) / 2;
      if (i <= MAX_CONTENT + 3) dx[i] = v;
    } else if (slot >= 17) {
      const i = (slot - 17) / 2;
      rx[i] = v;
      step(i);
    }
  }

  return { bit, reset };
}

// --- message contents -------------------------------------------------------

const two = v => (v < 10 ? `0${v}` : String(v));

function digits(c, at, n) {
  let s = '';
  for (let i = at; i < at + n; i++) {
    if (c[i] > 99) return null;
    s += two(c[i]);
  }
  return s;
}

/** §5.2: five characters, the tenth digit dropped; five 126 = not known (§8.4) → ''. */
function mmsiAt(c, at) {
  if (c[at] === NO_INFO && c[at + 1] === NO_INFO && c[at + 2] === NO_INFO && c[at + 3] === NO_INFO && c[at + 4] === NO_INFO) return '';
  const s = digits(c, at, 5);
  return s === null ? null : s.slice(0, 9);
}

const SIGNS = [[1, 1], [1, -1], [-1, 1], [-1, -1]]; // NE, NW, SE, SW (§8.1.2)

/** §8.1.2: quadrant, latitude ddmm, longitude dddmm; ten 9s = none → {}. */
export function positionOf(s) {
  if (s === null) return null;
  if (s === '9999999999') return {};
  const q = Number(s[0]);
  const latD = Number(s.slice(1, 3));
  const latM = Number(s.slice(3, 5));
  const lonD = Number(s.slice(5, 8));
  const lonM = Number(s.slice(8, 10));
  if (q > 3 || latM > 59 || lonM > 59 || latD + latM / 60 > 90 || lonD + lonM / 60 > 180) return null;
  const [a, b] = SIGNS[q];
  return { lat: a * (latD + latM / 60), lon: b * (lonD + lonM / 60) };
}

/** §8.1.3: hhmm, 8888 = none → ''. */
function utcAt(c, at) {
  const s = digits(c, at, 2);
  if (s === null) return null;
  if (s === '8888') return '';
  const h = Number(s.slice(0, 2));
  const m = Number(s.slice(2));
  return h < 24 && m < 60 ? `${s.slice(0, 2)}:${s.slice(2)}` : null;
}

/** §5.3: the area's NW corner and its sides in degrees. */
function areaAt(c, at) {
  const s = digits(c, at, 5);
  if (s === null) return null;
  const q = Number(s[0]);
  if (q > 3) return null;
  const [a, b] = SIGNS[q];
  const lat = Number(s.slice(1, 3));
  const lon = Number(s.slice(3, 6));
  if (lat > 90 || lon > 180) return null;
  return { lat: a * lat, lon: b * lon, dLat: Number(s.slice(6, 8)), dLon: Number(s.slice(8, 10)) };
}

/**
 * §8.3.2, Table A1-5: the first channel or frequency element of message 2
 * (the called station's receive frequency): `{ workingHz }` for a
 * frequency (HM 0–2 in 100 Hz, a leading 4 in 10 Hz), `{ channel }` for a
 * VHF channel (HM 9; the M digit only flags simplex use) or an MF/HF one
 * (HM 3); {} when there is none or it is something else.
 */
function workingOf(c, at, end) {
  if (at >= end || c[at] === NO_INFO || c[at] === 55) return {};
  const first = c[at];
  const n = Math.floor(first / 10) === 4 ? 4 : 3;
  if (at + n > end) return {};
  const s = digits(c, at, n);
  if (s === null) return {};
  if (n === 4) return { workingHz: Number(s.slice(1)) * 10 };
  const hm = Number(s[0]);
  if (hm <= 2) return { workingHz: Number(s) * 100 };
  if (hm === 9) return { channel: String(Number(s.slice(3))) };
  if (hm === 3) return { channel: String(Number(s.slice(1))) };
  return {};
}

/** §8.3.2.3: a ship's position in message 2 (55 then ten digits). */
function shipPositionOf(c, at, end) {
  if (c[at] !== 55 || at + 6 > end) return null;
  return positionOf(digits(c, at + 1, 5));
}

/**
 * The fields of a shown call (Tables A1-4.1 to A1-4.7), or null when a
 * field holds a symbol it cannot hold. Codes stay the standard's symbols.
 */
export function parseCall(c, e, format, category, eos) {
  const call = { format, category, eos };
  let i = 2;
  if (format !== 112 && format !== 116) {
    if (format === 102) {
      const area = areaAt(c, 2);
      if (!area) return null;
      call.area = area;
    } else {
      const address = mmsiAt(c, 2);
      if (!address) return null;
      call.addressMmsi = address;
    }
    i = 7;
  }
  if (format !== 112) i += 1; // the category
  const self = mmsiAt(c, i);
  if (!self) return null;
  call.selfMmsi = self;
  i += 5;
  if (format === 112 || category === 112) {
    if (format !== 112) {
      call.tc1 = c[i++];
      const who = mmsiAt(c, i);
      if (who === null) return null;
      call.distressMmsi = who;
      i += 5;
    }
    call.nature = c[i++];
    if (call.nature < 100 || call.nature > 112) return null;
    const pos = positionOf(digits(c, i, 5));
    if (!pos) return null;
    Object.assign(call, pos);
    i += 5;
    const utc = utcAt(c, i);
    if (utc === null) return null;
    if (utc) call.utc = utc;
    i += 2;
    call.comm = c[i++];
    return i === e ? call : null;
  }
  call.tc1 = c[i++];
  call.tc2 = c[i++];
  if (call.tc1 < 100 || call.tc2 < 100) return null;
  const ship = shipPositionOf(c, i, e);
  if (ship) {
    Object.assign(call, ship);
    const utc = i + 8 <= e ? utcAt(c, i + 6) : '';
    if (utc) call.utc = utc;
  } else Object.assign(call, workingOf(c, i, e));
  return call;
}
