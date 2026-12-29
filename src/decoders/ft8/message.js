// FT8 payload pack/unpack, ported from kgoba/ft8_lib ft8/message.c (MIT
// licence) — reduced to the message types this decoder supports:
//
//   * type 1 standard messages: "CQ CALL GRID", "CALL1 CALL2 R-08",
//     "CALL1 CALL2 RR73" … (incl. /R and /P suffixes, CQ modifiers)
//   * type 0.0 free text (13 chars of the 42-char alphabet)
//
// Hashed callsigns come out by name once a hash book (createHashBook) has
// heard the full call, else as "<...>". Type 4 (a nonstandard call in full)
// and 0.5 (telemetry) are decoded too, as ft8_lib's message.c does; types
// 0.1–0.4, 0.6, 3 and 5 are reported as unsupported. Pure functions — no
// browser deps.

const MAX22 = 4194304;
const NTOKENS = 2063592;
const MAXGRID4 = 32400;

// ---------------------------------------------------------------- hashes

const HASH_CHARS = ' 0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ/';
const HASH_MULTIPLIER = 47055833459n;
const U64 = (1n << 64n) - 1n;
const HASH_BOOK_SIZE = 1024;

/** ihashcall: a call's 22-bit hash (the 12-bit one is its top bits), or null for a character outside the table. */
export function callHash22(call) {
  if (call.length > 11) return null;
  let n = 0n;
  for (let i = 0; i < 11; i++) {
    const j = i < call.length ? HASH_CHARS.indexOf(call[i]) : 0;
    if (j < 0) return null;
    n = n * 38n + BigInt(j);
  }
  return Number(((HASH_MULTIPLIER * n) & U64) >> 42n);
}

/**
 * The calls heard so far, by their hashes (newest HASH_BOOK_SIZE). One book
 * per decoder run: a call heard in full names its hash in later messages.
 */
export function createHashBook() {
  const by22 = new Map();
  const by12 = new Map();
  return {
    learn(call) {
      const n22 = callHash22(call);
      if (n22 === null) return;
      by22.delete(n22);
      by22.set(n22, call);
      by12.set(n22 >> 10, call);
      if (by22.size > HASH_BOOK_SIZE) {
        const [oldest, name] = by22.entries().next().value;
        by22.delete(oldest);
        if (by12.get(oldest >> 10) === name) by12.delete(oldest >> 10);
      }
    },
    lookup22: n => by22.get(n) ?? null,
    lookup12: n => by12.get(n) ?? null,
    clear() {
      by22.clear();
      by12.clear();
    },
  };
}

// ---------------------------------------------------------------- helpers

const isDigit = c => c >= '0' && c <= '9';
const isLetter = c => c >= 'A' && c <= 'Z';

/** charn: index -> char for the "full" 42-char table used by free text */
function charnFull(c) {
  if (c === 0) return ' ';
  c -= 1;
  if (c < 10) return String.fromCharCode(48 + c);
  c -= 10;
  if (c < 26) return String.fromCharCode(65 + c);
  c -= 26;
  return '+-./?'[c] ?? '_';
}

/** nchar: char -> index for the "full" 42-char table used by free text */
function ncharFull(ch) {
  if (ch === ' ') return 0;
  if (isDigit(ch)) return 1 + (ch.charCodeAt(0) - 48);
  if (isLetter(ch)) return 11 + (ch.charCodeAt(0) - 65);
  const i = '+-./?'.indexOf(ch);
  return i >= 0 ? 37 + i : -1;
}

/**
 * Pack a standard basecall into a 28-bit-range integer, or -1.
 * @param {string} call Callsign without /P and /R suffix
 * @returns {number} Packed value or -1 when not a standard basecall
 */
