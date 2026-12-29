// App code (not a port).
// Follows: ITU-R M.1371-5 Annex 8 (messages 1–5, 14, 18, 19, 21, 24; the
// 6-bit character table; the "not available" values; ship types, Table 53),
// ITU-R M.585 (MMSI forms: 970/972/974, 00MID, 99MID, 111MID) and IEC
// 61162-1 (the !AIVDM sentence: 6-bit armour, fill bits, the XOR checksum).
// The AIS message layer. HDLC hands
// over octets whose bit j (LSB = 0) is message bit 8k + j; fields are read
// MSB first in message order.

/** Message bits (padding excluded) of the fixed-length types. */
const FIXED_BITS = { 1: 168, 2: 168, 3: 168, 4: 168, 5: 424, 18: 168, 19: 312 };

function reader(bytes) {
  const total = bytes.length * 8;
  const bit = i => (bytes[i >> 3] >> (i & 7)) & 1;
  return {
    total,
    u(at, width) {
      let v = 0;
      for (let i = 0; i < width; i++) v = v * 2 + (at + i < total ? bit(at + i) : 0);
      return v;
    },
    s(at, width) {
      const v = this.u(at, width);
      return v >= 2 ** (width - 1) ? v - 2 ** width : v;
    },
    text(at, chars) {
      let out = '';
      for (let i = 0; i < chars && at + 6 * (i + 1) <= total; i++) {
        const v = this.u(at + 6 * i, 6);
        out += String.fromCharCode(v < 32 ? v + 64 : v);
      }
      return out.replace(/@.*$/, '').trimEnd();
    },
  };
}

const lonOf = v => (v === 0x6791ac0 || Math.abs(v) > 108_000_000 ? null : v / 600_000);
const latOf = v => (v === 0x3412140 || Math.abs(v) > 54_000_000 ? null : v / 600_000);
const sogOf = v => (v === 1023 ? null : v / 10);
const cogOf = v => (v >= 3600 ? null : v / 10);
const headingOf = v => (v >= 360 ? null : v);

function position(r, lonAt) {
  return { lon: lonOf(r.s(lonAt, 28)), lat: latOf(r.s(lonAt + 28, 27)) };
}

/** The category key a Table 53 ship type falls in (messages `SdrDecoderAis.shipTypes.<key>`). */
export function shipTypeKey(code) {
  if (!Number.isInteger(code) || code === 0) return 'unknown';
  if (code < 20 || code > 99) return 'reserved';
  const tens = Math.floor(code / 10);
  if (tens === 2) return 'wig';
  if (tens === 4) return 'hsc';
  if (tens === 6) return 'passenger';
  if (tens === 7) return 'cargo';
  if (tens === 8) return 'tanker';
  if (tens === 9) return 'other';
  return ({
    30: 'fishing', 31: 'towing', 32: 'towing', 33: 'dredging', 34: 'diving', 35: 'military', 36: 'sailing',
    37: 'pleasure', 38: 'reserved', 39: 'reserved', 50: 'pilot', 51: 'sar', 52: 'tug', 53: 'tender',
    54: 'antiPollution', 55: 'law', 56: 'other', 57: 'other', 58: 'medical', 59: 'noncombatant',
  })[code];
}

/** What an MMSI's form says (M.585): sart | mob | epirb | base | aton | sarAircraft | null (a ship). */
export function mmsiKind(mmsi) {
  const m = String(mmsi).padStart(9, '0');
  if (m.startsWith('970')) return 'sart';
  if (m.startsWith('972')) return 'mob';
  if (m.startsWith('974')) return 'epirb';
  if (m.startsWith('111')) return 'sarAircraft';
  if (m.startsWith('00')) return 'base';
  if (m.startsWith('99')) return 'aton';
  return null;
}

