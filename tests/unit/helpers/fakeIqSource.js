// App code (not a port). A fake IqSource: the device
// interface of src/sdr/sources/IqSource.js with synthetic carriers instead
// of hardware, for service tests that should not depend on one device. It
// passes the same contract as the RTL stick's adapter
// (tests/contract/iqSource.contract.js, run by fakeIqSource.test.js).
//
// - capabilities: a literal per test (FAKE_CAPABILITIES by default: a cs16
//   receiver with one gain stage, no HF path, no bias-T, no tools, so a
//   test sees what a non-RTL source makes the service do);
// - carriers at absolute Hz ({ hz, dbfs, keying? }), complex noise, from
//   tests/unit/helpers/scanSignal.js (written apart from the engine), re-laid
//   on every retune; the samples are encoded in the source's native format
//   and decoded by the app's own converter (src/sdr/dsp/converters.js), so
//   they carry its quantisation;
// - paced on `now` (performance.now by default; pass Date.now with fake
//   timers): a 10 ms timer emits what the clock owes, in blocks of at most
//   `blockSamples`; the stream parks while a pause token is held, and what
//   it missed meanwhile is gone, as on a stick; controlEpoch moves on every
//   retune, rate change and released pause;
// - a call log like fakeSdrRadio.js (`log`: [name, ...args]);
// - unplug(): the device goes away mid-stream: one 'error', then 'stopped'
//   (Radio's order);
// - `playback: { durationSec, speeds }`: a recorded file instead of
//   an antenna, with the transport of src/sdr/sources/file/IqFileSource.js
//   (play, pause, seek, setLoop, setSpeed, setCentreHz, playbackState and
//   the { type: 'playback', cause, state } events, a 'wrap' before the
//   first samples of a looped pass); untunable, cs16, one rate, paced by
//   file time / speed on `now`; failRead() is a read that fails mid-stream
//   (one 'error', the source stays as it was: no 'stopped').
import { converterFor } from '@/sdr/dsp/converters.js';
import { IqSource, SETTING_KEYS } from '@/sdr/sources/IqSource.js';
import { freezeCapabilities } from '@/sdr/sources/capabilities.js';
import { SourceError } from '@/sdr/sources/sourceErrors.js';
import { iqSource } from './scanSignal.js';

/** A receiver that is not an RTL stick: cs16, 1 MHz–2 GHz, three rates, one amp stage. */
export const FAKE_CAPABILITIES = freezeCapabilities({
  driverId: 'fake',
  transport: 'webusb',
  label: 'Fake receiver',
  chip: null,
  basicMode: false,
  tunable: true,
  ranges: [{ fromHz: 1_000_000, toHz: 2_000_000_000 }],
  maxTuneHz: 2_000_000_000,
  sampleRates: [250_000, 1_000_000, 2_000_000],
  defaultSampleRate: 1_000_000,
  unstableAboveHz: null,
  sampleFormat: 'cs16',
  retuneSettleMs: 5,
  dcSpike: false,
  gain: {
    auto: false,
    manual: { minDb: 0, maxDb: 40, stepDb: 1 },
    stages: [{ id: 'amp', labelKey: 'advanced.amp', kind: 'toggle', min: 0, max: 1, step: 1, defaultValue: 0 }],
  },
  hf: null,
  biasT: null,
  ppm: false,
  digitalAgc: false,
  bandwidth: null,
  tcxo: false,
  tools: {},
  playback: null,
});

// Which descriptor field offers each applySetting key.
const OFFERED_BY = Object.freeze({
  hfPath: caps => caps.hf !== null,
  biasT: caps => caps.biasT !== null && caps.biasT.forced === null,
  ppm: caps => caps.ppm,
  digitalAgc: caps => caps.digitalAgc,
  bandwidth: caps => caps.bandwidth !== null,
  offsetTuning: () => false,
  filterTable: caps => caps.tools.tunerFilter === true,
});

