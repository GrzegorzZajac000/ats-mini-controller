// App code (not a port).
// Hand-built AAC raw frames and AudioSpecificConfigs for the DAB+ tests. Written bit by bit from the
// AAC syntax and its tables only: ISO/IEC 14496-3 (AudioSpecificConfig,
// GASpecificConfig, raw_data_block) and the identical AAC-LC syntax and
// Annex A Huffman tables of ISO/IEC 13818-7:2004 (Table 15 ics_info, 16
// individual_channel_stream, 17 section_data, 18 scale_factor_data, 20
// spectral_data, 26 fill_element, 28 extension_payload; Table A.1 the scale
// factor codebook, Table A.2 spectrum codebook 1). Imports nothing.
//
// toneFrameLc's bit layout (one raw_data_block, mono):
//
//   id_syn_ele            3  000      ID_SCE
//   element_instance_tag  4  0000
//   global_gain           8  gg       the first scale factor's start value
//   ics_info:
//     ics_reserved_bit    1  0
//     window_sequence     2  00       ONLY_LONG_SEQUENCE
//     window_shape        1  0        sine
//     max_sfb             6  b+1      bands 0 … b (b = the band holding `bin`)
//     predictor_data_pr.  1  0
//   section_data (long: sect_cb 4 bits, sect_len_incr 5 bits, escape 31):
//     [b > 0] cb 0000 (ZERO_HCB), len b   bands 0 … b−1 carry nothing
//     cb 0001 (codebook 1, signed quads, LAV 1), len 1   band b
//   scale_factor_data: band b only: hcod_sf[60] = '0' (difference 0,
//     index_offset −60), so its scale factor is global_gain
//   pulse_data_present 1 0, tns_data_present 1 0, gain_control_data_pr. 1 0
//   spectral_data: one codebook-1 codeword per quad of band b; the quad
//     holding `bin` is ±1 at its place, every other quad is index 40
//     (0,0,0,0) = '0'. Index = 27(w+1) + 9(x+1) + 3(y+1) + (z+1).
//   [optional] fill_element(s) (ID_FIL 110, count, esc_count, EXT_FILL
//     payload of zero bits) when `bytes` asks for a longer frame
//   id_syn_ele            3  111      ID_END, then zero bits to the byte
//
// Why toneSequence: frame m's IMDCT basis for bin k sits at absolute time
// t = n + m·N/2, so its phase moves by −π(k + ½)m from frame to frame. A
// constant coefficient therefore is not a steady tone (it gives lines at
// (k + ½)fs/N ± fs/(2N)·(½ + j)). The coefficients c_m = cos(π(k + ½)m),
// which are +1, 0, −1, 0, … for every integer k, cancel that rotation: the
// overlap-added output is a tone at exactly (k + ½)·fs/N (plus weaker lines
// fs/N away). N is 1920 with frameLengthFlag = 1 and 2048 with 0, so the same
// bytes give 987.5 Hz or 925.8 Hz at 48 kHz for k = 39.

export const SAMPLING_INDEX = Object.freeze({ 96000: 0, 88200: 1, 64000: 2, 48000: 3, 44100: 4, 32000: 5, 24000: 6, 22050: 7, 16000: 8, 12000: 9, 11025: 10, 8000: 11 });
export const RATE_OF_INDEX = Object.freeze(Object.fromEntries(Object.entries(SAMPLING_INDEX).map(([rate, i]) => [i, Number(rate)])));

// swb_offset_long_window for 44.1 / 48 kHz (ISO/IEC 13818-7 Table 45),
// the bands this builder may use: every band below 352 is the same in the
// 960 table (only the top band's end differs).
const SWB_OFFSET_LONG_48 = Object.freeze([0, 4, 8, 12, 16, 20, 24, 28, 32, 36, 40, 48, 56, 64, 72, 80, 88, 96, 108, 120, 132, 144, 160, 176, 196, 216, 240, 264, 292, 320, 352]);
const SWB_TABLES = Object.freeze({ 3: SWB_OFFSET_LONG_48, 4: SWB_OFFSET_LONG_48 });

// Table A.2, the codewords this builder uses: index → [length, code].
const HCB1 = Object.freeze({
  40: [1, 0x0], // (0, 0, 0, 0)
  13: [5, 0x11], 67: [5, 0x10], // w = −1 / +1
  31: [5, 0x17], 49: [5, 0x13], // x
  37: [5, 0x15], 43: [5, 0x16], // y
  39: [5, 0x12], 41: [5, 0x14], // z
});
const HCOD_SF_ZERO = [1, 0x0]; // Table A.1 index 60

const ID_SCE = 0;
const ID_FIL = 6;
const ID_END = 7;