/** The exact message length in bits, given the octets HDLC delivered (padding dropped). */
export function messageBits(type, octets, part = 0) {
  const total = octets * 8;
  if (type === 24) return part === 0 ? 160 : 168;
  if (FIXED_BITS[type]) return Math.min(total, FIXED_BITS[type]);
  if (type === 14 && total >= 40) return 40 + 6 * Math.floor((total - 40) / 6);
  if (type === 21 && total >= 272) return 272 + 6 * Math.floor((total - 272) / 6);
  return total;
}

/**
 * One message from its octets, or null when it is too short for its type.
 * Every result has { type, mmsi }; parsed types add their fields
 * ("not available" is null); others only { type, mmsi, other: true }.
 */
export function parseAisMessage(bytes) {
  if (!bytes || bytes.length < 5) return null;
  const r = reader(bytes);
  const type = r.u(0, 6);
  const mmsi = r.u(8, 30);
  const need = type === 24 ? (r.u(38, 2) === 0 ? 160 : 168) : type === 14 ? 40 : type === 21 ? 272 : FIXED_BITS[type];
  if (need && r.total < need) return null;
  const base = { type, mmsi };
  if (type >= 1 && type <= 3) {
    return { ...base, navStatus: r.u(38, 4), sog: sogOf(r.u(50, 10)), ...position(r, 61), cog: cogOf(r.u(116, 12)), heading: headingOf(r.u(128, 9)) };
  }
  if (type === 4) {
    return { ...base, ...position(r, 79) };
  }
  if (type === 5) {
    return {
      ...base, callsign: r.text(70, 7), name: r.text(112, 20), shipType: r.u(232, 8),
      draughtM: r.u(294, 8) / 10 || null, destination: r.text(302, 20),
    };
  }
  if (type === 18 || type === 19) {
    const out = { ...base, sog: sogOf(r.u(46, 10)), ...position(r, 57), cog: cogOf(r.u(112, 12)), heading: headingOf(r.u(124, 9)) };
    if (type === 19) Object.assign(out, { name: r.text(143, 20), shipType: r.u(263, 8) });
    return out;
  }
  if (type === 21) {
    const extra = Math.floor((r.total - 272) / 6);
    return { ...base, aidType: r.u(38, 5), name: (r.text(43, 20) + (extra > 0 ? r.text(272, Math.min(14, extra)) : '')).trimEnd(), ...position(r, 164) };
  }
  if (type === 24) {
    const part = r.u(38, 2);
    if (part === 0) return { ...base, part: 'A', name: r.text(40, 20) };
    if (part === 1) return { ...base, part: 'B', shipType: r.u(40, 8), callsign: r.text(90, 7) };
    return { ...base, other: true };
  }
  if (type === 14) {
    return { ...base, text: r.text(40, Math.floor((r.total - 40) / 6)) };
  }
  return { ...base, other: true };
}

/**
 * The !AIVDM sentence(s) for one message (IEC 61162-1): at most 60 armoured
 * characters a sentence, a sequential id when it takes more than one.
 */
export function toAivdm(bytes, channel, seq = 0) {
  const r = reader(bytes);
  const type = r.u(0, 6);
  const bits = messageBits(type, bytes.length, type === 24 ? r.u(38, 2) : 0);
  let payload = '';
  for (let at = 0; at < bits; at += 6) {
    const v = r.u(at, Math.min(6, bits - at)) << Math.max(0, at + 6 - bits);
    payload += String.fromCharCode(v + (v < 40 ? 48 : 56));
  }
  const fill = (6 - (bits % 6)) % 6;
  const parts = [];
  for (let at = 0; at < payload.length; at += 60) parts.push(payload.slice(at, at + 60));
  const id = parts.length > 1 ? String(seq % 10) : '';
  return parts.map((p, i) => {
    const body = `AIVDM,${parts.length},${i + 1},${id},${channel},${p},${i === parts.length - 1 ? fill : 0}`;
    let x = 0;
    for (let k = 0; k < body.length; k++) x ^= body.charCodeAt(k);
    return `!${body}*${x.toString(16).toUpperCase().padStart(2, '0')}`;
  });
}
