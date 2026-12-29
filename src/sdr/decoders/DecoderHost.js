// App code (not a port).
// The decoder runs of one session.
// Pure: the service owns one, feeds it from handleSamples
// (only while `active`), tells it about its VFOs, and stops every run in
// the teardowns that reset RDS. The host keeps the cadence: a decoder's
// snapshot is read at the entry's rate and published only when its
// identity changed (`sdrDecoder:<id>`); the run list (`sdrDecoders`) goes
// out at once on a start, a stop or a status change, and with its stats at
// most once a second. Nothing here is stored.
import { DecoderAudioQueue } from './audioQueue.js';
import { DecoderChannel } from './DecoderChannel.js';
import { STATS_MS, decodingHoldFor, publishIntervalFor, rateWindowFor } from './publisher.js';
import { checkChannels, groupCentreHz, MAX_DECODER_RUNS } from './registry.js';
import { createTransportFor } from './transport.js';

/** The VFO audio tap's rate (VfoChannel's VFO_AUDIO_RATE). */
export const AUDIO_RATE_HZ = 48_000;

const EMPTY = Object.freeze([]);
/** A run's channels while its stage still loads: the frequencies it will be built from. */
const pendingChannels = run => (Array.isArray(run.target?.freqsHz)
  ? Object.freeze(run.target.freqsHz.map(freqHz => Object.freeze({ freqHz, outside: false })))
  : EMPTY);
const NO_SETTINGS = Object.freeze({});

/**
 * The run's current values for its entry's setting keys
 * only (not freqHz, vfoMode or receiverGrid), frozen; `prev` again while
 * none of them changed, so the run list keeps its identity.
 */
function settingsView(entry, settings, prev) {
  const rows = entry.settings ?? EMPTY;
  if (rows.length === 0) return NO_SETTINGS;
  if (prev && rows.every(r => prev[r.key] === settings[r.key])) return prev;
  const view = {};
  for (const r of rows) view[r.key] = settings[r.key];
  return Object.freeze(view);
}

function modeFits(entry, mode) {
  if (entry.needs.tap === 'composite' && mode !== 'wfm') return false;
  if (entry.needs.tap === 'fm' && mode !== 'nfm') return false;
  return !entry.needs.modes || entry.needs.modes.includes(mode);
}

function statusOf(run, nowMs) {
  if (run.failed) return 'error';
  if (run.noWorker) return 'unsupported';
  if (!run.transport) return 'starting';
  if (run.unsupported || run.lowRate) return 'unsupported';
  if (run.outside) return 'outside';
  return nowMs - run.lastMessageAt < run.holdMs ? 'decoding' : 'listening';
}

const round = (value, step) => Math.round(value / step) * step;

/**
 * Messages a second over the last RATE_WINDOW_MS of stats ticks, not one
 * tick: a sparse decoder (an APRS packet every 2 s, a NAVTEX line) read 1
 * and 0 in turn over 1 s windows; a slotted one looks back over whole slots
 * (rateWindowFor). `run.rateTicks` holds { at, messages }; a count that
 * went down (a decoder reset) starts the window over.
 */
function rateOver(run, nowMs, dt, messages, workerMs) {
  const ticks = run.rateTicks;
  if (ticks.length === 0 || messages < ticks.at(-1).messages) {
    ticks.length = 0;
    ticks.push({ at: nowMs - dt, messages: Math.min(run.statsMessages, messages), workerMs: Math.min(run.statsWorkerMs, workerMs) });
  }
  ticks.push({ at: nowMs, messages, workerMs });
  while (ticks.length > 2 && ticks[1].at <= nowMs - run.rateWindowMs) ticks.shift();
  const first = ticks[0];
  return nowMs > first.at ? ((messages - first.messages) * 1000) / (nowMs - first.at) : 0;
}

