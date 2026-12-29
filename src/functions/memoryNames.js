// Memory slot names, official firmware 2.42+.
// The wire facts, verified on a 2.42 radio:
//
//   `$`  prints `#NN,BAND,FREQ,MODE` plus `,NAME` when the slot has a name.
//   `#NN,BAND,FREQ,MODE,NAME\r` stores a name: up to 9 printable ASCII
//        characters (0x20-0x7e), commas and spaces included.
//   `#NN,BAND,FREQ,MODE\r` (no name field) KEEPS the stored name, and
//   `#NN,BAND,FREQ,MODE,\r` (bare comma) clears it. A slot cleared with
//   `#NN,VHF,0,FM\r` keeps its name hidden, and the next write without a name
//   brings it back; so from 2.42 every write states the name.
//   Before 2.42 anything after MODE is "Expected newline": never send one.
//
// Import-free: reachable from the plain-Node suite (scripts/test-devices.mjs).

export const MEMORY_NAME_MAX = 9;

const PRINTABLE_ASCII = /^[\x20-\x7e]*$/;

/**
 * @param {string} name
 * @returns {null|'tooLong'|'notAscii'} why the firmware would refuse it
 */
export function memoryNameError(name) {
  const value = typeof name === 'string' ? name : '';
  if (!PRINTABLE_ASCII.test(value)) return 'notAscii';
  if (value.length > MEMORY_NAME_MAX) return 'tooLong';
  return null;
}

// Latin letters with no Unicode decomposition to a base letter.
const FOLD = { ł: 'l', Ł: 'L', ø: 'o', Ø: 'O', ß: 'ss', æ: 'ae', Æ: 'AE', œ: 'oe', Œ: 'OE', đ: 'd', Đ: 'D', ı: 'i' };

/**
 * A station name (EiBi) made into a slot name the firmware accepts: accents
 * dropped, anything else outside printable ASCII removed, spaces collapsed,
 * cut to 9 characters. Empty when nothing usable is left.
 * @param {string|null|undefined} text
 * @returns {string}
 */
export function toMemoryName(text) {
  if (typeof text !== 'string') return '';
  const ascii = text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^\x20-\x7e]/g, ch => FOLD[ch] ?? ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return ascii.slice(0, MEMORY_NAME_MAX).trimEnd();
}

/**
 * The `#` command for one slot. A slot with no frequency is a clear.
 * `names`: the firmware takes names (2.42+); the name is then always stated,
 * empty meaning none.
 * @param {{slotNumber?: number, index?: number, band?: string, frequency?: number, mode?: string, name?: string}} slot
 * @param {{names?: boolean}} [options]
 * @returns {string}
 */
export function formatMemoryWrite(slot, { names = false } = {}) {
  const index = String(slot.slotNumber ?? slot.index).padStart(2, '0');
  const filled = slot.frequency > 0 && slot.band && slot.mode;
  const body = filled ? `#${index},${slot.band},${slot.frequency},${slot.mode}` : `#${index},VHF,0,FM`;
  if (!names) return `${body}\r`;
  return `${body},${filled ? (slot.name ?? '') : ''}\r`;
}
