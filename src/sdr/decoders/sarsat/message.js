// App code (not a port).
// Follows: Cospas-Sarsat C/S T.001 Issue 4 Rev. 1, Annex A (message formats,
// protocol codes) and C/S G.005 Issue 3 Rev. 1 section 3.2.3 (the 15 Hex ID).
// The first-generation 406 MHz message: bit numbers below are the standard's
// (1-based). Not in the sources read, so unverified: the N/S and E/W flag polarity
// (0 = N, E), the sign of the PDF-2 offset (1 = plus), the PDF-2 default
// offset value (an offset field out of range is ignored), and the user-
// location field split inside bits 108-132 (inferred from the 12 and 13 bits
// the sources give). An ID is never invented: where a layout is not in the
// sources only the protocol, type and hex ID are shown.
import { countryOfMmsi } from '../ais/mid.js';

const POSITION_PROTOCOLS = new Set([0b0010, 0b0011, 0b0100, 0b0101, 0b0110, 0b0111, 0b1100, 0b1110]);

// 4-bit location protocol codes (bits 37-40) → [protocol id, beacon type, test].
const LOCATION = {
  0b0000: ['loc-spare', 'other', false],
  0b0001: ['loc-spare', 'other', false],
  0b0010: ['loc-epirb-mmsi', 'epirb', false],
  0b0011: ['loc-elt-24bit', 'elt', false],
  0b0100: ['loc-elt-serial', 'elt', false],
  0b0101: ['loc-elt-operator', 'elt', false],
  0b0110: ['loc-epirb-serial', 'epirb', false],
  0b0111: ['loc-plb-serial', 'plb', false],
  0b1000: ['loc-national-elt', 'elt', false],
  0b1001: ['loc-elt-dt', 'elt', false],
  0b1010: ['loc-national-epirb', 'epirb', false],
  0b1011: ['loc-national-plb', 'plb', false],
  0b1100: ['loc-ship-security', 'other', false],
  0b1101: ['loc-rls', 'other', false],
  0b1110: ['loc-test', 'other', true],
  0b1111: ['loc-national-test', 'other', true],
};

// 3-bit user protocol codes (bits 37-39).
const USER = {
  0b000: ['user-orbitography', 'other', false],
  0b001: ['user-aviation', 'elt', false],
  0b010: ['user-maritime', 'epirb', false],
  0b011: ['user-serial', 'other', false],
  0b100: ['user-national', 'other', false],
  0b101: ['user-reserved', 'other', false],
  0b110: ['user-radio-callsign', 'epirb', false],
  0b111: ['user-test', 'other', true],
};

// Serial user protocol, beacon type (bits 40-42).
const SERIAL_TYPE = { 0b000: 'elt', 0b001: 'elt', 0b010: 'epirb', 0b100: 'epirb', 0b110: 'plb', 0b011: 'elt' };

const hex = (value, digits) => value.toString(16).toUpperCase().padStart(digits, '0');

/**
 * Parses a corrected first-generation frame.
 * @param {ArrayLike<number>} bits all 112 or 144 frame bits (bit n of T.001 at index n - 1)
 * @param {{ long?: boolean, selfTest?: boolean, pdf2Ok?: boolean }} [options] pdf2Ok false = BCH-2 failed: PDF-2 is ignored
 * @returns {{ protocol: string, beaconType: 'epirb'|'elt'|'plb'|'other', countryCode: string, hexId: string, fields: object, position?: { lat: number, lon: number, resolution: string }, test: boolean } | { error: string }}
 */
