// App code (not a port). The SSTV decoder through the decoder contract,
// on the first 20 s of a Martin M2 picture at 48 kHz from the
// ATS harness's generator (rows arrive from about 1 s in).
import { decoderById } from '@/sdr/decoders/registry.js';
import { describeDecoderContract } from './decoder.contract.js';
import { cut, sstvAudio } from '../unit/helpers/decoderAudio.js';

const audio = sstvAudio('MARTIN_M2').pcm.subarray(0, 20 * 48_000);
describeDecoderContract('sstv', { entry: decoderById('sstv'), blocks: () => cut(audio), rateHz: 48_000, decodes: true, streamTime: true, settings: { mode: 'auto', freqHz: 14_230_000 } });