export class DecoderHost {
  /**
   * @param {{ now?: () => number, emit: (event: string, payload: unknown) => void,
   *   registry?: { decoderById: (id: string) => object | null },
   *   createTransport?: (args: object) => Promise<{ transport: object, runsIn: string }> }} options
   * `now` times the decoders (CPU share); `wallNow` is the clock their
   * rows are stamped with (epoch ms; a file session's own time); endBlock
   * gets the clock the cadence runs on.
   */
  constructor({ now = () => performance.now(), wallNow = () => Date.now(), emit, registry = null, createTransport = createTransportFor }) {
    this.now = now;
    this.wallNow = wallNow;
    this.emit = emit;
    this.registry = registry;
    this.createTransport = createTransport;
    /** @type {Map<string, object>} */
    this.runMap = new Map();
    this.list = [];
    this.vfoIds = new Set();
    this.fmVfoIds = new Set();
    this.cleanVfoIds = new Set();
    this.captureRuns = 0;
    this.captureIqRuns = 0;
    /** The run whose Listen is on (at most one), its queue (made on the first Listen). */
    this.listenId = null;
    this.audio = null;
    this.summaries = EMPTY;
    this.lastStatsAt = null;
    this.clock = 0;
    /** multiChannel.js once a multi-channel run has started. */
    this.multi = null;
  }

  /** Any run at all: the service feeds nothing and calls nothing else while false. */
  get active() {
    return this.runMap.size > 0;
  }

  /** Any audio, composite or fm run on this VFO. */
  wantsVfo(vfoId) {
    return this.vfoIds.has(vfoId);
  }

  /** Any fm run on this VFO: the service turns that channel's discriminator tap on only then. */
  wantsFm(vfoId) {
    return this.fmVfoIds.has(vfoId);
  }

  /** Any run on this VFO that reads the clean audio tap (needs.cleanAudio). */
  wantsCleanAudio(vfoId) {
    return this.cleanVfoIds.has(vfoId);
  }

  /** Any capture run: the service calls feedCapture only then. */
  wantsCapture() {
    return this.captureRuns > 0;
  }

  /**
   * The corrected capture block itself, at the effective rate. Each
   * capture run gets its magnitude, sqrt(I² + Q²) on the ±1 scale, in ONE
   * buffer of its own kept across blocks (grown, never per block; the
   * worker transport copies into its pooled slots). A run says `rate`
   * (unsupported) below its minCaptureRateHz, and `outside` when its
   * fixedHz ± bwHz/2 leaves the capture; neither is fed.
   */
  feedCapture(I, Q, rateHz, captureCentreHz) {
    for (const run of this.list) {
      if (run.tap !== 'capture' || !run.transport || run.failed) continue;
      const lowRate = rateHz < (run.entry.needs.minCaptureRateHz ?? 0);
      if (lowRate !== run.lowRate) {
        run.lowRate = lowRate;
        this.statusChanged(run);
      }
      if (lowRate) continue;
      if (Math.abs(run.freqHz - captureCentreHz) + run.edgeHz > rateHz / 2) {
        if (!run.outside) {
          run.outside = true;
          this.statusChanged(run);
        }
        continue;
      }
      const t0 = this.now();
      const n = I.length;
      if (!run.mag || run.mag.length < n) {
        run.mag = new Float32Array(n);
        run.magView = run.mag;
      }
      if (run.magView.length !== n) run.magView = run.mag.subarray(0, n);
      const mag = run.magView;
      for (let i = 0; i < n; i++) {
        const a = I[i];
        const b = Q[i];
        mag[i] = Math.sqrt(a * a + b * b);
      }
      run.cpuMs += this.now() - t0;
      this.feedRun(run, mag, rateHz, null);
    }
  }

  /** Any captureIq run: the service calls feedCaptureIq only then. */
  wantsCaptureIq() {
    return this.captureIqRuns > 0;
  }

