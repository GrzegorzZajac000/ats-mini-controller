// App code (not a port).
// A synthetic Meteor-M LRPT pass: an independent reading of
// CCSDS 131.0-B (convolutional code §3, ASM §9, pseudo-randomiser §10,
// RS(255,223) with the dual basis and interleaving §4 and Annex F),
// CCSDS 132.0-B / 732.0-B (the VCDU and its M_PDU), CCSDS 133.0-B (space
// packets), ITU-T T.81 (./lrptJpeg.js) and facts checked on a real recording.
// Imports only ./lrptJpeg.js: nothing from src/sdr/decoders/** or src/sdr/sat/**;
// e2e/support/fakeLrptLoop.mjs is a copy of this file and lrptJpeg.js.
//
// Facts and their standing (every "unverified" one is a single constant in LRPT below):
//   from the standards: ASM 1ACFFC1D; K = 7 code G1 = 171₈ (0x79), G2 = 133₈ (0x5B),
//     c1 then c2 per input bit; PN h(x) = x⁸+x⁷+x⁵+x³+1, all-ones seed, restarted per
//     codeblock after the ASM (first bytes FF 48 0E C0 9A); RS(255,223)
//     E = 16, F(x) = 0x187, g(x) roots α^(11j), j = 112 … 143, interleave 4 (byte j → word
//     j mod 4, check bytes last), Berlekamp dual basis T of Annex F; space packet header.
//   from the port (checked on a real recording): 72 000 symbols/s,
//     RRC roll-off 0.6, OQPSK with Q delayed half a symbol.
//   unverified (no source yet): G2 output inverted (CCSDS's
//     inverter; LRPT_INVERT_G2), image width 1568 px, APIDs 64 … 69, 14 MCUs per packet,
//     the quantisation rule (lrptJpeg.js), a 2-byte VCDU insert zone (6 + 2 + 2 + 882 = 892,
//     the RS data length), VCID 5, the image packet's secondary header (8-byte time:
//     day u16, ms of day u32, µs u16) and image header (MCU id u8, scan header 2 bytes
//     00 00, segment header FF F0 QF), QPSK mapping I = 1 − 2·c1, Q = 1 − 2·c2.
//   own: the idle fill packet (APID 2047), spacecraft id 0, the pass content.

import { MCUS_PER_PACKET, encodeMcus, referencePixels } from './lrptJpeg.js';

export const LRPT = Object.freeze({
  symbolRateHz: 72_000, // from the port
  rrcAlpha: 0.6, // from the port
  asm: Object.freeze([0x1a, 0xcf, 0xfc, 0x1d]),
  caduBytes: 1024,
  codeblockBytes: 1020,
  rsN: 255,
  rsK: 223,
  interleave: 4,
  dataBytes: 892,
  vcduHeaderBytes: 6,
  insertZoneBytes: 2, // unverified
  mpduHeaderBytes: 2,
  mpduDataBytes: 882,
  spacecraftId: 0, // own placeholder
  vcid: 5, // unverified
  imageWidth: 1568, // unverified
  apids: Object.freeze([64, 65, 66, 67, 68, 69]), // unverified
  mcusPerPacket: MCUS_PER_PACKET, // unverified
  packetsPerLine: 14, // 1568 / (14 · 8)
  idleApid: 2047,
  secondaryHeaderBytes: 8, // unverified
  imageHeaderBytes: 6, // unverified: MCU id, scan header (2), segment header (3)
  invertG2: true, // unverified
  symbolsPerCadu: 8192, // 1024 bytes · 8 bits · 2 (rate 1/2) / 2 bits a symbol
});

export const LRPT_MODES = Object.freeze({
  qpsk72: Object.freeze({ oqpsk: false, symbolRateHz: 72_000 }),
  oqpsk72: Object.freeze({ oqpsk: true, symbolRateHz: 72_000 }),
  // oqpsk80i: no non-code fact for the 80k interleaver yet; refused.
});

