// App code (not a port).
// The CRC-16 of ETSI EN 300 401 §5.2.1 (the FIB; also the DAB+ AU CRC of
// TS 102 563 §5.2): G(x) = x^16 + x^12 + x^5 + 1, the register preset to
// all ones, bits MSB first, the transmitted CRC the ones' complement; a
// byte-wise table form of the textbook shift register.
// Also the DAB+ super frame header's Fire code (TS 102 563 §5.2): G(x) =
// x^16 + x^14 + x^13 + x^12 + x^11 + x^5 + x^3 + x^2 + x + 1, the register
// at zero, not complemented.

function tableOf(poly) {
  const t = new Uint16Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i << 8;
    for (let b = 0; b < 8; b++) c = c & 0x8000 ? ((c << 1) ^ poly) & 0xffff : (c << 1) & 0xffff;
    t[i] = c;
  }
  return t;
}

const TABLE = tableOf(0x1021);
const FIRE_TABLE = tableOf(0x782f);

/** The CRC-16 as sent (inverted) over bytes[from, to). */
export function crc16(bytes, from = 0, to = bytes.length) {
  let crc = 0xffff;
  for (let i = from; i < to; i++) crc = ((crc << 8) & 0xffff) ^ TABLE[((crc >> 8) ^ bytes[i]) & 0xff];
  return crc ^ 0xffff;
}

/** True when bytes[from, to − 2) carry the CRC in their last two bytes (MSB first). */
export function crc16Ok(bytes, from = 0, to = bytes.length) {
  if (to - from < 3) return false;
  return crc16(bytes, from, to - 2) === ((bytes[to - 2] << 8) | bytes[to - 1]);
}

/** The Fire code over bytes[from, to): register at 0, MSB first, not complemented. */
export function fireCode(bytes, from = 0, to = bytes.length) {
  let crc = 0;
  for (let i = from; i < to; i++) crc = ((crc << 8) & 0xffff) ^ FIRE_TABLE[((crc >> 8) ^ bytes[i]) & 0xff];
  return crc;
}