function packBasecall(call) {
  if (call.length < 3 || call.length > 7) return -1;
  let c6;
  if (call.startsWith('3DA0') && call.length > 4 && call.length <= 7) {
    c6 = `3D0${call.slice(4)}`; // Swaziland workaround
  } else if (call.startsWith('3X') && isLetter(call[2]) && call.length <= 7) {
    c6 = `Q${call.slice(2)}`; // Guinea workaround
  } else if (isDigit(call[2] ?? '') && call.length <= 6) {
    c6 = call;
  } else if (isDigit(call[1] ?? '') && call.length <= 5) {
    c6 = ` ${call}`;
  } else {
    return -1;
  }
  c6 = c6.padEnd(6, ' ');
  const idx = (ch, table) => table.indexOf(ch);
  const T_AN_SP = ' 0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ'; // alphanum + space
  const T_AN = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const T_NUM = '0123456789';
  const T_LET_SP = ' ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const i0 = idx(c6[0], T_AN_SP);
  const i1 = idx(c6[1], T_AN);
  const i2 = idx(c6[2], T_NUM);
  const i3 = idx(c6[3], T_LET_SP);
  const i4 = idx(c6[4], T_LET_SP);
  const i5 = idx(c6[5], T_LET_SP);
  if (i0 < 0 || i1 < 0 || i2 < 0 || i3 < 0 || i4 < 0 || i5 < 0) return -1;
  return ((((i0 * 36 + i1) * 10 + i2) * 27 + i3) * 27 + i4) * 27 + i5;
}

/**
 * pack28: callsign/token -> 28-bit value + suffix flag, or null.
 * @param {string} call Token to pack
 * @returns {{n28: number, ip: number}|null} Packed value or null on error
 */
function pack28(call) {
  if (call === 'DE') return { n28: 0, ip: 0 };
  if (call === 'QRZ') return { n28: 1, ip: 0 };
  if (call === 'CQ') return { n28: 2, ip: 0 };
  if (call.startsWith('CQ ') && call.length < 8) {
    const mod = call.slice(3);
    if (/^\d{3}$/.test(mod)) return { n28: 3 + Number(mod), ip: 0 };
    if (/^[A-Z]{1,4}$/.test(mod)) {
      let m = 0;
      for (const ch of mod) m = 27 * m + (ch.charCodeAt(0) - 64);
      return { n28: 3 + 1000 + m, ip: 0 };
    }
    return null;
  }
  let ip = 0;
  let base = call;
  if (call.endsWith('/P') || call.endsWith('/R')) {
    ip = 1;
    base = call.slice(0, -2);
  }
  const n = packBasecall(base);
  if (n >= 0) return { n28: NTOKENS + MAX22 + n, ip };
  return null; // nonstandard callsigns would need the 22-bit hash path
}

/**
 * unpack28: 28-bit value (+ suffix flag and message type) -> text.
 * @param {number} n28 28-bit field
 * @param {number} ip Suffix flag bit
 * @param {number} i3 Message type (1 or 2)
 * @param {object} [hashes] Hash book (createHashBook)
 * @returns {string|null} Callsign / token, or null on error
 */
