// App code, written for ATS Mini Controller (2026).
//
// A recorded IQ capture as a source: the first driver that is not a stick. It reads the file block by
// block (Blob.slice(a, b).arrayBuffer(), two blocks read ahead), converts
// each block from the file's datatype with the app's own converter, and
// emits float32 samples at the FILE's rate, paced on its own clock: no
// resampling, the service runs its chain at the file's rate.
//
// Pacing (moved from the removed recording/iqPlayback.js IqPlayer, whose
// values were measured there): each block is due one block of file time
// after the previous one's due time, divided by the speed; the delay is
// re-derived from the due time on every tick, so timer rounding never
// accumulates, and the first block plays at once. A tick later than
// IQ_MAX_LAG_BLOCKS blocks behind its due time (a throttled background tab)
// gives the backlog up instead of bursting it through the DSP chain.
//
// The block: the IqPlayer pumped 65 536 frames, 64 ms at 1.024 MS/s. A
// file may run at 48 kS/s, where 65 536 frames are 1.4 s, far longer than
// anything the live chain is fed in one go (a stick's transfers are ~10 ms),
// so a block here is the power of two nearest above IQ_BLOCK_MS of file
// time, at most 65 536 frames.
//
// Transport: opening plays from 0; pause keeps the source running; at
// the end without loop it parks ("ended", still running) and play restarts
// from 0; with loop it wraps to frame 0, and says so ('wrap') before the
// next pass; seek lands on a frame boundary inside [0, duration). The pause
// tokens park the stream without losing the place: a file has no live
// signal to miss. getStats() stays null: there are no transfers to count,
// and the health poll then gives no throughput verdict.

import { converterFor } from '../../dsp/converters.js';
import { IqSource } from '../IqSource.js';
import { SourceError } from '../sourceErrors.js';
import { bytesPerSample } from '../formats.js';
import { IQFILE_DRIVER_ID, IQFILE_STATIC_CAPABILITIES, iqFileCapabilities } from './iqFileCapabilities.js';

export const IQ_BLOCK_MS = 64;
export const IQ_BLOCK_MAX_FRAMES = 65_536;
export const IQ_MAX_LAG_BLOCKS = 4;
// Blocks read ahead of the one playing.
export const IQ_READ_AHEAD_BLOCKS = 2;

/** Frames per block at a file rate: ≥ IQ_BLOCK_MS of file time, a power of two, ≤ 65 536. */
export function blockFramesFor(sampleRate) {
  const want = Math.max(1, Math.ceil((sampleRate * IQ_BLOCK_MS) / 1000));
  return Math.min(IQ_BLOCK_MAX_FRAMES, 2 ** Math.ceil(Math.log2(want)));
}

function unreadable(cause) {
  const error = new SourceError('transfer', 'The recording can no longer be read', { cause });
  error.detail = 'unreadable';
  return error;
}

/**
 * @typedef {Object} PlaybackState
 * @property {boolean} playing     samples flow (not paused by the user, not ended)
 * @property {boolean} ended       parked at the end of a file without loop
 * @property {number} positionSec  the playhead
 * @property {number} durationSec
 * @property {boolean} loop
 * @property {number} speed
 */

/**
 * Plays from frame 0 on start(). isRunning() stays true from start() to
 * stop(), paused and ended included. 'radio' events: started, samples
 * (borrowed float32 at the FILE rate, no resampling), error (one, a failed
 * read: SourceError('transfer') with `detail: 'unreadable'`), stopped, and
 * { type: 'playback', cause, state: PlaybackState } on structural changes
 * only (start, play, pause, end, seek, loop, speed, wrap; never per block).
 */
export class IqFileSource extends IqSource {
  static staticCapabilities() {
    return IQFILE_STATIC_CAPABILITIES;
  }

  /**
   * @param {{ file: Blob, offset: number, bytes: number, sampleFormat: string, sampleRate: number,
   *   centreHz: number, name?: string, now?: () => number, setTimer?: Function, clearTimer?: Function }} options
   */
  constructor({ file, offset = 0, bytes, sampleFormat, sampleRate, centreHz, name = '', now, setTimer, clearTimer }) {
    super();
    this.file = file;
    this.offset = offset;
    this.sampleFormat = sampleFormat;
    this.bytesPerSample = bytesPerSample(sampleFormat);
    this.frames = Math.floor(bytes / this.bytesPerSample);
    this.sampleRate = sampleRate;
    this.centreHz = centreHz;
    this.name = name;
    this.now = now ?? (() => performance.now());
    this.setTimer = setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = clearTimer ?? (handle => clearTimeout(handle));
    this.blockFrames = blockFramesFor(sampleRate);
    this.converter = converterFor(sampleFormat);
    this.running = false;
    this.starting = false;
    this.startToken = null;
    this.playing = false;
    this.ended = false;
    this.loop = false;
    this.speed = 1;
    // The next frame to emit; the last emitted block (the playhead runs over it).
    this.position = 0;
    this.headFrame = 0;
    this.headFrames = 0;
    this.headAt = 0;
    this.due = 0;
    this.timer = null;
    // Reads by block start frame (the read-ahead).
    this.reads = new Map();
    // Each tick takes a number; one that a newer tick superseded (a seek,
    // a play after a pause, while its read was on its way) does nothing.
    this.tickSeq = 0;
  }

