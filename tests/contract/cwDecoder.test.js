// App code (not a port). The CW decoder through the decoder contract,
// on 20 wpm Morse at 48 kHz from the ATS harness's generator.
import { decoderById } from '@/sdr/decoders/registry.js';
import { describeDecoderContract } from './decoder.contract.js';
import { cut, cwAudio } from '../unit/helpers/decoderAudio.js';

const audio = cwAudio('CQ TEST DE SP0ATS');
describeDecoderContract('cw', { entry: decoderById('cw'), blocks: () => cut(audio), rateHz: 48_000, decodes: true, streamTime: true, settings: { pitchHz: 700, freqHz: 14_060_000 } });
