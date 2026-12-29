// App code (not a port).
// Written from ITU-R M.476-5, M.625-4 and M.540-2.
// The `navtex` decoder through the decoder contract: the L0 entry with its channels and
// the module contract on a test-side SITOR-B emission.
import { describe, expect, it } from 'vitest';
import { describeDecoderContract } from './decoder.contract.js';
import { legalRules } from '@/sdr/decoders/legal.js';
import { decoderById } from '@/sdr/decoders/registry.js';
import { fskIq, iqBlocks, navtexText, sitorBits } from '../unit/helpers/navtexSignal.js';

const RATE = 2_000;
const entry = decoderById('navtex');
const signal = fskIq(sitorBits([
  navtexText({ station: 'F', subject: 'A', serial: '12', body: 'WRECK 52-10N 002-05E' }),
  navtexText({ station: 'F', subject: 'E', serial: '03', body: 'WIND SW 4' }),
]), { snrDb: 20, seed: 2 });

describeDecoderContract('navtex', {
  entry,
  rateHz: RATE,
  decodes: true,
  streamTime: true,
  settings: { freqHz: 518_000 },
  blocks: () => iqBlocks(signal, 256),
});

describe('navtex entry', () => {
  it('is the L0 main-thread iq entry with three channels, csv and json', () => {
    expect(entry).toMatchObject({
      family: 'maritime', legalClass: 'L0', runsIn: 'main', views: ['list'], exports: ['csv', 'json'],
      needs: { tap: 'iq', rateHz: 2_000, bwHz: 400, channels: { max: 3, spanHz: 60_000 } },
      hintHz: [518_000, 490_000, 4_209_500],
    });
    expect(legalRules(entry)).toMatchObject({ export: true, notice: true }); // the one notice is for every decoder
  });

  it('rows carry the frozen shape and their channel frequency', async () => {
    const { createDecoder } = await entry.load();
    const d = createDecoder({ rateHz: RATE, settings: { freqHz: 490_000 }, now: () => 0 });
    let at = 1_800_000_000_000;
    for (const b of iqBlocks(signal, 256)) {
      d.process(b, RATE, at);
      at += 128;
    }
    const rows = d.snapshot().list.rows;
    expect(rows.map(r => r.text)).toEqual(['WRECK 52-10N 002-05E', 'WIND SW 4']);
    for (const key of ['key', 'atMs', 'freqHz', 'station', 'subject', 'serial', 'text', 'errors', 'complete']) expect(rows[0]).toHaveProperty(key);
    expect(rows[0].freqHz).toBe(490_000);
  });
});