/** An MSB-first bit writer. */
export function bitWriter() {
  const bits = [];
  return {
    put(value, width) {
      for (let i = width - 1; i >= 0; i--) bits.push(Math.floor(value / 2 ** i) & 1);
    },
    get length() { return bits.length; },
    bytes() {
      const out = new Uint8Array(Math.ceil(bits.length / 8));
      for (let i = 0; i < bits.length; i++) if (bits[i]) out[i >> 3] |= 0x80 >> (i & 7);
      return out;
    },
  };
}

function putFill(w, cnt) {
  // fill_element: count (4); 15 means cnt = 15 + esc_count − 1.
  w.put(ID_FIL, 3);
  if (cnt < 15) w.put(cnt, 4);
  else {
    w.put(15, 4);
    w.put(cnt - 14, 8);
  }
  // extension_payload(cnt), EXT_FILL ('0000'): other_bits 8(cnt − 1) + 4, all zero.
  for (let i = 0; i < cnt; i++) w.put(0, 8);
}

function fillBits(cnt) {
  return 7 + (cnt >= 15 ? 8 : 0) + 8 * cnt;
}

/**
 * Ends a raw_data_block written by `body(w)`: fill elements up to `bytes`
 * (when given), ID_END, zero bits to the byte.
 */
function finish(body, bytes) {
  const probe = bitWriter();
  body(probe);
  const base = probe.length;
  const fills = [];
  if (bytes !== undefined) {
    if (!Number.isInteger(bytes) || bytes < Math.ceil((base + 3) / 8)) throw new RangeError(`bytes ${bytes} is shorter than the frame`);
    let room = bytes * 8 - base - 3; // bits we may spend on fill elements
    while (room >= 7 + 8) {
      // The largest cnt whose element fits the room (≤ 269, the escape's top).
      let cnt = Math.min(269, Math.floor((room - 7) / 8));
      if (cnt >= 15) cnt = Math.min(cnt, Math.floor((room - 15) / 8));
      if (cnt < 1) break;
      fills.push(cnt);
      room -= fillBits(cnt);
    }
  }
  const w = bitWriter();
  body(w);
  for (const cnt of fills) putFill(w, cnt);
  w.put(ID_END, 3);
  const out = w.bytes();
  if (bytes !== undefined && out.length !== bytes) {
    // Room left under one byte's element: the zero pad after ID_END covers it.
    const padded = new Uint8Array(bytes);
    padded.set(out);
    return padded;
  }
  return out;
}

function putIcsHead(w, globalGain, maxSfb) {
  w.put(ID_SCE, 3);
  w.put(0, 4); // element_instance_tag
  w.put(globalGain, 8);
  w.put(0, 1); // ics_reserved_bit
  w.put(0, 2); // ONLY_LONG_SEQUENCE
  w.put(0, 1); // window_shape: sine
  w.put(maxSfb, 6);
  w.put(0, 1); // predictor_data_present
}

/**
 * A silent raw_data_block: max_sfb 0, so no section, scale factor or spectral
 * data. `00 c8 00 07` (the frame of e2e/spikes/heaac960.spike.mjs) when `bytes` is not given;
 * with `bytes`, fill elements make it exactly that long (a DAB+ AU slot).
 */
export function silentFrame({ bytes } = {}) {
  return finish(w => {
    putIcsHead(w, 100, 0);
    w.put(0, 1); // pulse_data_present
    w.put(0, 1); // tns_data_present
    w.put(0, 1); // gain_control_data_present
  }, bytes);
}

/**
 * An AAC-LC single_channel_element with ONE non-zero quantised coefficient,
 * ±1 at `bin` (ONLY_LONG, sine window, layout above). `sfIndex` 3 (48 kHz)
 * or 4 (44.1 kHz); `bin` 0 … 351. The dequantised value is
 * sign · 2^((globalGain − 100) / 4). `bytes` pads with fill elements.
 */
export function toneFrameLc({ sfIndex = 3, bin = 39, sign = 1, globalGain = 190, bytes } = {}) {
  const swb = SWB_TABLES[sfIndex];
  if (!swb) throw new RangeError(`sfIndex ${sfIndex} has no band table here`);
  if (!Number.isInteger(bin) || bin < 0 || bin >= swb[swb.length - 1]) throw new RangeError(`bin ${bin} is outside the bands`);
  if (sign !== 1 && sign !== -1) throw new RangeError('sign is 1 or -1');
  if (!Number.isInteger(globalGain) || globalGain < 0 || globalGain > 255) throw new RangeError('globalGain is 0 … 255');
  let band = 0;
  while (swb[band + 1] <= bin) band++;
  if (band >= 31) throw new RangeError('band past one section length');
  return finish(w => {
    putIcsHead(w, globalGain, band + 1);
    if (band > 0) {
      w.put(0, 4); // ZERO_HCB
      w.put(band, 5);
    }
    w.put(1, 4); // codebook 1
    w.put(1, 5);
    w.put(HCOD_SF_ZERO[1], HCOD_SF_ZERO[0]);
    w.put(0, 1); // pulse_data_present
    w.put(0, 1); // tns_data_present
    w.put(0, 1); // gain_control_data_present
    for (let k = swb[band]; k < swb[band + 1]; k += 4) {
      let index = 40;
      if (bin >= k && bin < k + 4) index += sign * [27, 9, 3, 1][bin - k];
      const [length, code] = HCB1[index];
      w.put(code, length);
    }
  }, bytes);
}