  get capabilities() {
    return iqFileCapabilities({
      driverId: IQFILE_DRIVER_ID,
      label: this.name,
      file: { sampleFormat: this.sampleFormat, sampleRate: this.sampleRate, centreHz: this.centreHz },
    });
  }

  get durationSec() {
    return this.frames / this.sampleRate;
  }

  // --- the IqSource surface -------------------------------------------------

  async start() {
    if (this.running) throw new SourceError('busy', 'Already playing');
    if (this.frames < 1) throw new SourceError('invalid', 'The recording holds no samples');
    this.tickSeq++;
    const token = {};
    this.startToken = token;
    this.reads.clear();
    this.position = 0;
    this.headFrame = 0;
    this.headFrames = 0;
    this.ended = false;
    this.starting = true;
    // The first block is read before the source counts as started: a file
    // that cannot be read fails the open, not a stream.
    let first;
    try {
      first = await this.read(0);
    } catch (e) {
      this.reads.clear();
      throw e instanceof SourceError ? e : unreadable(e);
    } finally {
      this.starting = false;
    }
    // stop() came while the first block was on its way: it
    // stays stopped, it never starts playing behind the caller's back.
    if (this.startToken !== token) throw new SourceError('closed', 'Stopped while opening');
    this.running = true;
    this.playing = true;
    this.reads.set(0, Promise.resolve(first));
    this.emitRadio({ type: 'started' });
    this.emitPlayback('start');
    this.due = this.now();
    this.schedule(0);
  }

  async stop() {
    if (!this.running) {
      // A start still reading its first block gives up (start() rejects).
      if (this.starting) this.startToken = null;
      return;
    }
    this.halt();
    this.emitRadio({ type: 'stopped' });
  }

  isRunning() {
    return this.running;
  }

  async setFrequency() {
    throw new SourceError('unsupported', 'A recording cannot be retuned');
  }

  getFrequency() {
    return this.centreHz;
  }

  async setSampleRate(hz) {
    if (hz !== this.sampleRate) throw new SourceError('invalid', 'A recording plays at its own rate');
    return this.sampleRate;
  }

  getSampleRate() {
    return this.sampleRate;
  }

  pauseStreaming() {
    const token = super.pauseStreaming();
    this.cancelTimer();
    return token;
  }

  resumeStreaming(token) {
    const held = this.isStreamPaused();
    super.resumeStreaming(token);
    if (held && !this.isStreamPaused() && this.running && this.playing) this.restartClock();
  }

  // --- transport ------------------------------------------------------------

  /** Resume (or, ended, restart from 0). @returns {boolean} false when not started */
  play() {
    if (!this.running) return false;
    if (this.playing) return true;
    if (this.ended) {
      this.ended = false;
      this.moveTo(0);
    }
    this.playing = true;
    this.emitPlayback('play');
    this.restartClock();
    return true;
  }

  /** Hold the position; the source stays running. @returns {boolean} false when not started */
  pause() {
    if (!this.running) return false;
    if (!this.playing) return true;
    this.playing = false;
    this.cancelTimer();
    this.emitPlayback('pause');
    return true;
  }

  /** Go to a frame boundary, clamped to [0, duration). @returns {number} the position landed on, s */
  seek(sec) {
    const target = Number.isFinite(sec) ? Math.round(sec * this.sampleRate) : 0;
    const frame = Math.max(0, Math.min(this.frames - 1, target));
    this.ended = false;
    this.moveTo(frame);
    this.emitPlayback('seek');
    if (this.running && this.playing) this.restartClock();
    return frame / this.sampleRate;
  }

  /** @returns {boolean} the loop now */
  setLoop(on) {
    const loop = on === true;
    if (loop !== this.loop) {
      this.loop = loop;
      // Read-ahead past the end depends on it.
      this.keepOnlyRead(this.position);
      this.emitPlayback('loop');
    }
    return this.loop;
  }

  /** One of capabilities.playback.speeds, else rejects SourceError('invalid'). @returns {Promise<number>} */
  async setSpeed(speed) {
    if (!this.capabilities.playback.speeds.includes(speed)) throw new SourceError('invalid', 'Not an offered speed');
    if (speed !== this.speed) {
      // The block playing keeps its due time; the next ones follow the new speed.
      this.speed = speed;
      this.emitPlayback('speed');
    }
    return this.speed;
  }

  /** Relabel the capture centre: ranges and maxTuneHz follow; nothing is re-read. @returns {number} */
  setCentreHz(hz) {
    if (Number.isFinite(hz) && hz >= 0) this.centreHz = hz;
    return this.centreHz;
  }

