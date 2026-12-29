// Ported from williamyang98/DAB-Radio (MIT licence) src/dab/audio/aac_frame_processor.cpp, src/dab/audio/aac_frame_processor.h.
// Copyright (c) 2022 William Yang
// Modified by Grzegorz Zając for ATS Mini Controller (2026): C++ to JS; the Reed–Solomon call replaced by the app's own fec/rs.js (RS(120,110) as a shortened code, corrected in place, the corrected byte count summed); the Fire code and AU CRCs by the app's own dab/crc.js; the 12-bit AU starts read with a bit index; observers replaced by two callbacks and counters (super frames good, RS bytes fixed, RS failures, Fire code failures, AUs good and bad); an AU start past the super frame, or out of order, ends that super frame's AUs instead of reading past it; the search for a super frame start also asks for a plausible header (AU starts rising inside the super frame), since the Fire code alone accepts an all-zero logical frame and a silent service then locked onto the wrong phase for good; logging dropped.
// ETSI TS 102 563: §5.2 the audio super frame (five logical frames; the
// he_aac_super_frame_header: firecode, rfa, dac_rate, sbr_flag,
// aac_channel_mode, ps_flag, mpeg_surround_config, au_start[1…]; each AU
// followed by its CRC-16), §6 RS(120,110) over the super frame's virtual
// interleaver (row i = bytes i + j·s, j < 120).

import { createRs } from '../fec/rs.js';
import { crc16Ok, fireCode } from './crc.js';

const FIRE_DATA_BYTES = 9;
const MIN_FRAME_BYTES = 2 + FIRE_DATA_BYTES;
const RS_N = 120;
const RS_K = 110;
const FRAMES = 5;
const DESYNC_MAX = 10;

/** Whether the super frame's first 11 bytes carry a good Fire code (bytes 2…10 against bytes 0–1). */
export function fireCodeOk(bytes) {
  if (!bytes || bytes.length < MIN_FRAME_BYTES) return false;
  return fireCode(bytes, 2, 2 + FIRE_DATA_BYTES) === ((bytes[0] << 8) | bytes[1]);
}

const AUS = [[4, 2], [6, 3]]; // [dac_rate][sbr_flag]

/**
 * The header of a corrected super frame of 110·s data bytes: { dacRate,
 * sbr, stereo, ps, mpegSurround, numAus, auStart } (auStart[numAus] = the
 * end), or null when it is too short.
 */
export function parseHeader(bytes, s) {
  if (!bytes || bytes.length < 3) return null;
  const d = bytes[2];
  const dac = (d >> 6) & 1;
  const sbr = (d >> 5) & 1;
  const numAus = AUS[dac][sbr];
  const auStart = new Array(numAus + 1).fill(0);
  let bit = 24;
  for (let n = 1; n < numAus; n++) {
    let v = 0;
    for (let k = 0; k < 12; k++, bit++) {
      const byte = bytes[bit >> 3];
      if (byte === undefined) return null;
      v = (v << 1) | ((byte >> (7 - (bit & 7))) & 1);
    }
    auStart[n] = v;
  }
  // The first AU starts after the header, rounded up to a whole byte.
  auStart[0] = Math.ceil(bit / 8);
  auStart[numAus] = RS_K * s;
  return {
    dacRate: dac ? 48_000 : 32_000,
    sbr: sbr === 1,
    stereo: ((d >> 4) & 1) === 1,
    ps: ((d >> 3) & 1) === 1,
    mpegSurround: d & 0x07,
    numAus,
    auStart,
  };
}

/** A header whose AU starts rise inside the super frame (110·s bytes). */
function plausible(bytes, s) {
  const h = parseHeader(bytes, s);
  if (!h) return false;
  for (let n = 0; n < h.numAus; n++) if (h.auStart[n + 1] <= h.auStart[n] + 2) return false;
  return true;
}

/**
 * The super frame processor. push(frame) takes each logical frame of the
 * sub-channel (its bytes are copied); on every corrected super frame it
 * calls onHeader(header) and onAu(au, index, numAus, header) per CRC-good
 * AU (`au` a view valid during the call).
 */
export function createSuperframe({ onHeader, onAu } = {}) {
  const rs = createRs({ n: RS_N, k: RS_K });
  const word = new Uint8Array(RS_N);
  let buf = new Uint8Array(0);
  let frameBytes = 0;
  let collected = 0;
  let synced = false;
  let desync = 0;
  const counts = { superframesOk: 0, rsFixed: 0, rsFail: 0, fireFail: 0, ausOk: 0, ausBad: 0 };

  /** §6: each of the s RS words (row i = bytes i + j·s) corrected in place; false on the first that cannot be. */
  function reedSolomon(s) {
    let fixed = 0;
    for (let i = 0; i < s; i++) {
      for (let j = 0; j < RS_N; j++) word[j] = buf[i + j * s];
      const r = rs.decode(word);
      if (!r.ok) return -1;
      if (r.corrected > 0) {
        for (let j = 0; j < RS_N; j++) buf[i + j * s] = word[j];
        fixed += r.corrected;
      }
    }
    return fixed;
  }

  function superFrame() {
    const s = (frameBytes * FRAMES) / RS_N;
    const fixed = reedSolomon(s);
    if (fixed < 0) {
      counts.rsFail += 1;
      desync += 1;
      return;
    }
    if (!fireCodeOk(buf)) {
      counts.fireFail += 1;
      desync += 1;
      return;
    }
    counts.rsFixed += fixed;
    counts.superframesOk += 1;
    desync = 0;
    synced = true;
    const header = parseHeader(buf, s);
    if (!header) return;
    onHeader?.(header);
    const { auStart, numAus } = header;
    for (let n = 0; n < numAus; n++) {
      const from = auStart[n];
      const to = auStart[n + 1];
      if (to - from < 2 || to > buf.length) {
        // A start out of order or past the end: the rest of this super frame is unreadable.
        counts.ausBad += numAus - n;
        return;
      }
      if (crc16Ok(buf, from, to)) {
        counts.ausOk += 1;
        onAu?.(buf.subarray(from, to - 2), n, numAus, header);
      } else {
        counts.ausBad += 1;
      }
    }
  }

  return {
    push(frame) {
      const n = frame?.length ?? 0;
      if (n < MIN_FRAME_BYTES) return;
      if (n !== frameBytes) {
        // A new sub-channel size: start over. The super frame is 5·n bytes, 120·s of them.
        frameBytes = (n * FRAMES) % RS_N === 0 ? n : 0;
        buf = new Uint8Array(frameBytes * FRAMES);
        collected = 0;
        synced = false;
        if (!frameBytes) return;
      }
      if (desync >= DESYNC_MAX) {
        desync = 0;
        synced = false;
      }
      // Until a super frame is confirmed after RS, wait for a logical frame whose Fire code is good
      // and whose header could be one (the code is linear: an all-zero frame passes it).
      if (collected === 0 && !synced && !(fireCodeOk(frame) && plausible(frame, (n * FRAMES) / RS_N))) return;
      buf.set(frame, collected * frameBytes);
      collected += 1;
      if (collected === FRAMES) {
        collected = 0;
        superFrame();
      }
    },
    stats() {
      return { ...counts };
    },
    reset() {
      collected = 0;
      synced = false;
      desync = 0;
    },
  };
}
