// App code (not a port).
// Specs: TAPR AX.25 v2.2 (address fields, UI frame, PID F0), ISO/IEC 13239
// (the HDLC FCS), APRS Protocol Reference 1.0.1 (APRS101: uncompressed
// position, Mic-E, message) and ITU-R M.1371-5 Annex 2 and 8 (AIS message
// tables, 6-bit text, bit order).
//
// Frame builders for the decoder tests. They build the opaque
// hex frames the generators in decoderSignals.js carry (`afsk.frames`,
// `gmsk.frames`): a frame here is the HDLC frame's octets INCLUDING the FCS
// (low octet first), exactly what goes between the flags before stuffing.
// Written from the specs alone; imports nothing (nothing from
// src/sdr/decoders in particular), so a decoder test that uses them checks
// the decoder against the spec, not against itself.

const hex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, '0').toUpperCase()).join('');

/**
 * The HDLC FCS (ISO/IEC 13239, the X.25 CRC): x¹⁶ + x¹² + x⁵ + 1, bits
 * taken LSB first, preset 0xFFFF, complemented at the end. Bitwise on
 * purpose (no table), so it is not the decoder's code. 0x906E for the
 * ASCII "123456789".
 */
export function fcs16(bytes) {
  let crc = 0xffff;
  for (const b of bytes) {
    for (let i = 0; i < 8; i++) {
      const bit = ((b >> i) & 1) ^ (crc & 1);
      crc >>>= 1;
      if (bit) crc ^= 0x8408; // the polynomial, bit-reversed
    }
  }
  return ~crc & 0xffff;
}

/** `bytes` with its FCS appended, low octet first. */
export function withFcs(bytes) {
  const fcs = fcs16(bytes);
  return Uint8Array.from([...bytes, fcs & 0xff, fcs >> 8]);
}

// ── AX.25 ────────────────────────────────────────────────────────────

/** "CALL-SSID" (and a trailing "*" = has been repeated) → { call, ssid, h }. */
function parseAddress(text) {
  const m = /^([A-Z0-9]{1,6})(?:-(\d{1,2}))?(\*)?$/.exec(String(text).toUpperCase());
  if (!m || Number(m[2] ?? 0) > 15) throw new Error(`ax25: bad address ${JSON.stringify(text)}`);
  return { call: m[1], ssid: Number(m[2] ?? 0), h: Boolean(m[3]) };
}

/**
 * One 7-octet address field: six callsign characters shifted left one bit
 * (space padded), then the SSID octet: bit 7 the C bit (destination and
 * source) or the H bit (a digipeater), bits 6 and 5 reserved (1), bits 4–1
 * the SSID, bit 0 the extension bit (1 on the last address).
 */
function addressField({ call, ssid }, top, last) {
  const out = [];
  const padded = call.padEnd(6, ' ');
  for (let i = 0; i < 6; i++) out.push(padded.charCodeAt(i) << 1);
  out.push((top ? 0x80 : 0) | 0x60 | (ssid << 1) | (last ? 1 : 0));
  return out;
}

/** Text → octets: Latin-1 for the code points below 256 (APRS's binary Mic-E fields), UTF-8 otherwise. */
function infoBytes(info) {
  if (info instanceof Uint8Array || Array.isArray(info)) return Array.from(info);
  const s = String(info);
  if ([...s].every(ch => ch.codePointAt(0) < 256)) return [...s].map(ch => ch.codePointAt(0));
  return Array.from(new TextEncoder().encode(s));
}

/**
 * An AX.25 v2.2 UI frame (a command: destination C = 1, source C = 0;
 * control 0x03, PID 0xF0) with its FCS, as hex.
 *   ax25Ui({ src: 'SP0ATS-9', dst: 'APRS', path: ['WIDE1-1*', 'WIDE2-1'], info })
 * A path entry ending in "*" has been repeated (H bit set).
 */
export function ax25Ui({ src, dst, path = [], info = '' }) {
  if (path.length > 8) throw new Error('ax25: at most 8 digipeaters');
  const addresses = [parseAddress(dst), parseAddress(src), ...path.map(parseAddress)];
  const bytes = [];
  addresses.forEach((a, i) => {
    const top = i === 0 ? true : i === 1 ? false : a.h;
    bytes.push(...addressField(a, top, i === addresses.length - 1));
  });
  bytes.push(0x03, 0xf0, ...infoBytes(info));
  return hex(withFcs(bytes));
}

// ── APRS info fields (APRS101) ───────────────────────────────────────

const two = n => String(n).padStart(2, '0');

/** Latitude as "DDMM.mmN" (APRS101 ch. 6). */
function aprsLat(lat) {
  const a = Math.abs(lat);
  let d = Math.floor(a);
  let hm = Math.round((a - d) * 6000); // hundredths of a minute
  if (hm >= 6000) {
    d += 1;
    hm -= 6000;
  }
  return `${two(d)}${two(Math.floor(hm / 100))}.${two(hm % 100)}${lat < 0 ? 'S' : 'N'}`;
}

/** Longitude as "DDDMM.mmE". */
function aprsLon(lon) {
  const a = Math.abs(lon);
  let d = Math.floor(a);
  let hm = Math.round((a - d) * 6000);
  if (hm >= 6000) {
    d += 1;
    hm -= 6000;
  }
  return `${String(d).padStart(3, '0')}${two(Math.floor(hm / 100))}.${two(hm % 100)}${lon < 0 ? 'W' : 'E'}`;
}

/**
 * An uncompressed position without a timestamp: "!" (or "=" with
 * messaging), latitude, symbol table, longitude, symbol code, comment.
 */
export function aprsPosition({ lat, lon, symbolTable = '/', symbol = '>', comment = '', messaging = false }) {
  return `${messaging ? '=' : '!'}${aprsLat(lat)}${symbolTable}${aprsLon(lon)}${symbol}${comment}`;
}

