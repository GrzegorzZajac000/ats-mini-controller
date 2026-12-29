// App code (not a port).
// Follows: APRS Protocol Reference 1.0.1 (APRS101: ch. 5 data types, 6 time
// formats, 7 data extensions, 8 positions, 9 compressed positions, 10 Mic-E,
// 11 objects and items, 12 weather, 14 messages, 16 status) and the public
// APRS 1.1/1.2 addenda (UTF-8 text).
// The APRS information-field parser.
// Pure: an AX.25 UI frame's destination and info in, one plain object out.
// Uncompressed and compressed positions with their symbol, Mic-E, status,
// messages, objects and items, the basic weather fields; anything else is
// `{ type: 'raw' }`. Units are the spec's (knots, feet, °F, mph, hundredths
// of an inch, tenths of a hPa) and say so in their names.

// Mic-E standard message bits A B C (APRS101 ch. 10, "Mic-E messages").
const MICE_STANDARD = Object.freeze(['emergency', 'priority', 'special', 'committed', 'returning', 'inService', 'enRoute', 'offDuty']);

const num = s => (/^-?\d+(\.\d+)?$/.test(s) ? Number(s) : null);

/** Latin-1 octets as text: UTF-8 when they are valid UTF-8 (APRS 1.2), else as they are. */
export function aprsText(raw) {
  let high = false;
  for (let i = 0; i < raw.length; i++) if (raw.charCodeAt(i) > 0x7f) { high = true; break; }
  let s = raw;
  if (high && typeof TextDecoder === 'function') {
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    try { s = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { s = raw; }
  }
  // Control characters (Mic-E carries some) show as a middle dot.
  return s.replace(/[\x00-\x1f\x7f]/g, '·');
}

// "4903.50N" / "07201.75W"; spaces are position ambiguity (APRS101 ch. 8): read as 0.
function latOf(s) {
  if (s.length !== 8) return null;
  const t = s.slice(0, 7).replace(/ /g, '0');
  if (!/^\d{4}\.\d{2}$/.test(t)) return null;
  const v = Number(t.slice(0, 2)) + Number(t.slice(2)) / 60;
  const h = s[7];
  if (v > 90 || (h !== 'N' && h !== 'S')) return null;
  return h === 'S' ? -v : v;
}
function lonOf(s) {
  if (s.length !== 9) return null;
  const t = s.slice(0, 8).replace(/ /g, '0');
  if (!/^\d{5}\.\d{2}$/.test(t)) return null;
  const v = Number(t.slice(0, 3)) + Number(t.slice(3)) / 60;
  const h = s[8];
  if (v > 180 || (h !== 'E' && h !== 'W')) return null;
  return h === 'W' ? -v : v;
}

const b91 = (s, from, count) => {
  let v = 0;
  for (let i = 0; i < count; i++) {
    const c = s.charCodeAt(from + i) - 33;
    if (c < 0 || c > 90) return null;
    v = v * 91 + c;
  }
  return v;
};

const isTable = c => c === '/' || c === '\\' || /^[A-Z0-9a-j]$/.test(c);

/** A position at `s[at]`: uncompressed (19 chars) or compressed (13); null when neither. */
function positionAt(s, at) {
  const first = s[at];
  if (first === undefined) return null;
  if (/[0-9 ]/.test(first)) {
    const lat = latOf(s.slice(at, at + 8));
    const table = s[at + 8];
    const lon = lonOf(s.slice(at + 9, at + 18));
    const code = s[at + 18];
    if (lat === null || lon === null || !table || !code || !isTable(table)) return null;
    const out = { lat, lon, symbol: table + code, end: at + 19 };
    const ext = /^(\d{3})\/(\d{3})/.exec(s.slice(at + 19));
    if (ext) {
      if (code === '_' && table === '/') {
        out.windDirDeg = Number(ext[1]);
        out.windMph = Number(ext[2]);
      } else {
        const course = Number(ext[1]);
        if (course >= 1 && course <= 360) out.course = course;
        out.speed = Number(ext[2]);
      }
      out.end += 7;
    }
    return out;
  }
  if (!isTable(first) || /[0-9]/.test(first)) return null;
  const y = b91(s, at + 1, 4);
  const x = b91(s, at + 5, 4);
  const code = s[at + 9];
  if (y === null || x === null || !code || s.length < at + 13) return null;
  // The overlay digits 0–9 are sent as a–j in a compressed table id.
  const table = /[a-j]/.test(first) ? String.fromCharCode(first.charCodeAt(0) - 49) : first;
  const out = { lat: 90 - y / 380926, lon: -180 + x / 190463, symbol: table + code, end: at + 13, compressed: true };
  const c = s.charCodeAt(at + 10) - 33;
  const sp = s.charCodeAt(at + 11) - 33;
  const t = s.charCodeAt(at + 12) - 33;
  if (s[at + 10] !== ' ' && c >= 0 && sp >= 0 && t >= 0) {
    if ((t & 0x18) === 0x10) out.altitudeFt = Math.round(1.002 ** (c * 91 + sp));
    else if (c <= 89) {
      if (c > 0) out.course = c * 4;
      out.speed = Math.round((1.08 ** sp - 1) * 10) / 10;
    }
  }
  if (Math.abs(out.lat) > 90 || Math.abs(out.lon) > 180) return null;
  return out;
}

const WEATHER = Object.freeze([
  ['c', 3, 'windDirDeg'], ['s', 3, 'windMph'], ['g', 3, 'gustMph'], ['t', 3, 'tempF'],
  ['r', 3, 'rain1hIn100'], ['p', 3, 'rain24hIn100'], ['P', 3, 'rainMidnightIn100'],
  ['h', 2, 'humidityPct'], ['b', 5, 'pressureHpa10'], ['L', 3, 'luminosityWm2'], ['l', 3, 'luminosityWm2k'],
]);

/** Weather fields from `s` (APRS101 ch. 12); returns { weather, rest } (`weather` null when none). */
function weatherOf(s, seed = {}) {
  const w = { ...seed };
  let at = 0;
  let any = Object.keys(w).length > 0;
  for (;;) {
    const field = WEATHER.find(([k]) => k === s[at]);
    if (!field) break;
    const raw = s.slice(at + 1, at + 1 + field[1]);
    if (raw.length !== field[1] || !/^(-?\d+|[ .]+|-\d+)$/.test(raw)) break;
    const v = num(raw);
    if (v !== null) {
      if (field[0] === 'L') w.luminosityWm2 = v;
      else if (field[0] === 'l') w.luminosityWm2 = v + 1000;
      else if (field[0] === 'h') w.humidityPct = v === 0 ? 100 : v;
      else w[field[2]] = v;
    } else if (!(field[2] in w)) w[field[2]] = null;
    any = true;
    at += 1 + field[1];
  }
  return { weather: any ? w : null, rest: s.slice(at) };
}

function altitudeIn(comment) {
  const m = /\/A=(-?\d{6})/.exec(comment);
  return m ? Number(m[1]) : null;
}

/** A position report's body (after any timestamp); null when there is no position. */
function positionReport(s, at, type, extra = {}) {
  const pos = positionAt(s, at);
  if (!pos) return null;
  const { end, windDirDeg, windMph, ...fields } = pos;
  let rest = s.slice(end);
  const out = { type, ...extra, ...fields };
  if (fields.symbol === '/_') {
    const seed = {};
    if (windDirDeg !== undefined) seed.windDirDeg = windDirDeg;
    if (windMph !== undefined) seed.windMph = windMph;
    const w = weatherOf(rest, seed);
    if (w.weather) {
      out.type = type === 'position' ? 'weather' : type;
      out.weather = w.weather;
      rest = w.rest;
    }
  }
  const alt = altitudeIn(rest);
  if (alt !== null && out.altitudeFt === undefined) out.altitudeFt = alt;
  out.comment = aprsText(rest).trim();
  return out;
}

// Mic-E destination characters (APRS101 ch. 10, the destination table).
function miceDigit(ch) {
  const c = ch.charCodeAt(0);
  if (c >= 0x30 && c <= 0x39) return { d: c - 0x30, bit: 0, custom: false, set: false };
  if (c >= 0x41 && c <= 0x4a) return { d: c - 0x41, bit: 1, custom: true, set: false };
  if (ch === 'K') return { d: 0, bit: 1, custom: true, set: false, space: true };
  if (ch === 'L') return { d: 0, bit: 0, custom: false, set: false, space: true };
  if (c >= 0x50 && c <= 0x59) return { d: c - 0x50, bit: 1, custom: false, set: true };
  if (ch === 'Z') return { d: 0, bit: 1, custom: false, set: true, space: true };
  return null;
}

/** A Mic-E report (APRS101 ch. 10) from the destination callsign and the info field. */
export function parseMicE(dst, info) {
  const call = String(dst ?? '').split('-')[0];
  if (call.length !== 6 || info.length < 9) return null;
  const digits = [...call].map(miceDigit);
  if (digits.some(d => !d)) return null;
  const lat = digits[0].d * 10 + digits[1].d + (digits[2].d * 10 + digits[3].d + (digits[4].d * 10 + digits[5].d) / 100) / 60;
  const north = digits[3].set;
  const offset = digits[4].set;
  const west = digits[5].set;
  const code = i => info.charCodeAt(i) - 28;
  let deg = code(1) + (offset ? 100 : 0);
  if (deg >= 180 && deg <= 189) deg -= 80;
  else if (deg >= 190 && deg <= 199) deg -= 190;
  let min = code(2);
  if (min >= 60) min -= 60;
  const hun = code(3);
  if (deg < 0 || deg > 180 || min < 0 || hun < 0 || hun > 99 || lat > 90) return null;
  const lon = deg + (min + hun / 100) / 60;
  const sp = code(4);
  const dc = code(5);
  const se = code(6);
  let speed = sp * 10 + Math.floor(dc / 10);
  let course = (dc % 10) * 100 + se;
  if (speed >= 800) speed -= 800;
  if (course >= 400) course -= 400;
  const symbol = info[8] + info[7];
  const bits = (digits[0].bit << 2) | (digits[1].bit << 1) | digits[2].bit;
  const custom = digits.slice(0, 3).some(d => d.custom);
  let rest = info.slice(9);
  let altitudeFt;
  const alt = /^(.{3})\}/.exec(rest.replace(/^[>\]`']/, ''));
  if (alt) {
    const v = b91(alt[1], 0, 3);
    if (v !== null) altitudeFt = Math.round((v - 10_000) * 3.28084);
    rest = rest.replace(/^[>\]`']?.{3}\}/, '');
  }
  const out = {
    type: 'mice',
    lat: north ? lat : -lat,
    lon: west ? -lon : lon,
    symbol,
    speed,
    message: bits === 0 || !custom ? MICE_STANDARD[bits] : `custom${7 - bits}`,
    comment: aprsText(rest).trim(),
  };
  if (course >= 1 && course <= 360) out.course = course;
  if (altitudeFt !== undefined) out.altitudeFt = altitudeFt;
  return out;
}

const TIMESTAMP_RE = /^\d{6}[zh/]/;

/**
 * Parses an APRS info field. `dst` is the AX.25 destination (Mic-E reads it).
 * Returns { type: 'position'|'weather'|'mice'|'status'|'message'|'object'|'item'|'raw', … }.
 */
export function parseAprs(info, dst = '') {
  const s = String(info ?? '');
  const t = s[0];
  let out = null;
  if (t === '!' || t === '=') out = positionReport(s, 1, 'position', { messaging: t === '=' });
  else if (t === '/' || t === '@') {
    if (TIMESTAMP_RE.test(s.slice(1))) out = positionReport(s, 8, 'position', { messaging: t === '@', timestamp: s.slice(1, 8) });
  } else if (t === '`' || t === "'" || t === '\x1c' || t === '\x1d') out = parseMicE(dst, s);
  else if (t === '>') {
    const body = TIMESTAMP_RE.test(s.slice(1)) && s[7] === 'z' ? s.slice(8) : s.slice(1);
    out = { type: 'status', text: aprsText(body).trim() };
  } else if (t === ':') {
    const m = /^:(.{9}):(.*)$/s.exec(s);
    if (m) {
      const addressee = m[1].trim();
      let text = m[2];
      let msgId = null;
      const id = /\{([A-Za-z0-9]{1,5})(\}.*)?$/.exec(text);
      if (id) {
        msgId = id[1];
        text = text.slice(0, id.index);
      }
      const ack = /^(ack|rej)([A-Za-z0-9]{1,5})/.exec(text);
      out = { type: 'message', addressee, text: aprsText(text), msgId };
      if (ack) {
        out.ack = ack[1];
        out.msgId = ack[2];
      }
    }
  } else if (t === ';') {
    const m = /^;(.{9})([*_])(\d{6}[zh/])/.exec(s);
    if (m) out = positionReport(s, 18, 'object', { name: m[1].trim(), killed: m[2] === '_', timestamp: m[3] });
  } else if (t === ')') {
    const m = /^\)([^!_]{3,9})([!_])/.exec(s);
    if (m) out = positionReport(s, m[0].length, 'item', { name: m[1].trim(), killed: m[2] === '_' });
  } else if (t === '_') {
    if (/^_\d{8}/.test(s)) {
      const w = weatherOf(s.slice(9));
      if (w.weather) out = { type: 'weather', timestamp: s.slice(1, 9), weather: w.weather, comment: aprsText(w.rest).trim() };
    }
  }
  if (!out) {
    // APRS101 ch. 5: a '!' up to the 40th character (a TNC's beacon text first).
    const bang = s.indexOf('!');
    if (bang > 0 && bang <= 40) out = positionReport(s, bang + 1, 'position', { messaging: false });
  }
  return out ?? { type: 'raw', text: aprsText(s) };
}
