// Clean-room implementation of dPMR signalling decoding, written
// from a specification built on ETSI TS 102 658 V2.6.1
// and textbooks. No GPL/LGPL decoder source was consulted.
// The PHY's protocol constants: the 4FSK dibit map, the frame sync
// words, the preamble, the pinned channel-code entry and the header field
// names. Decoding runs through fec/crc.js and fec/lfsr.js, which stay
// generic: every polynomial, map and word lives here.

/** Symbol rate: 2 400 symbols/s. */
export const SYMBOL_RATE = 2400;
/** Outer/inner symbol deviations in Hz (±1 050 outer, ±350 inner). */
export const DEVIATION_OUTER_HZ = 1050;
export const DEVIATION_INNER_HZ = 350;

/** Dibit (Bit 1 first) to symbol level (table 14.1). */
export const DIBIT_TO_LEVEL = Object.freeze({ '01': 3, '00': 1, '10': -1, '11': -3 });
/** Symbol level to dibit bits [b1, b0], Bit 1 first. */
export const LEVEL_TO_DIBIT = Object.freeze({ 3: [0, 1], 1: [0, 0], '-1': [1, 0], '-3': [1, 1] });

const hexToBits = hex => {
  const out = [];
  for (const ch of hex.replace(/\s+/g, '')) {
    const v = parseInt(ch, 16);
    for (let b = 3; b >= 0; b--) out.push((v >> b) & 1);
  }
  return out;
};

/** Message/beacon header sync, 48 bits. */
export const FS1 = Object.freeze(hexToBits('57FF5F75D577'));
/** Superframe frames 1/3 sync, 24 bits. */
export const FS2 = Object.freeze(hexToBits('5FF77D'));
/** End-frame sync, 24 bits. */
export const FS3 = Object.freeze(hexToBits('7DDFF5'));
/** Packet-data header sync, 48 bits: the dibit-wise symbol complement of FS1. */
export const FS4 = Object.freeze(hexToBits('FD55F5DF7FDD'));
/** Preamble unit, 8 bits repeated to ≥ 72 bits. */
export const PREAMBLE_UNIT = Object.freeze(hexToBits('5F'));

/**
 * Pinned channel-code entries (number → 24-bit word).
 * The full 64-entry table 6.1 is not reproduced here: the receiver
 * correlates the pinned entries and otherwise reports the raw word.
 */
export const CHANNEL_CODES = Object.freeze({ 0: 0x575f77 });

/** 24-bit word (integer) → channel-code number, or null when not pinned. */
export function ccNumberOf(word24) {
  for (const [num, word] of Object.entries(CHANNEL_CODES)) {
    if (word === word24) return Number(num);
  }
  return null;
}

/** Message_Type names (table 5.3). */
export const MESSAGE_TYPES = Object.freeze({
  0: 'Communications_Start',
  1: 'Connection_Request',
  2: 'Disconnect_Request',
  3: 'ACK_NACK',
  4: 'Maintenance_System_Request',
  5: 'System_Request_ACK',
  6: 'System_Delivery',
  7: 'Status_Polling_Response',
  8: 'Status_Polling_Request',
  9: 'BS_Command',
  10: 'BS_Access',
  11: 'Broadcast',
  12: 'Random_Access',
  14: 'UDT_Header',
  15: 'UDT_Appended_Data',
});

/** M, Communications Mode. */
export const COMM_MODES = Object.freeze({
  0: 'voice',
  1: 'voice_slow_data',
  2: 'T1_data',
  3: 'T2_data',
  4: 'T3_packet',
  5: 'voice_attached_data',
  6: 'service_mi_type',
});

/** F, Comms Format. */
export const COMM_FORMATS = Object.freeze({
  0: 'mode1_allcall_or_mode23_broadcast_dl',
  1: 'mode1_msms_or_mode23_broadcast_ul',
  2: 'uplink',
  3: 'downlink',
});

/** ET, end type. */
export const END_TYPES = Object.freeze({ 0: 'normal', 1: 'with_status' });
/** ARQ ack request. */
export const ARQ_MODES = Object.freeze({ 0: 'none', 1: 'request' });
/** Tx_Wait values in ms, null when reserved/none. */
export const TX_WAIT_MS = Object.freeze({ 0: null, 1: 40, 2: 80, 3: 160, 4: 320 });

/** Hamming distance between two equal-length bit arrays. */
export function hammingDistance(a, b) {
  let d = 0;
  for (let i = 0; i < a.length; i++) if ((a[i] & 1) !== (b[i] & 1)) d++;
  return d;
}

/** Bits (MSB first) to an integer. */
export function bitsToInt(bits, from = 0, to = bits.length) {
  let v = 0;
  for (let i = from; i < to; i++) v = v * 2 + (bits[i] & 1);
  return v;
}

/** Non-negative integer to `width` bits, MSB first. */
export function bitsOf(value, width) {
  const out = new Array(width);
  let v = value;
  for (let i = width - 1; i >= 0; i--) {
    out[i] = v % 2;
    v = Math.floor(v / 2);
  }
  return out;
}
