/**
 * AudioWorklet processor for the radio recorder, shipped as a Blob URL so no
 * separate public/ asset (which Next would not transpile anyway) is needed.
 * The processor batches the 128-frame render quanta into ~4096-frame chunks
 * (about 85 ms at 48 kHz) before posting them to the main thread, keeping the
 * message rate low; buffers are transferred, not copied. A 'flush' message
 * posts the partial tail and answers `{ done: true }`.
 */

const WORKLET_NAME = 'ats-recorder';

const WORKLET_SOURCE = `
class AtsRecorderProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.channels = (options.processorOptions && options.processorOptions.channels) || 1;
    this.cap = 4096;
    this.frames = 0;
    this.bufs = [];
    for (let c = 0; c < this.channels; c++) this.bufs.push(new Float32Array(this.cap));
    this.port.onmessage = (e) => {
      if (e.data === 'flush') {
        this.post();
        this.port.postMessage({ done: true });
      }
    };
  }
  post() {
    if (!this.frames) return;
    const out = this.bufs.map((b) => b.slice(0, this.frames));
    this.port.postMessage({ buffers: out, frames: this.frames }, out.map((b) => b.buffer));
    this.frames = 0;
  }
  process(inputs) {
    const input = inputs[0];
    if (!input || !input.length || !input[0].length) return true;
    const n = input[0].length;
    if (this.frames + n > this.cap) this.post();
    for (let c = 0; c < this.channels; c++) {
      this.bufs[c].set(input[c] || input[0], this.frames);
    }
    this.frames += n;
    return true;
  }
}
registerProcessor('${WORKLET_NAME}', AtsRecorderProcessor);
`;

let workletUrl = null;

/**
 * Returns a (cached) Blob URL serving the recorder worklet module
 * @returns {string} Object URL for audioWorklet.addModule()
 */
const getRecorderWorkletUrl = () => {
  if (!workletUrl) {
    workletUrl = URL.createObjectURL(
      new Blob([WORKLET_SOURCE], { type: 'application/javascript' })
    );
  }
  return workletUrl;
};

export { WORKLET_NAME, getRecorderWorkletUrl };