// The exact inverses of the converters' scales: the bytes the hardware
// would have sent for these floats.
const ENCODE = Object.freeze({
  cu8: (I, Q) => {
    const out = new Uint8Array(I.length * 2);
    const to = x => Math.max(0, Math.min(255, Math.round(x * 128 + 127.5)));
    for (let i = 0; i < I.length; i++) { out[2 * i] = to(I[i]); out[2 * i + 1] = to(Q[i]); }
    return out;
  },
  cs8: (I, Q) => {
    const out = new Int8Array(I.length * 2);
    const to = x => Math.max(-128, Math.min(127, Math.round(x * 128)));
    for (let i = 0; i < I.length; i++) { out[2 * i] = to(I[i]); out[2 * i + 1] = to(Q[i]); }
    return new Uint8Array(out.buffer);
  },
  cs16: (I, Q) => {
    const out = new Int16Array(I.length * 2);
    const to = x => Math.max(-32768, Math.min(32767, Math.round(x * 32768)));
    for (let i = 0; i < I.length; i++) { out[2 * i] = to(I[i]); out[2 * i + 1] = to(Q[i]); }
    return new Uint8Array(out.buffer);
  },
  cf32: (I, Q) => {
    const out = new Float32Array(I.length * 2);
    for (let i = 0; i < I.length; i++) { out[2 * i] = I[i]; out[2 * i + 1] = Q[i]; }
    return new Uint8Array(out.buffer);
  },
});

/** The descriptor of a fake recorded file: untunable, one rate, its own band (the shape of iqFileCapabilities). */
export function fakeFileCapabilities({ centreHz = 145_000_000, sampleRate = 1_024_000, speeds = [0.5, 1, 2], label = 'capture.wav' } = {}) {
  const fromHz = Math.max(0, Math.round(centreHz - sampleRate / 2));
  const toHz = Math.round(centreHz + sampleRate / 2);
  return freezeCapabilities({
    ...FAKE_CAPABILITIES,
    driverId: 'iqfile',
    transport: 'file',
    label,
    tunable: false,
    ranges: [{ fromHz, toHz }],
    maxTuneHz: toHz,
    sampleRates: [sampleRate],
    defaultSampleRate: sampleRate,
    retuneSettleMs: 0,
    gain: { auto: false, manual: null, stages: [] },
    playback: { seek: true, loop: true, speeds },
  });
}

const TICK_MS = 10;
const refuse = (code, message) => Promise.reject(new SourceError(code, message));

export class FakeIqSource extends IqSource {
  static staticCapabilities() {
    return FAKE_CAPABILITIES;
  }

  constructor({
    capabilities = FAKE_CAPABILITIES,
    sampleRate = capabilities.defaultSampleRate,
    frequency = 100_000_000,
    carriers = [],
    noiseDbfs = -70,
    blockSamples = 2048,
    now = () => performance.now(),
    seed = 7,
    playback = null,
  } = {}) {
    super();
    this.caps = capabilities;
    this.sampleRate = sampleRate;
    this.frequency = frequency;
    this.carriers = carriers;
    this.noiseDbfs = noiseDbfs;
    this.blockSamples = blockSamples;
    this.now = now;
    this.seed = seed;
    this.running = false;
    this.timer = null;
    this.log = [];
    this.stats = { totalTransfers: 0, droppedTransfers: 0, totalBytes: 0, controlEpoch: 0 };
    this.converter = converterFor(capabilities.sampleFormat);
    this.encode = ENCODE[capabilities.sampleFormat];
    // The transport of a file (null: a live receiver, as before).
    this.transport = playback
      ? {
        totalFrames: Math.max(1, Math.round(playback.durationSec * sampleRate)),
        speeds: playback.speeds ?? capabilities.playback?.speeds ?? [1],
        position: 0,
        playing: false,
        ended: false,
        loop: false,
        speed: 1,
        failed: false,
      }
      : null;
    this.relay();
  }

