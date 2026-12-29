// CTCSS tone detector for the squelch gate.
// App DSP, not a port. A running Goertzel at the selected sub-audible tone
// (67–254 Hz) over the demodulated VFO audio: audio blocks are only a few
// hundred samples at 48 kHz, far too short for one-shot 67 Hz resolution,
// so the resonator state persists across blocks and the verdict evaluates
// every EVAL_SAMPLES (~85 ms — a tone burst opens the gate within a
// tenth of a second, fast enough to catch a repeater's tail).
//
// A tone counts when its bin power exceeds both an absolute floor (quiet
// receiver) and a relative share of the block power (speech without tone),
// with a two-verdict hysteresis so a fluttering tone does not chatter the
// gate. DCS (134 bps Golay-coded data) is not a tone detect: the
// `tones` decoder reads it.

const EVAL_SAMPLES = 4096;
// Two consecutive verdicts to flip either way.
const VERDICTS_TO_FLIP = 2;
// Absolute tone-power floor (a pure 0.001 tone still scores ~4).
const ABS_FLOOR = 1e-5;
// Goertzel concentrates a tone as (A·N/2)² but spreads white noise as
// σ²N, so the tone bin must exceed ~8× the noise-per-bin energy. Tuned
// against synthetic tone+noise in tests/unit/sdrRadio.test.js.
const REL_RATIO = 8;

export class CtcssDetector {
  constructor({ sampleRate, frequency }) {
    this.sampleRate = sampleRate;
    this.setFrequency(frequency);
    this.reset();
  }

  setFrequency(frequency) {
    const normalized = frequency / this.sampleRate;
    this.coeff = 2 * Math.cos(2 * Math.PI * normalized);
    this.reset();
  }

  reset() {
    this.s0 = 0;
    this.s1 = 0;
    this.s2 = 0;
    this.count = 0;
    this.blockPower = 0;
    this.tonePresent = false;
    this.pending = 0;
  }

  /**
   * Feed one audio block; returns whether the tone is currently verdict-open.
   * @param {Float32Array} audio demodulated VFO audio (never muted here)
   */
  process(audio) {
    for (let i = 0; i < audio.length; i++) {
      const sample = audio[i];
      this.s0 = sample + this.coeff * this.s1 - this.s2;
      this.s2 = this.s1;
      this.s1 = this.s0;
      this.blockPower += sample * sample;
      this.count += 1;
      if (this.count >= EVAL_SAMPLES) this.evaluate();
    }
    return this.tonePresent;
  }

  evaluate() {
    const tonePower = this.s1 * this.s1 + this.s2 * this.s2 - this.coeff * this.s1 * this.s2;
    const meanPower = this.blockPower / Math.max(1, this.count);
    const detected = tonePower > ABS_FLOOR && tonePower > REL_RATIO * meanPower * this.count;
    if (detected === this.tonePresent) {
      this.pending = 0;
    } else if (++this.pending >= VERDICTS_TO_FLIP) {
      this.tonePresent = detected;
      this.pending = 0;
    }
    this.s0 = 0;
    this.s1 = 0;
    this.s2 = 0;
    this.count = 0;
    this.blockPower = 0;
  }
}
