// App code (not a port).
// Listen: a Worker decoder's PCM (48 kHz,
// posted in bursts) queued for the service's mix, which takes each block's
// share on the STREAM's clock (frames = block × 48 000 / effective rate,
// the fraction carried by the caller). A decoder's clock that runs a few
// ppm off the stream's then shows as a slowly moving fill, never as a
// growing delay: the queue holds a target latency and counts every gap it
// pads and every stretch it drops.
//
// Rules:
// - It starts (and restarts after an underrun) PRIMING: take() gives
//   silence until the fill reaches the target plus half the largest burst
//   seen, so a burst's arrival does not take the fill under the target.
// - Primed, a take() longer than the fill plays what there is, pads the
//   rest with silence and goes back to priming: one underrun.
// - A push that does not fit the capacity drops the OLDEST frames, and a
//   fill more than a burst plus HIGH_MARGIN_MS over the priming level (a
//   flood after a stall, a decoder clock running fast for hours) is
//   trimmed back to it, oldest first: one overrun a push. Bursts count up
//   to MAX_BURST_MS.
// - Mono pushes play on both channels. take() returns views of buffers the
//   queue reuses: valid until the next take().

const HIGH_MARGIN_MS = 50;
/** By tag, not instanceof: a posted array may come from another realm. */
const isF32 = x => Object.prototype.toString.call(x) === '[object Float32Array]';
const MAX_BURST_MS = 250;

export class DecoderAudioQueue {
  /** @param {{ rateHz?: number, capacityMs?: number, targetMs?: number }} [options] */
  constructor({ rateHz = 48_000, capacityMs = 1_000, targetMs = 250 } = {}) {
    this.rateHz = rateHz;
    this.capacity = Math.max(1, Math.round((capacityMs * rateHz) / 1000));
    this.target = Math.round((targetMs * rateHz) / 1000);
    this.margin = Math.round((HIGH_MARGIN_MS * rateHz) / 1000);
    // A push larger than this (a flood after a stall) is not a burst size to plan for.
    this.maxBurst = Math.min(this.capacity >> 1, Math.round((MAX_BURST_MS * rateHz) / 1000));
    this.L = new Float32Array(this.capacity);
    this.R = new Float32Array(this.capacity);
    this.outL = new Float32Array(0);
    this.outR = new Float32Array(0);
    this.underruns = 0;
    this.overruns = 0;
    this.padded = 0;
    this.dropped = 0;
    this.reset();
  }

  /** Empties the queue (Listen turned on or off, a run stopped, a seek); the counters stay. */
  reset() {
    this.read = 0;
    this.fill = 0;
    this.primed = false;
    this.burst = 0;
  }

  /** The fill level that ends priming. */
  primeLevel() {
    return Math.min(this.capacity, this.target + (this.burst >> 1));
  }

  /** Drop the oldest `n` frames. */
  drop(n) {
    this.read = (this.read + n) % this.capacity;
    this.fill -= n;
    this.dropped += n;
  }

  /** @param {Float32Array} L @param {Float32Array} [R] (absent: mono, played on both) */
  push(L, R = null) {
    if (!isF32(L) || (R !== null && (!isF32(R) || R.length !== L.length))) {
      throw new Error('audioQueue: push(L, R?) takes Float32Arrays of one length');
    }
    let src = 0;
    let n = L.length;
    if (n === 0) return;
    if (n > this.burst) this.burst = Math.min(n, this.maxBurst);
    if (n > this.capacity) {
      // Only the newest capacity's worth can be kept.
      src = n - this.capacity;
      this.dropped += src;
      n = this.capacity;
    }
    const over = this.fill + n - this.capacity;
    let dropped = src > 0;
    if (over > 0) {
      this.drop(over);
      dropped = true;
    }
    let write = (this.read + this.fill) % this.capacity;
    for (let i = 0; i < n; i++) {
      this.L[write] = L[src + i];
      this.R[write] = R ? R[src + i] : L[src + i];
      write += 1;
      if (write === this.capacity) write = 0;
    }
    this.fill += n;
    const level = this.primeLevel();
    if (!this.primed && this.fill >= level) this.primed = true;
    else if (this.primed && this.fill > level + this.burst + this.margin) {
      this.drop(this.fill - level);
      dropped = true;
    }
    if (dropped) this.overruns += 1;
  }

  /** `frames` of output: { left, right }, views valid until the next take(). */
  take(frames) {
    if (this.outL.length < frames) {
      this.outL = new Float32Array(frames);
      this.outR = new Float32Array(frames);
    }
    const left = this.outL.subarray(0, frames);
    const right = this.outR.subarray(0, frames);
    if (!this.primed) {
      left.fill(0);
      right.fill(0);
      return { left, right };
    }
    const n = Math.min(frames, this.fill);
    let at = this.read;
    for (let i = 0; i < n; i++) {
      left[i] = this.L[at];
      right[i] = this.R[at];
      at += 1;
      if (at === this.capacity) at = 0;
    }
    this.read = at;
    this.fill -= n;
    if (n < frames) {
      left.fill(0, n);
      right.fill(0, n);
      this.padded += frames - n;
      this.underruns += 1;
      this.primed = false;
    }
    return { left, right };
  }

  /** @returns {{ underruns: number, overruns: number, padded: number, dropped: number, bufferedMs: number, primed: boolean }} */
  stats() {
    return {
      underruns: this.underruns,
      overruns: this.overruns,
      padded: this.padded,
      dropped: this.dropped,
      bufferedMs: (this.fill * 1000) / this.rateHz,
      primed: this.primed,
    };
  }
}
