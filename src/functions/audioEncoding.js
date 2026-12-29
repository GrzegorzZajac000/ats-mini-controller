/**
 * Pure audio-encoding helpers for the radio recorder: Float32 PCM → MP3
 * (via @breezystack/lamejs, loaded on demand) or WAV (16-bit PCM).
 *
 * No `@/` imports, so the exact browser code path also runs under plain
 * Node — see scripts/test-audio-encoding.mjs.
 */
import { isSsbMode } from '../const/modes.js';

const MP3_KBPS = 128;

const RECORDING_FORMATS = {
  mp3: { extension: 'mp3', mimeType: 'audio/mpeg' },
  wav: { extension: 'wav', mimeType: 'audio/wav' },
};

/**
 * Converts Float32 samples (-1..1) to 16-bit signed PCM with clamping
 * @param {Float32Array} float32 - Input samples
 * @returns {Int16Array} 16-bit PCM samples
 */
const floatTo16BitPCM = float32 => {
  const out = new Int16Array(float32.length);
  for (let i = 0; i < float32.length; i++) {
    const s = Math.max(-1, Math.min(1, float32[i]));
    out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return out;
};

/**
 * Interleaves two per-channel Int16 buffers into one L/R stream
 * @param {Int16Array} left - Left channel
 * @param {Int16Array} right - Right channel
 * @returns {Int16Array} Interleaved samples
 */
const interleave16 = (left, right) => {
  const out = new Int16Array(left.length * 2);
  for (let i = 0; i < left.length; i++) {
    out[i * 2] = left[i];
    out[i * 2 + 1] = right[i];
  }
  return out;
};

/**
 * Builds a canonical 44-byte RIFF/WAVE header for 16-bit PCM
 * @param {Object} options - Header fields
 * @param {number} options.channels - Channel count (1 or 2)
 * @param {number} options.sampleRate - Sample rate in Hz
 * @param {number} options.dataBytes - Byte length of the PCM data chunk
 * @returns {ArrayBuffer} 44-byte WAV header
 */
const buildWavHeader = ({ channels, sampleRate, dataBytes }) => {
  const buf = new ArrayBuffer(44);
  const v = new DataView(buf);
  const writeStr = (off, s) => {
    for (let i = 0; i < s.length; i++) v.setUint8(off + i, s.charCodeAt(i));
  };
  writeStr(0, 'RIFF');
  v.setUint32(4, 36 + dataBytes, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  v.setUint32(16, 16, true); // fmt chunk size
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, channels, true);
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * channels * 2, true); // byte rate
  v.setUint16(32, channels * 2, true); // block align
  v.setUint16(34, 16, true); // bits per sample
  writeStr(36, 'data');
  v.setUint32(40, dataBytes, true);
  return buf;
};

/**
 * Creates a chunked MP3 encoder backed by lamejs (dynamically imported so the
 * encoder never lands in the startup bundle)
 * @async
 * @param {Object} options - Encoder options
 * @param {number} options.channels - Channel count (1 or 2)
 * @param {number} options.sampleRate - Sample rate in Hz (32k/44.1k/48k)
 * @returns {Promise<Object>} Encoder with encode()/finish()
 */
const createMp3Encoder = async ({ channels, sampleRate }) => {
  const { Mp3Encoder } = await import('@breezystack/lamejs');
  const enc = new Mp3Encoder(channels, sampleRate, MP3_KBPS);
  const parts = [];
  let byteLength = 0;
  // lamejs returns Int8Array views; copy into fresh Uint8Arrays (mod-256
  // conversion is byte-identical) so no shared buffers are retained.
  const push = int8 => {
    if (int8 && int8.length) {
      const copy = new Uint8Array(int8);
      parts.push(copy);
      byteLength += copy.length;
    }
  };
  return {
    ...RECORDING_FORMATS.mp3,
    encode(channelData) {
      const left = floatTo16BitPCM(channelData[0]);
      if (channels === 2) {
        const right = floatTo16BitPCM(channelData[1] || channelData[0]);
        push(enc.encodeBuffer(left, right));
      } else {
        push(enc.encodeBuffer(left));
      }
      return byteLength;
    },
    finish() {
      push(enc.flush());
      return { parts, byteLength };
    },
  };
};

/**
 * Creates a chunked WAV (16-bit PCM) encoder
 * @param {Object} options - Encoder options
 * @param {number} options.channels - Channel count (1 or 2)
 * @param {number} options.sampleRate - Sample rate in Hz
 * @returns {Object} Encoder with encode()/finish()
 */
const createWavEncoder = ({ channels, sampleRate }) => {
  const chunks = [];
  let dataBytes = 0;
  return {
    ...RECORDING_FORMATS.wav,
    encode(channelData) {
      const pcm = channels === 2
        ? interleave16(
          floatTo16BitPCM(channelData[0]),
          floatTo16BitPCM(channelData[1] || channelData[0])
        )
        : floatTo16BitPCM(channelData[0]);
      chunks.push(pcm);
      dataBytes += pcm.byteLength;
      return 44 + dataBytes;
    },
    finish() {
      const header = buildWavHeader({ channels, sampleRate, dataBytes });
      return { parts: [header, ...chunks], byteLength: 44 + dataBytes };
    },
  };
};

/**
 * Creates an incremental encoder for the given recording format. Both
 * encoders share one shape: `encode([ch0, ch1?])` consumes Float32 chunks and
 * returns the approximate output size so far; `finish()` returns Blob-ready
 * parts. Only small encoded chunks are retained, never the full raw PCM.
 * @async
 * @param {'mp3'|'wav'} format - Output format
 * @param {Object} options - { channels, sampleRate }
 * @returns {Promise<Object>} Encoder with encode()/finish()/mimeType/extension
 */
const createEncoder = async (format, options) =>
  format === 'wav' ? createWavEncoder(options) : createMp3Encoder(options);

/**
 * Builds the auto filename `{freq}_{mode}_{UTC}.{ext}`, e.g.
 * `9420kHz_AM_2026-07-23T14-05-30Z.mp3`; falls back to `recording_{UTC}.{ext}`
 * when no device status has been seen (device never connected)
 * @param {Object|null} deviceStatus - Last parsed status frame (or null)
 * @param {string} extension - File extension without the dot
 * @param {Date} [date] - Timestamp source (defaults to now)
 * @returns {string} Suggested filename
 */
const buildRecordingFilename = (deviceStatus, extension, date = new Date()) => {
  const ts = date.toISOString().replace(/\.\d+Z$/, 'Z').replace(/:/g, '-');
  let prefix = 'recording';
  if (deviceStatus && deviceStatus.frequencyHz && deviceStatus.mode) {
    const { frequencyHz: hz, mode } = deviceStatus;
    // Mirrors formatFrequencyForMode() (src/const/bands.js) minus the space,
    // which is unwanted inside a filename. Not imported: bands.js pulls in
    // i18n, which would break the Node-based encoder verification script.
    const freq = mode === 'FM'
      ? `${(hz / 1000000).toFixed(2)}MHz`
      : isSsbMode(mode)
        ? `${(hz / 1000).toFixed(3)}kHz`
        : `${Math.round(hz / 1000)}kHz`;
    prefix = `${freq}_${mode}`;
  }
  return `${prefix}_${ts}.${extension}`;
};

export {
  RECORDING_FORMATS,
  floatTo16BitPCM,
  buildWavHeader,
  createEncoder,
  buildRecordingFilename,
};
