// Clean-room implementation of POCSAG decoding, written
// from a specification built on ITU-R M.584-2
// and textbooks. No GPL/LGPL decoder source was consulted.
// Codeword classes and message text: the
// sync and idle codewords, the numeric table (4 bits, LSB first, 5 a
// codeword) and 7-bit alpha (LSB first, packed across codewords), the
// spec's cleaning and auto-content rules.

export const SYNC_CODEWORD = 0x7cd215d8;
export const SYNC_INVERTED = 0x832dea27;
export const IDLE_CODEWORD = 0x7a89c197;
/** The idle codeword's information part. */
export const IDLE_INFO = 0x0f5138;
export const FUNCTION_LETTERS = 'ABCD';
/** A message stops after this many message codewords (truncated). */
export const MAX_MESSAGE_CODEWORDS = 80;

// The numeric table, with the spec's characters for 1010 and the brackets.
const NUMERIC = '0123456789*U -][';

/** Numeric text from 20-bit blocks (bits in transmission order, MSB of each block first), trailing spaces trimmed. */
export function numericText(blocks) {
  let out = '';
  for (const block of blocks) {
    for (let c = 0; c < 5; c++) {
      let v = 0;
      for (let i = 0; i < 4; i++) v |= ((block >>> (19 - (c * 4 + i))) & 1) << i;
      out += NUMERIC[v];
    }
  }
  return out.replace(/ +$/, '');
}

/** The 7-bit characters of 20-bit blocks (LSB first, across block edges); a partial tail is dropped. */
export function alphaCodes(blocks) {
  const codes = [];
  let v = 0;
  let k = 0;
  for (const block of blocks) {
    for (let i = 19; i >= 0; i--) {
      v |= ((block >>> i) & 1) << k;
      if (++k === 7) {
        codes.push(v);
        v = 0;
        k = 0;
      }
    }
  }
  return codes;
}

const isEnd = c => c === 0x00 || c === 0x04 || c === 0x03;

/** Stop at NUL / EOT / ETX, LF a line break, CR and other controls dropped. */
export function alphaText(blocks) {
  let out = '';
  for (const c of alphaCodes(blocks)) {
    if (isEnd(c)) break;
    if (c === 0x0a) out += '\n';
    else if (c >= 0x20 && c <= 0x7e) out += String.fromCharCode(c);
  }
  return out;
}

/** Auto content (functions 1 and 2): alpha when ≥ 2 characters before the end mark are all printable (or LF / CR). */
export function looksAlpha(blocks) {
  let n = 0;
  for (const c of alphaCodes(blocks)) {
    if (isEnd(c)) break;
    if (!((c >= 0x20 && c <= 0x7e) || c === 0x0a || c === 0x0d)) return false;
    n += 1;
  }
  return n >= 2;
}

/** The kind and text of a message: `content` is 'auto' | 'numeric' | 'alpha'. */
export function messageText(func, blocks, content = 'auto') {
  if (blocks.length === 0) return { kind: 'tone', text: '' };
  let alpha;
  if (content === 'numeric') alpha = false;
  else if (content === 'alpha') alpha = true;
  else if (func === 0) alpha = false;
  else if (func === 3) alpha = true;
  else alpha = looksAlpha(blocks);
  return alpha ? { kind: 'alpha', text: alphaText(blocks) } : { kind: 'numeric', text: numericText(blocks) };
}