/**
 * `frames` frames whose coefficient at `bin` follows cos(π(k + ½)m) =
 * +1, 0, −1, 0, …: a steady tone at (k + ½)·fs/N once decoded (see the
 * header). The zero frames are silentFrame()s. Same options as toneFrameLc.
 */
export function toneSequence(frames, options = {}) {
  const { bytes } = options;
  const plus = toneFrameLc({ ...options, sign: 1 });
  const minus = toneFrameLc({ ...options, sign: -1 });
  const zero = silentFrame({ bytes });
  return Array.from({ length: frames }, (_, m) => (m % 2 === 1 ? zero : m % 4 === 0 ? plus : minus));
}

/**
 * AudioSpecificConfig (ISO/IEC 14496-3 1.6.2.1, GASpecificConfig 4.4.1).
 * `sfIndex` is the AAC CORE rate's index. LC: audioObjectType 2. SBR / PS
 * (explicit hierarchical signalling): audioObjectType 5 or 29, the core
 * index, channelConfiguration, extensionSamplingFrequencyIndex (twice the
 * core rate), audioObjectType 2. Then frameLengthFlag, dependsOnCoreCoder 0,
 * extensionFlag 0. `aot` 2, 5 or 29; `sbr` / `ps` give 5 / 29 too.
 */
export function asc({ aot = 2, sfIndex = 3, flf = 1, sbr = false, ps = false, channels = 1 } = {}) {
  const type = ps ? 29 : sbr ? 5 : aot;
  if (![2, 5, 29].includes(type)) throw new RangeError(`audioObjectType ${type}`);
  if (RATE_OF_INDEX[sfIndex] === undefined) throw new RangeError(`sfIndex ${sfIndex}`);
  const w = bitWriter();
  w.put(type, 5);
  w.put(sfIndex, 4);
  w.put(channels, 4);
  if (type !== 2) {
    const ext = SAMPLING_INDEX[RATE_OF_INDEX[sfIndex] * 2];
    if (ext === undefined) throw new RangeError(`no rate twice ${RATE_OF_INDEX[sfIndex]}`);
    w.put(ext, 4);
    w.put(2, 5);
  }
  w.put(flf ? 1 : 0, 1);
  w.put(0, 1);
  w.put(0, 1);
  return w.bytes();
}

/** The tone toneSequence puts out: (k + ½)·fs/N, N = 1920 (flf 1) or 2048. */
export function toneHz({ bin = 39, sfIndex = 3, flf = 1 } = {}) {
  return ((bin + 0.5) * RATE_OF_INDEX[sfIndex]) / (flf ? 1920 : 2048);
}

/**
 * The measurement on decoded audio: a Hann-windowed 4096-point FFT of
 * `samples` from `from`; `pass` when the peak bin lies within ±6 Hz of
 * `wantHz` (987.5) and ≥ 20 dB above the bin of `otherHz` (925.8, where a
 * 1024 transform trimmed to 960 would put the tone). Returns
 * { pass, peakHz, marginDb }.
 */
export function check960(samples, { from = 1920, rateHz = 48_000, wantHz = 987.5, otherHz = (39.5 * 48_000) / 2048 } = {}) {
  const n = 4096;
  if (samples.length < from + n) throw new RangeError(`need ${from + n} samples, have ${samples.length}`);
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let j = 0;
    for (let b = 0; b < 12; b++) j |= ((i >> b) & 1) << (11 - b);
    re[j] = samples[from + i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1)));
  }
  for (let size = 2; size <= n; size *= 2) {
    const step = (-2 * Math.PI) / size;
    for (let s = 0; s < n; s += size) {
      for (let k = 0; k < size / 2; k++) {
        const wr = Math.cos(step * k);
        const wi = Math.sin(step * k);
        const a = s + k;
        const b = a + size / 2;
        const tr = re[b] * wr - im[b] * wi;
        const ti = re[b] * wi + im[b] * wr;
        re[b] = re[a] - tr;
        im[b] = im[a] - ti;
        re[a] += tr;
        im[a] += ti;
      }
    }
  }
  const db = i => 10 * Math.log10(re[i] * re[i] + im[i] * im[i] + 1e-30);
  let peak = 1;
  for (let i = 1; i < n / 2; i++) if (db(i) > db(peak)) peak = i;
  const binHz = rateHz / n;
  const peakHz = peak * binHz;
  const marginDb = db(peak) - db(Math.round(otherHz / binHz));
  return { pass: Math.abs(peakHz - wantHz) <= 6 && marginDb >= 20, peakHz, marginDb };
}