  get capabilities() {
    return this.caps;
  }

  // The antenna as the current tuning sees it (offsets from the centre);
  // the stream clock starts over.
  relay() {
    const half = this.sampleRate * 0.45;
    const tones = this.carriers
      .map(c => ({ offsetHz: c.hz - this.frequency, dbfs: c.dbfs, keying: c.keying }))
      .filter(t => Math.abs(t.offsetHz) < half);
    this.signal = iqSource({ rate: this.sampleRate, noiseDbfs: this.noiseDbfs, tones, seed: this.seed });
    this.clockFrom = this.now();
    this.emitted = 0;
  }

  async start(target) {
    if (this.running) return refuse('busy', 'Already streaming');
    this.log.push(['start', target]);
    this.running = true;
    this.relay();
    this.emitRadio({ type: 'started' });
    // A file plays from frame 0 on start (IqFileSource's contract).
    if (this.transport) {
      Object.assign(this.transport, { position: 0, playing: true, ended: false });
      this.emitPlayback('start');
    }
    this.schedule();
  }

  async stop() {
    if (!this.running) return;
    this.log.push(['stop']);
    this.halt();
    this.emitRadio({ type: 'stopped' });
  }

  isRunning() {
    return this.running;
  }

  /** The device goes away mid-stream: one error, then stopped. */
  unplug() {
    if (!this.running) return;
    this.log.push(['unplug']);
    this.halt();
    this.emitRadio({ type: 'error', error: new SourceError('transfer', 'The device was disconnected.') });
    this.emitRadio({ type: 'stopped' });
  }

  // A pause that ends is a deliberate interruption of the stream, as a
  // retune is (RtlCom bumps its epoch for every control sequence): the
  // health monitor restarts its window on it.
  resumeStreaming(token) {
    const held = this.isStreamPaused();
    super.resumeStreaming(token);
    if (held && !this.isStreamPaused()) this.stats.controlEpoch++;
  }

  halt() {
    this.running = false;
    clearTimeout(this.timer);
    this.timer = null;
  }

  schedule() {
    this.timer = setTimeout(() => this.tick(), TICK_MS);
  }

  tick() {
    this.timer = null;
    if (!this.running) return;
    const t = this.transport;
    if (this.isStreamPaused() || (t && (!t.playing || t.failed))) {
      // Parked: what the clock owes meanwhile is lost, as on a stick (a
      // paused or ended file owes nothing).
      this.clockFrom = this.now();
      this.emitted = 0;
      this.schedule();
      return;
    }
    const speed = t ? t.speed : 1;
    let owed = Math.floor(((this.now() - this.clockFrom) * this.sampleRate * speed) / 1000) - this.emitted;
    while (owed > 0 && this.running && !this.isStreamPaused() && (!t || t.playing)) {
      if (t && t.position >= t.totalFrames) {
        if (!t.loop) {
          t.playing = false;
          t.ended = true;
          this.emitPlayback('end');
          break;
        }
        t.position = 0;
        this.emitPlayback('wrap');
        if (!this.running || !t.playing) break;
      }
      const n = Math.min(owed, this.blockSamples, t ? t.totalFrames - t.position : Infinity);
      const raw = this.signal.next(n);
      const bytes = this.encode(raw.I, raw.Q);
      const { I, Q } = this.converter.convert(bytes);
      this.emitted += n;
      owed -= n;
      if (t) t.position += n;
      this.stats.totalTransfers++;
      this.stats.totalBytes += bytes.length;
      this.emitRadio({ type: 'samples', I, Q });
    }
    if (this.running) this.schedule();
  }

  async setFrequency(deviceHz) {
    if (!this.caps.tunable) return refuse('unsupported', 'Not tunable');
    if (typeof deviceHz !== 'number' || !Number.isFinite(deviceHz)) return refuse('invalid', 'Not a frequency');
    if (!this.caps.ranges.some(r => deviceHz >= r.fromHz && deviceHz <= r.toHz)) return refuse('out-of-range', 'Outside the ranges');
    this.log.push(['setFrequency', deviceHz]);
    this.frequency = deviceHz;
    this.stats.controlEpoch++;
    this.relay();
    return deviceHz;
  }

