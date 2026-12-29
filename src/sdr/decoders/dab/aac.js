// App code (not a port).
// ETSI TS 102 563 §5.3–5.4 and ISO/IEC 14496-3 (§1.6.2.1 AudioSpecificConfig,
// §4.4.1 GASpecificConfig, Table 4.10 data_stream_element) with the W3C
// WebCodecs AudioDecoder: the DAB+ AUs of one service decoded in the Worker.
// The AudioSpecificConfig comes
// from the super frame header (960-sample frames; SBR and PS by explicit
// hierarchical signalling, the core at half the output rate);
// isConfigSupported is asked first and a `false` (or no AudioDecoder at
// all) is status `codec`. The PCM goes out at 48 kHz in posts of 120 ms
// (one super frame; the Listen queue's bursts): a 32 kHz service through an own 3:2
// polyphase resampler
// (windowed-sinc low-pass at the 96 kHz intermediate rate). The PAD is cut
// from the AU's leading data_stream_element (TS 102 563 §5.4.1: X-PAD, then
// the two F-PAD bytes at its end). Nothing here is from DAB-Radio's AAC
// files: its decoder wraps a copyleft library, and its data element reader
// says it follows that library's code, so neither is ported.

const SAMPLING_INDEX = { 48_000: 3, 32_000: 5, 24_000: 6, 16_000: 8 };
const OUT_RATE = 48_000;
const BURST_FRAMES = 5_760; // 120 ms at 48 kHz: one super frame's PCM a post
const SUPERFRAME_US = 120_000;

/** The AudioSpecificConfig bytes of a super frame header ({ dacRate, sbr, ps, stereo }). */
export function ascOf({ dacRate, sbr, ps, stereo }) {
  const aot = ps ? 29 : sbr ? 5 : 2;
  const coreRate = sbr || ps ? dacRate / 2 : dacRate;
  const bits = [];
  const put = (v, n) => { for (let i = n - 1; i >= 0; i--) bits.push((v >> i) & 1); };
  put(aot, 5);
  put(SAMPLING_INDEX[coreRate], 4);
  put(stereo && !ps ? 2 : 1, 4);
  if (aot !== 2) {
    put(SAMPLING_INDEX[dacRate], 4);
    put(2, 5);
  }
  put(1, 1); // frameLengthFlag: 960
  put(0, 1); // dependsOnCoreCoder
  put(0, 1); // extensionFlag
  const out = new Uint8Array(Math.ceil(bits.length / 8));
  bits.forEach((b, i) => { out[i >> 3] |= b << (7 - (i & 7)); });
  return out;
}

/** The AudioDecoder config of a super frame header (codec string, output rate, channels, the ASC). */
export function audioConfigOf(header) {
  const aot = header.ps ? 29 : header.sbr ? 5 : 2;
  return {
    codec: `mp4a.40.${aot}`,
    sampleRate: header.dacRate,
    numberOfChannels: header.ps || header.stereo ? 2 : 1,
    description: ascOf(header).buffer,
  };
}

/**
 * The PAD of an AU: { fpad, xpad } (views; the X-PAD still byte-reversed)
 * when the AU starts with a data_stream_element (id 4) whose count fits,
 * else null.
 */
export function extractPad(au) {
  if (!au || au.length < 2 || au[0] >> 5 !== 4) return null;
  let count = au[1];
  let at = 2;
  if (count === 255) {
    if (au.length < 3) return null;
    count += au[2];
    at = 3;
  }
  if (count < 2 || count > au.length - at) return null;
  return { xpad: au.subarray(at, at + count - 2), fpad: au.subarray(at + count - 2, at + count) };
}

// ---- 32 → 48 kHz -----------------------------------------------------------------------

const TAPS = 32; // per phase; 96 at the 96 kHz intermediate rate
const H = (() => {
  const n = TAPS * 3;
  const fc = 15_000 / 96_000;
  const h = new Float64Array(n);
  let sum = 0;
  for (let k = 0; k < n; k++) {
    const x = k - (n - 1) / 2;
    const sinc = x === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * x) / (Math.PI * x);
    const w = 0.42 - 0.5 * Math.cos((2 * Math.PI * k) / (n - 1)) + 0.08 * Math.cos((4 * Math.PI * k) / (n - 1));
    h[k] = sinc * w;
    sum += h[k];
  }
  // Unit gain at DC after the ×3 of zero insertion: the taps of each phase sum to 1.
  return Float32Array.from(h, v => (3 * v) / sum);
})();

/** A streaming 3:2 resampler (one channel): process(x) → the 48 kHz samples that x completes. */
export function createResampler32to48() {
  let tail = new Float32Array(TAPS - 1);
  let work = new Float32Array(0);
  let inCount = 0; // input samples seen
  let m = 0; // next output index
  return {
    process(x) {
      const n = x.length;
      const len = TAPS - 1 + n;
      if (work.length < len) work = new Float32Array(len);
      work.set(tail, 0);
      work.set(x, TAPS - 1);
      const base = inCount - (TAPS - 1);
      const last = inCount + n - 1;
      // Output m sits at 2m of the 96 kHz grid: input q = ⌊2m/3⌋, phase 2m − 3q.
      const count = Math.max(0, Math.floor((3 * last + 2) / 2) + 1 - m);
      const out = new Float32Array(count);
      for (let o = 0; o < count; o++, m++) {
        const q = Math.floor((2 * m) / 3);
        const p = 2 * m - 3 * q;
        let s = 0;
        let j = q - base;
        for (let i = 0; i < TAPS; i++, j--) s += H[p + 3 * i] * work[j];
        out[o] = s;
      }
      inCount += n;
      tail = work.slice(len - (TAPS - 1), len);
      return out;
    },
  };
}

