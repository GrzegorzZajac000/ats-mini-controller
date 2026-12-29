// Clean-room implementation of VDL Mode 2
// decoding, written from a specification built on ICAO Annex 10 Vol III and Doc 9776
// and textbooks. No GPL/LGPL decoder source was consulted.
// AVLC framing: flags, LSB-first octets, zero-bit removal; FCS-16
// (good residue 0xF0B8); the 27-bit addresses, types, broadcast; the
// control field and frame types.

export const FCS_GOOD = 0xf0b8;
export const MIN_FRAME_OCTETS = 11;
export const MAX_FRAME_BITS = 16_504;

const FCS_TABLE = new Uint16Array(256);
for (let i = 0; i < 256; i++) {
  let r = i;
  for (let k = 0; k < 8; k++) r = r & 1 ? (r >>> 1) ^ 0x8408 : r >>> 1;
  FCS_TABLE[i] = r;
}

/** The LSB-first CRC register over `bytes`, from 0xFFFF (no final complement). */
export function fcsRegister(bytes, from = 0, to = bytes.length) {
  let r = 0xffff;
  for (let i = from; i < to; i++) r = (r >>> 8) ^ FCS_TABLE[(r ^ bytes[i]) & 0xff];
  return r;
}

/**
 * The frames between flags in a bit stream (0/1 values), zero-bit
 * removal done, as Uint8Arrays (LSB first). Six 1s inside a frame (seven
 * in a row) abort it. Frames that are not whole octets, are shorter than
 * 11 octets or longer than N1 are counted in `counts.badFrames`.
 */
export function framesFromBits(bits, counts) {
  const frames = [];
  let inFrame = false;
  let cur = [];
  let ones = 0;
  const close = () => {
    const n = cur.length;
    if (n === 0) return;
    if (n % 8 !== 0 || n < MIN_FRAME_OCTETS * 8 || n > MAX_FRAME_BITS) {
      counts.badFrames += 1;
      return;
    }
    const out = new Uint8Array(n / 8);
    for (let i = 0; i < n; i++) out[i >> 3] |= cur[i] << (i & 7);
    frames.push(out);
  };
  for (let i = 0; i < bits.length; i++) {
    const b = bits[i] & 1;
    if (b) {
      ones += 1;
      if (ones >= 7) {
        if (inFrame && cur.length > 6) counts.badFrames += 1;
        inFrame = false;
        cur = [];
        continue;
      }
      cur.push(1);
      continue;
    }
    if (ones === 6) {
      // A flag: the 0 before the six 1s and the six 1s belong to it.
      cur.length = Math.max(0, cur.length - 7);
      if (inFrame) close();
      inFrame = true;
      cur = [];
    } else if (ones === 5 && inFrame) {
      // a stuffed 0: dropped
    } else cur.push(0);
    ones = 0;
  }
  return frames;
}

const rev = (v, width) => {
  let r = 0;
  for (let i = 0; i < width; i++) r |= ((v >> i) & 1) << (width - 1 - i);
  return r;
};

/** Four address octets → `{ address (27 bits), bit2 }`, or null on a bad extension-bit pattern. */
export function parseAddress(o, at) {
  for (let k = 0; k < 4; k++) if ((o[at + k] & 1) !== (k === 3 ? 1 : 0)) return null;
  const a = rev(o[at + 3] >> 1, 7) | (rev(o[at + 2] >> 1, 7) << 7) | (rev(o[at + 1] >> 1, 7) << 14) | (rev(o[at] >> 2, 6) << 21);
  return { address: a, bit2: (o[at] >> 1) & 1 };
}

const hex6 = v => v.toString(16).toUpperCase().padStart(6, '0');
const ALL24 = 0xffffff;

/** Table 5.2 / 5.3: a 27-bit address → `{ type, kind, id, broadcast }` or null (reserved type). */
export function describeAddress(a, { destination }) {
  const type = a >>> 24;
  const spec = a & ALL24;
  if (type === 1) return { type, kind: 'aircraft', id: hex6(spec), broadcast: destination && spec === ALL24 ? 'allAircraft' : null };
  if (type === 4) return { type, kind: 'ground', id: hex6(spec), broadcast: destination && spec === ALL24 ? 'allIcaoGround' : null };
  // "a provider code followed by all ones" (Table 5.3) does not
  // say which bits hold the code, so only the all-ones form is named.
  if (type === 5) return { type, kind: 'ground', id: hex6(spec), broadcast: destination && spec === ALL24 ? 'allGround' : null };
  if (type === 7 && destination && spec === ALL24) return { type, kind: 'all', id: hex6(spec), broadcast: 'allStations' };
  return null;
}

const U_FRAMES = Object.freeze({ 0x03: 'UI', 0xaf: 'XID', 0xe3: 'TEST', 0x43: 'DISC', 0x63: 'UA', 0x0f: 'DM', 0x87: 'FRMR' });
const S_FRAMES = Object.freeze({ 0x01: 'RR', 0x05: 'RNR', 0x09: 'REJ', 0x0d: 'SREJ' });
export const INFO_FRAMES = Object.freeze(new Set(['INFO', 'UI', 'XID', 'TEST', 'FRMR']));

/** The control octet → `{ frameType, pf, ns?, nr? }`. */
export function parseControl(c) {
  const pf = (c >> 4) & 1;
  if ((c & 1) === 0) return { frameType: 'INFO', pf, ns: (c >> 1) & 7, nr: (c >> 5) & 7 };
  if ((c & 3) === 1) return { frameType: S_FRAMES[c & 0x0f], pf, nr: (c >> 5) & 7 };
  const u = U_FRAMES[c & 0xef];
  return { frameType: u ?? `U?${(c & 0xef).toString(16).toUpperCase().padStart(2, '0')}`, pf };
}

/**
 * One frame (with its FCS) → the parsed frame, `'crc'` (bad FCS) or `'bad'`
 * (an address the spec rejects).
 */
export function parseFrame(bytes) {
  if (fcsRegister(bytes) !== FCS_GOOD) return 'crc';
  const d = parseAddress(bytes, 0);
  const s = parseAddress(bytes, 4);
  if (!d || !s) return 'bad';
  const dst = describeAddress(d.address, { destination: true });
  const src = describeAddress(s.address, { destination: false });
  if (!dst || !src) return 'bad';
  const control = parseControl(bytes[8]);
  const info = bytes.subarray(9, bytes.length - 2);
  return { dst, src, ag: d.bit2 ? 'ground' : 'air', cr: s.bit2 ? 'resp' : 'cmd', ...control, info };
}
