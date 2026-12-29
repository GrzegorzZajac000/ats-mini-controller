// App code (not a port). The RTTY decoder through the decoder contract,
// on 45.45 Bd / 170 Hz FSK at 48 kHz from the ATS harness's generator.
import { decoderById } from '@/sdr/decoders/registry.js';
import { describeDecoderContract } from './decoder.contract.js';
import { cut, rttyAudio } from '../unit/helpers/decoderAudio.js';

const audio = rttyAudio('CQ CQ DE SP5XYZ PSE K');
describeDecoderContract('rtty', { entry: decoderById('rtty'), blocks: () => cut(audio), rateHz: 48_000, decodes: true, streamTime: true, settings: { baud: 45.45, shiftHz: 170, centreHz: 1000, reverse: false, freqHz: 14_083_000 } });