function unpack28(n28, ip, i3, hashes) {
  if (n28 < NTOKENS) {
    if (n28 === 0) return 'DE';
    if (n28 === 1) return 'QRZ';
    if (n28 === 2) return 'CQ';
    if (n28 <= 1002) return `CQ ${String(n28 - 3).padStart(3, '0')}`;
    if (n28 <= 532443) {
      let n = n28 - 1003;
      let s = '';
      for (let i = 0; i < 4; i++) {
        const v = n % 27;
        s = (v === 0 ? ' ' : String.fromCharCode(64 + v)) + s;
        n = Math.floor(n / 27);
      }
      return `CQ ${s.trim()}`;
    }
    return null;
  }
  let n = n28 - NTOKENS;
  if (n < MAX22) {
    const heard = hashes?.lookup22(n);
    return heard ? `<${heard}>` : '<...>';
  }
  n -= MAX22;

  const T_AN_SP = ' 0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const T_AN = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const T_LET_SP = ' ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const c = new Array(6);
  c[5] = T_LET_SP[n % 27]; n = Math.floor(n / 27);
  c[4] = T_LET_SP[n % 27]; n = Math.floor(n / 27);
  c[3] = T_LET_SP[n % 27]; n = Math.floor(n / 27);
  c[2] = String(n % 10); n = Math.floor(n / 10);
  c[1] = T_AN[n % 36]; n = Math.floor(n / 36);
  c[0] = T_AN_SP[n % 37];
  let call = c.join('');
  if (call.startsWith('3D0') && call[3] !== ' ') call = `3DA0${call.slice(3)}`;
  else if (call[0] === 'Q' && isLetter(call[1])) call = `3X${call.slice(1)}`;
  call = call.trim();
  if (call.length < 3) return null;
  if (ip) {
    if (i3 === 1) call += '/R';
    else if (i3 === 2) call += '/P';
    else return null;
  }
  if (hashes) {
    hashes.learn(call);
    if (ip) hashes.learn(call.slice(0, -2));
  }
  return call;
}

/**
 * packgrid: extra token -> 15-bit grid field + ir flag.
 * @param {string} extra Grid, report, RRR/RR73/73 or empty
 * @returns {{igrid4: number, ir: number}|null} Packed field or null on error
 */
function packgrid(extra) {
  if (!extra) return { igrid4: MAXGRID4 + 1, ir: 0 };
  if (extra === 'RRR') return { igrid4: MAXGRID4 + 2, ir: 0 };
  if (extra === 'RR73') return { igrid4: MAXGRID4 + 3, ir: 0 };
  if (extra === '73') return { igrid4: MAXGRID4 + 4, ir: 0 };
  if (/^[A-R]{2}\d{2}$/.test(extra)) {
    const g = ((extra.charCodeAt(0) - 65) * 18 + (extra.charCodeAt(1) - 65)) * 100
      + Number(extra.slice(2));
    return { igrid4: g, ir: 0 };
  }
  const m = extra.match(/^(R)?([+-]\d{1,2})$/);
  if (m) {
    const dd = Number(m[2]);
    return { igrid4: MAXGRID4 + 35 + dd, ir: m[1] ? 1 : 0 };
  }
  return null;
}

/**
 * unpackgrid: 15-bit grid field + ir flag -> extra token text.
 * @param {number} igrid4 Grid field
 * @param {number} ir R-prefix flag
 * @returns {string|null} Token text (may be empty), or null on error
 */
function unpackgrid(igrid4, ir) {
  if (igrid4 <= MAXGRID4) {
    let n = igrid4;
    const d1 = n % 10; n = Math.floor(n / 10);
    const d0 = n % 10; n = Math.floor(n / 10);
    const l1 = n % 18; n = Math.floor(n / 18);
    const l0 = n % 18;
    const grid = String.fromCharCode(65 + l0) + String.fromCharCode(65 + l1) + d0 + d1;
    return ir ? `R ${grid}` : grid;
  }
  const irpt = igrid4 - MAXGRID4;
  if (irpt === 1) return '';
  if (irpt === 2) return 'RRR';
  if (irpt === 3) return 'RR73';
  if (irpt === 4) return '73';
  const dd = irpt - 35;
  const rpt = (dd >= 0 ? '+' : '-') + String(Math.abs(dd)).padStart(2, '0');
  return ir ? `R${rpt}` : rpt;
}

// ---------------------------------------------------------------- public

/**
 * Pack a message string into a 77-bit payload (10 bytes).
 * Tries the standard type-1 form first, then falls back to free text.
 * @param {string} text Message text (max 13 chars for free text fallback)
 * @returns {Uint8Array|null} 10-byte payload, or null if unencodable
 */
export function packMessage(text) {
  const msg = text.trim().toUpperCase().replace(/\s+/g, ' ');
  const std = packStandard(msg);
  if (std) return std;
  return packFreeText(msg);
}

