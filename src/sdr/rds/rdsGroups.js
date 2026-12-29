// App code, first written in the author's webusb_rtlsdr prototype (unpublished).
// What changed in the port: the prototype's composite front end is replaced
// (rdsDemod.js), groups 0A AF, 1A ECC and 14A/14B EON, the DI bits by name,
// the G0 character table and the two-group PI confirmation are new, sync
// needs two consecutive good blocks instead of one, the C/C′ offset must
// agree with the group's version bit, nothing logs, and the event target
// became plain state read through state(). TypeScript types became JSDoc.
//
// The data-link layer of IEC 62106: a 26-bit block is 16 data bits and a
// 10-bit checkword (the data's remainder modulo g(x), XOR the offset word
// of the block's position). A group is four blocks A, B, C (C′ in version-B
// groups), D. No error correction: a block whose syndrome is not zero is
// dropped, and a group is decoded only when all four blocks arrived good,
// so a flipped bit can never write a character.

import { BIT_RATE, GENERATOR, OFFSET_WORDS, eccCountryIso, g0Char } from './rdsTables.js';

const BLOCK_MASK = 0x3ffffff; // 26 bits
const EXPECTED = ['A', 'B', 'C', 'D'];
/** Consecutive bad blocks after which sync is given up (the prototype's 10). */
const MAX_ERROR_RUN = 10;
const QUALITY_BLOCKS = 20;
const RATE_WINDOW_BITS = 5 * BIT_RATE; // groupsPerSec looks back 5 s of bits
const MAX_AF = 25; // AF method A lists at most 25 frequencies
const MAX_EON = 64;

/**
 * GF(2) remainder of the whole 26-bit block modulo g(x), with the offset
 * word removed: zero means a valid block at that position.
 * @param {number} block 26 bits
 * @param {number} offset 10-bit offset word
 */
function calculateSyndrome(block, offset) {
  let reg = block;
  for (let i = 25; i >= 10; i--) {
    if ((reg >> i) & 1) reg ^= GENERATOR << (i - 10);
  }
  return (reg ^ offset) & 0x3ff;
}

/**
 * The position a block's checkword fits while hunting for sync: 0–3 for
 * A, B, C, D, 4 for C′ (position 2 of a version-B group), -1 for none. The
 * five offset words differ, so at most one fits.
 * @param {number} block 26 bits
 */
function offsetOf(block) {
  const syndrome = calculateSyndrome(block, 0);
  if (syndrome === OFFSET_WORDS.A) return 0;
  if (syndrome === OFFSET_WORDS.B) return 1;
  if (syndrome === OFFSET_WORDS.C) return 2;
  if (syndrome === OFFSET_WORDS.D) return 3;
  if (syndrome === OFFSET_WORDS.Cp) return 4;
  return -1;
}
const positionOf = match => (match === 4 ? 2 : match);

const hex = (value, digits) => value.toString(16).toUpperCase().padStart(digits, '0');

/**
 * @typedef {Object} RdsGroupsState
 * Everything an RdsSnapshot carries except `region` and `pllLocked`, which
 * the front end and the caller know; `qualityPct` here is not yet scaled
 * by the carrier lock.
 * @property {string|null} pi
 * @property {string} ps
 * @property {number|null} ptyCode
 * @property {boolean} tp
 * @property {boolean} ta
 * @property {boolean|null} music
 * @property {string} rt
 * @property {string|null} clockUtc
 * @property {number[]} af
 * @property {boolean|null} stereo
 * @property {boolean|null} dynamicPty
 * @property {string|null} ecc
 * @property {string|null} eccIso
 * @property {number} eonLinked
 * @property {number} qualityPct
 * @property {number} groupsPerSec
 * @property {boolean} synced
 */

/**
 * The bit-to-group layer: feed it the differentially decoded data bits.
 * @returns {{ pushBit: (bit: number) => void, state: () => RdsGroupsState, reset: () => void }}
 */
