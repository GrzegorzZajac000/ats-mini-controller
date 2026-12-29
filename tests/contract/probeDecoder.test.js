// App code (not a port). The probe decoders through the decoder contract,
// on the keyed tone of tests/unit/helpers/scanSignal.js.
import { describe, expect, it, vi } from 'vitest';
import { iqSource } from '../unit/helpers/scanSignal.js';
import { describeDecoderContract, expectWorkerModule } from './decoder.contract.js';

vi.stubEnv('NEXT_PUBLIC_SDR_DECODER_PROBE', '1');
const { decoderById } = await import('@/sdr/decoders/registry.js');

const AUDIO = 48_000;

// A keyed 1 kHz audio tone (the real part of an IQ tone), 0.5 s on / 0.5 s off.
function audioBlocks() {
  const { I } = iqSource({ rate: AUDIO, noiseDbfs: -40, tones: [{ offsetHz: 1000, dbfs: -10, keying: { onMs: 500, offMs: 500 } }] }).next(AUDIO * 3);
  const out = [];
  for (let at = 0; at < I.length; at += 960) out.push(I.slice(at, at + 960));
  return out;
}

// A keyed carrier at DC (the hidden channel's output), 0.3 s on / 0.3 s off.
function iqBlocks() {
  const { I, Q } = iqSource({ rate: AUDIO, noiseDbfs: -40, tones: [{ offsetHz: 0, dbfs: -10, keying: { onMs: 300, offMs: 300 } }] }).next(AUDIO * 2);
  const out = [];
  for (let at = 0; at < I.length; at += 1024) out.push({ I: I.slice(at, at + 1024), Q: Q.slice(at, at + 1024) });
  return out;
}

describeDecoderContract('probe', { entry: decoderById('probe'), blocks: audioBlocks, rateHz: AUDIO, decodes: true, settings: { freqHz: 145e6, receiverGrid: 'KO02md' } });
describeDecoderContract('probeWorker', { entry: decoderById('probeWorker'), blocks: iqBlocks, rateHz: AUDIO, decodes: true });

describe('the probe decodes what it is given', () => {
  it('one list row per key-down, the tone table, image lines, map points, spots', async () => {
    const { createDecoder } = await decoderById('probe').load();
    const d = createDecoder({ rateHz: AUDIO, settings: { freqHz: 145e6, receiverGrid: 'KO02md' }, now: () => 1_700_000_000_000 });
    for (const block of audioBlocks()) d.process(block, AUDIO);
    const view = d.snapshot();
    expect(view.list.rows).toHaveLength(3);
    expect(view.list.rows[0]).toMatchObject({ key: 'p1', freqHz: 145e6 });
    expect(view.table.rows).toEqual([{ key: '1000', cells: { tone: 1000, count: 3, last: 1_700_000_000_000 } }]);
    expect(view.image.lines).toBe(3);
    expect(view.image.rgba.length).toBe(view.image.width * view.image.height * 4);
    expect(view.map.points).toHaveLength(3);
    expect(view.map.points[0].lat).toBeGreaterThan(52.1);
    expect(view.map.tracks[0].coords).toHaveLength(3);
    expect(view.spots).toHaveLength(3);
    expect(d.stats().messages).toBe(3);
  });

  it('the worker probe counts carrier key-downs in IQ', async () => {
    const { createDecoder } = await decoderById('probeWorker').load();
    const d = createDecoder({ rateHz: AUDIO });
    for (const block of iqBlocks()) d.process(block, AUDIO);
    expect(d.stats().messages).toBe(4);
  });

  it('the createWorker rule fires for a worker module without it (and passes a main entry)', async () => {
    const worker = decoderById('probeWorker');
    expect(() => expectWorkerModule(worker, {})).toThrow('decoder probeWorker: createWorker');
    expect(() => expectWorkerModule(worker, { createWorker: () => null })).not.toThrow();
    expect(() => expectWorkerModule(decoderById('probe'), {})).not.toThrow();
  });
});
