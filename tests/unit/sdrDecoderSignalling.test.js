// The signalling
// decoders that were the L1 group (live only, e2e build only) are production
// entries like every other: in DECODERS of a production build (no flag),
// L0, with CSV and JSON exports, their specified rows and frequency hints.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadProductRegistry } from './helpers/decoderRegistry.js';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

const SIGNALLING = ['dtmf', 'pocsag', 'acars', 'vdl2', 'selcall', 'dmr', 'tetra', 'dpmr', 'dstar'];

describe('the signalling decoders', () => {
  it('are in a production build, offered, L0 and exportable, after the other entries', async () => {
    const r = await loadProductRegistry();
    const { legalRules, canExport } = await import('@/sdr/decoders/legal.js');
    const ids = r.DECODERS.map(e => e.id);
    expect(ids.slice(-SIGNALLING.length)).toEqual(SIGNALLING);
    expect(r.visibleDecoders().map(e => e.id)).toEqual(ids);
    expect(Object.isFrozen(r.DECODERS)).toBe(true);
    for (const id of SIGNALLING) {
      const e = r.decoderById(id);
      expect(e.legalClass).toBe('L0');
      expect(canExport(e)).toBe(true);
      expect(e.exports).toEqual(expect.arrayContaining(['csv', 'json']));
      expect(Object.isFrozen(e) && (e.hintHz === undefined || Object.isFrozen(e.hintHz))).toBe(true);
      expect(legalRules(e)).toEqual(legalRules({ legalClass: 'L0' }));
      expect(String(e.load)).toContain(`/${id}/load.js`);
      expect(() => r.validateDecoderEntry(e)).not.toThrow();
    }
  });

  it('every production entry is L0 and has exports', async () => {
    const r = await loadProductRegistry();
    for (const e of r.DECODERS) {
      expect(e.legalClass, e.id).toBe('L0');
      expect(e.exports.length, `${e.id} exports`).toBeGreaterThan(0);
    }
  });

  it('their specified rows and frequency hints', async () => {
    const r = await loadProductRegistry();
    const pocsag = r.decoderById('pocsag');
    expect([pocsag.family, pocsag.needs, pocsag.runsIn, pocsag.views]).toEqual(['utility', { tap: 'fm', rateHz: 48_000 }, 'main', ['list']]);
    expect(pocsag.settings.map(s => [s.key, s.kind, s.default, s.values])).toEqual([
      ['baud', 'enum', 'auto', ['auto', 512, 1200, 2400]],
      ['invert', 'enum', 'auto', ['auto', 'normal', 'inverted']],
      ['content', 'enum', 'auto', ['auto', 'numeric', 'alpha']],
    ]);
    expect(pocsag.hintHz).toEqual([439_987_500, 466_075_000, 466_230_000, 144_862_500, 438_025_000, 433_625_000, 144_512_500, 144_937_500, 144_975_000]);
    const acars = r.decoderById('acars');
    expect([acars.family, acars.needs, acars.runsIn, acars.views]).toEqual(['aviation', { tap: 'iq', rateHz: 24_000, bwHz: 20_000, channels: { max: 4, spanHz: 400_000 } }, 'main', ['list']]);
    const dtmf = r.decoderById('dtmf');
    expect([dtmf.family, dtmf.needs, dtmf.runsIn, dtmf.views, dtmf.settings, dtmf.hintHz]).toEqual(['utility', { tap: 'audio', rateHz: 48_000, modes: ['nfm', 'am', 'usb', 'lsb'] }, 'main', ['list'], undefined, undefined]);
    expect(acars.hintHz).toEqual([129_125_000, 130_025_000, 130_450_000, 131_125_000, 131_525_000, 131_550_000, 131_725_000, 131_825_000]);
  });

  it('the signalling decoders load and show nothing for silence', async () => {
    const r = await loadProductRegistry();
    // dmr and tetra are worker-only (no createDecoder/loadDecoder
    // on their load.js); their silence is pinned by sdrDecoderDmrPhy /
    // sdrDecoderSignalsDmrPhy and sdrDecoderTetraPhy.
    for (const id of SIGNALLING.filter(x => x !== 'dmr' && x !== 'tetra')) {
      const m = await r.decoderById(id).load();
      // Worker entries hand their decoder out through loadDecoder().
      const create = m.createDecoder ?? (await m.loadDecoder()).createDecoder;
      const d = create({ rateHz: 48_000, settings: {}, now: () => 0 });
      const rate = r.decoderById(id).needs.rateHz;
      const block = new Float32Array(16);
      d.process(r.decoderById(id).needs.tap === 'iq' ? { I: block, Q: block, rate } : block, rate, 0);
      expect(d.snapshot().list.rows).toEqual([]);
      expect(d.stats().messages).toBe(0);
      d.dispose();
    }
  });
});
