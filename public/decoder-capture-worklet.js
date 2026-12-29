// AudioWorklet processor for the digital-mode Decoder panel: batches the
// 128-frame render quanta into ~4096-sample Float32Array blocks and posts
// them to the main thread (transferring the buffer, no copies).
class DecoderCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buffer = new Float32Array(4096);
    this.length = 0;
  }

  process(inputs) {
    const channel = inputs[0] && inputs[0][0];
    if (channel && channel.length > 0) {
      let offset = 0;
      while (offset < channel.length) {
        const n = Math.min(channel.length - offset, this.buffer.length - this.length);
        this.buffer.set(channel.subarray(offset, offset + n), this.length);
        this.length += n;
        offset += n;
        if (this.length === this.buffer.length) {
          const out = this.buffer.slice();
          this.port.postMessage(out, [out.buffer]);
          this.length = 0;
        }
      }
    }
    return true;
  }
}

registerProcessor('decoder-capture', DecoderCaptureProcessor);
