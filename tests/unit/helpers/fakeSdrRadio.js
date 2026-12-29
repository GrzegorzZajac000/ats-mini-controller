// The engine's Radio, faked for SdrService connect tests. A test file mocks
// the session shell's module with this one:
//   vi.mock('@/sdr/radio/radio.js', () => import('./helpers/fakeSdrRadio.js'));
// and reads `radios` (every Radio built, in order) to drive their events.
// The service connects through the driver catalog, which builds an
// RtlSdrSource: that class extends Radio, so with the mock it extends this
// fake, and `radios` holds the sources. `stats` is the device's transfer
// stats source (getDetailedTransferStats).
import { createRtlsdrTools } from '@/sdr/sources/rtlsdr/rtlsdrTools.js';

export const radios = [];

const STAGE_SETTERS = Object.freeze({ lna: 'setLNAGain', mixer: 'setMixerGain', vga: 'setVGAGain' });

export class Radio extends EventTarget {
  constructor(options) {
    super();
    this.options = options;
    this.sampleRate = options.sampleRate;
    this.frequency = options.frequency;
    this.running = false;
    this.log = [];
    this.stats = null;
    radios.push(this);
  }
  setSpectrumFrameRate() {}
  setSpectrumEnabled(enabled) { this.log.push(['setSpectrumEnabled', enabled, this.running]); }
  async setFrequencyCorrection() {}
  async setAgcMode() {}
  async setDirectSamplingMethod(method) { this.log.push(['setDirectSamplingMethod', method]); }
  async setTunerBandwidth(hz) { this.log.push(['setTunerBandwidth', hz]); }
  async setHfUpconverter(enabled) {
    this.log.push(['setHfUpconverter', enabled, this.running]);
    return this.running ? { retuned: true } : { retuned: false, reason: 'notRunning' };
  }
  async start(device) { this.log.push(['start']); this.device = device; this.running = true; }
  async stop() { this.log.push(['stop']); this.running = false; }
  isRunning() { return this.running; }
  getSampleRate() { return this.sampleRate; }
  async setSampleRate(rate) { this.sampleRate = rate; return rate; }
  getFrequency() { return this.frequency; }
  async setFrequency(hz) { this.log.push(['setFrequency', hz]); this.frequency = hz; return hz; }
  getDevice() {
    return {
      getTuner: () => ({ constructor: { getInfo: () => ({ name: 'R828D' }) } }),
      getDetailedTransferStats: () => this.stats,
    };
  }
  isBiasTeeEnabled() { return false; }
  async setLNAGain() {}
  async setMixerGain() {}
  async setVGAGain() {}
  pauseStreaming() {}
  resumeStreaming() {}
  setFFTSize() {}
  emit(detail) { this.dispatchEvent(new CustomEvent('radio', { detail })); }

  // The generic source surface (IqSource) over the RTL names above, as a bare shell maps it:
  // what the service calls when a test hands it this fake directly. The
  // RtlSdrSource built on top of it overrides all four with the driver's
  // own mapping (refusals included).
  async setStageGain(id, value) { return this[STAGE_SETTERS[id]](value); }
  async applySetting(key, value) {
    switch (key) {
      case 'hfPath': return this.setHfUpconverter(value === 'auto');
      case 'biasT': return this.enableBiasTee?.(value === true);
      case 'ppm': return this.setFrequencyCorrection(value);
      case 'digitalAgc': return this.setAgcMode(value);
      case 'bandwidth': return this.setTunerBandwidth(value);
      case 'filterTable': return this.setTunerFilterTable?.(value?.table ?? null, value?.context ?? {});
      default: throw new Error(`No setting ${String(key)}`);
    }
  }
  getStats() { return this.stats; }
  tool(id) {
    this.tools ??= createRtlsdrTools(this);
    return this.tools[id] ?? null;
  }
}
