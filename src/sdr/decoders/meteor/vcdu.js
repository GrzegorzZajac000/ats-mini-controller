// Ported from dbdexter-dev/meteor_decode (MIT licence) protocol/vcdu.c, protocol/vcdu.h, protocol/cadu.h @e7ca456.
// Copyright © 2021 dbdexter-dev
// Modified by Grzegorz Zając for ATS Mini Controller (2026): rewritten in JavaScript as accessors over a byte array and an offset instead of a packed struct.
//
// The VCDU inside a CADU: 6 bytes of primary header, a 2-byte insert
// zone, the 2-byte M_PDU header, 882 bytes of packet zone, 128 RS check bytes.

export const CADU_BYTES = 1024;
export const CADU_DATA_LENGTH = 1020;
export const VCDU_DATA_LENGTH = 882;
export const VCDU_RS_LENGTH = 128;
/** Where the packet zone starts, from the VCDU's first byte. */
export const VCDU_ZONE_OFFSET = 10;

export const vcduVersion = (v, o) => v[o] >> 6;
export const vcduSpacecraftId = (v, o) => ((v[o] & 0x3f) << 2) | (v[o + 1] >> 6);
export const vcduType = (v, o) => v[o + 1] & 0x3f;
export const vcduCounter = (v, o) => (v[o + 2] << 16) | (v[o + 3] << 8) | v[o + 4];
export const vcduReplay = (v, o) => v[o + 5] >> 7;
export const vcduEncryption = (v, o) => v[o + 6];
export const vcduEncrNum = (v, o) => v[o + 7];
export const vcduMpduSpare = (v, o) => v[o + 8] >> 3;
export const vcduHeaderPtr = (v, o) => ((v[o + 8] & 0x7) << 8) | v[o + 9];
export const vcduHeaderPresent = (v, o) => vcduMpduSpare(v, o) === 0 && vcduHeaderPtr(v, o) !== 0x7ff;