/** @private */
function packStandard(msg) {
  let callTo;
  let rest;
  if (msg.startsWith('CQ ')) {
    // "CQ XX(X(X)) CALL ..." — CQ modifier is part of the first token
    const m = msg.match(/^CQ (\d{3}|[A-Z]{1,4}) (.+)$/);
    if (m && pack28(`CQ ${m[1]}`)) {
      callTo = `CQ ${m[1]}`;
      rest = m[2];
    } else {
      callTo = 'CQ';
      rest = msg.slice(3);
    }
  } else {
    const sp = msg.indexOf(' ');
    if (sp < 0) return null;
    callTo = msg.slice(0, sp);
    rest = msg.slice(sp + 1);
  }
  const tokens = rest.split(' ');
  if (tokens.length < 1 || tokens.length > 2) return null;
  const callDe = tokens[0];
  const extra = tokens[1] ?? '';

  const a = pack28(callTo);
  const b = pack28(callDe);
  if (!a || !b) return null;
  const g = packgrid(extra);
  if (!g) return null;

  let i3 = 1;
  if (callTo.endsWith('/P') || callDe.endsWith('/P')) i3 = 2;

  const n29a = a.n28 * 2 + a.ip;
  const n29b = b.n28 * 2 + b.ip;
  const igrid = g.igrid4 | (g.ir ? 0x8000 : 0);

  // (28+1) + (28+1) + (1+15) + 3 = 77 bits
  const p = new Uint8Array(10);
  p[0] = (n29a / 2 ** 21) & 0xff;
  p[1] = (n29a / 2 ** 13) & 0xff;
  p[2] = (n29a / 2 ** 5) & 0xff;
  p[3] = ((n29a * 8) & 0xff) | ((n29b / 2 ** 26) & 0x07);
  p[4] = (n29b / 2 ** 18) & 0xff;
  p[5] = (n29b / 2 ** 10) & 0xff;
  p[6] = (n29b / 2 ** 2) & 0xff;
  p[7] = ((n29b * 64) & 0xff) | ((igrid >> 10) & 0x3f);
  p[8] = (igrid >> 2) & 0xff;
  p[9] = ((igrid << 6) & 0xff) | (i3 << 3);
  return p;
}

/** @private */
function packFreeText(msg) {
  if (msg.length > 13) return null;
  const b71 = new Uint8Array(9);
  for (let idx = 0; idx < 13; idx++) {
    const ch = idx < msg.length ? msg[idx] : ' ';
    const cid = ncharFull(ch);
    if (cid < 0) return null;
    let rem = cid;
    for (let i = 8; i >= 0; i--) {
      rem += b71[i] * 42;
      b71[i] = rem & 0xff;
      rem >>= 8;
    }
  }
  // Left-shift by one bit into the 77-bit payload; i3.n3 = 0.0
  const p = new Uint8Array(10);
  let carry = 0;
  for (let i = 8; i >= 0; i--) {
    p[i] = ((b71[i] << 1) | (carry >> 7)) & 0xff;
    carry = b71[i] & 0x80;
  }
  p[9] = 0;
  return p;
}

/**
 * Unpack a 77-bit payload into message text.
 * @param {Uint8Array} payload 10 bytes holding 77 bits
 * @param {object} [hashes] Hash book (createHashBook): names hashed calls and learns full ones
 * @returns {{text: string, type: string}|null} Decoded message, or null
 */
export function unpackMessage(payload, hashes) {
  const i3 = (payload[9] >> 3) & 0x07;
  if (i3 === 1 || i3 === 2) return unpackStandard(payload, i3, hashes);
  if (i3 === 4) return unpackNonstandard(payload, hashes);
  if (i3 === 0) {
    const n3 = ((payload[8] << 2) & 0x04) | ((payload[9] >> 6) & 0x03);
    if (n3 === 0) return unpackFreeText(payload);
    if (n3 === 5) return unpackTelemetry(payload);
    return { text: `<unsupported type 0.${n3}>`, type: 'unsupported' };
  }
  return { text: `<unsupported type ${i3}>`, type: 'unsupported' };
}