export function createRdsGroups() {
  // --- block sync ---------------------------------------------------------
  let register = 0; // the last 26 bits, newest in bit 0
  let filled = 0; // valid bits in the register (0–26) while hunting for sync
  let synced = false;
  let blockIndex = 0; // position (0–3) of the next block once synced
  let blockBits = 0; // bits of the current block received once synced
  let errorRun = 0;
  let unsyncedBits = 0;
  // While hunting: what the window ending at each of the last 26 bits fit
  // (offsetOf), and its data, indexed by bit count modulo 26, so the entry
  // read before it is overwritten is the window exactly one block back.
  const huntMatch = new Int8Array(26).fill(-1);
  const huntData = new Int32Array(26);
  /** @type {(number|null)[]} */
  let groupBlocks = [null, null, null, null];
  let thirdIsPrime = false;

  // --- signal statistics --------------------------------------------------
  const history = new Uint8Array(QUALITY_BLOCKS); // 1 = good block
  let historyAt = 0;
  let goodInHistory = 0;
  let bitCount = 0;
  /** @type {number[]} bit index at which each recent good group completed */
  let groupTimes = [];

  // --- the station --------------------------------------------------------
  /** @type {number|null} */
  let confirmedPi = null;
  /** @type {number[]|null} [a, b, c, d] of a good group not yet confirmed */
  let pending = null;
  let ps;
  let rt;
  let rtAb;
  let ptyCode;
  let tp;
  let ta;
  let music;
  let clockUtc;
  let af;
  let afSkipNext;
  let diBits;
  let diKnown;
  let ecc;
  let eon;

  function clearStation() {
    ps = new Array(8).fill(' ');
    rt = new Array(64).fill(' ');
    rtAb = null;
    ptyCode = null;
    tp = false;
    ta = false;
    music = null;
    clockUtc = null;
    af = [];
    afSkipNext = false;
    diBits = 0;
    diKnown = 0;
    ecc = null;
    eon = new Set();
  }

  function reset() {
    register = 0;
    filled = 0;
    synced = false;
    blockIndex = 0;
    blockBits = 0;
    errorRun = 0;
    unsyncedBits = 0;
    huntMatch.fill(-1);
    groupBlocks = [null, null, null, null];
    thirdIsPrime = false;
    history.fill(0);
    historyAt = 0;
    goodInHistory = 0;
    bitCount = 0;
    groupTimes = [];
    confirmedPi = null;
    pending = null;
    clearStation();
  }

  function recordBlock(good) {
    goodInHistory += (good ? 1 : 0) - history[historyAt];
    history[historyAt] = good ? 1 : 0;
    historyAt = (historyAt + 1) % QUALITY_BLOCKS;
  }

  function processBit(bit) {
    bitCount += 1;
    register = ((register << 1) | (bit & 1)) & BLOCK_MASK;

    if (synced) {
      // Exactly 26 fresh bits per block once synced.
      blockBits += 1;
      if (blockBits === 26) {
        blockBits = 0;
        processBlock(register);
      }
      return;
    }

    // Hunting: every 26 bits without sync count as one bad block, so the
    // quality falls to zero on noise instead of freezing at its last value.
    unsyncedBits += 1;
    if (unsyncedBits === 26) {
      unsyncedBits = 0;
      recordBlock(false);
    }
    if (filled < 26) filled += 1;
    const slot = bitCount % 26;
    if (filled === 26) trySync(register, slot);
    else huntMatch[slot] = -1;
  }

  // Sync needs two good blocks in a row: a window that fits one offset word
  // and the window 26 bits before it fitting the previous position. One
  // block alone (the prototype's rule) fits by chance in about one window of
  // 200 on noise (5 offset words in 1024 syndromes), and a wrong boundary
  // then costs eleven bad blocks before the hunt resumes; a fitting pair by
  // chance is about 1 in 175 000 (5/1024 × 1.2/1024).
  function trySync(block, slot) {
    const match = offsetOf(block);
    const before = huntMatch[slot];
    const beforeData = huntData[slot];
    huntMatch[slot] = match;
    huntData[slot] = block >>> 10;
    if (match < 0 || before < 0) return;
    const position = positionOf(match);
    const previous = positionOf(before);
    if (previous !== (position + 3) % 4) return;

    synced = true;
    errorRun = 0;
    unsyncedBits = 0;
    blockBits = 0;
    huntMatch.fill(-1);
    groupBlocks = [null, null, null, null];
    // The earlier block opens the group unless it closed the one before (D, A).
    if (position !== 0) {
      groupBlocks[previous] = beforeData;
      if (previous === 2) thirdIsPrime = before === 4;
    }
    blockIndex = position;
    processBlock(block);
  }

  function processBlock(block) {
    let good = calculateSyndrome(block, OFFSET_WORDS[EXPECTED[blockIndex]]) === 0;
    let prime = false;
    if (!good && blockIndex === 2) {
      good = calculateSyndrome(block, OFFSET_WORDS.Cp) === 0;
      prime = good;
    }

    recordBlock(good);
    if (good) {
      errorRun = 0;
      groupBlocks[blockIndex] = block >>> 10;
      if (blockIndex === 2) thirdIsPrime = prime;
      if (blockIndex === 3 && groupBlocks.every(b => b !== null)) {
        decodeGroup(groupBlocks[0], groupBlocks[1], groupBlocks[2], groupBlocks[3], thirdIsPrime);
      }
    } else {
      groupBlocks[blockIndex] = null;
      // A lost group breaks the AF list's sequence: a 250 seen before it no
      // longer says anything about the next code that arrives.
      afSkipNext = false;
      errorRun += 1;
      if (errorRun > MAX_ERROR_RUN) {
        synced = false;
        errorRun = 0;
        filled = 0;
        unsyncedBits = 0;
        huntMatch.fill(-1);
      }
    }

    blockIndex = (blockIndex + 1) % 4;
    // A wrapped group must not leave its blocks behind for the next one.
    if (blockIndex === 0) groupBlocks = [null, null, null, null];
  }

  function decodeGroup(a, b, c, d, cPrime) {
    // Version A carries offset C in the third block, version B carries C′;
    // a group where the two disagree is corrupt, whatever its checkwords say.
    const versionB = ((b >> 11) & 1) === 1;
    if (versionB !== cPrime) {
      afSkipNext = false; // a lost group, as in processBlock
      return;
    }

    groupTimes.push(bitCount);
    const group = [a, b, c, d];

    // PI confirmation: two consecutive good groups must carry the same PI
    // before anything reaches the state. The first of the two is held and
    // applied once the second confirms it, so no segment is lost.
    if (a === confirmedPi) {
      pending = null;
      applyGroup(group);
      return;
    }
    if (pending && pending[0] === a) {
      // Two groups agree on a PI that is not the confirmed one: a first
      // station, or a different one on this frequency (forget the old).
      if (confirmedPi !== null) clearStation();
      confirmedPi = a;
      applyGroup(pending);
      pending = null;
      applyGroup(group);
      return;
    }
    pending = group;
  }

  function applyGroup([, b, c, d]) {
    const type = (b >> 12) & 0xf;
    const versionB = (b >> 11) & 1;
    tp = ((b >> 10) & 1) === 1;
    ptyCode = (b >> 5) & 0x1f;

    switch (type) {
      case 0:
        decodeGroup0(b, c, d, versionB);
        break;
      case 1:
        if (versionB === 0) decodeGroup1A(c);
        break;
      case 2:
        decodeGroup2(b, c, d, versionB);
        break;
      case 4:
        if (versionB === 0) decodeGroup4A(b, c, d);
        break;
      case 14:
        decodeGroup14(d);
        break;
      default:
        break;
    }
  }

  function decodeGroup0(b, c, d, versionB) {
    ta = ((b >> 4) & 1) === 1;
    music = ((b >> 3) & 1) === 1;
    // DI: segment 0 carries d3 (dynamic PTY), 1 d2, 2 d1, 3 d0 (stereo).
    const segment = b & 0x3;
    const diBit = 3 - segment;
    diBits = (diBits & ~(1 << diBit)) | (((b >> 2) & 1) << diBit);
    diKnown |= 1 << diBit;

    // G0 characters; a byte with none (the control range) keeps what the
    // position held.
    const c1 = g0Char((d >> 8) & 0xff);
    const c2 = g0Char(d & 0xff);
    if (c1) ps[segment * 2] = c1;
    if (c2) ps[segment * 2 + 1] = c2;

    // 0A block C: two AF codes. 0B repeats the PI there instead.
    if (versionB === 0) {
      addAfCode((c >> 8) & 0xff);
      addAfCode(c & 0xff);
    }
  }

  // AF codes (method A and B lists alike, collected as a set): 1–204 are
  // 87.6–107.9 MHz in 100 kHz steps, 224–249 count the list, 205 is filler,
  // 250 says the next code is an LF/MF frequency (not read here, and not
  // misread as VHF), 0 and 251–255 are unassigned.
  function addAfCode(code) {
    if (afSkipNext) {
      afSkipNext = false;
      return;
    }
    if (code === 250) {
      afSkipNext = true;
      return;
    }
    if (code < 1 || code > 204) return;
    const mhz = (875 + code) / 10;
    if (af.includes(mhz) || af.length >= MAX_AF) return;
    af.push(mhz);
    af.sort((x, y) => x - y);
  }

  function decodeGroup1A(c) {
    // Block C: LA, a 3-bit variant code, then (variant 0) paging + ECC.
    if (((c >> 12) & 0x7) !== 0) return;
    const code = c & 0xff;
    if (code !== 0) ecc = code;
  }

  function decodeGroup2(b, c, d, versionB) {
    const ab = (b >> 4) & 1;
    const segment = b & 0xf;
    if (rtAb !== null && ab !== rtAb) rt = new Array(64).fill(' ');
    rtAb = ab;

    const put = (pos, code) => {
      if (code === 0x0d) {
        rt[pos] = '\r'; // the end of the message
        return;
      }
      const char = g0Char(code);
      if (char) rt[pos] = char;
    };
    if (versionB === 0) {
      const pos = segment * 4;
      put(pos, (c >> 8) & 0xff);
      put(pos + 1, c & 0xff);
      put(pos + 2, (d >> 8) & 0xff);
      put(pos + 3, d & 0xff);
    } else {
      // 2B: 32 characters at most, two per group in block D.
      const pos = segment * 2;
      put(pos, (d >> 8) & 0xff);
      put(pos + 1, d & 0xff);
    }
  }

  function decodeGroup4A(b, c, d) {
    // Block B's low two bits + block C's top 15 are the MJD; zero = no clock set.
    const mjd = ((b & 0x3) << 15) | (c >> 1);
    const hour = ((c & 0x1) << 4) | (d >> 12);
    const minute = (d >> 6) & 0x3f;
    if (mjd === 0 || hour > 23 || minute > 59) return;
    clockUtc = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
  }

  function decodeGroup14(d) {
    // 14A and 14B both carry PI(ON), the other network's PI, in block D.
    if (d === 0 || d === confirmedPi || eon.size >= MAX_EON) return;
    eon.add(d);
  }

  function groupsPerSec() {
    const from = bitCount - RATE_WINDOW_BITS;
    let drop = 0;
    while (drop < groupTimes.length && groupTimes[drop] <= from) drop += 1;
    if (drop) groupTimes = groupTimes.slice(drop);
    // Over the last 5 s, or over what has been heard when that is shorter.
    const seconds = Math.min(5, Math.max(1, bitCount / BIT_RATE));
    return Math.round((groupTimes.length / seconds) * 10) / 10;
  }

  /** @returns {RdsGroupsState} */
  function state() {
    const rtText = rt.join('');
    const end = rtText.indexOf('\r');
    return {
      pi: confirmedPi === null ? null : hex(confirmedPi, 4),
      ps: ps.join(''),
      ptyCode,
      tp,
      ta,
      music,
      rt: (end === -1 ? rtText : rtText.slice(0, end)).trim(),
      clockUtc,
      af: af.slice(),
      stereo: diKnown & 1 ? (diBits & 1) === 1 : null,
      dynamicPty: diKnown & 8 ? (diBits & 8) === 8 : null,
      ecc: ecc === null ? null : hex(ecc, 2),
      eccIso: ecc === null || confirmedPi === null ? null : eccCountryIso(ecc, confirmedPi >> 12),
      eonLinked: eon.size,
      qualityPct: Math.round((goodInHistory / QUALITY_BLOCKS) * 100),
      groupsPerSec: groupsPerSec(),
      synced,
    };
  }

  reset();
  return { pushBit: processBit, state, reset };
}
