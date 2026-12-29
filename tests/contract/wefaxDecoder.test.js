// App code (not a port). The WEFAX decoder through the decoder contract, on a short chart from
// the independent generator: start signal, 14 phasing lines, six picture
// lines (the stop signal left out).
import { decoderById } from '@/sdr/decoders/registry.js';
import { describeDecoderContract } from './decoder.contract.js';
import { cut } from '../unit/helpers/decoderAudio.js';
import { wefaxImage } from '../unit/helpers/decoderSignals.js';

const chart = Object.assign((x, y) => ((x >> 6) + y) % 2 ? 230 : 20, { width: 1809, height: 6 });
const sig = wefaxImage(chart, { startS: 2, phasingLines: 14, leadS: 0.2 });
const pcm = sig.pcm.subarray(0, sig.stopStartSample);
describeDecoderContract('wefax', { entry: decoderById('wefax'), blocks: () => cut(pcm), rateHz: 48_000, decodes: true, streamTime: true, settings: { lpm: 120, manualStart: false, freqHz: 7_878_100 } });
