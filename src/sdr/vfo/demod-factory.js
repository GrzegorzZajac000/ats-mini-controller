// VFO mode → demodulator wiring. The demodulator classes were first written
// in the author's webusb_rtlsdr prototype (unpublished); this factory is app
// code: it maps the workspace's mode ids to a constructor plus the default
// channel bandwidth the Tune card shows for a fresh VFO.
//
// Bandwidth semantics differ per family and the factory owns that mapping:
// FM modes take a max-deviation (the discriminator gain), filter modes take
// an audio/channel bandwidth in Hz.

import { AMDemodulator, AMSyncDemodulator } from '../demod/am-demodulator.js';
import { CWDemodulator, CWRDemodulator, NCWDemodulator, NCWRDemodulator } from '../demod/cw-demodulator.js';
import { DSBDemodulator } from '../demod/dsb-demodulator.js';
import { NBFMDemodulator, WBFMDemodulator } from '../demod/fm-demodulator.js';
import { FSKDemodulator, FSKRDemodulator } from '../demod/fsk-demodulator.js';
import { RAWDemodulator } from '../demod/raw-demodulator.js';
import { RTTYDemodulator, RTTYRDemodulator } from '../demod/rtty-demodulator.js';
import { USBDemodulator, LSBDemodulator, DIGDemodulator } from '../demod/ssb-demodulator.js';

// id → { create(sampleRate, audioRate) , defaultBandwidthHz }. The Tune card
// lists these ids in this order; labels live in the SdrTune messages.
const MODES = Object.freeze({
  nfm: {
    create: (sampleRate, audioRate) => new NBFMDemodulator({ sampleRate, audioSampleRate: audioRate }),
    defaultBandwidth: 12500,
  },
  wfm: {
    create: (sampleRate, audioRate) => new WBFMDemodulator({ sampleRate, audioSampleRate: audioRate }),
    defaultBandwidth: 200000,
  },
  am: {
    create: (sampleRate, audioRate) => new AMDemodulator({ sampleRate, audioSampleRate: audioRate }),
    defaultBandwidth: 8000,
  },
  ams: {
    create: (sampleRate, audioRate) => new AMSyncDemodulator({ sampleRate, audioSampleRate: audioRate }),
    defaultBandwidth: 8000,
  },
  // UI alias: the Tune card calls synchronous AM "SAM".
  sam: {
    create: (sampleRate, audioRate) => new AMSyncDemodulator({ sampleRate, audioSampleRate: audioRate }),
    defaultBandwidth: 8000,
  },
  usb: {
    create: (sampleRate, audioRate) => new USBDemodulator({ sampleRate, audioSampleRate: audioRate }),
    defaultBandwidth: 2700,
  },
  lsb: {
    create: (sampleRate, audioRate) => new LSBDemodulator({ sampleRate, audioSampleRate: audioRate }),
    defaultBandwidth: 2700,
  },
  dig: {
    create: (sampleRate, audioRate) => new DIGDemodulator({ sampleRate, audioSampleRate: audioRate }),
    defaultBandwidth: 4000,
  },
  cw: {
    create: (sampleRate, audioRate) => new CWDemodulator({ sampleRate, audioSampleRate: audioRate }),
    defaultBandwidth: 500,
  },
  cwr: {
    create: (sampleRate, audioRate) => new CWRDemodulator({ sampleRate, audioSampleRate: audioRate }),
    defaultBandwidth: 500,
  },
  ncw: {
    create: (sampleRate, audioRate) => new NCWDemodulator({ sampleRate, audioSampleRate: audioRate }),
    defaultBandwidth: 200,
  },
  ncwr: {
    create: (sampleRate, audioRate) => new NCWRDemodulator({ sampleRate, audioSampleRate: audioRate }),
    defaultBandwidth: 200,
  },
  dsb: {
    create: (sampleRate, audioRate) => new DSBDemodulator({ sampleRate, audioSampleRate: audioRate }),
    defaultBandwidth: 8000,
  },
  fsk: {
    create: (sampleRate, audioRate) => new FSKDemodulator({ sampleRate, audioSampleRate: audioRate }),
    defaultBandwidth: 1500,
  },
  fskr: {
    create: (sampleRate, audioRate) => new FSKRDemodulator({ sampleRate, audioSampleRate: audioRate }),
    defaultBandwidth: 1500,
  },
  rtty: {
    create: (sampleRate, audioRate) => new RTTYDemodulator({ sampleRate, audioSampleRate: audioRate }),
    defaultBandwidth: 1500,
  },
  rttyr: {
    create: (sampleRate, audioRate) => new RTTYRDemodulator({ sampleRate, audioSampleRate: audioRate }),
    defaultBandwidth: 1500,
  },
  raw: {
    create: (sampleRate, audioRate) => new RAWDemodulator({ sampleRate, audioSampleRate: audioRate }),
    defaultBandwidth: 25000,
  },
  // UI alias: the Tune card's IQ mode rides the RAW passthrough; the IQ
  // output routing (I = left, Q = right) lands with the RAW-output select.
  iq: {
    create: (sampleRate, audioRate) => new RAWDemodulator({ sampleRate, audioSampleRate: audioRate }),
    defaultBandwidth: 25000,
  },
});

export const VFO_MODES = Object.freeze(Object.keys(MODES));

export const DEFAULT_VFO_MODE = 'nfm';

/** True for a known Tune-card mode id (null-prototype safe). */
export function isVfoMode(mode) {
  return Object.prototype.hasOwnProperty.call(MODES, mode);
}

/**
 * Build the demodulator for a mode, applying an explicit bandwidth where
 * the demodulator supports one (FM takes deviation instead — see below).
 */
export function createDemodulator(mode, sampleRate, audioRate, bandwidth) {
  const entry = MODES[isVfoMode(mode) ? mode : DEFAULT_VFO_MODE];
  const demod = entry.create(sampleRate, audioRate);
  const bw = bandwidth ?? entry.defaultBandwidth;
  if (typeof demod.setMaxDeviation === 'function') {
    // NFM/WFM: the "bandwidth" the card shows is the channel width; the
    // discriminator wants the peak deviation (~40% of it).
    demod.setMaxDeviation(Math.round(bw * 0.4));
  } else if (typeof demod.setBandwidth === 'function') {
    demod.setBandwidth(bw);
  }
  return demod;
}

/** The default channel bandwidth for a mode, in Hz. */
export function defaultBandwidthFor(mode) {
  return MODES[isVfoMode(mode) ? mode : DEFAULT_VFO_MODE].defaultBandwidth;
}
