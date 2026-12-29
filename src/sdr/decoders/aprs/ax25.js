// App code (not a port).
// Follows: TAPR AX.25 v2.2 (§3.12 address field: six shifted ASCII octets
// and the SSID octet with its H/C and extension bits; §4.3.3.6 UI frames,
// control 0x03 with or without P/F; PID 0xF0 "no layer 3").
// The AX.25 layer of the APRS decoder:
// a frame without its FCS in, an object or null out. Pure.

const MAX_DIGIS = 8;

function readAddress(bytes, at) {
  let call = '';
  for (let i = 0; i < 6; i++) {
    const b = bytes[at + i];
    if (b & 1) return null; // the extension bit is only ever on the SSID octet
    const ch = b >> 1;
    if (ch === 0x20) continue;
    if (!((ch >= 0x30 && ch <= 0x39) || (ch >= 0x41 && ch <= 0x5a))) return null;
    if (call.length < i) return null; // a space inside the callsign
    call += String.fromCharCode(ch);
  }
  if (!call) return null;
  const s = bytes[at + 6];
  const ssid = (s >> 1) & 0x0f;
  return { call: ssid ? `${call}-${ssid}` : call, h: (s & 0x80) !== 0, last: (s & 1) === 1 };
}

/**
 * Parses an AX.25 UI frame (no FCS). Returns null for anything else
 * (I and S frames, other PIDs, broken address fields):
 *   { dst, src, path: [{ call, repeated }], info: string, header, text }
 * `text` is the monitor form "SRC>DST,DIGI*,DIGI:info", the last repeated
 * digipeater starred.
 */
export function parseAx25(bytes) {
  if (!bytes || bytes.length < 16) return null;
  const dst = readAddress(bytes, 0);
  const src = readAddress(bytes, 7);
  if (!dst || !src || dst.last) return null;
  const path = [];
  let at = 14;
  let last = src.last;
  while (!last) {
    if (path.length === MAX_DIGIS || at + 7 > bytes.length) return null;
    const digi = readAddress(bytes, at);
    if (!digi) return null;
    path.push({ call: digi.call, repeated: digi.h });
    last = digi.last;
    at += 7;
  }
  if (at + 2 > bytes.length) return null;
  if ((bytes[at] & ~0x10) !== 0x03 || bytes[at + 1] !== 0xf0) return null;
  let info = '';
  for (let i = at + 2; i < bytes.length; i++) info += String.fromCharCode(bytes[i]);
  let star = -1;
  path.forEach((p, i) => { if (p.repeated) star = i; });
  const via = path.map((p, i) => (i === star ? `${p.call}*` : p.call));
  const head = [dst.call, ...via].join(',');
  const header = `${src.call}>${head}`;
  return { dst: dst.call, src: src.call, path, info, header, text: `${header}:${info}` };
}
