// App code (not a port).
// The CW (Morse) decoder on a CW VFO's audio:
// an adapter round the ATS decoder src/decoders/CwDecoder.js,
// imported unchanged. The borrowed 48 kHz block goes straight in; its text
// becomes rows of a MessageList (textRows.js). Settings: `pitchHz` (the
// VFO's CW pitch, passed by the UI at start), `freqHz` (the VFO, for the
// rows).
import CwDecoder from '../../../decoders/CwDecoder.js';
import { createTextRows } from '../textRows.js';

export function createDecoder({ rateHz, settings = {}, now = () => Date.now() } = {}) {
  let pitch = Number.isFinite(settings.pitchHz) ? settings.pitchHz : 700;
  let rate = rateHz;
  let at = 0;
  const rows = createTextRows({ prefix: 'cw', freqHz: settings.freqHz ?? null });
  const make = () => new CwDecoder({ sampleRate: rate, pitch, onText: text => rows.append(text, at) });
  let cw = make();

  return {
    process(block, blockRate, atMs) {
      if (blockRate && blockRate !== rate) {
        rate = blockRate;
        cw = make();
      }
      at = Number.isFinite(atMs) ? atMs : now();
      cw.process(block);
      rows.tick(at + (block.length * 1000) / rate);
    },
    snapshot() {
      return rows.view();
    },
    stats() {
      return { messages: rows.messages };
    },
    setSettings(next = {}) {
      if (Number.isFinite(next.pitchHz) && next.pitchHz !== pitch) {
        pitch = next.pitchHz;
        cw.setPitch(pitch);
      }
      if (next.freqHz !== undefined) rows.setFreq(next.freqHz);
    },
    reset() {
      cw.reset();
      rows.clear();
    },
    dispose() {
      rows.clear();
    },
  };
}