// ---- the decoder glue -------------------------------------------------------------------

const keyOf = h => `${h.dacRate}/${h.sbr ? 1 : 0}/${h.ps ? 1 : 0}/${h.stereo ? 1 : 0}`;

/**
 * One service's AUs through WebCodecs. `codec` = { AudioDecoder,
 * EncodedAudioChunk } (globalThis's by default); `post(msg, transfer)`
 * sends `{ type: 'audio', L, R?, rateHz: 48_000, atMs }`. status: 'idle',
 * 'buffering', 'playing', 'codec' (not supported here).
 */
export function createAacOutput({ codec = globalThis, post, burstFrames = BURST_FRAMES } = {}) {
  const { AudioDecoder, EncodedAudioChunk } = codec ?? {};
  let status = 'idle';
  let key = null;
  let header = null;
  let generation = 0;
  let decoder = null;
  let ready = false;
  let timestampUs = 0;
  let auUs = 20_000;
  let atMs = 0;
  let resL = null;
  let resR = null;
  let accL = [];
  let accR = [];
  let accFrames = 0;
  const counts = { decoded: 0, errors: 0 };

  function closeDecoder() {
    ready = false;
    if (decoder) {
      try { if (decoder.state !== 'closed') decoder.close(); } catch { /* closed already */ }
      decoder = null;
    }
  }

  function flushOut(force) {
    if (accFrames === 0 || (!force && accFrames < burstFrames)) return;
    const L = new Float32Array(accFrames);
    const R = accR.length ? new Float32Array(accFrames) : null;
    let at = 0;
    for (let i = 0; i < accL.length; i++) {
      L.set(accL[i], at);
      if (R) R.set(accR[i], at);
      at += accL[i].length;
    }
    accL = [];
    accR = [];
    accFrames = 0;
    const msg = { type: 'audio', L, rateHz: OUT_RATE, atMs };
    const transfer = [L.buffer];
    if (R) {
      msg.R = R;
      transfer.push(R.buffer);
    }
    post?.(msg, transfer);
  }

  function onOutput(data, gen) {
    try {
      if (gen !== generation) return;
      const n = data.numberOfFrames;
      const channels = data.numberOfChannels;
      const rate = data.sampleRate;
      if (!(n > 0) || (rate !== OUT_RATE && rate !== 32_000)) return;
      let L = new Float32Array(n);
      data.copyTo(L, { planeIndex: 0, format: 'f32-planar' });
      let R = null;
      if (channels > 1) {
        R = new Float32Array(n);
        data.copyTo(R, { planeIndex: 1, format: 'f32-planar' });
      }
      if (rate === 32_000) {
        resL ??= createResampler32to48();
        L = resL.process(L);
        if (R) {
          resR ??= createResampler32to48();
          R = resR.process(R);
        }
      }
      // A change between mono and stereo mid-burst: send what is there first.
      if (accFrames > 0 && (R !== null) !== (accR.length > 0)) flushOut(true);
      accL.push(L);
      if (R) accR.push(R);
      accFrames += L.length;
      counts.decoded += 1;
      status = 'playing';
      flushOut(false);
    } finally {
      data.close?.();
    }
  }

  return {
    get status() {
      return status;
    },
    get header() {
      return header;
    },
    stats() {
      return { ...counts };
    },
    /** A super frame header: (re)configures when the audio parameters changed. */
    configure(h) {
      const k = keyOf(h);
      if (k === key && (decoder || status === 'codec')) return;
      key = k;
      header = { dacRate: h.dacRate, sbr: h.sbr, ps: h.ps, stereo: h.stereo };
      generation += 1;
      closeDecoder();
      accL = [];
      accR = [];
      accFrames = 0;
      resL = null;
      resR = null;
      auUs = SUPERFRAME_US / (h.numAus || 6);
      if (typeof AudioDecoder !== 'function' || typeof EncodedAudioChunk !== 'function') {
        status = 'codec';
        return;
      }
      status = 'buffering';
      const config = audioConfigOf(h);
      const gen = generation;
      let answer;
      try {
        answer = AudioDecoder.isConfigSupported(config);
      } catch {
        status = 'codec';
        return;
      }
      Promise.resolve(answer).then(result => {
        if (gen !== generation) return;
        if (!result?.supported) {
          status = 'codec';
          return;
        }
        decoder = new AudioDecoder({
          output: data => onOutput(data, gen),
          error: () => {
            if (gen !== generation) return;
            // WebCodecs closes the decoder on an error: the next header makes a new one.
            counts.errors += 1;
            ready = false;
            decoder = null;
            key = null;
            status = 'buffering';
          },
        });
        decoder.configure(config);
        ready = true;
      }, () => {
        if (gen === generation) status = 'codec';
      });
    },
    /** One CRC-good AU (bytes copied by EncodedAudioChunk) and the stream time of its super frame. */
    decode(au, ms) {
      if (!ready || !decoder) return false;
      atMs = ms;
      try {
        decoder.decode(new EncodedAudioChunk({ type: 'key', timestamp: timestampUs, duration: auUs, data: au }));
      } catch {
        counts.errors += 1;
        return false;
      }
      timestampUs += auUs;
      return true;
    },
    close() {
      generation += 1;
      closeDecoder();
      key = null;
      header = null;
      accL = [];
      accR = [];
      accFrames = 0;
      status = 'idle';
    },
  };
}
