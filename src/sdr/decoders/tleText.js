// App code (not a port).
// NORAD two-line element sets as text (the CelesTrak / Space-Track "TLE"
// format description): the shape check SdrService.setDecoderTle applies
// before it stores or hands a TLE to a run.
// Light, in the engine chunk: no orbit maths here (src/sdr/sat/ does
// that, in the meteor Worker only).

/** The most text kept (bytes of UTF-8; the TLE format is ASCII). */
export const TLE_MAX_BYTES = 8192;
/** The most satellites in one text. */
export const TLE_MAX_SATS = 8;

/**
 * Trim, then check every element set: an optional name line (≤ 24
 * printable ASCII characters, not starting "1 " or "2 "; CelesTrak's
 * "0 " prefix is kept as text), then line 1 and line 2, each 69
 * characters, starting "1 " / "2 ", the same 5-digit catalogue number,
 * and the modulo-10 checksum in column 69 (digits count their value, '-'
 * counts 1, everything else 0). Blank lines between sets are allowed.
 * The shape is judged first (any malformed set: `shape`), then the
 * checksums (`checksum`); past TLE_MAX_BYTES `tooLong`, past
 * TLE_MAX_SATS `tooMany`.
 * @param {string} text
 * @returns {{ ok: true, count: number, text: string } | { ok: false, reason: 'shape'|'checksum'|'tooLong'|'tooMany' }}
 * `text` is the trimmed text with CRLF made LF (what is stored).
 */
export function checkTleText(text) {
  if (typeof text !== 'string') return { ok: false, reason: 'shape' };
  const clean = text.replace(/\r\n?/g, '\n').trim();
  if (utf8Length(clean) > TLE_MAX_BYTES) return { ok: false, reason: 'tooLong' };
  const lines = clean.split('\n').map(l => l.replace(/\s+$/, ''));
  let count = 0;
  let checksumBad = false;
  for (let i = 0; i < lines.length;) {
    if (lines[i] === '') {
      i += 1;
      continue;
    }
    let name = null;
    if (!/^[12] /.test(lines[i])) {
      name = lines[i].trim();
      i += 1;
    }
    const l1 = lines[i];
    const l2 = lines[i + 1];
    if (name !== null && (name.length === 0 || name.length > NAME_MAX || !PRINTABLE.test(name))) return { ok: false, reason: 'shape' };
    if (!isLine(l1, '1') || !isLine(l2, '2') || l1.slice(2, 7) !== l2.slice(2, 7) || !CATALOGUE.test(l1.slice(2, 7))) return { ok: false, reason: 'shape' };
    if (checksum(l1) !== Number(l1[68]) || checksum(l2) !== Number(l2[68])) checksumBad = true;
    count += 1;
    if (count > TLE_MAX_SATS) return { ok: false, reason: 'tooMany' };
    i += 2;
  }
  if (count === 0) return { ok: false, reason: 'shape' };
  if (checksumBad) return { ok: false, reason: 'checksum' };
  return { ok: true, count, text: clean };
}

const NAME_MAX = 24;
const PRINTABLE = /^[\x20-\x7e]+$/;
const CATALOGUE = /^[0-9]{5}$/;

const isLine = (line, n) => typeof line === 'string' && line.length === 69 && line[0] === n && line[1] === ' ' && PRINTABLE.test(line) && /[0-9]/.test(line[68]);

/** Columns 1–68: digits count their value, a minus sign counts 1, anything else 0; modulo 10. */
function checksum(line) {
  let sum = 0;
  for (let i = 0; i < 68; i++) {
    const c = line.charCodeAt(i);
    if (c >= 48 && c <= 57) sum += c - 48;
    else if (c === 45) sum += 1;
  }
  return sum % 10;
}

function utf8Length(text) {
  let n = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff) {
      n += 4;
      i += 1;
    } else n += 3;
  }
  return n;
}
