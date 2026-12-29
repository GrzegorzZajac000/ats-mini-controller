// Capture-domain IQ corrections for the VFO/audio path ("Remove DC spike", "Correct IQ imbalance", "Swap I and Q"). App DSP, not
// a port: webusb_rtlsdr demodulates a single stream and corrects nothing,
// while the workspace fans one capture block out to several VFOs — so the
// corrections run ONCE per block in SdrService.handleSamples, after the
// service decimator and before the channels.
//
// Input buffers are borrowed (Radio reuses them), so an enabled correction
// writes into scratch and returns that; with everything off the inputs pass
// through untouched (no copy). The engine's spectrum FFT reads the USB data
// upstream of this and keeps showing the raw spike — standard SDR behavior.
//
// - DC: one-pole blockers (20 Hz corner) on I and Q kill the zero-IF spike
//   without touching modulation the way per-block mean subtraction would.
// - IQ imbalance: smoothed gain ratio (RMS I / RMS Q) plus a first-order
//   orthogonalization (Q −= k·I). Leaky estimates ride through fades; the
//   guards freeze them in silence instead of dividing by zero.
// - Swap: for sticks/converters with the branches crossed.

import { DCBlocker } from './filters.js';

const DC_CORNER_HZ = 20;
// Estimation smoothing: ~20 blocks to converge, slow enough to ignore a
// voice syllable, fast enough to track a band change.
const ESTIMATE_ALPHA = 0.05;
// Below this mean-square level the block is silence: freeze the estimates.
const SILENCE_FLOOR = 1e-10;

export class CaptureCorrector {
  constructor({ sampleRate, dcRemove = true, iqCorrect = true, swapIQ = false } = {}) {
    this.dcI = new DCBlocker(sampleRate, DC_CORNER_HZ);
    this.dcQ = new DCBlocker(sampleRate, DC_CORNER_HZ);
    this.dcRemove = dcRemove;
    this.iqCorrect = iqCorrect;
    this.swapIQ = swapIQ;
    this.gainQ = 1;
    this.phaseK = 0;
    this.scratchI = new Float32Array(0);
    this.scratchQ = new Float32Array(0);
  }

  setSampleRate(sampleRate) {
    this.dcI.setSampleRate(sampleRate);
    this.dcQ.setSampleRate(sampleRate);
  }

  setDcRemove(enabled) {
    this.dcRemove = enabled === true;
  }

  setIqCorrect(enabled) {
    this.iqCorrect = enabled === true;
  }

  setSwapIQ(enabled) {
    this.swapIQ = enabled === true;
  }

  reset() {
    this.dcI.reset();
    this.dcQ.reset();
    this.gainQ = 1;
    this.phaseK = 0;
  }

  /**
   * @param {Float32Array} I borrowed capture I branch
   * @param {Float32Array} Q borrowed capture Q branch
   * @returns {{I: Float32Array, Q: Float32Array}} inputs when idle, scratch otherwise
   */
  process(I, Q) {
    if (!this.dcRemove && !this.iqCorrect && !this.swapIQ) return { I, Q };
    const n = I.length;
    if (this.scratchI.length < n) {
      this.scratchI = new Float32Array(n);
      this.scratchQ = new Float32Array(n);
    }
    const outI = this.scratchI.subarray(0, n);
    const outQ = this.scratchQ.subarray(0, n);
    const srcI = this.swapIQ ? Q : I;
    const srcQ = this.swapIQ ? I : Q;
    if (this.dcRemove) {
      this.dcI.processBlock(srcI, outI);
      this.dcQ.processBlock(srcQ, outQ);
    } else {
      outI.set(srcI);
      outQ.set(srcQ);
    }
    if (this.iqCorrect) {
      let powerI = 0;
      let powerQ = 0;
      let corr = 0;
      for (let i = 0; i < n; i++) {
        powerI += outI[i] * outI[i];
        powerQ += outQ[i] * outQ[i];
        corr += outI[i] * outQ[i];
      }
      powerI /= n;
      powerQ /= n;
      corr /= n;
      if (powerI > SILENCE_FLOOR && powerQ > SILENCE_FLOOR) {
        const targetGain = Math.sqrt(powerI / powerQ);
        const targetK = corr / powerI;
        // Clamp the per-block targets: a tone exactly on a bin edge can
        // throw a wild ratio for one block and must not yank the filter.
        this.gainQ += ESTIMATE_ALPHA * (Math.max(0.5, Math.min(2, targetGain)) - this.gainQ);
        this.phaseK += ESTIMATE_ALPHA * (Math.max(-0.5, Math.min(0.5, targetK)) - this.phaseK);
      }
      for (let i = 0; i < n; i++) {
        outQ[i] = outQ[i] * this.gainQ - outI[i] * this.phaseK;
      }
    }
    return { I: outI, Q: outQ };
  }
}
