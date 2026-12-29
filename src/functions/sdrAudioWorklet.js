/**
 * AudioWorklet processor for the SDR receiver, shipped as a Blob URL so no
 * separate public/ asset (which Next would not transpile anyway) is needed —
 * the same pattern as recorderWorklet.js. The processor keeps a 64K-sample
 * ring buffer: the main thread posts mixed VFO audio (`{ type: 'samples',
 * samples, right? }`), playback starts once prefills, and starvation fades
 * out and re-enters prefill instead of crackling. Messages: 'samples' to
 * enqueue, 'reset' to drop everything, 'getStats' for buffer diagnostics.
 *
 * App code, first written in the author's webusb_rtlsdr prototype
 * (unpublished; its demo/audio-worklet-processor.js). The demo's console.log
 * instrumentation is dropped: engine audio code stays silent.
 *
 * APP DEVIATION (Audio slice): stereo. A mono post (no `right`) plays
 * dual-mono; a stereo post carries the R branch in `right` (same length)
 * and plays L/R. The R ring has its own positions, and a mono post drops
 * pending R, so stereo never reads stale data after a mono block. Stats
 * stay L-channel (shape unchanged).
 */

const WORKLET_NAME = 'sdr-audio';

const WORKLET_SOURCE = `
class SdrAudioProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ringBuffer = new Float32Array(65536);
    this.writePos = 0;
    this.readPos = 0;
    // APP DEVIATION: the R ring (positions of its own; see header).
    this.ringBufferR = new Float32Array(65536);
    this.writePosR = 0;
    this.readPosR = 0;
    this.bufferMask = 65535;
    this.started = false;
    this.prefillTarget = 8192;
    this.underflows = 0;
    this.overflows = 0;
    this.samplesReceived = 0;
    this.samplesPlayed = 0;
    this.processCount = 0;
    this.lastSampleMin = 0;
    this.lastSampleMax = 0;
    this.lastSampleRms = 0;
    this.port.onmessage = (event) => {
      if (event.data.type === 'samples') {
        this.enqueueSamples(event.data.samples, event.data.right ?? null);
      } else if (event.data.type === 'reset') {
        this.reset();
      } else if (event.data.type === 'getStats') {
        this.sendStats();
      }
    };
  }
  enqueueSamples(samples, right) {
    const length = samples.length;
    let min = Infinity;
    let max = -Infinity;
    let sumSq = 0;
    for (let i = 0; i < length; i++) {
      const s = samples[i];
      if (s < min) min = s;
      if (s > max) max = s;
      sumSq += s * s;
    }
    const available = (this.writePos - this.readPos + 65536) & this.bufferMask;
    const freeSpace = 65536 - available - 1;
    if (length > freeSpace) {
      this.overflows++;
      const shortfall = length - freeSpace;
      this.readPos = (this.readPos + shortfall) & this.bufferMask;
    }
    const firstLen = Math.min(length, 65536 - this.writePos);
    this.ringBuffer.set(samples.subarray(0, firstLen), this.writePos);
    if (firstLen < length) {
      this.ringBuffer.set(samples.subarray(firstLen), 0);
    }
    this.writePos = (this.writePos + length) & this.bufferMask;
    // APP DEVIATION: the R branch rides its own ring; a mono post (or a
    // length mismatch) drops pending R instead of enqueueing it.
    if (right && right.length === length) {
      const ravailable = (this.writePosR - this.readPosR + 65536) & this.bufferMask;
      const rfree = 65536 - ravailable - 1;
      if (length > rfree) {
        this.readPosR = (this.readPosR + (length - rfree)) & this.bufferMask;
      }
      const rfirst = Math.min(length, 65536 - this.writePosR);
      this.ringBufferR.set(right.subarray(0, rfirst), this.writePosR);
      if (rfirst < length) {
        this.ringBufferR.set(right.subarray(rfirst), 0);
      }
      this.writePosR = (this.writePosR + length) & this.bufferMask;
    } else {
      this.readPosR = this.writePosR;
    }
    this.lastSampleMin = min;
    this.lastSampleMax = max;
    this.lastSampleRms = length > 0 ? Math.sqrt(sumSq / length) : 0;
    this.samplesReceived += length;
  }
  reset() {
    this.writePos = 0;
    this.readPos = 0;
    this.writePosR = 0;
    this.readPosR = 0;
    this.started = false;
    this.underflows = 0;
    this.overflows = 0;
    this.samplesReceived = 0;
    this.samplesPlayed = 0;
    this.processCount = 0;
  }
  sendStats() {
    const available = (this.writePos - this.readPos + 65536) & this.bufferMask;
    this.port.postMessage({
      type: 'stats',
      available,
      fillPercent: (available / 65536) * 100,
      underflows: this.underflows,
      overflows: this.overflows,
      samplesReceived: this.samplesReceived,
      samplesPlayed: this.samplesPlayed,
      started: this.started,
      processCount: this.processCount,
      sampleMin: this.lastSampleMin,
      sampleMax: this.lastSampleMax,
      sampleRms: this.lastSampleRms
    });
  }
  process(inputs, outputs, parameters) {
    this.processCount++;
    const output = outputs[0];
    if (!output || output.length === 0) return true;
    const channel = output[0];
    // APP DEVIATION: stereo. R plays only when it covers the whole
    // quantum; anything short of that (mono posts, starvation) plays
    // dual-mono, so a channel can never go silent on one side alone.
    const channelR = output.length > 1 ? output[1] : null;
    const ravailable = (this.writePosR - this.readPosR + 65536) & this.bufferMask;
    const available = (this.writePos - this.readPos + 65536) & this.bufferMask;
    if (!this.started) {
      if (available < this.prefillTarget) {
        for (let i = 0; i < channel.length; i++) channel[i] = 0;
        if (channelR) {
          for (let i = 0; i < channelR.length; i++) channelR[i] = 0;
        }
        return true;
      }
      this.started = true;
      this.port.postMessage({ type: 'started' });
    }
    if (available >= channel.length) {
      const wantStereo = channelR && ravailable >= channel.length;
      for (let i = 0; i < channel.length; i++) {
        channel[i] = this.ringBuffer[this.readPos];
        this.readPos = (this.readPos + 1) & this.bufferMask;
      }
      if (wantStereo) {
        for (let i = 0; i < channel.length; i++) {
          channelR[i] = this.ringBufferR[this.readPosR];
          this.readPosR = (this.readPosR + 1) & this.bufferMask;
        }
      } else if (channelR) {
        channelR.set(channel);
      }
      this.samplesPlayed += channel.length;
    } else if (available > 0) {
      let i = 0;
      while (i < available) {
        channel[i] = this.ringBuffer[this.readPos];
        this.readPos = (this.readPos + 1) & this.bufferMask;
        i++;
      }
      const lastSample = channel[i - 1] || 0;
      const fadeLen = channel.length - i;
      for (let j = 0; j < fadeLen; j++) {
        const fadeOut = 1 - (j / fadeLen);
        channel[i + j] = lastSample * fadeOut;
      }
      if (channelR) channelR.set(channel);
      this.samplesPlayed += available;
      this.underflows++;
      this.started = false;
    } else {
      for (let i = 0; i < channel.length; i++) channel[i] = 0;
      if (channelR) {
        for (let i = 0; i < channelR.length; i++) channelR[i] = 0;
      }
      this.underflows++;
      this.started = false;
    }
    return true;
  }
}
registerProcessor('${WORKLET_NAME}', SdrAudioProcessor);
`;

let workletUrl = null;

/**
 * Returns a (cached) Blob URL serving the SDR audio worklet module
 * @returns {string} Object URL for audioWorklet.addModule()
 */
const getSdrAudioWorkletUrl = () => {
  if (!workletUrl) {
    workletUrl = URL.createObjectURL(
      new Blob([WORKLET_SOURCE], { type: 'application/javascript' })
    );
  }
  return workletUrl;
};

export { WORKLET_NAME as SDR_AUDIO_WORKLET_NAME, getSdrAudioWorkletUrl };
// The raw source, exported for the syntax test (lint never parses the
// template string, and a typo would otherwise surface only at connect).
export { WORKLET_SOURCE as SDR_AUDIO_WORKLET_SOURCE };