/** A message: ":" + the addressee padded to nine characters + ":" + text, "{id" when given. */
export function aprsMessage({ to, text, id = null }) {
  const addressee = String(to).toUpperCase().padEnd(9, ' ').slice(0, 9);
  return `:${addressee}:${text}${id != null ? `{${id}` : ''}`;
}

/** The standard Mic-E messages and their A B C bits (APRS101 ch. 10). */
export const MIC_E_MESSAGES = Object.freeze({
  offDuty: [1, 1, 1],
  enRoute: [1, 1, 0],
  inService: [1, 0, 1],
  returning: [1, 0, 0],
  committed: [0, 1, 1],
  special: [0, 1, 0],
  priority: [0, 0, 1],
  emergency: [0, 0, 0],
});

/**
 * A Mic-E position (APRS101 ch. 10): returns { dst, info } for ax25Ui.
 * The destination carries the latitude digits, the message bits (standard
 * messages: 'P'–'Y' for a 1), N/S, the longitude offset and W/E; the info
 * field is "`" (a current fix), the longitude degrees, minutes and
 * hundredths, speed and course, the symbol code and table, then the
 * comment, each value + 28 (the minutes 0–9 + 88, a speed below 40 kn and
 * a course below 400° with the spec's +800 kn / +400° forms, so no byte is
 * a control character when the spec allows it).
 */
export function aprsMicE({ lat, lon, speedKn = 0, courseDeg = 0, symbol = '>', symbolTable = '/', message = 'enRoute', comment = '' }) {
  const bits = MIC_E_MESSAGES[message];
  if (!bits) throw new Error(`aprsMicE: unknown message ${message}`);
  const latText = aprsLat(lat).replace('.', ''); // DDMMhh + N/S
  const digits = latText.slice(0, 6).split('').map(Number);
  const absLon = Math.abs(lon);
  let lonDeg = Math.floor(absLon);
  let lonHm = Math.round((absLon - lonDeg) * 6000);
  if (lonHm >= 6000) {
    lonDeg += 1;
    lonHm -= 6000;
  }
  const offset = lonDeg <= 9 || lonDeg >= 100;
  const dst = digits
    .map((d, i) => {
      const one = i < 3 ? bits[i] === 1 : i === 3 ? lat >= 0 : i === 4 ? offset : lon < 0;
      return String.fromCharCode((one ? 0x50 : 0x30) + d);
    })
    .join('');
  let dChar;
  if (lonDeg <= 9) dChar = lonDeg + 118;
  else if (lonDeg <= 99) dChar = lonDeg + 28;
  else if (lonDeg <= 109) dChar = lonDeg + 8;
  else dChar = lonDeg - 72;
  const lonMin = Math.floor(lonHm / 100);
  const mChar = lonMin < 10 ? lonMin + 88 : lonMin + 28;
  const hChar = (lonHm % 100) + 28;
  const speed = Math.round(speedKn);
  const course = Math.round(courseDeg) % 360;
  const sp = Math.floor(speed / 10);
  const spChar = sp + 28 < 0x20 ? sp + 28 + 80 : sp + 28;
  let dc = (speed % 10) * 10 + Math.floor(course / 100);
  if (dc + 28 < 0x20) dc += 4; // course + 400°
  const dcChar = dc + 28;
  const seChar = (course % 100) + 28;
  const info = '`' + String.fromCharCode(dChar, mChar, hChar, spChar, dcChar, seChar) + symbol + symbolTable + comment;
  return { dst, info };
}

// ── AIS (ITU-R M.1371-5) ─────────────────────────────────────────────

/** A big-endian bit writer: fields MSB first, in message order. */
function bitWriter() {
  const bits = [];
  return {
    bits,
    put(value, width) {
      let v = BigInt(Math.trunc(value));
      if (v < 0n) v += 1n << BigInt(width); // two's complement
      for (let i = width - 1; i >= 0; i--) bits.push(Number((v >> BigInt(i)) & 1n));
    },
    text(s, chars) {
      const t = String(s ?? '').toUpperCase().padEnd(chars, '@').slice(0, chars);
      for (const ch of t) {
        const c = ch.charCodeAt(0);
        if (c < 32 || c > 95) throw new Error(`ais: no 6-bit code for ${JSON.stringify(ch)}`);
        this.put(c >= 64 ? c - 64 : c, 6);
      }
    },
  };
}

const lonField = lon => (lon == null ? 0x6791ac0 : Math.round(lon * 600000)); // 181°: not available
const latField = lat => (lat == null ? 0x3412140 : Math.round(lat * 600000)); // 91°
const sogField = kn => (kn == null ? 1023 : Math.min(1022, Math.round(kn * 10)));
const cogField = deg => (deg == null ? 3600 : Math.round(deg * 10) % 3600);
const headingField = deg => (deg == null ? 511 : Math.round(deg) % 360);

/**
 * An AIS message's HDLC frame as hex (payload + FCS). The message's bits
 * (fields MSB first, in table order, padded with 0s to whole octets) go on
 * air in message order; HDLC sends each octet LSB first, so octet k holds
 * message bits 8k … 8k + 7 in its bits 0 … 7. The FCS covers those octets
 * as sent (ISO/IEC 13239), low octet first.
 * Types: 1, 2, 3 (position A), 5 (static and voyage), 18 (position B),
 * 24 (static B, `part: 'A' | 'B'`), 14 (safety text). Units: degrees,
 * knots, metres; anything left out is the table's "not available".
 */
export function aisPayload(type, fields = {}) {
  const f = fields;
  const w = bitWriter();
  w.put(type, 6);
  w.put(f.repeat ?? 0, 2);
  w.put(f.mmsi ?? 0, 30);
  if (type === 1 || type === 2 || type === 3) {
    w.put(f.navStatus ?? 15, 4);
    w.put(f.rot ?? -128, 8);
    w.put(sogField(f.sog), 10);
    w.put(f.accuracy ? 1 : 0, 1);
    w.put(lonField(f.lon), 28);
    w.put(latField(f.lat), 27);
    w.put(cogField(f.cog), 12);
    w.put(headingField(f.heading), 9);
    w.put(f.second ?? 60, 6);
    w.put(0, 2); // manoeuvre
    w.put(0, 3); // spare
    w.put(0, 1); // RAIM
    w.put(f.radio ?? 0, 19);
  } else if (type === 5) {
    w.put(f.aisVersion ?? 0, 2);
    w.put(f.imo ?? 0, 30);
    w.text(f.callsign, 7);
    w.text(f.name, 20);
    w.put(f.shipType ?? 0, 8);
    w.put(f.toBow ?? 0, 9);
    w.put(f.toStern ?? 0, 9);
    w.put(f.toPort ?? 0, 6);
    w.put(f.toStarboard ?? 0, 6);
    w.put(f.epfd ?? 0, 4);
    w.put(f.etaMonth ?? 0, 4);
    w.put(f.etaDay ?? 0, 5);
    w.put(f.etaHour ?? 24, 5);
    w.put(f.etaMinute ?? 60, 6);
    w.put(Math.round((f.draughtM ?? 0) * 10), 8);
    w.text(f.destination, 20);
    w.put(0, 1); // DTE
    w.put(0, 1); // spare
  } else if (type === 18) {
    w.put(0, 8); // reserved
    w.put(sogField(f.sog), 10);
    w.put(f.accuracy ? 1 : 0, 1);
    w.put(lonField(f.lon), 28);
    w.put(latField(f.lat), 27);
    w.put(cogField(f.cog), 12);
    w.put(headingField(f.heading), 9);
    w.put(f.second ?? 60, 6);
    w.put(0, 2); // reserved
    w.put(1, 1); // CS unit
    w.put(0, 5); // display, DSC, band, message 22, assigned
    w.put(0, 1); // RAIM
    w.put(f.radio ?? 0, 20);
  } else if (type === 24) {
    const partB = f.part === 'B' || f.part === 1;
    w.put(partB ? 1 : 0, 2);
    if (!partB) {
      w.text(f.name, 20);
    } else {
      w.put(f.shipType ?? 0, 8);
      w.text(f.vendorId, 3);
      w.put(f.model ?? 0, 4);
      w.put(f.serial ?? 0, 20);
      w.text(f.callsign, 7);
      w.put(f.toBow ?? 0, 9);
      w.put(f.toStern ?? 0, 9);
      w.put(f.toPort ?? 0, 6);
      w.put(f.toStarboard ?? 0, 6);
      w.put(f.epfd ?? 0, 4);
      w.put(0, 2); // spare
    }
  } else if (type === 14) {
    w.put(0, 2); // spare
    const text = String(f.text ?? '').toUpperCase();
    if (text.length > 161) throw new Error('ais: type 14 text is at most 161 characters');
    w.text(text, text.length);
  } else {
    throw new Error(`aisPayload: type ${type} is not built here`);
  }
  while (w.bits.length % 8) w.bits.push(0);
  const octets = new Uint8Array(w.bits.length / 8);
  w.bits.forEach((bit, i) => {
    if (bit) octets[i >> 3] |= 1 << (i & 7);
  });
  return hex(withFcs(octets));
}

/** The message bit count a type has (padding excluded), for tests: 168, 424, 168, 160 / 168, 40 + 6n. */
export const AIS_BITS = Object.freeze({ 1: 168, 2: 168, 3: 168, 5: 424, 18: 168, '24A': 160, '24B': 168 });

// ── Shared bit-string helpers ────────────────────────────

/** An unsigned value as `width` bits, MSB first ('0'/'1' string); throws when it does not fit. */
function ubits(value, width) {
  const v = Math.round(Number(value));
  if (!Number.isFinite(v) || v < 0 || v >= 2 ** width) throw new Error(`bits: ${value} does not fit ${width} bits`);
  return v.toString(2).padStart(width, '0');
}
/** A two's complement value as `width` bits. */
function sbits(value, width) {
  const v = Math.round(Number(value));
  if (v < -(2 ** (width - 1)) || v >= 2 ** (width - 1)) throw new Error(`bits: ${value} does not fit ${width} signed bits`);
  return ubits(v < 0 ? v + 2 ** width : v, width);
}
/** A '0'/'1' string (a multiple of 4 long) as upper-case hex. */
function bitsHex(bits) {
  if (bits.length % 4) throw new Error('bitsHex: not a whole number of hex digits');
  let out = '';
  for (let i = 0; i < bits.length; i += 4) out += parseInt(bits.slice(i, i + 4), 2).toString(16).toUpperCase();
  return out;
}
const hexBits = h => [...String(h).replace(/[^0-9a-f]/gi, '')].map(d => parseInt(d, 16).toString(2).padStart(4, '0')).join('');

// ── Mode S / ADS-B ───────────────────────────────────────
// Clean-room implementation of ADS-B / Mode S decoding, written
// from a specification built on ICAO Annex 10 Vol. IV and Doc 9871
// and textbooks. No GPL/LGPL decoder source was consulted.
//
// (Test-side builders: the encoding half, from
// the clean-room specification,
// a second reading of it, independent of src/sdr/decoders/adsb.)

const AP_FORMATS = new Set([0, 4, 5, 16, 20, 21]);

/** CRC-24 parity of an information bit string (bit-serial, generator 0xFFF409). */
export function modeSParity(bits) {
  let reg = 0;
  for (const ch of bits) {
    const fb = ((reg >>> 23) & 1) ^ (ch === '1' ? 1 : 0);
    reg = (reg << 1) & 0xffffff;
    if (fb) reg ^= 0xfff409;
  }
  return reg;
}

/**
 * A whole Mode S reply as hex (14 or 28 digits).
 *   modeS({ df: 17, ca: 5, icao, me })        DF 11/17/18 (CF in `ca` for 18; DF 11 has no ME)
 *   modeS({ df: 4, payload, icao })           AP formats: `payload` = the 32 or 88 information
 *                                             bits as hex (header included); parity ⊕ address
 *   ap: overlay instead of `icao` (DF 20/21 DP: icao ⊕ BDS << 16); pi: the DF 11 PI code (CL << 4 | IC)
 */
export function modeS({ df, ca = 5, icao, me, payload, ap, pi = 0 }) {
  let info;
  if (payload != null) {
    info = hexBits(payload);
  } else {
    info = ubits(df, 5) + ubits(ca, 3) + ubits(icao, 24);
    if (df === 17 || df === 18) {
      const m = hexBits(me ?? '');
      if (m.length !== 56) throw new Error('modeS: ME is 56 bits (14 hex digits)');
      info += m;
    } else if (df !== 11) {
      throw new Error('modeS: build DF 0/4/5/16/20/21 from a payload');
    }
  }
  if (info.length !== 32 && info.length !== 88) throw new Error('modeS: 32 or 88 information bits');
  if (parseInt(info.slice(0, 5), 2) !== df) throw new Error('modeS: payload DF differs');
  const overlay = AP_FORMATS.has(df) ? (ap ?? icao) : pi;
  return bitsHex(info + ubits((modeSParity(info) ^ overlay) >>> 0, 24));
}

/** AC13 with Q = 1 (25 ft steps): N in c1–c6 c8 c10–c13, M = 0, Q = 1. */
export function ac13(altFt) {
  const n = ubits((altFt + 1000) / 25, 11);
  if ((altFt + 1000) % 25) throw new Error('ac13: a multiple of 25 ft');
  return n.slice(0, 6) + '0' + n[6] + '1' + n.slice(7);
}
/** The 12-bit ADS-B altitude field: AC13 without the M bit. */
const alt12 = altFt => {
  const a = ac13(altFt);
  return a.slice(0, 6) + a.slice(7);
};
/** ID13 for a squawk "ABCD": C1 A1 C2 A2 C4 A4 X B1 D1 B2 D2 B4 D4. */
export function id13(squawk) {
  const s = String(squawk);
  if (!/^[0-7]{4}$/.test(s)) throw new Error('id13: four octal digits');
  const [A, B, C, D] = [...s].map(Number);
  const b = (d, w) => String((d >> w) & 1);
  return b(C, 0) + b(A, 0) + b(C, 1) + b(A, 1) + b(C, 2) + b(A, 2) + '0' + b(B, 0) + b(D, 0) + b(B, 1) + b(D, 1) + b(B, 2) + b(D, 2);
}
/** The 6-bit IA-5 subset: A–Z 1–26, space 32, 0–9 48–57; 8 characters, space padded. */
function chars6(text) {
  const t = String(text).toUpperCase().padEnd(8, ' ');
  if (t.length > 8) throw new Error('chars6: at most 8 characters');
  return [...t]
    .map(ch => {
      if (ch >= 'A' && ch <= 'Z') return ubits(ch.charCodeAt(0) - 64, 6);
      if (ch === ' ') return ubits(32, 6);
      if (ch >= '0' && ch <= '9') return ubits(ch.charCodeAt(0), 6);
      throw new Error(`chars6: no code for ${JSON.stringify(ch)}`);
    })
    .join('');
}

/** DF 11 all-call reply (CA 5, PI = parity unless `pi`). */
export function df11({ icao, ca = 5, pi = 0 }) {
  return modeS({ df: 11, ca, icao, pi });
}
/** DF 4 altitude reply (FS, DR, UM 0 by default). */
export function df4({ icao, altFt, fs = 0 }) {
  return modeS({ df: 4, icao, payload: bitsHex(ubits(4, 5) + ubits(fs, 3) + '0'.repeat(11) + ac13(altFt)) });
}
/** DF 5 identity reply. */
export function df5({ icao, squawk, fs = 0 }) {
  return modeS({ df: 5, icao, payload: bitsHex(ubits(5, 5) + ubits(fs, 3) + '0'.repeat(11) + id13(squawk)) });
}

/** DF 17 identification (TC 4 = set A by default). */
export function adsbIdent({ icao, call, category = 0, tc = 4, ca = 5, df = 17 }) {
  return modeS({ df, ca, icao, me: bitsHex(ubits(tc, 5) + ubits(category, 3) + chars6(call)) });
}

/** NL(lat) by the transition-latitude formula. */
export function cprNL(lat) {
  const a = Math.abs(lat);
  if (a >= 87) return 1;
  if (a < 10.4704713) return 59;
  const NZ = 15;
  const t = 1 - Math.cos(Math.PI / (2 * NZ));
  for (let nl = 59; nl >= 2; nl--) {
    const latNL = (180 / Math.PI) * Math.acos(Math.sqrt(t / (1 - Math.cos((2 * Math.PI) / nl))));
    if (latNL > a) return nl;
  }
  return 1;
}
const cprMod = (x, y) => x - y * Math.floor(x / y);
/** The CPR encoder: { yz, xz } (17 bits each) for lat/lon, odd 0/1, Nb 17 (airborne) or 19 (surface). */
export function cprEncode(lat, lon, odd, nb = 17) {
  const i = odd ? 1 : 0;
  const dLat = 360 / (60 - i);
  let yz = Math.floor((2 ** nb * cprMod(lat, dLat)) / dLat + 0.5);
  const rLat = dLat * (yz / 2 ** nb + Math.floor(lat / dLat));
  const n = cprNL(rLat) - i;
  const dLon = n > 0 ? 360 / n : 360;
  let xz = Math.floor((2 ** nb * cprMod(lon, dLon)) / dLon + 0.5);
  yz = cprMod(yz, 2 ** 17);
  xz = cprMod(xz, 2 ** 17);
  return { yz, xz };
}

/** DF 17 airborne position, barometric (TC 11 by default). */
export function adsbAirbornePosition({ icao, lat, lon, altFt, odd = false, tc = 11, ss = 0, t = 0, ca = 5 }) {
  const { yz, xz } = cprEncode(lat, lon, odd ? 1 : 0, 17);
  const alt = altFt == null ? '0'.repeat(12) : alt12(altFt);
  return modeS({ df: 17, ca, icao, me: bitsHex(ubits(tc, 5) + ubits(ss, 2) + '0' + alt + ubits(t, 1) + (odd ? '1' : '0') + ubits(yz, 17) + ubits(xz, 17)) });
}

/**
 * DF 17 airborne velocity, subtype 1. Either { gsKn, trackDeg } (components
 * rounded to whole knots) or { ewKn, nsKn } (+ east, + north); vrFpm a multiple of 64 or null.
 */
export function adsbVelocity({ icao, gsKn, trackDeg, ewKn, nsKn, vrFpm = 0, baro = true, ca = 5 }) {
  const ew = ewKn ?? Math.round(gsKn * Math.sin((trackDeg * Math.PI) / 180));
  const ns = nsKn ?? Math.round(gsKn * Math.cos((trackDeg * Math.PI) / 180));
  const vr = vrFpm == null ? '0' + '0' + ubits(0, 9) : (vrFpm < 0 ? '1' : '0') + ubits(Math.abs(vrFpm) / 64 + 1, 9);
  const me =
    ubits(19, 5) + ubits(1, 3) + '0' + '0' + '000' +
    (ew < 0 ? '1' : '0') + ubits(Math.abs(ew) + 1, 10) +
    (ns < 0 ? '1' : '0') + ubits(Math.abs(ns) + 1, 10) +
    (baro ? '1' : '0') + vr + '00' + '0' + ubits(0, 7);
  return modeS({ df: 17, ca, icao, me: bitsHex(me) });
}

/** DF 17 aircraft status, subtype 1 (emergency/priority): state 1 general … 6 downed. */
export function adsbEmergency({ icao, state, squawk = null, ca = 5 }) {
  const mode = squawk == null ? '0'.repeat(13) : id13(squawk);
  return modeS({ df: 17, ca, icao, me: bitsHex(ubits(28, 5) + ubits(1, 3) + ubits(state, 3) + mode + '0'.repeat(32)) });
}

/** The 56-bit MB of a Comm-B register; a field left out has status 0 and zero bits. */
export function commBRegister(bds, f = {}) {
  const field = (v, enc) => (v == null ? '0' + enc(null) : '1' + enc(v));
  const z = w => () => '0'.repeat(w);
  if (bds === 0x20) return bitsHex('00100000' + chars6(f.call ?? ''));
  if (bds === 0x40) {
    const alt = v => (v == null ? '0'.repeat(12) : ubits(v / 16, 12));
    const modes = f.vnav != null || f.altHold != null || f.approach != null;
    return bitsHex(
      field(f.mcpFt, alt) + field(f.fmsFt, alt) +
      field(f.baroMb, v => (v == null ? '0'.repeat(12) : ubits((v - 800) / 0.1, 12))) +
      '0'.repeat(8) +
      (modes ? '1' + (f.vnav ? '1' : '0') + (f.altHold ? '1' : '0') + (f.approach ? '1' : '0') : '0000') +
      '00' +
      (f.targetSource == null ? '000' : '1' + ubits(f.targetSource, 2)),
    );
  }
  // An angle in [−180°, 180°) as two's complement (315° is −45°).
  const angle = (deg, width, lsb) => sbits((((((deg + 180) % 360) + 360) % 360) - 180) / lsb, width);
  if (bds === 0x50) {
    return bitsHex(
      (f.rollDeg == null ? '0' + z(10)() : '1' + sbits(f.rollDeg / (45 / 256), 10)) +
      (f.trackDeg == null ? '0' + z(11)() : '1' + angle(f.trackDeg, 11, 90 / 512)) +
      (f.gsKn == null ? '0' + z(10)() : '1' + ubits(f.gsKn / 2, 10)) +
      (f.trackRateDegS == null ? '0' + z(10)() : '1' + sbits(f.trackRateDegS / (8 / 256), 10)) +
      (f.tasKn == null ? '0' + z(10)() : '1' + ubits(f.tasKn / 2, 10)),
    );
  }
  if (bds === 0x60) {
    return bitsHex(
      (f.headingDeg == null ? '0' + z(11)() : '1' + angle(f.headingDeg, 11, 90 / 512)) +
      (f.iasKn == null ? '0' + z(10)() : '1' + ubits(f.iasKn, 10)) +
      (f.mach == null ? '0' + z(10)() : '1' + ubits(f.mach / 0.004, 10)) +
      (f.baroRateFpm == null ? '0' + z(10)() : '1' + sbits(f.baroRateFpm / 32, 10)) +
      (f.ivvFpm == null ? '0' + z(10)() : '1' + sbits(f.ivvFpm / 32, 10)),
    );
  }
  throw new Error('commBRegister: BDS 0x20, 0x40, 0x50 or 0x60');
}

/**
 * A DF 20 (altitude, `altFt`) or DF 21 (identity, `squawk`) Comm-B reply carrying the register
 * `bds` built from `fields` (or a raw `mb` hex); AP = the address, or DP with `dp: true`
 * (icao ⊕ BDS << 16).
 */
export function commB(bds, fields, { icao, df = 20, altFt = 38_000, squawk = '1000', dp = false, mb = null } = {}) {
  const head = ubits(df, 5) + '000' + '0'.repeat(11) + (df === 20 ? ac13(altFt) : id13(squawk));
  const register = mb ?? commBRegister(bds, fields);
  const ap = dp ? (icao ^ (bds << 16)) >>> 0 : icao;
  return modeS({ df, icao, ap, payload: bitsHex(head) + register });
}

// ── POCSAG ───────────────────────────────────────────────
// Clean-room implementation of POCSAG decoding, written
// from a specification built on ITU-R M.584-2
// and textbooks. No GPL/LGPL decoder source was consulted.
//
// (Test-side builder from the clean-room specification, independent of src/sdr/decoders/pocsag.)

export const POCSAG_SYNC = 0x7cd215d8;
export const POCSAG_IDLE = 0x7a89c197;

/** BCH(31,21) + even parity: the 32-bit codeword of a 21-bit information part. */
export function pocsagCodeword(info21) {
  if (!(info21 >= 0 && info21 < 2 ** 21) || !Number.isInteger(info21)) throw new Error('pocsag: 21 information bits');
  const shifted = info21 << 10; // below 2³¹
  let r = shifted;
  for (let b = 30; b >= 10; b--) if ((r >>> b) & 1) r ^= 0x769 << (b - 10);
  const c31 = shifted | r;
  let ones = 0;
  for (let v = c31; v; v >>>= 1) ones += v & 1;
  return ((c31 << 1) | (ones & 1)) >>> 0;
}

/** An address codeword for `ric` (21 bits) and `func` 0–3. */
export const pocsagAddress = (ric, func) => pocsagCodeword(((ric >>> 3) << 2) | func);
/** A message codeword of 20 data bits. */
export const pocsagMessageWord = data20 => pocsagCodeword(0x100000 | data20);

const NUMERIC = '0123456789*U -][';
/** 20-bit message blocks of numeric text (§3.5: 4 bits LSB first, space padded to 5 a codeword). */
function numericBlocks(digits) {
  const chars = [...String(digits)];
  while (chars.length % 5) chars.push(' ');
  const bits = chars.map(ch => {
    const v = NUMERIC.indexOf(ch);
    if (v < 0) throw new Error(`pocsag: no numeric code for ${JSON.stringify(ch)}`);
    return [0, 1, 2, 3].map(i => (v >> i) & 1).join('');
  });
  return blocks20(bits.join(''));
}
/** 20-bit message blocks of 7-bit text (§3.6: LSB first, then EOT, zero padded). */
function alphaBlocks(text, eot = true) {
  let bits = [...String(text)].map(ch => {
    const v = ch.charCodeAt(0);
    if (v > 0x7f) throw new Error('pocsag: 7-bit text only');
    return [0, 1, 2, 3, 4, 5, 6].map(i => (v >> i) & 1).join('');
  }).join('');
  if (eot) bits += '0010000';
  while (bits.length % 20) bits += '0';
  return blocks20(bits);
}
function blocks20(bits) {
  const out = [];
  for (let i = 0; i < bits.length; i += 20) out.push(parseInt(bits.slice(i, i + 20), 2));
  return out;
}

/**
 * A POCSAG transmission: a 1010… preamble of `preambleBits` (≥ 576), then
 * batches of SC + 8 frames × 2 codewords; each message's address in its RIC's frame (the first
 * slot of it), message codewords after it (skipping the SC), idle fill, and at least one idle
 * codeword after the last message (a batch of SC + 16 idle is added when needed).
 *   messages: [{ ric, func?, text | digits | tone: true }]  (func: 0 for digits, 3 for text, 0 for a tone)
 * → { bits ('0'/'1', MSB first), baud, codewords: [[32-bit numbers] per batch, SC first] }
 */
export function pocsagTransmission({ messages, baud = 1200, preambleBits = 576 }) {
  if (preambleBits < 576) throw new Error('pocsag: the preamble is at least 576 bits');
  const slots = []; // codeword slots after the preamble, SC excluded, 16 a batch
  for (const m of messages) {
    const ric = Number(m.ric);
    if (!(ric >= 0 && ric < 2 ** 21) || !Number.isInteger(ric)) throw new Error('pocsag: RIC is 21 bits');
    const func = m.func ?? (m.text != null ? 3 : 0);
    const frame = ric & 7;
    let at = slots.length;
    while (Math.floor((at % 16) / 2) !== frame) at++;
    while (slots.length < at) slots.push(POCSAG_IDLE);
    slots.push(pocsagAddress(ric, func));
    const blocks = m.tone ? [] : m.text != null ? alphaBlocks(m.text, m.eot !== false) : numericBlocks(m.digits ?? '');
    for (const b of blocks) slots.push(pocsagMessageWord(b));
  }
  slots.push(POCSAG_IDLE);
  while (slots.length % 16) slots.push(POCSAG_IDLE);
  const codewords = [];
  for (let i = 0; i < slots.length; i += 16) codewords.push([POCSAG_SYNC, ...slots.slice(i, i + 16)]);
  let bits = '';
  for (let i = 0; i < preambleBits; i++) bits += i % 2 ? '0' : '1';
  for (const batch of codewords) for (const cw of batch) bits += (cw >>> 0).toString(2).padStart(32, '0');
  return { bits, baud, codewords };
}
/** One message: pocsagTransmission({ messages: [{ ric, func, text | digits }] }). */
export function pocsagMessage({ ric, func, text, digits, tone, baud = 1200, preambleBits = 576 }) {
  return pocsagTransmission({ messages: [{ ric, func, text, digits, tone }], baud, preambleBits });
}

// ── VHF ACARS ────────────────────────────────────────────
// Clean-room implementation of VHF ACARS decoding, written
// from a specification built on ARINC 618 public descriptions
// and textbooks. No GPL/LGPL decoder source was consulted.
//
// (Test-side builder from the clean-room specification, independent of src/sdr/decoders/acars.)

/** A 7-bit character with its odd parity bit as bit 8. */
export function acarsParity(code) {
  let ones = 0;
  for (let i = 0; i < 7; i++) ones += (code >> i) & 1;
  return (code & 0x7f) | (ones % 2 ? 0 : 0x80);
}
/** The BCS under the spec's convention (§5): reflected 0x8408, init 0, no final XOR. */
export function acarsBcs(bytes) {
  let reg = 0;
  for (const x of bytes) {
    reg ^= x;
    for (let i = 0; i < 8; i++) reg = reg & 1 ? (reg >>> 1) ^ 0x8408 : reg >>> 1;
  }
  return reg;
}

/**
 * One ACARS block on air: 16 × 0xFF pre-key, + * SYN SYN SOH, mode, address
 * (right-justified, `.` padded to 7), TAK, label, block id, STX + text (or no STX without text),
 * ETX (or ETB with `more`), BCS low byte first, DEL. Text for a downlink may start with
 * `msn` (4) + `flight` (6, space padded).
 * → { hex, bits ('0'/'1' in transmission order, LSB first per byte), bcs, covered (hex) }
 */
export function acarsBlock({ mode = '2', reg, ack = '\x15', label, blockId, text = '', more = false, msn = null, flight = null, preKey = 16 }) {
  const address = String(reg).padStart(7, '.');
  if (address.length !== 7) throw new Error('acars: the address is at most 7 characters');
  if (String(label).length !== 2) throw new Error('acars: the label is 2 characters');
  const body = (msn != null ? String(msn).padEnd(4, ' ').slice(0, 4) + String(flight ?? '').padEnd(6, ' ').slice(0, 6) : '') + String(text);
  if (body.length > 220) throw new Error('acars: at most 220 text characters');
  const chars = [mode, ...address, ack, ...String(label), blockId];
  const covered = chars.map(ch => acarsParity(ch.charCodeAt(0)));
  if (body.length > 0) covered.push(acarsParity(0x02), ...[...body].map(ch => acarsParity(ch.charCodeAt(0))));
  covered.push(acarsParity(more ? 0x17 : 0x03));
  const bcs = acarsBcs(covered);
  const bytes = [
    ...new Array(preKey).fill(0xff),
    ...[0x2b, 0x2a, 0x16, 0x16, 0x01].map(acarsParity),
    ...covered,
    bcs & 0xff,
    bcs >> 8,
    acarsParity(0x7f),
  ];
  const bits = bytes.map(b => [0, 1, 2, 3, 4, 5, 6, 7].map(i => (b >> i) & 1).join('')).join('');
  return { hex: hex(bytes), bits, bcs, covered: hex(covered) };
}

// ---------------------------------------------------------------------------
// SITOR-B (NAVTEX) and DSC bit builders, a second reading of the
// standards, independent of src/sdr/decoders/** (copied
// verbatim into e2e/support/fakeRtlsdr.mjs).
// - SITOR-B: ITU-R M.625-4 Table 1 (the 7-unit signals, bit position 1
//   first, B = 0, Y = 1, B the HIGHER emitted frequency, note 2/3),
//   Table 2 (mode B: phasing signal 1 = idle α BBBBYYY, phasing signal 2 =
//   RQ YBBYYBB), §4.2 (each signal twice, the RX copy after four other
//   signals: DX of signal k in slot 2k, RX in slot 2k + 5), §4.4.2
//   (phasing: RQ in the DX position, α in the RX position, ≥ 16 pairs),
//   §4.6.1 (CR LF before the first traffic), §4.6.7.1 (≥ 2 s of α at the
//   end); ITU-R M.476-5 (100 Bd); ITU-R M.540-2 Annex II §3 (ZCZC, B1 B2
//   B3 B4, the message, NNNN).
// - DSC: ITU-R M.493-15 §1.1.1 (ten-bit symbols: seven information bits LSB
//   first, then the count of B (0) elements among them in three bits MSB
//   first; Y = 1, B = 0), §1.2.1 (RX four characters after DX), §1.4 (B is
//   the higher frequency), §3 (dot pattern, DX phasing symbol 125 six
//   times, RX phasing 111 … 104), §4 (format specifier twice), §5.2 (an
//   MMSI as five symbols, the ninth digit followed by 0), §8.1 (distress:
//   nature, ten position digits, four UTC digits, subsequent
//   communications), §9 (EOS three times in DX, once in RX), §10 (ECC: the
//   even vertical parity of the information characters, the format
//   specifier and the EOS once each, sent in DX and RX).
// ---------------------------------------------------------------------------

/** ITU-R M.625-4 Table 1, combinations 1–32, as the transmitted B/Y units (bit position 1 first). */
export const SITOR_TABLE = Object.freeze([
  // [letter case, figure case (null = unassigned or not printable), units]
  ['A', '-', 'BBBYYYB'], ['B', '?', 'YBYYBBB'], ['C', ':', 'BYBBBYY'], ['D', null, 'BBYYBYB'],
  ['E', '3', 'YBBYBYB'], ['F', null, 'BBYBBYY'], ['G', null, 'BYBYBBY'], ['H', null, 'BYYBYBB'],
  ['I', '8', 'BYBBYYB'], ['J', null, 'BBBYBYY'], ['K', '(', 'YBBBBYY'], ['L', ')', 'BYBYYBB'],
  ['M', '.', 'BYYBBBY'], ['N', ',', 'BYYBBYB'], ['O', '9', 'BYYYBBB'], ['P', '0', 'BYBBYBY'],
  ['Q', '1', 'YBBBYBY'], ['R', '4', 'BYBYBYB'], ['S', "'", 'BBYBYYB'], ['T', '5', 'YYBYBBB'],
  ['U', '7', 'YBBBYYB'], ['V', '=', 'YYBBBBY'], ['W', '2', 'BBBYYBY'], ['X', '/', 'YBYBBBY'],
  ['Y', '6', 'BBYBYBY'], ['Z', '+', 'BBYYYBB'],
  ['\r', '\r', 'YYYBBBB'], ['\n', '\n', 'YYBBYBB'], ['LTRS', 'LTRS', 'YBYBBYB'], ['FIGS', 'FIGS', 'YBBYBBY'],
  [' ', ' ', 'YYBBBYB'], ['NOINFO', 'NOINFO', 'YBYBYBB'],
]);
export const SITOR_ALPHA = 'BBBBYYY'; // phasing signal 1, idle α (Table 2)
export const SITOR_BETA = 'BBYYBBY'; // idle β
export const SITOR_RQ = 'YBBYYBB'; // phasing signal 2 (signal repetition)

const unitsToBits = units => Array.from(units, u => (u === 'Y' ? 1 : 0));

/**
 * A NAVTEX transmission in SITOR collective B-mode, as bits (one per 10 ms
 * at 100 Bd, bit position 1 of each signal first; 0 = B = the higher tone).
 *   sitorB(text, { station, subject, serial, header = true, phasingPairs = 16, endAlphaS = 2.1 })
 * With `header` the traffic is CR LF "ZCZC " B1 B2 B3B4 CR LF text CR LF
 * "NNNN" CR LF; without it the text goes as given. Letters and figures get
 * a LTRS / FIGS where the case changes (one LTRS first). Lower-case letters
 * are sent as capitals; any other character throws.
 * Returns { bits: Uint8Array, dx: [units], rx: [units], traffic: string,
 * trafficSignals: number, slots: number } (slot 2j = dx[j], slot 2j + 1 = rx[j]).
 */
export function sitorB(text, { station = 'A', subject = 'A', serial = '01', header = true, phasingPairs = 16, endAlphaS = 2.1 } = {}) {
  const letters = new Map();
  const figures = new Map();
  for (const [l, f, units] of SITOR_TABLE) {
    letters.set(l, units);
    if (f !== null && !letters.has(f)) figures.set(f, units);
  }
  const traffic = header ? `\r\nZCZC ${station}${subject}${serial}\r\n${text}\r\nNNNN\r\n` : String(text);
  const words = [letters.get('LTRS')];
  let figs = false;
  for (const raw of traffic) {
    const ch = raw.toUpperCase();
    if (ch === '\r' || ch === '\n' || ch === ' ') {
      words.push(letters.get(ch));
    } else if (/^[A-Z]$/.test(ch)) {
      if (figs) words.push(letters.get('LTRS'));
      figs = false;
      words.push(letters.get(ch));
    } else if (figures.has(ch)) {
      if (!figs) words.push(letters.get('FIGS'));
      figs = true;
      words.push(figures.get(ch));
    } else {
      throw new Error(`sitorB: no ITA2 signal for ${JSON.stringify(raw)}`);
    }
  }
  const endAlphas = Math.max(3, Math.ceil(endAlphaS / 0.14));
  const dxKind = [
    ...Array(phasingPairs).fill('phase'),
    ...words.map(() => 'traffic'),
    ...Array(endAlphas).fill('end'),
  ];
  const dx = [...Array(phasingPairs).fill(SITOR_RQ), ...words, ...Array(endAlphas).fill(SITOR_ALPHA)];
  // RX of DX signal k sits in RX position k + 2 (slot 2k + 5); the RX
  // positions under phasing carry phasing signal 1 (α).
  const rx = dx.map((_, j) => (j < 2 || dxKind[j - 2] === 'phase' ? SITOR_ALPHA : dx[j - 2]));
  const bits = [];
  for (let j = 0; j < dx.length; j++) bits.push(...unitsToBits(dx[j]), ...unitsToBits(rx[j]));
  return { bits: Uint8Array.from(bits), dx, rx, traffic, trafficSignals: words.length, slots: dx.length * 2 };
}

/** M.493-15 §1.1.1: the ten bits of DSC symbol `n` (0–127), in transmission order. */
export function dscSymbolBits(n) {
  if (!Number.isInteger(n) || n < 0 || n > 127) throw new Error(`dscSymbolBits: ${n}`);
  const info = [0, 1, 2, 3, 4, 5, 6].map(i => (n >> i) & 1);
  const zeros = info.filter(b => b === 0).length;
  return [...info, (zeros >> 2) & 1, (zeros >> 1) & 1, zeros & 1];
}

const digitPairs = (digits, what) => {
  const s = String(digits);
  if (!/^\d+$/.test(s) || s.length % 2) throw new Error(`dscCall: ${what} must be an even number of digits, got ${s}`);
  const out = [];
  for (let i = 0; i < s.length; i += 2) out.push(Number(s[i]) * 10 + Number(s[i + 1]));
  return out;
};
const mmsiSymbols = (mmsi, what) => {
  const s = String(mmsi);
  if (!/^\d{9}$/.test(s)) throw new Error(`dscCall: ${what} must be nine digits, got ${s}`);
  return digitPairs(`${s}0`, what);
};
/** §8.1.2: quadrant, latitude degrees + minutes, longitude degrees + minutes (ten digits). */
export function dscPositionDigits(lat, lon) {
  const q = lat >= 0 ? (lon >= 0 ? 0 : 1) : lon >= 0 ? 2 : 3;
  const dm = (v, w) => {
    const a = Math.abs(v);
    let d = Math.floor(a);
    let m = Math.round((a - d) * 60);
    if (m === 60) { d += 1; m = 0; }
    return String(d).padStart(w, '0') + String(m).padStart(2, '0');
  };
  return `${q}${dm(lat, 2)}${dm(lon, 3)}`;
}

/**
 * One DSC call sequence (M.493-15).
 *   dscCall({ format, category, selfMmsi, addressMmsi, area, nature, lat, lon, utc,
 *             tc1, tc2, message = [], eos = 127, band = 'vhf', dotBits, ecc })
 * format 112 (distress): self-ID, nature (default 107), position (lat/lon, or
 * '9999999999'), UTC 'HHMM' (or '8888'), tc1 = subsequent communications
 * (default 100 on VHF, 109 on HF); no category, no address. Other formats:
 * address (120 / 114 / 123: addressMmsi; 102: `area`, ten digits), category
 * (default 108 safety), self-ID, tc1 and tc2 (default 126 'no information'),
 * then `message` (extra symbols). `ecc` overrides the computed ECC (for
 * tests). Dot pattern: 20 bits on VHF, 200 on HF/MF (§3.4), alternating
 * B, Y from B. Returns { bits: Uint8Array, content: [symbols], dx, rx, ecc,
 * dotBits } with content = format, format, … EOS (the information
 * characters, the format specifier twice), dx = the DX positions (125 ×6,
 * content, ECC, EOS, EOS), rx = the RX positions (111 … 104, then dx[j − 2]);
 * the bits run dots, then dx[0], rx[0], dx[1], rx[1], ….
 */
export function dscCall({
  format, category = 108, selfMmsi, addressMmsi, area, nature = 107, lat, lon, utc,
  tc1, tc2 = 126, message = [], eos = 127, band = 'vhf', dotBits, ecc: eccOverride,
} = {}) {
  const FORMATS = [102, 112, 114, 116, 120, 123];
  if (!FORMATS.includes(format)) throw new Error(`dscCall: format ${format}`);
  const self = mmsiSymbols(selfMmsi, 'selfMmsi');
  let body;
  if (format === 112) {
    const pos = Number.isFinite(lat) && Number.isFinite(lon) ? dscPositionDigits(lat, lon) : '9999999999';
    body = [...self, nature, ...digitPairs(pos, 'position'), ...digitPairs(utc ?? '8888', 'utc'), tc1 ?? (band === 'vhf' ? 100 : 109)];
  } else {
    const address = format === 116 ? [] : format === 102 ? digitPairs(area, 'area') : mmsiSymbols(addressMmsi, 'addressMmsi');
    body = [...address, category, ...self, tc1 ?? 100, tc2, ...message];
  }
  for (const s of body) if (!Number.isInteger(s) || s < 0 || s > 127) throw new Error(`dscCall: bad symbol ${s}`);
  const content = [format, format, ...body, eos];
  // §10.2: the format specifier once and the EOS once.
  let ecc = 0;
  for (const s of [format, ...body, eos]) ecc ^= s;
  ecc &= 0x7f;
  if (eccOverride !== undefined) ecc = eccOverride;
  const dx = [...Array(6).fill(125), ...content, ecc, eos, eos];
  const rx = dx.map((_, j) => (j < 8 ? 111 - j : dx[j - 2]));
  const dots = dotBits ?? (band === 'vhf' ? 20 : 200);
  const bits = [];
  for (let i = 0; i < dots; i++) bits.push(i % 2);
  for (let j = 0; j < dx.length; j++) bits.push(...dscSymbolBits(dx[j]), ...dscSymbolBits(rx[j]));
  return { bits: Uint8Array.from(bits), content, dx, rx, ecc, dotBits: dots };
}