  getFrequency() {
    return this.frequency;
  }

  async setSampleRate(hz) {
    if (!this.caps.sampleRates.includes(hz)) return refuse('invalid', 'Not an offered rate');
    this.log.push(['setSampleRate', hz]);
    this.sampleRate = hz;
    this.stats.controlEpoch++;
    this.relay();
    return hz;
  }

  getSampleRate() {
    return this.sampleRate;
  }

  async setGain(db) {
    const { gain } = this.caps;
    if (db === null ? !gain.auto : !gain.manual) return refuse('unsupported', 'No such gain');
    if (db !== null && !(Number.isFinite(db) && db >= gain.manual.minDb && db <= gain.manual.maxDb)) return refuse('invalid', 'Gain outside the range');
    this.log.push(['setGain', db]);
  }

  async setStageGain(stageId, value) {
    const stage = this.caps.gain.stages.find(s => s.id === stageId);
    if (!stage) return refuse('unsupported', `No stage ${String(stageId)}`);
    if (!Number.isFinite(value) || value < stage.min || value > stage.max) return refuse('invalid', 'Outside the stage');
    this.log.push(['setStageGain', stageId, value]);
  }

  async applySetting(key, value) {
    if (!SETTING_KEYS.includes(key) || !OFFERED_BY[key](this.caps)) return refuse('unsupported', `No setting ${String(key)}`);
    if (key === 'hfPath' && !this.caps.hf.options.includes(value)) return refuse('invalid', 'Not an HF path');
    this.log.push(['applySetting', key, value]);
    return { applied: true };
  }

  getStats() {
    // A file counts no transfers (IqFileSource: null, no throughput verdict).
    if (this.transport) return null;
    return { ...this.stats };
  }

  // --- the file transport (playback option) ---------------------------------

  playbackState() {
    const t = this.transport;
    if (!t) return null;
    return {
      playing: t.playing,
      ended: t.ended,
      positionSec: t.position / this.sampleRate,
      durationSec: t.totalFrames / this.sampleRate,
      loop: t.loop,
      speed: t.speed,
    };
  }

  emitPlayback(cause) {
    this.emitRadio({ type: 'playback', cause, state: this.playbackState() });
  }

  restartClock() {
    this.clockFrom = this.now();
    this.emitted = 0;
  }

  play() {
    const t = this.transport;
    if (!t || !this.running) return false;
    this.log.push(['play']);
    if (t.playing) return true;
    if (t.ended) t.position = 0;
    t.ended = false;
    t.playing = true;
    this.restartClock();
    this.emitPlayback('play');
    return true;
  }

  pause() {
    const t = this.transport;
    if (!t || !this.running) return false;
    this.log.push(['pause']);
    if (!t.playing) return true;
    t.playing = false;
    this.emitPlayback('pause');
    return true;
  }

  seek(sec) {
    const t = this.transport;
    if (!t) return 0;
    const frame = Math.max(0, Math.min(t.totalFrames - 1, Math.floor((Number(sec) || 0) * this.sampleRate)));
    this.log.push(['seek', frame / this.sampleRate]);
    t.position = frame;
    if (t.ended) {
      t.ended = false;
      t.playing = true;
    }
    this.restartClock();
    this.emitPlayback('seek');
    return frame / this.sampleRate;
  }

  setLoop(on) {
    const t = this.transport;
    if (!t) return false;
    this.log.push(['setLoop', on === true]);
    t.loop = on === true;
    this.emitPlayback('loop');
    return t.loop;
  }

