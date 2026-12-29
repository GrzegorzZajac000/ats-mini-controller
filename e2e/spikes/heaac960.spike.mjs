// App code (not a port).
// The WebCodecs HE-AAC 960 spike.
//
// The question for DAB+ (ETSI TS 102 563: AAC with a 960-sample frame, SBR
// and PS optional): does the browser's AudioDecoder accept AAC-LC
// (mp4a.40.2), HE-AAC (mp4a.40.5, SBR) and HE-AAC v2 (mp4a.40.29, PS) with
// an AudioSpecificConfig whose GASpecificConfig says frameLengthFlag = 1,
// and does it decode hand-built silent raw frames to 960 frames of audio
// (1920 once SBR doubles the rate)?
//
// Written from the spec texts only: ISO/IEC 14496-3 (AudioSpecificConfig,
// GASpecificConfig, raw_data_block, single_channel_element,
// individual_channel_stream, ics_info), ETSI TS 102 563 and the W3C
// WebCodecs AudioDecoder. No product code; outside Playwright's testMatch.
//
//   node e2e/spikes/heaac960.spike.mjs                  # Playwright's Chromium
//   node e2e/spikes/heaac960.spike.mjs --channel=chrome # Chrome stable (by hand)
//   node e2e/spikes/heaac960.spike.mjs --channel=msedge --out=/tmp/x.json
//
// It prints one line per row and the whole result as JSON (to --out too).
//
// The 960 TRANSFORM check:
// the silent rows above cannot tell a real 960 IMDCT from a 1024 transform
// trimmed to 960 frames. The "tone" rows decode 16 hand-built AAC-LC frames
// (tests/unit/helpers/aac960.js: one coefficient at bin 39, +1, 0, −1, 0, …)
// at 48 kHz: a correct 960 decoder puts the tone at (39 + ½)·48 000/1920 =
// 987.5 Hz, a 1024 one at (39 + ½)·48 000/2048 ≈ 925.8 Hz. Pass: the peak of
// a 4096-point FFT within ±6 Hz of 987.5 Hz and ≥ 20 dB above the 925.8 Hz
// bin. The same frames with frameLengthFlag 0 must FAIL (the check can tell).

import { writeFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { asc as toneAsc, check960, toneSequence } from '../../tests/unit/helpers/aac960.js';

const args = Object.fromEntries(process.argv.slice(2).map(a => {
  const [k, v = 'true'] = a.replace(/^--/, '').split('=');
  return [k, v];
}));

// ── The bytes (ISO/IEC 14496-3) ───────────────────────────────────────

const SAMPLING_INDEX = { 96000: 0, 88200: 1, 64000: 2, 48000: 3, 44100: 4, 32000: 5, 24000: 6, 22050: 7, 16000: 8, 12000: 9, 11025: 10, 8000: 11 };

function bitWriter() {
  const bits = [];
  return {
    put(value, width) {
      for (let i = width - 1; i >= 0; i--) bits.push((value >> i) & 1);
    },
    bytes() {
      const out = [];
      for (let i = 0; i < bits.length; i += 8) {
        let b = 0;
        for (let j = 0; j < 8; j++) b = (b << 1) | (bits[i + j] ?? 0);
        out.push(b);
      }
      return out;
    },
  };
}

/**
 * AudioSpecificConfig. LC: audioObjectType 2, samplingFrequencyIndex,
 * channelConfiguration, GASpecificConfig. SBR / PS (explicit, hierarchical
 * signalling): audioObjectType 5 or 29, the CORE rate's index, the channel
 * configuration, extensionSamplingFrequencyIndex (the output rate), then
 * audioObjectType 2 and the core's GASpecificConfig. GASpecificConfig:
 * frameLengthFlag (1 = 960), dependsOnCoreCoder 0, extensionFlag 0.
 */
function audioSpecificConfig({ aot, outputRate, frameLengthFlag, channels }) {
  const w = bitWriter();
  const sbr = aot === 5 || aot === 29;
  const coreRate = sbr ? outputRate / 2 : outputRate;
  w.put(aot, 5);
  w.put(SAMPLING_INDEX[coreRate], 4);
  w.put(channels, 4);
  if (sbr) {
    w.put(SAMPLING_INDEX[outputRate], 4);
    w.put(2, 5);
  }
  w.put(frameLengthFlag, 1);
  w.put(0, 1);
  w.put(0, 1);
  return w.bytes();
}

/**
 * A silent raw_data_block: one single_channel_element (id_syn_ele 0,
 * element_instance_tag 0), its individual_channel_stream with global_gain
 * 100 and ics_info for ONLY_LONG_SEQUENCE, window shape 0, max_sfb 0 and no
 * predictor (so no section, scale factor or spectral data: every
 * coefficient is zero), no pulse, TNS or gain control data, then ID_END
 * (7). 32 bits, already byte aligned.
 */
function silentFrame() {
  const w = bitWriter();
  w.put(0, 3); // ID_SCE
  w.put(0, 4); // element_instance_tag
  w.put(100, 8); // global_gain
  w.put(0, 1); // ics_reserved_bit
  w.put(0, 2); // window_sequence: ONLY_LONG_SEQUENCE
  w.put(0, 1); // window_shape
  w.put(0, 6); // max_sfb
  w.put(0, 1); // predictor_data_present
  w.put(0, 1); // pulse_data_present
  w.put(0, 1); // tns_data_present
  w.put(0, 1); // gain_control_data_present
  w.put(7, 3); // ID_END
  return w.bytes();
}

const CODECS = [
  { codec: 'mp4a.40.2', aot: 2, name: 'AAC-LC' },
  { codec: 'mp4a.40.5', aot: 5, name: 'HE-AAC (SBR)' },
  { codec: 'mp4a.40.29', aot: 29, name: 'HE-AAC v2 (PS)' },
];
const RATES = [48000, 32000, 24000];
const ROWS = [];
for (const c of CODECS) {
  for (const outputRate of RATES) {
    for (const frameLengthFlag of [0, 1]) {
      // PS needs a mono core and gives stereo; LC and SBR are tried mono, the DAB+ low-rate case.
      ROWS.push({
        ...c,
        outputRate,
        frameLengthFlag,
        channels: 1,
        outputChannels: c.aot === 29 ? 2 : 1,
        asc: audioSpecificConfig({ aot: c.aot, outputRate, frameLengthFlag, channels: 1 }),
      });
    }
  }
}
const FRAME = silentFrame();
const TONE_FRAMES = toneSequence(16).map(f => [...f]);
const TONE_ROWS = [1, 0].map(flf => ({ flf, asc: [...toneAsc({ flf })] }));

/** Decodes the tone frames as AAC-LC 48 kHz mono with each ASC; returns the samples. */
async function decodeTone({ rows, frames }) {
  const out = [];
  for (const row of rows) {
    const samples = [];
    let error = null;
    const decoder = new AudioDecoder({
      output: data => {
        const plane = new Float32Array(data.numberOfFrames);
        data.copyTo(plane, { planeIndex: 0, format: 'f32-planar' });
        samples.push(...plane);
        data.close();
      },
      error: e => { error = `${e.name}: ${e.message}`; },
    });
    try {
      decoder.configure({ codec: 'mp4a.40.2', sampleRate: 48000, numberOfChannels: 1, description: new Uint8Array(row.asc) });
      const per = row.flf ? 960 : 1024;
      frames.forEach((f, i) => decoder.decode(new EncodedAudioChunk({ type: 'key', timestamp: Math.round((i * per * 1e6) / 48000), data: new Uint8Array(f) })));
      await decoder.flush();
    } catch (e) {
      error = error ?? `${e.name}: ${e.message}`;
    }
    try { decoder.close(); } catch { /* closed by an error */ }
    out.push({ flf: row.flf, samples, error });
  }
  return out;
}

// ── The page side ─────────────────────────────────────────────────────

async function runInPage({ rows, frame }) {
  const hex = bytes => bytes.map(b => b.toString(16).padStart(2, '0')).join(' ');
  const out = { userAgent: navigator.userAgent, hasAudioDecoder: typeof AudioDecoder === 'function', rows: [] };
  for (const row of rows) {
    const config = { codec: row.codec, sampleRate: row.outputRate, numberOfChannels: row.outputChannels, description: new Uint8Array(row.asc) };
    const result = { codec: row.codec, outputRate: row.outputRate, frameLengthFlag: row.frameLengthFlag, asc: hex(row.asc), supported: null, decoded: null, error: null };
    if (!out.hasAudioDecoder) {
      result.error = 'no AudioDecoder';
      out.rows.push(result);
      continue;
    }
    try {
      const s = await AudioDecoder.isConfigSupported(config);
      result.supported = s.supported === true;
    } catch (e) {
      result.error = `isConfigSupported: ${e.name}: ${e.message}`;
    }
    if (result.supported) {
      const outputs = [];
      let decodeError = null;
      const decoder = new AudioDecoder({
        output: data => {
          const plane = new Float32Array(data.numberOfFrames);
          let silent = true;
          try {
            data.copyTo(plane, { planeIndex: 0, format: 'f32-planar' });
            silent = plane.every(v => Math.abs(v) < 1e-4);
          } catch {
            silent = null;
          }
          outputs.push({ frames: data.numberOfFrames, rate: data.sampleRate, channels: data.numberOfChannels, silent });
          data.close();
        },
        error: e => { decodeError = `${e.name}: ${e.message}`; },
      });
      try {
        decoder.configure(config);
        const samplesPerFrame = row.frameLengthFlag ? 960 : 1024;
        const coreRate = row.aot === 2 ? row.outputRate : row.outputRate / 2;
        for (let i = 0; i < 8; i++) {
          decoder.decode(new EncodedAudioChunk({ type: 'key', timestamp: Math.round((i * samplesPerFrame * 1e6) / coreRate), data: new Uint8Array(frame) }));
        }
        await decoder.flush();
      } catch (e) {
        decodeError = decodeError ?? `${e.name}: ${e.message}`;
      }
      try { decoder.close(); } catch { /* closed by an error */ }
      result.decoded = {
        outputs: outputs.length,
        frames: [...new Set(outputs.map(o => o.frames))],
        rate: [...new Set(outputs.map(o => o.rate))],
        channels: [...new Set(outputs.map(o => o.channels))],
        silent: outputs.length > 0 && outputs.every(o => o.silent === true),
      };
      result.error = decodeError;
    }
    out.rows.push(result);
  }
  return out;
}

/** The verdict a row earns: what DAB+ needs (960 frames, 1920 with SBR). */
function verdict(row, r) {
  if (r.error === 'no AudioDecoder') return 'untested: no WebCodecs AudioDecoder';
  if (!r.supported) return r.error ? `fail: ${r.error}` : 'fail: isConfigSupported says no';
  const want = (row.frameLengthFlag ? 960 : 1024) * (row.aot === 2 ? 1 : 2);
  const d = r.decoded;
  if (!d || d.outputs === 0) return `fail: supported, but no output${r.error ? ` (${r.error})` : ''}`;
  if (d.frames.length === 1 && d.frames[0] === want && d.silent) return `pass: ${want} frames, silent`;
  return `fail: frames ${d.frames.join('/')} (want ${want}), rate ${d.rate.join('/')}, channels ${d.channels.join('/')}, silent ${d.silent}${r.error ? `, ${r.error}` : ''}`;
}

const launch = { headless: args.headed !== 'true' };
if (args.channel) launch.channel = args.channel;
const browser = await chromium.launch(launch);
try {
  const page = await browser.newPage();
  // WebCodecs needs a secure context: a page served at an https origin by route.
  await page.route('https://spike.invalid/**', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>spike</title>' }));
  await page.goto('https://spike.invalid/');
  const result = await page.evaluate(runInPage, { rows: ROWS, frame: FRAME });
  result.browser = `${args.channel ?? 'playwright-chromium'} ${browser.version()}`;
  result.platform = `${process.platform} ${process.arch}`;
  result.frameHex = FRAME.map(b => b.toString(16).padStart(2, '0')).join(' ');
  result.rows = result.rows.map((r, i) => ({ ...r, verdict: verdict(ROWS[i], r) }));
  if (result.hasAudioDecoder) {
    const tones = await page.evaluate(decodeTone, { rows: TONE_ROWS, frames: TONE_FRAMES });
    result.tone = tones.map(t => {
      if (t.error || t.samples.length < 1920 + 4096) return { flf: t.flf, verdict: `fail: ${t.error ?? `${t.samples.length} samples`}` };
      const c = check960(t.samples, { from: t.flf ? 1920 : 2048 });
      // flf 1 must pass; flf 0 must fail (proves the check tells 960 from 1024).
      const ok = t.flf ? c.pass : !c.pass;
      return { flf: t.flf, peakHz: c.peakHz, marginDb: c.marginDb, check: c.pass, verdict: `${ok ? 'pass' : 'fail'}: peak ${c.peakHz.toFixed(1)} Hz, ${c.marginDb.toFixed(1)} dB over 925.8 Hz` };
    });
  }
  console.log(`${result.browser} on ${result.platform}; AudioDecoder: ${result.hasAudioDecoder}; silent frame: ${result.frameHex}`);
  for (const r of result.rows) console.log(`${r.codec.padEnd(11)} ${String(r.outputRate).padEnd(6)} flf=${r.frameLengthFlag}  ASC ${r.asc.padEnd(14)} ${r.verdict}`);
  for (const r of result.tone ?? []) console.log(`tone        48000  flf=${r.flf}  ${r.flf ? 'want 987.5 Hz' : 'want NOT 987.5'}  ${r.verdict}`);
  if (args.out) writeFileSync(args.out, `${JSON.stringify(result, null, 2)}\n`);
  else console.log(JSON.stringify(result));
} finally {
  await browser.close();
}
