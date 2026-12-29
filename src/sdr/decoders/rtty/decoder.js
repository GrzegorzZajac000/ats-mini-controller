// App code (not a port).
// The RTTY decoder on a USB/LSB VFO's audio:
// an adapter round the ATS decoder src/decoders/RttyDecoder.js,
// imported unchanged. The 48 kHz block is decimated to 12 kS/s first; its text
// becomes rows of a MessageList (textRows.js). Settings: `baud`
// (45.45/50/75), `shiftHz` (170/425/850), `centreHz` (the audio centre of
// the mark/space pair), `reverse`, `freqHz` (the VFO, for the rows),
// `vfoMode` (the VFO's mode, from the host): amateur RTTY puts
// mark on the higher RF frequency, which a USB VFO hears as the HIGHER audio
// tone while the ATS decoder takes mark as the lower one (LSB), so on USB
// the decoder's own reverse is flipped. `reverse` means "this signal is the
// other way round" on either sideband.
import RttyDecoder from '../../../decoders/RttyDecoder.js';
import { FIRFilter } from '../../dsp/filters.js';
import { createTextRows } from '../textRows.js';

const DEFAULTS = Object.freeze({ baud: 45.45, shiftHz: 170, centreHz: 1000, reverse: false, vfoMode: null });

function pick(settings, base) {
  return {
    baud: Number.isFinite(settings.baud) ? settings.baud : base.baud,
    shiftHz: Number.isFinite(settings.shiftHz) ? settings.shiftHz : base.shiftHz,
    centreHz: Number.isFinite(settings.centreHz) ? settings.centreHz : base.centreHz,
    reverse: typeof settings.reverse === 'boolean' ? settings.reverse : base.reverse,
    vfoMode: typeof settings.vfoMode === 'string' ? settings.vfoMode : base.vfoMode,
  };
}

/** The ATS decoder's reverse: mark is its lower tone, unless the sideband or the user flips it. */
const atsReverse = conf => conf.reverse !== (conf.vfoMode === 'usb');

// The ATS decoder runs at the rate it is given; at 48 kHz it cost 0.05× of
// an NFM VFO (the budget at its limit). RTTY lives below 3 kHz (centre
// ≤ 2.5 kHz + half an 850 Hz shift), so the audio is low-passed and
// decimated to 12 kS/s first, as the FT8 adapter does.
const RTTY_RATE_HZ = 12_000;
const FILTER_TAPS = 48;
const CUTOFF_HZ = 4_000;

export function createDecoder({ rateHz, settings = {}, now = () => Date.now() } = {}) {
  let conf = pick(settings, DEFAULTS);
  let rate = rateHz;
  let at = 0;
  const rows = createTextRows({ prefix: 'rt', freqHz: settings.freqHz ?? null });
  let factor = 1;
  let filter = null;
  let phase = 0;
  let scratch = new Float32Array(0);
  const configureRate = () => {
    factor = Math.max(1, Math.floor(rate / RTTY_RATE_HZ));
    filter = factor > 1 ? FIRFilter.lowPass(rate, CUTOFF_HZ, FILTER_TAPS) : null;
    phase = 0;
  };
  configureRate();
  const make = () => new RttyDecoder({
    sampleRate: rate / factor, baud: conf.baud, shift: conf.shiftHz, centerFreq: conf.centreHz, reverse: atsReverse(conf),
    onText: text => rows.append(text, at),
  });
  let rtty = make();

  return {
    process(block, blockRate, atMs) {
      if (blockRate && blockRate !== rate) {
        rate = blockRate;
        configureRate();
        rtty = make();
      }
      at = Number.isFinite(atMs) ? atMs : now();
      if (!filter) {
        rtty.process(block);
      } else {
        const max = Math.ceil(block.length / factor) + 1;
        if (scratch.length < max) scratch = new Float32Array(max);
        let n = 0;
        for (let i = 0; i < block.length; i++) {
          filter.push(block[i]);
          if (++phase >= factor) {
            phase = 0;
            scratch[n++] = filter.compute();
          }
        }
        if (n > 0) rtty.process(scratch.subarray(0, n));
      }
      rows.tick(at + (block.length * 1000) / rate);
    },
    snapshot() {
      return rows.view();
    },
    stats() {
      return { messages: rows.messages };
    },
    setSettings(next = {}) {
      const changed = pick(next, conf);
      const differs = changed.baud !== conf.baud || changed.shiftHz !== conf.shiftHz || changed.centreHz !== conf.centreHz || atsReverse(changed) !== atsReverse(conf);
      conf = changed;
      if (differs) rtty.configure({ baud: conf.baud, shift: conf.shiftHz, centerFreq: conf.centreHz, reverse: atsReverse(conf) });
      if (next.freqHz !== undefined) rows.setFreq(next.freqHz);
    },
    reset() {
      filter?.reset();
      phase = 0;
      rtty.reset();
      rows.clear();
    },
    dispose() {
      rows.clear();
    },
  };
}
