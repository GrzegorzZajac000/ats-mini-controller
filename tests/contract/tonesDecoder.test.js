// App code (not a port). The `tones` decoder through the decoder contract,
// on an NFM carrier's `fm` tap carrying DCS 023 (the `dcs`
// modulation through tests/unit/helpers/toneTap.js).
import { decoderById } from '@/sdr/decoders/registry.js';
import { describeDecoderContract } from './decoder.contract.js';
import { tapBlocks, toneTap } from '../unit/helpers/toneTap.js';

const tap = toneTap({ dcs: { code: '023' } }, 1.5);
describeDecoderContract('tones', { entry: decoderById('tones'), blocks: () => tapBlocks(tap), rateHz: 48_000, decodes: true, settings: { freqHz: 145_525_000 } });
