// App code (not a port). The PSK31 decoder through the decoder contract, on BPSK31 at 1 kHz from
// the independent generator.
import { decoderById } from '@/sdr/decoders/registry.js';
import { describeDecoderContract } from './decoder.contract.js';
import { cut } from '../unit/helpers/decoderAudio.js';
import { bpsk31 } from '../unit/helpers/decoderSignals.js';

const { pcm } = bpsk31('CQ CQ de SP5XYZ k', { rate: 31, audioHz: 1000, leadS: 0.2, tailS: 2.5 });
describeDecoderContract('psk31', { entry: decoderById('psk31'), blocks: () => cut(pcm), rateHz: 48_000, decodes: true, streamTime: true, settings: { rate: 31, audioHz: 1000, freqHz: 14_070_000 } });
