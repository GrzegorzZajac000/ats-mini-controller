// App code (not a port). a VfoChannel built without a
// bandwidth takes its mode's default (demod-factory's defaultBandwidthFor).
// Without it rebuildChain handed `undefined` to setBandwidth, and WFM's
// deviation (40 % of the width) and AM's filter became NaN: NaN audio. The
// app always passes the VFO's width; harnesses and the meter-width probe
// did not.
import { describe, expect, it } from 'vitest';
import { defaultBandwidthFor } from '@/sdr/vfo/demod-factory.js';
import { VfoChannel } from '@/sdr/vfo/vfo-channel.js';

const RATE = 1_024_000;

/** A carrier `offsetHz` from the centre, AM-modulated by a 1 kHz tone at 50 %, as one block. */
function block(n = 32_768, offsetHz = 0) {
  const I = new Float32Array(n);
  const Q = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / RATE;
    const env = 0.3 * (1 + 0.5 * Math.sin(2 * Math.PI * 1000 * t));
    I[i] = env * Math.cos(2 * Math.PI * offsetHz * t);
    Q[i] = env * Math.sin(2 * Math.PI * offsetHz * t);
  }
  return { I, Q };
}

const allFinite = audio => audio.length > 0 && audio.every(Number.isFinite);

describe('VfoChannel without a bandwidth', () => {
  it.each(['wfm', 'am', 'nfm', 'usb', 'cw', 'sam', 'dsb', 'raw'])('%s takes its mode\'s default width and gives finite audio', mode => {
    const vfo = new VfoChannel({ sampleRate: RATE, mode, squelchEnabled: false });
    expect(vfo.bandwidth).toBe(defaultBandwidthFor(mode));
    const { I, Q } = block();
    let audio = new Float32Array(0);
    for (let i = 0; i < 4; i++) audio = Float32Array.from(vfo.process(I, Q));
    expect(allFinite(audio), mode).toBe(true);
  });

  it('a mode switch without a width follows the new mode while the width was a default', () => {
    const vfo = new VfoChannel({ sampleRate: RATE, mode: 'nfm', squelchEnabled: false });
    vfo.setMode('wfm');
    expect(vfo.bandwidth).toBe(defaultBandwidthFor('wfm'));
    const { I, Q } = block();
    expect(allFinite(Float32Array.from(vfo.process(I, Q)))).toBe(true);
  });

  it('a given width is kept, across a mode switch without one too', () => {
    const vfo = new VfoChannel({ sampleRate: RATE, mode: 'am', bandwidth: 6000 });
    expect(vfo.bandwidth).toBe(6000);
    vfo.setMode('usb');
    expect(vfo.bandwidth).toBe(6000);
    vfo.setMode('nfm', 25_000);
    expect(vfo.bandwidth).toBe(25_000);
  });
});