  /**
   * The corrected complex capture block, borrowed, for the Worker
   * runs that read it whole (DAB). Fed only at exactly the entry's rate
   * (< 1 Hz off; else `unsupported`, reason `rate`) and while the target ±
   * bwHz/2 is inside the capture (else `outside`). The worker learns the
   * capture through transport.control({ type: 'capture', rateHz, centreHz }),
   * on the first block and whenever either changes, ahead of the block.
   */
  feedCaptureIq(I, Q, rateHz, captureCentreHz) {
    for (const run of this.list) {
      if (run.tap !== 'captureIq' || !run.transport || run.failed) continue;
      const lowRate = Math.abs(rateHz - run.entry.needs.rateHz) >= 1;
      if (lowRate !== run.lowRate) {
        run.lowRate = lowRate;
        this.statusChanged(run);
      }
      if (lowRate) continue;
      if (Math.abs(run.freqHz - captureCentreHz) + run.edgeHz > rateHz / 2) {
        if (!run.outside) {
          run.outside = true;
          this.statusChanged(run);
        }
        continue;
      }
      if (run.ctlRateHz !== rateHz || run.ctlCentreHz !== captureCentreHz) {
        run.ctlRateHz = rateHz;
        run.ctlCentreHz = captureCentreHz;
        try {
          run.transport.control?.({ type: 'capture', rateHz, centreHz: captureCentreHz });
        } catch {
          this.fail(run);
          continue;
        }
      }
      run.iqBlock.I = I;
      run.iqBlock.Q = Q;
      this.feedRun(run, I, rateHz, Q);
    }
  }

  /**
   * `frames` of the listening run's PCM for the service's mix (one
   * stem; the VFO stems are left out meanwhile), on the stream's
   * clock; null when no run listens. Views, valid until the next call.
   */
  takeAudio(frames) {
    if (this.listenId === null || !this.audio) return null;
    return this.audio.take(frames);
  }

  /**
   * Listen on one run (it turns any other off) or off.
   * @returns {{ ok: true } | { ok: false, reason: 'notRunning'|'noAudio' }}
   */
  setListen(id, on) {
    const run = this.runMap.get(id);
    if (!run || run.failed || !run.transport) return { ok: false, reason: 'notRunning' };
    if (!run.entry.views.includes('audio')) return { ok: false, reason: 'noAudio' };
    if (on && this.listenId !== id) {
      this.listenId = id;
      this.audio ??= new DecoderAudioQueue({ rateHz: AUDIO_RATE_HZ });
      this.audio.reset();
    } else if (!on && this.listenId === id) this.stopListening();
    this.emitRuns();
    return { ok: true };
  }

  /** The Listen queue's counters: its pads and drops. */
  stats() {
    const q = this.audio?.stats();
    return { audioUnderruns: q?.underruns ?? 0, audioOverruns: q?.overruns ?? 0 };
  }

  /** A worker's PCM: only at 48 kHz, queued only while that run listens. */
  onAudio(run, msg) {
    if (this.runMap.get(run.id) !== run || run.failed) return;
    const f32 = x => Object.prototype.toString.call(x) === '[object Float32Array]';
    const R = msg?.R ?? null;
    if (msg?.rateHz !== AUDIO_RATE_HZ || !f32(msg.L) || (R !== null && (!f32(R) || R.length !== msg.L.length))) {
      // A decoder bug (the decoder resamples to 48 kHz itself): the run fails.
      this.fail(run);
      return;
    }
    if (this.listenId === run.id) this.audio.push(msg.L, R);
  }

  stopListening() {
    this.listenId = null;
    this.audio?.reset();
  }

  feedAudio(vfoId, samples) {
    for (const run of this.list) {
      if (run.tap === 'audio' && !run.entry.needs.cleanAudio && run.target.vfoId === vfoId) this.feedRun(run, samples, AUDIO_RATE_HZ, null);
    }
  }

  /** The VFO's audio before AGC, NR, notches and the squelch (`null` where it has none: nothing is fed). */
  feedCleanAudio(vfoId, samples) {
    if (!samples) return;
    for (const run of this.list) {
      if (run.tap === 'audio' && run.entry.needs.cleanAudio && run.target.vfoId === vfoId) this.feedRun(run, samples, AUDIO_RATE_HZ, null);
    }
  }