export function parseBeacon(bits, { long, selfTest = false, pdf2Ok = true } = {}) {
  if (!bits || typeof bits === 'string' || typeof bits.length !== 'number') return { error: 'bits' };
  const n = bits.length;
  if (n !== 112 && n !== 144) return { error: 'length' };
  for (let i = 0; i < n; i++) if (bits[i] !== 0 && bits[i] !== 1) return { error: 'bits' };
  const isLong = n === 144;
  if (long !== undefined && Boolean(long) !== isLong) return { error: 'length' };
  const bit = p => bits[p - 1];
  const val = (start, len) => {
    let v = 0;
    for (let i = 0; i < len; i++) v = v * 2 + bits[start - 1 + i];
    return v;
  };
  if (bit(25) !== (isLong ? 1 : 0)) return { error: 'format' };

  const protocolFlag = bit(26);
  const mid = val(27, 10);
  const countryCode = mid >= 200 && mid <= 799 ? countryOfMmsi(String(mid * 1_000_000)) : '';

  // G.005: bits 26-85 as 15 hex digits; a location protocol's position is set to its default values first.
  const idBits = Array.from(bits).slice(25, 85);
  if (protocolFlag === 0) {
    idBits[39] = 0;
    for (let i = 40; i <= 48; i++) idBits[i] = 1;
    idBits[49] = 0;
    for (let i = 50; i <= 59; i++) idBits[i] = 1;
  }
  let hexId = '';
  for (let i = 0; i < 60; i += 4) hexId += hex(idBits[i] * 8 + idBits[i + 1] * 4 + idBits[i + 2] * 2 + idBits[i + 3], 1);

  const fields = { protocolFlag, formatLong: isLong, mid, protocolCode: '' };
  let position;
  let protocol;
  let beaconType;
  let test;

  if (protocolFlag === 1) {
    const code = val(37, 3);
    fields.protocolCode = code.toString(2).padStart(3, '0');
    [protocol, beaconType, test] = USER[code];
    if (code === 0b011) {
      const type = val(40, 3);
      beaconType = SERIAL_TYPE[type] ?? 'other';
      if (type === 0b011) fields.aircraftAddress = hex(val(44, 24), 6);
      else fields.serial = val(44, 20);
    } else if (code === 0b010) fields.homing121 = val(84, 2) === 1;
    if (isLong && pdf2Ok) {
      // User-location: bits 108-119 latitude, 120-132 longitude, minutes in 4-minute steps (inferred split, see the header).
      const latDeg = val(109, 7);
      const latMin = val(116, 4);
      const lonDeg = val(121, 8);
      const lonMin = val(129, 4);
      if (latDeg <= 90 && latMin <= 14 && lonDeg <= 180 && lonMin <= 14 && (latDeg < 90 || latMin === 0) && (lonDeg < 180 || lonMin === 0)) {
        position = {
          lat: (bit(108) ? -1 : 1) * (latDeg + (latMin * 4) / 60),
          lon: (bit(120) ? -1 : 1) * (lonDeg + (lonMin * 4) / 60),
          resolution: '4 min',
        };
      }
    }
  } else {
    const code = val(37, 4);
    fields.protocolCode = code.toString(2).padStart(4, '0');
    [protocol, beaconType, test] = LOCATION[code];
    if ((code === 0b0010 || code === 0b1100) && mid >= 200 && mid <= 799) fields.mmsi = `${mid}${String(val(41, 20)).padStart(6, '0')}`;
    else if (code === 0b0011) fields.aircraftAddress = hex(val(41, 24), 6);
    if (POSITION_PROTOCOLS.has(code)) {
      const latQ = val(66, 9);
      const lonQ = val(76, 10);
      if (!(latQ === 0x1ff || lonQ === 0x3ff) && latQ <= 360 && lonQ <= 720) {
        let lat = (bit(65) ? -1 : 1) * latQ * 0.25;
        let lon = (bit(75) ? -1 : 1) * lonQ * 0.25;
        let resolution = '15 min';
        if (isLong && pdf2Ok) {
          fields.homing121 = bit(112) === 1;
          const headerOk = bit(107) === 1 && bit(108) === 1 && bit(109) === 0 && bit(110) === 1;
          const latMin = val(114, 5);
          const latSec = val(119, 4);
          const lonMin = val(124, 5);
          const lonSec = val(129, 4);
          if (headerOk && latMin <= 30 && lonMin <= 30 && latSec <= 14 && lonSec <= 14 && (latMin | latSec | lonMin | lonSec) !== 0) {
            lat += (bit(113) ? 1 : -1) * (latMin + (latSec * 4) / 60) / 60;
            lon += (bit(123) ? 1 : -1) * (lonMin + (lonSec * 4) / 60) / 60;
            resolution = '4 s';
          }
        }
        if (Math.abs(lat) <= 90 && Math.abs(lon) <= 180) position = { lat, lon, resolution };
      }
    }
  }

  const out = { protocol, beaconType, countryCode, hexId, fields, test: test || selfTest };
  if (position) out.position = position;
  return out;
}