  async setSpeed(speed) {
    const t = this.transport;
    if (!t || !t.speeds.includes(speed)) return refuse('invalid', 'Not an offered speed');
    this.log.push(['setSpeed', speed]);
    t.speed = speed;
    this.restartClock();
    this.emitPlayback('speed');
    return speed;
  }

  setCentreHz(hz) {
    this.log.push(['setCentreHz', hz]);
    this.frequency = hz;
    return hz;
  }

  /** A read of the file fails mid-stream: one 'error' (IqFileSource's 'unreadable'), nothing more flows. */
  failRead() {
    if (!this.running || !this.transport) return;
    this.log.push(['failRead']);
    this.transport.failed = true;
    this.transport.playing = false;
    this.emitRadio({ type: 'error', error: Object.assign(new SourceError('transfer', 'The file can no longer be read.'), { detail: 'unreadable' }) });
  }

  /** A tool object for each tool the capabilities list (its calls in `calls`), else null. */
  tool(id) {
    if (!this.caps.tools[id]) return null;
    this.tools ??= {};
    this.tools[id] ??= { id, calls: [] };
    return this.tools[id];
  }
}

/**
 * A stand-in for src/sdr/sources/file/load.js (the file driver's heavy half)
 * for the service's file-session tests: `vi.mock` it onto this, with
 * a hoisted `ctl` the test steers:
 * - ctl.probeResult: what probeIqFile resolves (calls in ctl.probeCalls);
 * - ctl.carriers, ctl.durationSec, ctl.speeds, ctl.now: the file it plays;
 * - ctl.startGate: a promise start() waits for (an open held mid-way);
 * - ctl.sources: every source created, newest last.
 */
export function fakeFileDriverModule(ctl, actual = null) {
  return {
    IqFileSource: FakeIqSource,
    async probeIqFile(files, options) {
      ctl.probeCalls.push([files, options]);
      // ctl.real: the driver's own parsers and source, for one
      // integration case per file.
      if (ctl.real && actual) return actual.probeIqFile(files, options);
      return ctl.probeResult;
    },
    createSource(options) {
      const { probe, sampleRate, centreHz, sampleFormat } = options;
      ctl.created.push({ probe, sampleRate, centreHz, sampleFormat });
      if (ctl.real && actual) {
        const real = actual.createSource(options);
        ctl.sources.push(real);
        return real;
      }
      const speeds = ctl.speeds ?? [0.5, 1, 2];
      const source = new FakeIqSource({
        capabilities: fakeFileCapabilities({ centreHz, sampleRate, speeds, label: probe?.name }),
        sampleRate,
        frequency: centreHz,
        carriers: ctl.carriers ?? [],
        noiseDbfs: -70,
        now: ctl.now ?? (() => performance.now()),
        playback: { durationSec: ctl.durationSec ?? 10, speeds },
      });
      if (ctl.startGate) {
        const start = source.start.bind(source);
        source.start = async (...args) => {
          await ctl.startGate(source);
          return start(...args);
        };
      }
      ctl.sources.push(source);
      return source;
    },
  };
}

/** A fresh control object for fakeFileDriverModule. */
export function fileDriverControl() {
  return { probeResult: null, probeCalls: [], created: [], sources: [], carriers: [], durationSec: 10, speeds: null, now: null, startGate: null, real: false };
}

/** A probe of a cs16 WAV with every fact known (the shape of load.js's probeIqFile). */
export function fileProbe(overrides = {}) {
  return {
    container: 'wav',
    name: 'capture.wav',
    sampleFormat: 'cs16',
    sampleRate: 1_024_000,
    rateFrom: 'wav',
    centreHz: 145_000_000,
    centreFrom: 'comment',
    centreApprox: false,
    centreChanges: false,
    startedAt: '2026-10-24T10:00:00.000Z',
    frames: 10_240_000,
    durationSec: 10,
    sizeBytes: 40_960_100,
    complete: true,
    hint: {},
    data: { file: new Blob([]), offset: 100, bytes: 40_960_000 },
    ...overrides,
  };
}