  /** The VFO's NFM discriminator (`null` in any other mode: nothing is fed). */
  feedFm(vfoId, samples) {
    if (!samples) return;
    for (const run of this.list) {
      if (run.tap === 'fm' && run.target.vfoId === vfoId) this.feedRun(run, samples, AUDIO_RATE_HZ, null);
    }
  }

  feedComposite(vfoId, composite) {
    if (!composite) return;
    for (const run of this.list) {
      if (run.tap === 'composite' && run.target.vfoId === vfoId) this.feedRun(run, composite.samples, composite.rate, null);
    }
  }

  /** This VFO is outside the capture this block: its runs say so (and are not fed). */
  vfoOutside(vfoId) {
    for (const run of this.list) {
      if (run.target.kind === 'vfo' && run.target.vfoId === vfoId && !run.outside) {
        run.outside = true;
        this.statusChanged(run);
      }
    }
  }

  /**
   * The capture block every VFO reads: each iq run's DecoderChannel takes
   * its target to DC at the decoder's rate. A target outside the capture
   * (its band included) is not fed and its run says `outside`, until the
   * capture holds it again.
   */
  feedIq(I, Q, rateHz, captureCentreHz) {
    for (const run of this.list) {
      if (run.tap !== 'iq' || !run.transport || run.failed) continue;
      if (run.subs) {
        this.multi?.feedChannels(this, run, I, Q, rateHz, captureCentreHz);
        continue;
      }
      const offset = run.freqHz - captureCentreHz;
      if (Math.abs(offset) + run.edgeHz > rateHz / 2) {
        if (!run.outside) {
          run.outside = true;
          this.statusChanged(run);
        }
        continue;
      }
      if (!run.channel) {
        run.channel = new DecoderChannel({ sampleRate: rateHz, offsetHz: offset, outRateHz: run.entry.needs.rateHz, bwHz: run.entry.needs.bwHz ?? null });
      } else {
        run.channel.setSampleRate(rateHz);
        run.channel.setOffset(offset);
      }
      this.feedRun(run, I, rateHz, Q);
    }
  }

  /**
   * A running multi-channel run's new frequency set. Channels that
   * remain keep their decoder; the stage and the sub-channels are built
   * again for the new span and centre.
   * @returns {{ ok: true } | { ok: false, reason: 'span'|'max'|'duplicate'|'notRunning' }}
   */
  setRunChannels(id, freqsHz) {
    const run = this.runMap.get(id);
    if (!run || !run.entry.needs.channels || run.failed) return { ok: false, reason: 'notRunning' };
    const check = checkChannels(run.entry, freqsHz);
    if (!check.ok) return check;
    if (this.multi) this.multi.applyChannels(this, run, freqsHz);
    else {
      // Still loading: channelTransport builds the subs from this target,
      // and the stage centres on run.freqHz (it kept the old centre).
      run.target = Object.freeze({ kind: 'freqs', freqsHz: Object.freeze([...freqsHz]) });
      run.freqHz = groupCentreHz(freqsHz);
    }
    this.emitRuns();
    return { ok: true };
  }

  feedRun(run, samples, rateHz, Q) {
    if (!run.transport || run.failed || run.unsupported) return;
    if (run.outside) {
      run.outside = false;
      this.statusChanged(run);
    }
    const t0 = this.now();
    try {
      // Every block carries its stream time (a stick's wall clock, a file's own).
      const atMs = this.wallNow();
      if (Q && run.channel) {
        const block = run.channel.process(samples, Q);
        run.rateHz = block.rate;
        run.transport.feed(block, block.rate, atMs);
      } else if (Q) {
        // The capture block itself, as a borrowed { I, Q }.
        run.rateHz = rateHz;
        run.transport.feed(run.iqBlock, rateHz, atMs);
      } else {
        run.rateHz = rateHz;
        run.transport.feed(samples, rateHz, atMs);
      }
    } catch {
      this.fail(run);
      return;
    }
    run.cpuMs += this.now() - t0;
  }

