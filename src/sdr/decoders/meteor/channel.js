// Ported from dbdexter-dev/meteor_decode (MIT licence) channel.c, channel.h @e7ca456.
// Copyright © 2021 dbdexter-dev
// Modified by Grzegorz Zając for ATS Mini Controller (2026): rewritten in JavaScript; instead of one growing pixel array the channel keeps only the line in progress and hands finished lines (and the changed line in progress) over as row deltas (takeRows); a whole black line is skipped rather than written (the page's planes fill gaps with black); an MCU id past the line is dropped; a line cap; lost strips counted.
//
// One image channel (one APID) of the `meteor` decoder: 14-MCU strips
// placed in their line by MCU id, black strips for the ones the MCU id and
// the packet sequence count say were lost.

import { MCU_PER_MPDU } from './packet.js';
import { MPDU_MAX_SEQ, MPDU_PER_LINE, MPDU_PER_PERIOD } from './mpdu.js';

export { MPDU_PER_PERIOD };
export const MCU_PER_LINE = MCU_PER_MPDU * MPDU_PER_LINE;
/** 196 MCUs of 8 pixels (from the port). */
export const LINE_WIDTH = MCU_PER_LINE * 8;
const LINE_BYTES = 8 * LINE_WIDTH;

/**
 * @param {number} apid
 * @param {{ maxLines?: number }} [options] lines (of 8 rows) past which strips are dropped
 * @returns {{ apid: number, plane: string, appendStrip(strip: Uint8Array|null, mcuSeq: number, mpduSeq: number): void,
 *   takeRows(): Array<{ plane: string, width: number, from: number, rows: number, data: Uint8Array }>,
 *   readonly lines: number, readonly lostStrips: number, readonly truncated: boolean }}
 */
export function createChannel(apid, { maxLines = Infinity } = {}) {
  const plane = `apid${apid}`;
  let mcuSeqCur = 0;
  let mpduSeqCur = -1;
  let line = 0; // the line in progress
  let buf = new Uint8Array(LINE_BYTES);
  let dirty = false;
  let pending = [];
  let lost = 0;
  let truncated = false;

  function finishLine() {
    if (dirty || mcuSeqCur > 0) pending.push({ plane, width: LINE_WIDTH, from: line * 8, rows: 8, data: buf });
    buf = new Uint8Array(LINE_BYTES);
    dirty = false;
    line += 1;
  }

  function cacheStrip(strip) {
    if (line >= maxLines) {
      truncated = true;
      return;
    }
    if (strip) {
      for (let row = 0; row < 8; row++) {
        const base = row * LINE_WIDTH + mcuSeqCur * 8;
        for (let b = 0; b < MCU_PER_MPDU; b++) buf.set(strip.subarray(b * 64 + row * 8, b * 64 + row * 8 + 8), base + b * 8);
      }
    }
    dirty = true;
    mcuSeqCur += MCU_PER_MPDU;
    if (mcuSeqCur >= MCU_PER_LINE) {
      // Roll the MCU count over and move the packet count on by the period
      // minus this channel's own packets (the port's bookkeeping).
      mcuSeqCur = 0;
      mpduSeqCur += MPDU_PER_PERIOD - MPDU_PER_LINE;
      finishLine();
    }
  }

  function appendStrip(strip, mcuSeqIn, mpduSeqIn) {
    // Misalignments after a satellite buffer overflow.
    const mcuSeq = mcuSeqIn - (mcuSeqIn % MCU_PER_MPDU);
    if (mcuSeq >= MCU_PER_LINE) return; // own: an MCU id past the line
    const mpduDelta = (mpduSeqIn - mpduSeqCur - 1 + MPDU_MAX_SEQ) % MPDU_MAX_SEQ;
    const mcuDelta = (mcuSeq - mcuSeqCur + MCU_PER_LINE) % MCU_PER_LINE;
    const linesLost = mpduSeqCur < 0 ? 0 : Math.trunc(mpduDelta / MPDU_PER_PERIOD);
    let stripsLost = Math.trunc(mcuDelta / MCU_PER_MPDU) + linesLost * MPDU_PER_LINE;
    if (stripsLost > 0) lost += stripsLost;
    for (; stripsLost > 0; stripsLost--) {
      if (mcuSeqCur === 0 && !dirty && stripsLost >= MPDU_PER_LINE) {
        // A whole black line: skip it (the same bookkeeping as 14 black strips).
        mpduSeqCur += MPDU_PER_PERIOD - MPDU_PER_LINE;
        line += 1;
        stripsLost -= MPDU_PER_LINE - 1;
        if (line > maxLines) truncated = true;
        continue;
      }
      cacheStrip(null);
    }
    mpduSeqCur = mpduSeqIn;
    mcuSeqCur = mcuSeq;
    cacheStrip(strip);
  }

  function takeRows() {
    const out = pending;
    pending = [];
    if (dirty && mcuSeqCur > 0 && line < maxLines) out.push({ plane, width: LINE_WIDTH, from: line * 8, rows: 8, data: buf.slice() });
    dirty = false;
    return out;
  }

  return {
    apid,
    plane,
    appendStrip,
    takeRows,
    get lines() {
      return Math.min(line, maxLines) * 8 + (mcuSeqCur > 0 && line < maxLines ? 8 : 0);
    },
    get lostStrips() {
      return lost;
    },
    get truncated() {
      return truncated;
    },
  };
}