/** @private */
function unpackStandard(p, i3, hashes) {
  const n29a = p[0] * 2 ** 21 + p[1] * 2 ** 13 + p[2] * 2 ** 5 + (p[3] >> 3);
  const n29b = (p[3] & 0x07) * 2 ** 26 + p[4] * 2 ** 18 + p[5] * 2 ** 10
    + p[6] * 2 ** 2 + (p[7] >> 6);
  const ir = (p[7] & 0x20) >> 5;
  const igrid4 = ((p[7] & 0x1f) << 10) | (p[8] << 2) | (p[9] >> 6);

  const callTo = unpack28(Math.floor(n29a / 2), n29a & 1, i3, hashes);
  const callDe = unpack28(Math.floor(n29b / 2), n29b & 1, i3, hashes);
  if (callTo == null || callDe == null) return null;
  const extra = unpackgrid(igrid4, ir);
  if (extra == null) return null;
  const text = extra ? `${callTo} ${callDe} ${extra}` : `${callTo} ${callDe}`;
  return { text, type: 'standard' };
}

/** @private Type 4: n12, c58, iflip, nrpt, icq, i3 (ft8_lib's ftx_message_decode_nonstd). */
function unpackNonstandard(p, hashes) {
  const n12 = (p[0] << 4) | (p[1] >> 4);
  let c58 = BigInt(p[1] & 0x0f);
  for (let i = 2; i < 8; i++) c58 = (c58 << 8n) | BigInt(p[i]);
  c58 = (c58 << 6n) | BigInt(p[8] >> 2);
  const iflip = (p[8] >> 1) & 1;
  const nrpt = ((p[8] & 1) << 1) | (p[9] >> 7);
  const icq = (p[9] >> 6) & 1;
  const chars = new Array(11);
  for (let i = 10; i >= 0; i--) {
    chars[i] = HASH_CHARS[Number(c58 % 38n)];
    c58 /= 38n;
  }
  const full = chars.join('').trim();
  if (full.length < 3) return null;
  hashes?.learn(full);
  const heard = hashes?.lookup12(n12);
  const hashed = heard ? `<${heard}>` : '<...>';
  if (icq) return { text: `CQ ${full}`, type: 'nonstandard' };
  const [first, second] = iflip ? [full, hashed] : [hashed, full];
  const extra = ['', ' RRR', ' RR73', ' 73'][nrpt];
  return { text: `${first} ${second}${extra}`, type: 'nonstandard' };
}

/** @private Type 0.5: 71 bits of telemetry, right-aligned, as hex. */
function unpackTelemetry(p) {
  let carry = 0;
  let hex = '';
  for (let i = 0; i < 9; i++) {
    const b = ((carry << 7) | (p[i] >> 1)) & 0xff;
    carry = p[i] & 1;
    hex += b.toString(16).padStart(2, '0');
  }
  return { text: hex.toUpperCase(), type: 'telemetry' };
}

/** @private */
function unpackFreeText(p) {
  // Right-shift payload by one bit into b71
  const b71 = new Uint8Array(9);
  let carry = 0;
  for (let i = 0; i < 9; i++) {
    b71[i] = ((carry << 7) | (p[i] >> 1)) & 0xff;
    carry = p[i] & 0x01;
  }
  const chars = new Array(13);
  for (let idx = 12; idx >= 0; idx--) {
    let rem = 0;
    for (let i = 0; i < 9; i++) {
      rem = (rem << 8) | b71[i];
      b71[i] = Math.floor(rem / 42);
      rem %= 42;
    }
    chars[idx] = charnFull(rem);
  }
  return { text: chars.join('').trim(), type: 'free' };
}