  /**
   * The service's VFO list changed: a run whose VFO is gone stops
   * (`vfoRemoved`); one whose VFO is in a mode the entry cannot use says
   * `unsupported` (and is not fed) until it is back; a new frequency or
   * mode is another station, so its decoder starts over.
   */
  syncVfos(vfos) {
    for (const run of [...this.list]) {
      if (run.target.kind !== 'vfo') continue;
      const vfo = vfos.find(v => v.id === run.target.vfoId);
      if (!vfo) {
        this.stop(run.id, 'vfoRemoved');
        continue;
      }
      const unsupported = !modeFits(run.entry, vfo.mode);
      if (run.tuned && (run.tuned.freqHz !== vfo.freqHz || run.tuned.mode !== vfo.mode)) {
        // The decoder learns the VFO's new frequency (its rows and
        // spots carry it), then starts over.
        // And its new mode as vfoMode (rtty's sideband); one call.
        const patch = {};
        if (run.tuned.freqHz !== vfo.freqHz) patch.freqHz = vfo.freqHz;
        if (run.tuned.mode !== vfo.mode) patch.vfoMode = vfo.mode;
        this.setSettings(run.id, { ...run.settings, ...patch });
        try { run.transport?.reset(); } catch { this.fail(run); }
      }
      run.tuned = { freqHz: vfo.freqHz, mode: vfo.mode };
      if (unsupported !== run.unsupported) {
        run.unsupported = unsupported;
        this.statusChanged(run);
      }
    }
  }

  /** After each block (only while active): the cadence of snapshots and stats. */
  endBlock(nowMs) {
    this.clock = nowMs;
    if (this.runMap.size === 0) return;
    for (const run of this.list) {
      if (!run.transport) continue;
      try {
        run.transport.tick(nowMs);
        // After a settings change, every block until the new view is in.
        const eager = nowMs < run.eagerUntil;
        if (nowMs < run.nextPublishAt && !eager) continue;
        if (!eager) run.nextPublishAt = nowMs + run.interval;
        const messages = run.transport.stats().messages;
        if (messages > run.messages) {
          run.messages = messages;
          run.lastMessageAt = nowMs;
        }
        const view = run.transport.snapshot();
        // New rows (or a seek's clear) publish too, with the view as it is.
        const planes = run.transport.planes?.() ?? null;
        const newView = Boolean(view) && view !== run.lastView;
        if (newView || (planes !== run.lastPlanes && (view ?? run.lastView))) {
          if (newView) {
            run.lastView = view;
            run.eagerUntil = 0;
          }
          run.lastPlanes = planes;
          run.truncated = run.transport.stats().truncated === true;
          this.publish(run);
        }
      } catch {
        this.fail(run);
        continue;
      }
      if (statusOf(run, nowMs) !== run.status) this.statusChanged(run);
    }
    if (this.lastStatsAt === null) this.lastStatsAt = nowMs;
    const dt = nowMs - this.lastStatsAt;
    if (dt < STATS_MS) return;
    this.lastStatsAt = nowMs;
    for (const run of this.list) {
      const stats = run.transport?.stats() ?? { messages: run.messages, drops: run.drops };
      const workerMs = stats.cpuMs ?? 0;
      run.msgsPerSec = round(rateOver(run, nowMs, dt, stats.messages, workerMs), 0.1);
      run.statsMessages = stats.messages;
      run.statsWorkerMs = workerMs;
      run.drops = stats.drops ?? 0;
      // The page's share of the last second, plus the Worker's over the rate
      // window: a slot's decode is one long burst, not a figure a second.
      const oldest = run.rateTicks[0];
      const workerShare = nowMs > oldest.at ? (workerMs - oldest.workerMs) / (nowMs - oldest.at) : 0;
      run.cpuShare = round(run.cpuMs / dt + workerShare, 0.001);
      run.cpuMs = 0;
    }
    this.emitRuns();
  }