// ---------------------------------------------------------------------------
// GF(2⁸) with F(x) = x⁸ + x⁷ + x² + x + 1 (0x187), α = x.
const EXP = new Uint8Array(510);
const LOG = new Int16Array(256).fill(-1);
{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x187;
  }
  for (let i = 255; i < 510; i++) EXP[i] = EXP[i - 255];
}
export const gfMul = (a, b) => (a === 0 || b === 0 ? 0 : EXP[LOG[a] + LOG[b]]);
export const gfPow = k => EXP[((k % 255) + 255) % 255];

/**
 * CCSDS 131.0-B Annex F, the matrix T: [ℓ0 … ℓ7] = [α⁷ … α⁰] · T over GF(2),
 * bits MSB first on both sides (row r = the dual image of α^(7−r)), as printed
 * in the standard. The test checks it against its definition ℓk = Tr(z·α^(117k)).
 */
export const T_DUAL = Object.freeze([
  0b10001101,
  0b11101111,
  0b11101100,
  0b10000110,
  0b11111010,
  0b10011001,
  0b10101111,
  0b01111011,
]);

const TO_DUAL = new Uint8Array(256);
const FROM_DUAL = new Uint8Array(256);
for (let b = 0; b < 256; b++) {
  let d = 0;
  for (let r = 0; r < 8; r++) if ((b >> (7 - r)) & 1) d ^= T_DUAL[r];
  TO_DUAL[b] = d;
  FROM_DUAL[d] = b;
}
export const toDualBasis = b => TO_DUAL[b & 0xff];
export const fromDualBasis = b => FROM_DUAL[b & 0xff];

// g(x) = ∏_{j=112}^{143} (x − α^(11j)), coefficients highest power first (monic).
export const RS_GENERATOR = (() => {
  let g = [1];
  for (let j = 112; j <= 143; j++) {
    const root = gfPow(11 * j);
    const next = new Array(g.length + 1).fill(0);
    for (let i = 0; i < g.length; i++) {
      next[i] ^= g[i];
      next[i + 1] ^= gfMul(g[i], root);
    }
    g = next;
  }
  return Object.freeze(g);
})();

/** Systematic RS(255,223) parity (conventional basis) of 223 conventional bytes, first byte = highest power. */
export function rsParity(data) {
  const parity = new Uint8Array(32);
  for (let i = 0; i < data.length; i++) {
    const feedback = data[i] ^ parity[0];
    parity.copyWithin(0, 1);
    parity[31] = 0;
    if (feedback !== 0) for (let j = 0; j < 32; j++) parity[j] ^= gfMul(feedback, RS_GENERATOR[j + 1]);
  }
  return parity;
}

/**
 * The 1020-byte codeblock of 892 data bytes (as transmitted, i.e. in the dual
 * basis): interleave 4, byte j in word j mod 4, the 128 check bytes last,
 * interleaved the same way. `dualBasis: false` gives the conventional code.
 */
export function rsEncodeBlock(data, { interleave = LRPT.interleave, dualBasis = true } = {}) {
  const k = LRPT.rsK;
  if (data.length !== k * interleave) throw new RangeError(`codeblock data must be ${k * interleave} bytes`);
  const out = new Uint8Array(LRPT.rsN * interleave);
  out.set(data);
  for (let w = 0; w < interleave; w++) {
    const word = new Uint8Array(k);
    for (let i = 0; i < k; i++) word[i] = dualBasis ? fromDualBasis(data[w + i * interleave]) : data[w + i * interleave];
    const parity = rsParity(word);
    for (let i = 0; i < 32; i++) out[k * interleave + w + i * interleave] = dualBasis ? toDualBasis(parity[i]) : parity[i];
  }
  return out;
}

