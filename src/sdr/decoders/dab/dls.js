// Ported from williamyang98/DAB-Radio (MIT licence) src/dab/pad/pad_dynamic_label.cpp, src/dab/pad/pad_dynamic_label.h, src/dab/pad/pad_dynamic_label_assembler.cpp, src/dab/pad/pad_dynamic_label_assembler.h, src/dab/pad/pad_data_group.cpp, src/dab/pad/pad_data_group.h.
// Copyright (c) 2022 William Yang
// Modified by Grzegorz Zając for ATS Mini Controller (2026): C++ to JS; the data group buffer (pad_data_group) inlined as a fixed 20-byte buffer; the CRC by the app's own dab/crc.js; labels decoded by dab/tables.js's decodeCharset; observers replaced by two callbacks (the clear command passed on as 'clear'; the DL Plus command 0b1000 ignored, as upstream); logging dropped.
// ETSI EN 300 401 §7.4.5.2: the dynamic label's X-PAD data groups (a
// 2-byte prefix: toggle, first/last, C flag, length or command, then the
// charset or segment number; up to 16 characters; CRC-16, complemented),
// up to 8 segments of one label of at most 128 bytes.

import { crc16Ok } from './crc.js';
import { decodeCharset } from './tables.js';

const HEADER = 2;
const CRC = 2;
const MAX_SEGMENT = 16;
const MAX_SEGMENTS = 8;
const STATE = Object.freeze({ WAIT_START: 0, READ_LENGTH: 1, READ_DATA: 2 });

/** The label assembler: segments by number, joined once every one up to the last is in. */
function createAssembler() {
  const unordered = new Uint8Array(MAX_SEGMENT * MAX_SEGMENTS);
  const lengths = new Uint8Array(MAX_SEGMENTS);
  let required = 0;
  let charset = 0;
  let changed = true;
  let ordered = new Uint8Array(0);

  function combine() {
    if (required === 0) return false;
    let n = 0;
    for (let i = 0; i < required; i++) {
      if (lengths[i] === 0) return false;
      n += lengths[i];
    }
    ordered = new Uint8Array(n);
    let at = 0;
    for (let i = 0; i < required; i++) {
      ordered.set(unordered.subarray(i * MAX_SEGMENT, i * MAX_SEGMENT + lengths[i]), at);
      at += lengths[i];
    }
    return true;
  }

  return {
    reset() {
      charset = 0;
      required = 0;
      changed = true;
      lengths.fill(0);
    },
    /** True when this segment completed (or changed) the label. */
    update(data, segNum) {
      if (segNum >= MAX_SEGMENTS) return false;
      const length = data.length;
      if (length < 1 || length > MAX_SEGMENT) return false;
      const ref = unordered.subarray(segNum * MAX_SEGMENT, segNum * MAX_SEGMENT + length);
      let differs = lengths[segNum] !== length;
      for (let i = 0; i < length && !differs; i++) if (ref[i] !== data[i]) differs = true;
      ref.set(data);
      lengths[segNum] = length;
      changed = changed || differs;
      if (changed && combine()) {
        changed = false;
        return true;
      }
      return false;
    },
    setTotal(n) {
      if (required !== n) changed = true;
      required = n;
    },
    setCharset(c) {
      if (charset !== c) changed = true;
      charset = c;
    },
    get charset() {
      return charset;
    },
    get bytes() {
      return ordered;
    },
  };
}

/**
 * The dynamic label decoder. process(isStart, bytes) takes one X-PAD data
 * subfield of application type 2 (start) or 3 (continuation).
 * `onLabel(text)` gets each completed label, `onCommand('clear')` the
 * clear-display command.
 */
export function createDynamicLabel({ onLabel, onCommand } = {}) {
  const group = new Uint8Array(HEADER + MAX_SEGMENT + CRC);
  let required = HEADER + CRC;
  let have = 0;
  let state = STATE.WAIT_START;
  let command = false;
  let toggle = 0;
  const assembler = createAssembler();

  function restart() {
    have = 0;
    required = HEADER + CRC;
  }

  function consume(buf, at, n) {
    const take = Math.min(required - have, n);
    group.set(buf.subarray(at, at + take), have);
    have += take;
    return take;
  }

  function readHeader() {
    const t = (group[0] >> 7) & 1;
    if ((group[0] >> 4) & 1) {
      // A command has no data field.
      required = HEADER + CRC;
      command = true;
    } else {
      required = HEADER + CRC + (group[0] & 0x0f) + 1;
      command = false;
      // A different label.
      if (t !== toggle) {
        toggle = t;
        assembler.reset();
      }
    }
  }

  function labelSegment() {
    const fl = (group[0] >> 5) & 3;
    const field2 = (group[1] >> 4) & 0x0f;
    const first = (fl & 2) !== 0;
    const last = (fl & 1) !== 0;
    const segNum = first ? 0 : field2 & 7;
    if (last) assembler.setTotal(segNum + 1);
    if (first) assembler.setCharset(field2);
    if (!assembler.update(group.subarray(HEADER, required - CRC), segNum)) return;
    onLabel?.(decodeCharset(assembler.bytes, assembler.charset));
  }

  function step(isStart, buf, at, n) {
    if (state === STATE.WAIT_START && !isStart) return n;
    if (isStart) {
      restart();
      state = STATE.READ_LENGTH;
    }
    let read = 0;
    if (state === STATE.READ_LENGTH) {
      if (have < HEADER) read += consume(buf, at, Math.min(HEADER - have, n));
      if (have >= HEADER) {
        readHeader();
        state = STATE.READ_DATA;
      }
    }
    if (state !== STATE.READ_DATA) return read;
    read += consume(buf, at + read, n - read);
    if (have < required) return read;
    if (crc16Ok(group, 0, required)) {
      if (command) {
        if ((group[0] & 0x0f) === 0) onCommand?.('clear');
      } else {
        labelSegment();
      }
    }
    state = STATE.WAIT_START;
    restart();
    return read;
  }

  return {
    process(isStart, buf) {
      let at = 0;
      let start = isStart;
      while (at < buf.length) {
        const read = step(start, buf, at, buf.length - at);
        // Every step reads at least one byte; the guard keeps a bad state from spinning.
        at += read || buf.length - at;
        start = false;
      }
    },
    reset() {
      state = STATE.WAIT_START;
      restart();
      toggle = 0;
      assembler.reset();
    },
  };
}