  /**
   * Start a run (`target` checked by the caller): one per decoder id, at
   * most MAX_DECODER_RUNS. Listed as `starting` at once; its module loads
   * through the entry's own `load()`.
   * @returns {Promise<{ ok: true } | { ok: false, reason: 'running'|'limit'|'failed'|'notRunning' }>}
   */
  async start(entry, target, settings = {}) {
    if (this.runMap.has(entry.id)) return { ok: false, reason: 'running' };
    if (this.runMap.size >= MAX_DECODER_RUNS) return { ok: false, reason: 'limit' };
    const tap = entry.needs.tap;
    // A channels entry runs on a frequency set ({ freqHz } is one channel).
    const multi = Boolean(entry.needs.channels);
    if (multi) {
      const freqsHz = target?.kind === 'freqs' ? target.freqsHz : [target?.freqHz];
      const check = checkChannels(entry, freqsHz);
      if (!check.ok) return check;
      target = { kind: 'freqs', freqsHz: Object.freeze([...freqsHz]) };
    }
    const run = {
      id: entry.id,
      entry,
      tap,
      target: Object.freeze({ ...target }),
      freqHz: multi ? groupCentreHz(target.freqsHz) : (tap === 'iq' || tap === 'capture' || tap === 'captureIq' ? (entry.needs.fixedHz ?? target.freqHz) : null),
      edgeHz: (entry.needs.bwHz ?? entry.needs.rateHz) / 2,
      settings,
      settingsView: settingsView(entry, settings, null),
      status: 'starting',
      rateHz: tap === 'audio' || tap === 'fm' ? AUDIO_RATE_HZ : entry.needs.rateHz,
      runsIn: entry.runsIn,
      transport: null,
      channel: null,
      // The shared stage, the channels ({ freqHz, channel, decoder, transport, outside }) and their factory.
      stage: null,
      subs: multi ? [] : null,
      make: null,
      channelsView: null,
      tuned: null,
      unsupported: false,
      lowRate: false,
      // No Worker on this page (unsupported, never fed); the capture
      // the worker was last told; the reused { I, Q } block.
      noWorker: false,
      ctlRateHz: null,
      ctlCentreHz: null,
      iqBlock: tap === 'captureIq' ? { I: null, Q: null } : null,
      eagerUntil: 0,
      mag: null,
      magView: null,
      outside: false,
      failed: false,
      interval: publishIntervalFor(entry),
      holdMs: decodingHoldFor(entry),
      rateWindowMs: rateWindowFor(entry),
      nextPublishAt: 0,
      lastView: null,
      // The transport's planes as last published (null: none).
      lastPlanes: null,
      truncated: false,
      output: null,
      messages: 0,
      lastMessageAt: -Infinity,
      statsMessages: 0,
      statsWorkerMs: 0,
      passbandHz: null,
      rateTicks: [],
      msgsPerSec: 0,
      drops: 0,
      cpuMs: 0,
      cpuShare: 0,
    };
    this.add(run);
    this.emitRuns();
    try {
      const decoderModule = await entry.load();
      if (this.runMap.get(entry.id) !== run) return { ok: false, reason: 'notRunning' };
      const made = multi ? await this.channelTransport(run, decoderModule) : await this.createTransport({
        entry, module: decoderModule, settings, now: this.wallNow, rateHz: run.rateHz,
        audioSink: msg => this.onAudio(run, msg),
      });
      if (this.runMap.get(entry.id) !== run) {
        made.transport.dispose();
        return { ok: false, reason: 'notRunning' };
      }
      run.transport = made.transport;
      run.runsIn = made.runsIn;
    } catch (error) {
      if (this.runMap.get(entry.id) !== run) return { ok: false, reason: 'failed' };
      if (error?.reason === 'worker') {
        // Listed, so the card can say why; never fed.
        run.noWorker = true;
        run.status = statusOf(run, this.clock);
        this.emitRuns();
        return { ok: true };
      }
      this.remove(run);
      this.emitRuns();
      return { ok: false, reason: 'failed' };
    }
    run.status = statusOf(run, this.clock);
    this.emitRuns();
    return { ok: true };
  }

  /** The multi-channel code loads with the first multi-channel run. */
  async channelTransport(run, module) {
    this.multi ??= await import('./multiChannel.js');
    return this.multi.channelTransport(this, run, module);
  }

