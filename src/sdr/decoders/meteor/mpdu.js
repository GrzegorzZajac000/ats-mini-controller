// Ported from dbdexter-dev/meteor_decode (MIT licence) protocol/mpdu.c, protocol/mpdu.h, parser/mpdu_parser.c, parser/mpdu_parser.h @e7ca456.
// Copyright © 2021 dbdexter-dev
// Modified by Grzegorz Zając for ATS Mini Controller (2026): rewritten in JavaScript as a factory (the parser's state per decoder, not in statics) over byte arrays; copies are clipped to the packet buffer instead of trusting a corrupted length, and one VCDU is cut off after MAX_STEPS calls; the time-of-day string formatter is not ported.
//
// Packets out of the VCDUs' packet zones: a packet may start in one
// VCDU and end in the next; the zone's first-header pointer says where the
// first packet that starts in it begins.

import { VCDU_DATA_LENGTH, VCDU_ZONE_OFFSET, vcduHeaderPresent, vcduHeaderPtr, vcduType, vcduVersion } from './vcdu.js';

/** The packet's primary header (mpdu.h MPDU_HDR_LEN). */
export const MPDU_HDR_LEN = 6;
/** The 8-byte time and the largest MCU segment (mpdu.h, mcu.h MCUSEG_MAX_DATA_LEN). */
export const MPDU_MAX_DATA_LEN = 8 + 2048;
export const MPDU_SIZE = MPDU_HDR_LEN + MPDU_MAX_DATA_LEN;
export const MPDU_MAX_SEQ = 16384;
export const MPDU_PER_LINE = 14;
/** From the port (mpdu.h): three channels of 14 packets and one more packet a line period. */
export const MPDU_PER_PERIOD = 3 * MPDU_PER_LINE + 1;

export const mpduVersion = p => p[0] >> 5;
export const mpduType = p => (p[0] >> 4) & 0x1;
export const mpduHasSecondaryHdr = p => (p[0] >> 3) & 0x1;
export const mpduApid = p => ((p[0] & 0x7) << 8) | p[1];
export const mpduSeqFlag = p => p[2] >> 6;
export const mpduSeq = p => ((p[2] & 0x3f) << 8) | p[3];
export const mpduLen = p => ((p[4] << 8) | p[5]) + 1;
export const mpduDay = p => (p[6] << 8) | p[7];
export const mpduMs = p => ((p[8] << 24) >>> 0) + ((p[9] << 16) | (p[10] << 8) | p[11]);
export const mpduUs = p => (p[12] << 8) | p[13];

const IDLE = 0;
const HEADER = 1;
const DATA = 2;
/** Own guard: no VCDU needs more calls than this (one packet header of 6 bytes is the smallest step). */
export const MAX_STEPS = 2 * VCDU_DATA_LENGTH;

/**
 * @returns {{ packet: Uint8Array, reconstruct(v: Uint8Array, o: number): 'proceed'|'fragment'|'parsed', reset(): void }}
 * reconstruct() is called on the same VCDU (its first byte at `o`) until it
 * answers 'proceed'; after 'parsed', `packet` holds the packet.
 */
export function createMpduParser() {
  const dst = new Uint8Array(MPDU_SIZE);
  let state = IDLE;
  let offset = 0;
  let fragOffset = 0;

  function reset() {
    state = IDLE;
    offset = 0;
    fragOffset = 0;
  }

  /** memcpy, clipped to the packet buffer (a corrupted length past RS must not overflow it). */
  function copy(at, v, from, n) {
    const room = Math.min(n, MPDU_SIZE - at);
    if (room > 0) dst.set(v.subarray(from, from + room), at);
  }

  function reconstruct(v, o) {
    const zone = o + VCDU_ZONE_OFFSET;
    // A packet whose corrupted size got past RS, in a VCDU that points at a
    // header: back to idle after it, so a huge non-existent packet does not eat the rest.
    const jmpIdle = vcduHeaderPresent(v, o) && offset === 0;

    // Known bad data: skip the VCDU.
    if (!vcduVersion(v, o) || !vcduType(v, o)) return 'proceed';

    // The fragment offset out of hand.
    if (fragOffset >= MPDU_SIZE) {
      reset();
      return 'proceed';
    }

    switch (state) {
      case IDLE:
        if (vcduHeaderPresent(v, o)) {
          offset = vcduHeaderPtr(v, o);
          if (offset > VCDU_DATA_LENGTH) return 'proceed';
          fragOffset = 0;
          state = HEADER;
          return 'fragment';
        }
        return 'proceed';
      case HEADER: {
        const left = MPDU_HDR_LEN - fragOffset;
        if (offset + left < VCDU_DATA_LENGTH) {
          copy(fragOffset, v, zone + offset, left);
          fragOffset = 0;
          offset += left;
          state = DATA;
          return 'fragment';
        }
        copy(fragOffset, v, zone + offset, VCDU_DATA_LENGTH - offset);
        fragOffset += VCDU_DATA_LENGTH - offset;
        offset = 0;
        return 'proceed';
      }
      case DATA: {
        const left = mpduLen(dst) - fragOffset;
        if (offset + left < VCDU_DATA_LENGTH) {
          copy(MPDU_HDR_LEN + fragOffset, v, zone + offset, left);
          fragOffset = 0;
          offset += left;
          state = jmpIdle ? IDLE : HEADER;
          return 'parsed';
        }
        copy(MPDU_HDR_LEN + fragOffset, v, zone + offset, VCDU_DATA_LENGTH - offset);
        fragOffset += VCDU_DATA_LENGTH - offset;
        offset = 0;
        state = jmpIdle ? IDLE : DATA;
        return jmpIdle ? 'fragment' : 'proceed';
      }
      default:
        return 'proceed';
    }
  }

  return { packet: dst, reconstruct, reset };
}