/** CCSDS PN (h(x) = x⁸+x⁷+x⁵+x³+1, all-ones seed): `n` bytes, MSB first. */
export function pnSequence(n) {
  const out = new Uint8Array(n);
  // Window: bit 7 = a(n) (the next output) … bit 0 = a(n+7); a(n+8) = a(n+7) + a(n+5) + a(n+3) + a(n).
  let s = 0xff;
  for (let i = 0; i < n; i++) {
    let byte = 0;
    for (let b = 0; b < 8; b++) {
      const bit = (s >> 7) & 1;
      byte = (byte << 1) | bit;
      const fb = ((s >> 7) ^ (s >> 4) ^ (s >> 2) ^ s) & 1;
      s = ((s << 1) | fb) & 0xff;
    }
    out[i] = byte;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Packets (CCSDS 133.0-B) and the M_PDU / VCDU (CCSDS 732.0-B).

function packetHeader(apid, seq, dataFieldBytes, secondary) {
  const h = new Uint8Array(6);
  h[0] = (secondary ? 0x08 : 0) | ((apid >> 8) & 0x07); // version 0, type 0, sec. header flag, APID high
  h[1] = apid & 0xff;
  h[2] = 0xc0 | ((seq >> 8) & 0x3f); // sequence flags 11 (unsegmented), count high
  h[3] = seq & 0xff;
  const len = dataFieldBytes - 1;
  h[4] = (len >> 8) & 0xff;
  h[5] = len & 0xff;
  return h;
}

/** One LRPT image packet: primary header, 8-byte time, image header, the MCU bytes. */
export function imagePacket({ apid, seq, mcuId, qf, mcuBytes, timeMs = 0 }) {
  const body = new Uint8Array(LRPT.secondaryHeaderBytes + LRPT.imageHeaderBytes + mcuBytes.length);
  const day = Math.floor(timeMs / 86_400_000);
  const ms = Math.floor(timeMs % 86_400_000);
  body[0] = (day >> 8) & 0xff;
  body[1] = day & 0xff;
  body[2] = (ms >>> 24) & 0xff;
  body[3] = (ms >> 16) & 0xff;
  body[4] = (ms >> 8) & 0xff;
  body[5] = ms & 0xff;
  // body[6..7]: µs = 0
  body[8] = mcuId;
  body[9] = 0; // scan header (unverified)
  body[10] = 0;
  body[11] = 0xff; // segment header (unverified)
  body[12] = 0xf0;
  body[13] = qf;
  body.set(mcuBytes, 14);
  const out = new Uint8Array(6 + body.length);
  out.set(packetHeader(apid, seq, body.length, true));
  out.set(body, 6);
  return out;
}

/** An idle packet of exactly `bytes` (≥ 7) bytes, APID 2047, zeros. */
export function idlePacket(bytes, seq = 0) {
  if (bytes < 7) throw new RangeError('an idle packet needs 7 bytes or more');
  const out = new Uint8Array(bytes);
  out.set(packetHeader(LRPT.idleApid, seq, bytes - 6, false));
  return out;
}

/** Packs packets into M_PDU zones of 882 bytes with first header pointers (0x7FF: none). */
export function packZones(packets) {
  const zone = LRPT.mpduDataBytes;
  let total = packets.reduce((s, p) => s + p.length, 0);
  let fill = (zone - (total % zone)) % zone;
  if (fill > 0 && fill < 7) fill += zone;
  const all = fill > 0 ? [...packets, idlePacket(fill)] : packets;
  total += fill;
  const stream = new Uint8Array(total);
  const starts = [];
  let at = 0;
  for (const p of all) {
    starts.push(at);
    stream.set(p, at);
    at += p.length;
  }
  const zones = [];
  let next = 0;
  for (let z = 0; z < total / zone; z++) {
    const from = z * zone;
    while (next < starts.length && starts[next] < from) next++;
    const fhp = next < starts.length && starts[next] < from + zone ? starts[next] - from : 0x7ff;
    zones.push({ fhp, data: stream.subarray(from, from + zone) });
  }
  return zones;
}

/** The 892 data bytes of one VCDU: primary header, insert zone, M_PDU header, zone. */
export function vcduData({ counter, fhp, data, vcid = LRPT.vcid, spacecraftId = LRPT.spacecraftId }) {
  const out = new Uint8Array(LRPT.dataBytes);
  out[0] = 0x40 | ((spacecraftId >> 2) & 0x3f); // version 01
  out[1] = ((spacecraftId & 0x03) << 6) | (vcid & 0x3f);
  out[2] = (counter >> 16) & 0xff;
  out[3] = (counter >> 8) & 0xff;
  out[4] = counter & 0xff;
  out[5] = 0; // replay flag, spare
  // out[6..7]: insert zone (unverified), zeros
  out[8] = (fhp >> 8) & 0x07; // 5 spare bits 0
  out[9] = fhp & 0xff;
  out.set(data, 10);
  return out;
}

/** CADU = ASM + randomised RS codeblock. */
export function cadu(dataBytes) {
  const block = rsEncodeBlock(dataBytes);
  const pn = pnSequence(block.length);
  const out = new Uint8Array(LRPT.caduBytes);
  out.set(LRPT.asm);
  for (let i = 0; i < block.length; i++) out[4 + i] = block[i] ^ pn[i];
  return out;
}

// ---------------------------------------------------------------------------
// Convolutional code and modulation.

/**
 * K = 7, rate 1/2: for each input bit (MSB first) the window w = bit·2⁶ | w >> 1
 * (bit 6 = D⁰ … bit 0 = D⁶), c1 = parity(w & 0x79), c2 = parity(w & 0x5B),
 * inverted when invertG2. `state` = the 6 older bits (w >> 1 after the last
 * bit) to start from; returns { bits (Uint8Array of 0/1), state }.
 */
export function convEncode(bytes, { invertG2 = LRPT.invertG2, state = 0 } = {}) {
  const bits = new Uint8Array(bytes.length * 16);
  let w = state & 0x3f;
  let o = 0;
  for (let i = 0; i < bytes.length; i++) {
    for (let b = 7; b >= 0; b--) {
      w = (((bytes[i] >> b) & 1) << 6) | w;
      bits[o++] = parity(w & 0x79);
      bits[o++] = parity(w & 0x5b) ^ (invertG2 ? 1 : 0);
      w >>= 1;
    }
  }
  return { bits, state: w };
}

function parity(x) {
  x ^= x >> 4;
  x ^= x >> 2;
  x ^= x >> 1;
  return x & 1;
}

/** Coded bits → QPSK symbols ±1 (I = 1 − 2·c1, Q = 1 − 2·c2; unverified mapping). */
export function qpskSymbols(bits) {
  const n = bits.length >> 1;
  const i = new Float32Array(n);
  const q = new Float32Array(n);
  for (let k = 0; k < n; k++) {
    i[k] = 1 - 2 * bits[2 * k];
    q[k] = 1 - 2 * bits[2 * k + 1];
  }
  return { i, q };
}

/** Seeded uniform [0, 1) (mulberry32) and a Gaussian from it. */
export function rng(seed = 1) {
  let a = seed >>> 0;
  const uniform = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  let spare = null;
  const gauss = () => {
    if (spare !== null) {
      const s = spare;
      spare = null;
      return s;
    }
    let u = 0;
    while (u === 0) u = uniform();
    const v = uniform();
    const r = Math.sqrt(-2 * Math.log(u));
    spare = r * Math.sin(2 * Math.PI * v);
    return r * Math.cos(2 * Math.PI * v);
  };
  return { uniform, gauss };
}

/** The RRC impulse response at t symbols (unit peak gain at t = 0 scaled later). */
export function rrc(t, alpha) {
  if (Math.abs(t) < 1e-9) return 1 - alpha + (4 * alpha) / Math.PI;
  if (alpha > 0 && Math.abs(Math.abs(t) - 1 / (4 * alpha)) < 1e-9) {
    return (alpha / Math.SQRT2) * ((1 + 2 / Math.PI) * Math.sin(Math.PI / (4 * alpha)) + (1 - 2 / Math.PI) * Math.cos(Math.PI / (4 * alpha)));
  }
  const num = Math.sin(Math.PI * t * (1 - alpha)) + 4 * alpha * t * Math.cos(Math.PI * t * (1 + alpha));
  const den = Math.PI * t * (1 - (4 * alpha * t) ** 2);
  return num / den;
}

const RRC_SPAN = 7; // symbols each side; the last one tapered to 0 so a cut never steps
const RRC_STEPS = 128; // table points per symbol

function rrcTable(alpha) {
  const n = 2 * RRC_SPAN * RRC_STEPS + 1;
  const table = new Float64Array(n + 1);
  for (let k = 0; k < n; k++) {
    const x = k / RRC_STEPS - RRC_SPAN;
    const edge = Math.abs(x) - (RRC_SPAN - 1);
    table[k] = rrc(x, alpha) * (edge > 0 ? Math.cos((Math.PI / 2) * edge) ** 2 : 1);
  }
  return table;
}

/**
 * RRC-shaped (O)QPSK at `rateHz`: symbol k's I pulse is centred at k·Ts, its Q
 * pulse at (k + ½)·Ts for OQPSK (Q delayed half a symbol);
 * Ts = 1 / (symbolRateHz · (1 + ppm·1e-6)). The carrier is offset by
 * dopplerHz + dopplerRateHzS·t. Complex noise for Es/N0 = snrDb (per symbol in
 * the symbol-rate bandwidth, from the measured clean power). `circular`: the
 * symbols repeat (the fake's loop); `leadInSec` of noise only before them.
 */
export function modulate({ i: si, q: sq, rateHz, symbolRateHz = LRPT.symbolRateHz, alpha = LRPT.rrcAlpha, oqpsk = false, ppm = 0, dopplerHz = 0, dopplerRateHzS = 0, snrDb = Infinity, seed = 1, circular = false, leadInSec = 0, samples }) {
  const nsym = si.length;
  const rs = symbolRateHz * (1 + ppm * 1e-6);
  const sps = rateHz / rs;
  const lead = Math.round(leadInSec * rateHz);
  const body = samples ?? (circular ? Math.round(nsym * sps) : Math.ceil((nsym + 1) * sps));
  const n = lead + body;
  const out = { i: new Float32Array(n), q: new Float32Array(n) };
  const table = rrcTable(alpha);
  const tap = x => {
    // x in symbols from the pulse centre, |x| ≤ span
    const p = (x + RRC_SPAN) * RRC_STEPS;
    const k = Math.floor(p);
    const f = p - k;
    return table[k] * (1 - f) + table[k + 1] * f;
  };
  const at = k => (circular ? ((k % nsym) + nsym) % nsym : k);
  let power = 0;
  for (let m = 0; m < body; m++) {
    const t = m / sps; // in symbols
    let vi = 0;
    let vq = 0;
    const k0 = Math.floor(t);
    for (let k = k0 - RRC_SPAN; k <= k0 + RRC_SPAN + 1; k++) {
      if (!circular && (k < 0 || k >= nsym)) continue;
      const dI = t - k;
      if (dI > -RRC_SPAN && dI < RRC_SPAN) vi += si[at(k)] * tap(dI);
      const dQ = t - k - (oqpsk ? 0.5 : 0);
      if (dQ > -RRC_SPAN && dQ < RRC_SPAN) vq += sq[at(k)] * tap(dQ);
    }
    const sec = m / rateHz;
    const ph = 2 * Math.PI * (dopplerHz * sec + 0.5 * dopplerRateHzS * sec * sec);
    const c = Math.cos(ph);
    const s = Math.sin(ph);
    out.i[lead + m] = vi * c - vq * s;
    out.q[lead + m] = vi * s + vq * c;
    power += vi * vi + vq * vq;
  }
  power /= body;
  if (Number.isFinite(snrDb)) {
    const sigma = Math.sqrt((power * sps) / 10 ** (snrDb / 10) / 2); // per component
    const g = rng(seed);
    for (let m = 0; m < n; m++) {
      out.i[m] += sigma * g.gauss();
      out.q[m] += sigma * g.gauss();
    }
  } else if (lead > 0) {
    // No noise asked for: the lead-in stays silent.
  }
  return { ...out, rateHz, symbolRateHz, sps, signalPower: power };
}

// ---------------------------------------------------------------------------
// The pass content.

/**
 * The quantised blocks of channel `ci`, MCU row `row`, packet `p` (14 blocks):
 * channel 0 a DC-only gradient across the line, channel 1 a horizontal AC
 * pattern, channel 2 a pattern past a run of 16 zeros (ZRL), others a mix.
 */
export function contentBlocks(ci, row, p) {
  const blocks = [];
  for (let b = 0; b < LRPT.mcusPerPacket; b++) {
    const x = p * LRPT.mcusPerPacket + b; // MCU column 0 … 195
    const blk = new Int16Array(64);
    const kind = ci % 3;
    blk[0] = ((x + row * 7) % 50) - 25;
    if (kind === 1) blk[1] = x % 2 === 0 ? 5 : -5;
    if (kind === 2) {
      blk[8] = 3;
      blk[63] = (x + row) % 2 === 0 ? 2 : -2; // zig-zag 63: after ZRLs, no EOB
    }
    if (ci >= 3) blk[9] = ((x + ci) % 5) - 2;
    blocks.push(blk);
  }
  return blocks;
}

/**
 * `sharedCounter`: ONE packet sequence count for every
 * packet, as the port reads it (its line period is 3 · 14 + 1 packets), with
 * one APID-70 packet closing each MCU row; otherwise a count per APID
 * (CCSDS 133.0-B, the reading). A real recording decides which the satellite sends.
 */
function buildPackets({ channels, mcuRows, qf, dropPackets, sharedCounter = false }) {
  const dropped = new Set((dropPackets ?? []).map(d => `${d.apid}:${d.row}:${d.packet}`));
  const reference = {};
  const seq = {};
  const packets = [];
  let lost = 0;
  let shared = 0;
  const next = apid => {
    if (sharedCounter) {
      const s = shared;
      shared = (s + 1) & 0x3fff;
      return s;
    }
    const s = seq[apid];
    seq[apid] = (s + 1) & 0x3fff;
    return s;
  };
  channels.forEach(apid => {
    reference[`apid${apid}`] = { apid, width: LRPT.imageWidth, lines: mcuRows * 8, data: new Uint8Array(LRPT.imageWidth * mcuRows * 8) };
    seq[apid] = 0;
  });
  for (let row = 0; row < mcuRows; row++) {
    channels.forEach((apid, ci) => {
      const ref = reference[`apid${apid}`];
      for (let p = 0; p < LRPT.packetsPerLine; p++) {
        const s = next(apid);
        if (dropped.has(`${apid}:${row}:${p}`)) {
          lost++;
          continue;
        }
        const blocks = contentBlocks(ci, row, p);
        const px = referencePixels(blocks, qf);
        const w = blocks.length * 8;
        for (let y = 0; y < 8; y++) ref.data.set(px.subarray(y * w, y * w + w), (row * 8 + y) * LRPT.imageWidth + p * w);
        packets.push(imagePacket({ apid, seq: s, mcuId: p * LRPT.mcusPerPacket, qf, mcuBytes: encodeMcus(blocks), timeMs: row * 1000 }));
      }
    });
    if (sharedCounter) packets.push(imagePacket({ apid: 70, seq: next(70), mcuId: 0, qf, mcuBytes: new Uint8Array(40), timeMs: row * 1000 }));
  }
  return { packets, reference, lost };
}

function framesToCadus(zones, firstCounter = 0) {
  return zones.map((z, k) => cadu(vcduData({ counter: (firstCounter + k) & 0xffffff, fhp: z.fhp, data: z.data })));
}

function concat(arrays) {
  const out = new Uint8Array(arrays.reduce((s, a) => s + a.length, 0));
  let at = 0;
  for (const a of arrays) {
    out.set(a, at);
    at += a.length;
  }
  return out;
}

function modeOf(mode) {
  const m = typeof mode === 'string' ? LRPT_MODES[mode] : mode;
  if (!m) throw new RangeError(`unknown or unsupported LRPT mode ${mode}`);
  return m;
}

/**
 * A synthetic pass: `mcuRows` rows of 8 lines for each APID in `channels`,
 * framed, coded and modulated. → { i, q, rateHz, symbolRateHz, sps, mode,
 * reference: { apid64: { apid, width, lines, data } … } (dropped packets
 * black), cadus (clean, before the code), coded (bits), packets, lostPackets }.
 */
export function lrptPass({ mode = 'qpsk72', channels = [64, 65, 66], mcuRows = 2, snrDb = Infinity, dopplerHz = 0, dopplerRateHzS = 0, ppm = 0, rateHz = 150_000, seed = 1, dropPackets = [], qf = 80, leadInSec = 0, invertG2 = LRPT.invertG2, sharedCounter = false } = {}) {
  const m = modeOf(mode);
  const { packets, reference, lost } = buildPackets({ channels, mcuRows, qf, dropPackets, sharedCounter });
  const cadus = framesToCadus(packZones(packets));
  const { bits } = convEncode(concat(cadus), { invertG2 });
  const sym = qpskSymbols(bits);
  const wave = modulate({ ...sym, rateHz, symbolRateHz: m.symbolRateHz, oqpsk: m.oqpsk, ppm, dopplerHz, dopplerRateHzS, snrDb, seed, leadInSec });
  return { ...wave, mode, reference, cadus, coded: bits, symbols: sym, packets: packets.length, lostPackets: lost };
}

function gcd(a, b) {
  while (b) [a, b] = [b, a % b];
  return a;
}

/**
 * The fake stick's loop (copied into e2e/support/fakeLrptLoop.mjs): ≥ 8 MCU rows, a whole number of
 * CADUs chosen so the loop is a whole number of samples at `rateHz`, the
 * code tail-biting (the encoder starts in the state the loop ends in) and
 * the RRC circular, so the loop repeats with no seam. No noise, no Doppler.
 * `sharedCounter`: see buildPackets (the fake's loop sets it).
 * → { i, q, rateHz, symbolRateHz, periodSamples, cadus, reference, mode }.
 */
export function lrptLoop({ mode = 'qpsk72', channels = [64, 65, 66], mcuRows = 8, rateHz = 150_000, qf = 80, invertG2 = LRPT.invertG2, sharedCounter = false } = {}) {
  if (mcuRows < 8) throw new RangeError('the loop holds 8 MCU rows or more');
  const m = modeOf(mode);
  const { packets, reference } = buildPackets({ channels, mcuRows, qf, dropPackets: [], sharedCounter });
  const zones = packZones(packets);
  // samples per CADU = symbolsPerCadu · rateHz / symbolRateHz: whole after `step` CADUs.
  const num = LRPT.symbolsPerCadu * rateHz;
  const step = m.symbolRateHz / gcd(num, m.symbolRateHz);
  if (!Number.isInteger(step)) throw new RangeError('rate gives no whole loop');
  while (zones.length % step !== 0) zones.push({ fhp: 0, data: idlePacket(LRPT.mpduDataBytes) });
  const cadus = framesToCadus(zones);
  const stream = concat(cadus);
  // Tail-biting: the state after the whole stream, then encode from it.
  const { state } = convEncode(stream, { invertG2 });
  const { bits } = convEncode(stream, { invertG2, state });
  const sym = qpskSymbols(bits);
  const periodSamples = Math.round((sym.i.length * rateHz) / m.symbolRateHz);
  const wave = modulate({ ...sym, rateHz, symbolRateHz: m.symbolRateHz, oqpsk: m.oqpsk, circular: true, samples: periodSamples });
  return { i: wave.i, q: wave.q, rateHz, symbolRateHz: m.symbolRateHz, periodSamples, cadus, reference, mode };
}