  /** Stop one run (any reason); false when it is not running. */
  stop(id, reason) {
    void reason;
    const run = this.runMap.get(id);
    if (!run) return false;
    this.remove(run);
    this.dispose(run);
    if (run.output) this.emit(`sdrDecoder:${id}`, null);
    this.emitRuns();
    return true;
  }

  /** Stop every run (a teardown): one run-list event, none when nothing ran. */
  stopAll(reason) {
    void reason;
    if (this.runMap.size === 0) return;
    const runs = this.list;
    this.runMap.clear();
    this.list = [];
    this.vfoIds.clear();
    this.fmVfoIds.clear();
    this.cleanVfoIds.clear();
    this.captureRuns = 0;
    this.captureIqRuns = 0;
    this.stopListening();
    for (const run of runs) {
      this.dispose(run);
      if (run.output) this.emit(`sdrDecoder:${run.id}`, null);
    }
    this.emitRuns();
  }

  /**
   * A jump in the stream (a file seek, a loop's wrap): every
   * decoder starts over, as RDS does. The runs keep going.
   */
  resetAll() {
    // What was queued belongs to the moment before the jump.
    this.audio?.reset();
    for (const run of this.list) {
      run.stage?.reset();
      // The worker is told the capture again with the next block.
      run.ctlRateHz = null;
      try { run.transport?.reset(); } catch { this.fail(run); }
    }
  }

  /** New settings for a running decoder; false when it is not running. */
  setSettings(id, settings) {
    const run = this.runMap.get(id);
    if (!run) return false;
    run.settings = settings;
    // A worker run's new view is read at the next blocks, not after the interval.
    if (run.transport?.kind === 'worker') run.eagerUntil = this.clock + run.interval;
    try {
      run.transport?.setSettings(settings);
      // A main decoder may change its rows here (ism's "mine"
      // flags); publish them now, so an export with no block since (a paused
      // file) never reads the rows from before the change.
      if (run.transport?.kind === 'main') {
        const next = run.transport.snapshot();
        if (next && next !== run.lastView) {
          run.lastView = next;
          this.publish(run);
        }
      }
    } catch { this.fail(run); }
    const view = settingsView(run.entry, settings, run.settingsView);
    if (view !== run.settingsView) {
      run.settingsView = view;
      this.emitRuns();
    }
    return true;
  }

  /**
   * No block for a while (a paused or stalled file): nothing is
   * being decoded, so a decoding run reads listening again at once. Its
   * next message makes it decoding again.
   */
  stalled(nowMs) {
    this.clock = nowMs;
    for (const run of this.list) {
      if (run.status !== 'decoding') continue;
      run.lastMessageAt = -Infinity;
      this.statusChanged(run);
    }
  }

  /** Merge a patch into a running decoder's settings; false when it is not running. */
  patchSettings(id, patch) {
    const run = this.runMap.get(id);
    if (!run) return false;
    return this.setSettings(id, { ...run.settings, ...patch });
  }

  /** The width the VFO was widened to for this run, null when it was not (or no longer is). */
  setRunPassband(id, hz) {
    const run = this.runMap.get(id);
    if (!run || run.passbandHz === hz) return;
    run.passbandHz = hz;
    this.emitRuns();
  }

  /** The run list (frozen; the same array until a value in it changes). */
  runs() {
    return this.summaries;
  }

  /**
   * A run's last published output, or null: `{ id, legalClass, status,
   * view, atMs, planes?, truncated? }`. `planes` is
   * the transport's frozen `{ [plane]: { width, lines, data } }` (a new
   * object only when a plane grew or was cleared), `truncated` true once
   * the run's 32 MiB cap refused rows.
   */
  output(id) {
    return this.runMap.get(id)?.output ?? null;
  }

  // --- internals ----------------------------------------------------------

  add(run) {
    this.runMap.set(run.id, run);
    this.list = [...this.runMap.values()];
    if (run.target.kind === 'vfo') this.vfoIds.add(run.target.vfoId);
    if (run.tap === 'fm') this.fmVfoIds.add(run.target.vfoId);
    if (run.entry.needs.cleanAudio) this.cleanVfoIds.add(run.target.vfoId);
    if (run.tap === 'capture') this.captureRuns += 1;
    if (run.tap === 'captureIq') this.captureIqRuns += 1;
  }