  /** @returns {PlaybackState} */
  playbackState() {
    return {
      playing: this.running && this.playing,
      ended: this.ended,
      positionSec: this.playhead() / this.sampleRate,
      durationSec: this.durationSec,
      loop: this.loop,
      speed: this.speed,
    };
  }

  /** Blocks requested and not yet emitted (the read-ahead bound). */
  readAhead() {
    return this.reads.size;
  }

  // --- inside ---------------------------------------------------------------

  playhead() {
    if (!this.running || !this.playing || this.isStreamPaused() || this.headFrames === 0) return this.position;
    const elapsed = ((this.now() - this.headAt) * this.sampleRate * this.speed) / 1000;
    return Math.min(this.headFrame + Math.max(0, Math.floor(elapsed)), this.headFrame + this.headFrames, this.frames);
  }

  emitPlayback(cause) {
    this.emitRadio({ type: 'playback', cause, state: this.playbackState() });
  }

  halt() {
    this.running = false;
    this.playing = false;
    this.tickSeq++;
    this.cancelTimer();
    this.reads.clear();
  }

  cancelTimer() {
    if (this.timer !== null) this.clearTimer(this.timer);
    this.timer = null;
  }

  restartClock() {
    this.cancelTimer();
    this.due = this.now();
    this.schedule(0);
  }

  schedule(ms) {
    this.cancelTimer();
    this.timer = this.setTimer(() => {
      this.timer = null;
      this.tick();
    }, Math.max(0, ms));
  }

  moveTo(frame) {
    this.tickSeq++;
    this.reads.clear();
    this.position = frame;
    this.headFrame = frame;
    this.headFrames = 0;
  }

  keepOnlyRead(frame) {
    for (const start of [...this.reads.keys()]) if (start !== frame) this.reads.delete(start);
  }

  /** Where the block after the one starting at `frame` starts, or null (the end without loop). */
  nextStart(frame) {
    const next = frame + Math.min(this.blockFrames, this.frames - frame);
    if (next < this.frames) return next;
    return this.loop ? 0 : null;
  }

  /** The bytes of the block starting at `frame`. */
  read(frame) {
    const n = Math.min(this.blockFrames, this.frames - frame);
    const from = this.offset + frame * this.bytesPerSample;
    return this.file.slice(from, from + n * this.bytesPerSample).arrayBuffer();
  }

  /** The block at `frame`, from the read-ahead or now; then the next ones are asked for. */
  take(frame) {
    let pending = this.reads.get(frame);
    if (!pending) {
      pending = this.read(frame);
      this.reads.set(frame, pending);
    }
    // A read-ahead that is never awaited (a seek dropped it) must not
    // reject unhandled.
    pending.catch(() => {});
    return pending;
  }

  prefetch(after) {
    let frame = after;
    for (let i = 0; i < IQ_READ_AHEAD_BLOCKS && frame !== null; i++) {
      if (!this.reads.has(frame)) this.take(frame);
      frame = this.nextStart(frame);
    }
  }

  async tick() {
    if (!this.running || !this.playing || this.isStreamPaused()) return;
    const seq = ++this.tickSeq;
    // The end: parked without loop, wrapped with it (said before the next pass).
    if (this.position >= this.frames) {
      if (!this.loop) {
        this.playing = false;
        this.ended = true;
        this.headFrames = 0;
        this.position = this.frames;
        this.emitPlayback('end');
        return;
      }
      this.moveTo(0);
      const wrapped = this.tickSeq;
      this.emitPlayback('wrap');
      // A listener may have stopped, paused or moved the source.
      if (wrapped !== this.tickSeq) return;
      return this.tick();
    }
    const frame = this.position;
    let buffer;
    try {
      buffer = await this.take(frame);
    } catch (e) {
      if (seq !== this.tickSeq || !this.running) return;
      this.halt();
      this.emitRadio({ type: 'error', error: unreadable(e) });
      this.emitRadio({ type: 'stopped' });
      return;
    }
    if (seq !== this.tickSeq || !this.running || !this.playing || this.isStreamPaused()) return;
    this.reads.delete(frame);
    const now = this.now();
    const msPerFrame = 1000 / (this.sampleRate * this.speed);
    const maxLagMs = IQ_MAX_LAG_BLOCKS * this.blockFrames * msPerFrame;
    if (now - this.due > maxLagMs) this.due = now;
    const { I, Q } = this.converter.convert(buffer);
    this.position = frame + I.length;
    this.headFrame = frame;
    this.headFrames = I.length;
    this.headAt = Math.max(now, this.due);
    this.due += I.length * msPerFrame;
    const next = this.position >= this.frames ? (this.loop ? 0 : null) : this.position;
    if (next !== null) this.prefetch(next);
    this.emitRadio({ type: 'samples', I, Q });
    // A listener may have stopped, paused or moved the source.
    if (seq !== this.tickSeq || !this.running || !this.playing || this.isStreamPaused()) return;
    this.schedule(this.due - this.now());
  }
}