  remove(run) {
    this.runMap.delete(run.id);
    this.list = [...this.runMap.values()];
    this.vfoIds = new Set(this.list.filter(r => r.target.kind === 'vfo').map(r => r.target.vfoId));
    this.fmVfoIds = new Set(this.list.filter(r => r.tap === 'fm').map(r => r.target.vfoId));
    this.cleanVfoIds = new Set(this.list.filter(r => r.entry.needs.cleanAudio).map(r => r.target.vfoId));
    this.captureRuns = this.list.filter(r => r.tap === 'capture').length;
    this.captureIqRuns = this.list.filter(r => r.tap === 'captureIq').length;
    if (this.listenId === run.id) this.stopListening();
  }

  dispose(run) {
    const transport = run.transport;
    run.transport = null;
    // The capture run's magnitude buffer goes with it.
    run.mag = null;
    run.magView = null;
    run.stage = null;
    // A failed or stopped multi-channel
    // run frees its sub-channels' scratch stages too.
    if (run.subs) for (const sub of run.subs) {
      sub.pre = null;
      sub.channel = null;
    }
    try { transport?.dispose(); } catch { /* gone either way */ }
  }

  /** A decoder that threw: `error`, said once; it is not restarted by itself. */
  fail(run) {
    if (run.failed) return;
    run.failed = true;
    if (this.listenId === run.id) this.stopListening();
    this.dispose(run);
    this.statusChanged(run);
  }

  statusChanged(run) {
    const status = statusOf(run, this.clock);
    if (status === run.status) return;
    run.status = status;
    if (run.lastView) this.publish(run);
    this.emitRuns();
  }

  publish(run) {
    const output = { id: run.id, legalClass: run.entry.legalClass, status: run.status, view: run.lastView, atMs: this.clock };
    // The image planes (a view the UI must not write) and the cap's flag.
    if (run.lastPlanes) output.planes = run.lastPlanes;
    if (run.truncated) output.truncated = true;
    run.output = Object.freeze(output);
    this.emit(`sdrDecoder:${run.id}`, run.output);
  }

  emitRuns() {
    const next = this.list.map(run => {
      const summary = {
        id: run.id,
        titleKey: run.entry.titleKey,
        legalClass: run.entry.legalClass,
        tap: run.tap,
        target: run.target,
        status: run.status,
        rateHz: run.rateHz,
        runsIn: run.runsIn,
        msgsPerSec: run.msgsPerSec,
        drops: run.drops,
        cpuShare: run.cpuShare,
        settings: run.settingsView,
        // This run's Listen (its PCM is what the speakers play).
        listen: run.id === this.listenId,
      };
      // The width SdrService set the VFO to for this run.
      if (run.passbandHz) summary.passbandHz = run.passbandHz;
      if (run.status === 'unsupported') summary.reason = run.noWorker ? 'worker' : (run.lowRate ? 'rate' : 'mode');
      if (run.status === 'error') summary.reason = 'failed';
      // The channels, and partlyOutside while the run is fed but some are not.
      if (run.subs) {
        // Before the channels are built the run already has its frequencies:
        // the page adds a channel to this list, so an empty one here would
        // make the first press replace the channel the run started with.
        summary.channels = run.channelsView ?? pendingChannels(run);
        if ((run.status === 'listening' || run.status === 'decoding') && run.subs.some(c => c.outside)) summary.reason = 'partlyOutside';
      }
      return summary;
    });
    const prev = this.summaries;
    const same = next.length === prev.length && next.every((s, i) => {
      const p = prev[i];
      return Object.keys(s).length === Object.keys(p).length
        && Object.keys(s).every(k => s[k] === p[k]);
    });
    if (same) return;
    this.summaries = Object.freeze(next.map(s => Object.freeze(s)));
    this.emit('sdrDecoders', this.summaries);
  }
}
