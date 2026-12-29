// App code (not a port). The decoder registry: empty and frozen in production, the two probes only under
// the flag, validateDecoderEntry's refusals, feedability's reasons.
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadProbeRegistry, loadProductRegistry } from './helpers/decoderRegistry.js';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

const entry = (overrides = {}) => ({
  id: 'demo',
  family: 'test',
  titleKey: 'demo',
  legalClass: 'L0',
  needs: { tap: 'audio', rateHz: 48_000 },
  runsIn: 'main',
  views: ['list'],
  exports: ['csv'],
  load: () => Promise.resolve({}),
  ...overrides,
});

const PRODUCT = ['cw', 'rtty', 'sstv', 'ft8', 'tones', 'aprs', 'ais', 'adsb', 'navtex', 'dsc', 'dscHf', 'wefax', 'psk31', 'ft4', 'ism', 'wspr', 'dab', 'meteor', 'vor', 'sarsat', 'elt', 'packet9600', 'ncdxf',
  // The worldwide group.
  'aviationSelcal', 'twoTone', 'same', 'timeSignal',
  // The signalling group, last.
  'dtmf', 'pocsag', 'acars', 'vdl2', 'selcall', 'dmr', 'tetra', 'dpmr', 'dstar'];

const NAVAID_BEACON_IDS = ['vor', 'sarsat', 'elt', 'packet9600', 'ncdxf', 'selcall'];

describe('the production registry', () => {
  it('DECODERS holds the first seven entries and adsb, frozen; visibleDecoders() is exactly them without the flag', async () => {
    const r = await loadProductRegistry();
    expect(r.DECODERS.map(e => e.id)).toEqual(PRODUCT);
    expect(Object.isFrozen(r.DECODERS)).toBe(true);
    expect(r.visibleDecoders()).toBe(r.visibleDecoders());
    expect(r.visibleDecoders().map(e => e.id)).toEqual(PRODUCT);
    expect(r.decoderById('probe')).toBeNull();
    expect(r.MAX_DECODER_RUNS).toBe(4);
    for (const e of r.DECODERS) {
      expect(e.legalClass).toBe('L0');
      expect(Object.isFrozen(e) && Object.isFrozen(e.needs) && Object.isFrozen(e.views) && Object.isFrozen(e.exports)).toBe(true);
      for (const row of e.settings ?? []) expect(Object.isFrozen(row)).toBe(true);
      expect(() => r.validateDecoderEntry(e)).not.toThrow();
      expect(String(e.load)).toContain(`/${e.id}/load.js`);
    }
  });

  it('each entry is its specified row', async () => {
    const r = await loadProductRegistry();
    const row = id => {
      const e = r.decoderById(id);
      return [e.family, e.needs.tap, e.needs.rateHz, e.needs.modes ?? null, e.runsIn, e.views, e.exports, (e.settings ?? []).map(s => s.key)];
    };
    expect(row('cw')).toEqual(['amateur', 'audio', 48_000, ['cw'], 'main', ['list'], ['csv', 'json'], ['pitchHz']]);
    expect(row('rtty')).toEqual(['amateur', 'audio', 48_000, ['usb', 'lsb'], 'main', ['list'], ['csv', 'json'], ['baud', 'shiftHz', 'centreHz', 'reverse']]);
    expect(row('sstv')).toEqual(['amateur', 'audio', 48_000, ['usb', 'lsb', 'nfm'], 'main', ['image'], ['png'], ['mode']]);
    expect(row('ft8')).toEqual(['amateur', 'audio', 48_000, ['usb'], 'worker', ['list', 'table', 'map'], ['adif', 'csv', 'json'], []]);
    expect(row('tones')).toEqual(['utility', 'fm', 48_000, null, 'main', ['table'], ['csv', 'json'], []]);
    expect(row('aprs')).toEqual(['amateur', 'fm', 48_000, null, 'main', ['list', 'table', 'map'], ['csv', 'kml', 'gpx', 'json'], []]);
    expect(row('ais')).toEqual(['maritime', 'iq', 96_000, null, 'worker', ['table', 'map', 'list'], ['csv', 'kml', 'gpx', 'json'], []]);
    expect(r.decoderById('ais').needs).toMatchObject({ bwHz: 80_000, fixedHz: 162_000_000 });
    expect(row('adsb')).toEqual(['aviation', 'capture', 2_400_000, null, 'worker', ['table', 'map', 'list'], ['csv', 'kml', 'gpx', 'json'], ['fixOneBit', 'modeAC']]);
    expect(r.decoderById('adsb').needs).toEqual({ tap: 'capture', rateHz: 2_400_000, minCaptureRateHz: 2_000_000, fixedHz: 1_090_000_000, bwHz: 1_600_000 });
    expect(r.decoderById('adsb').settings[0]).toEqual({ key: 'fixOneBit', kind: 'bool', labelKey: 'SdrDecoderAdsb.settings.fixOneBit', default: true });
    // The
    // opt-in Mode A/C setting, default off (zero extra work when off).
    expect(r.decoderById('adsb').settings[1]).toEqual({ key: 'modeAC', kind: 'bool', labelKey: 'SdrDecoderAdsb.settings.modeAC', default: false });
    expect(r.decoderById('cw').settings[0]).toMatchObject({ kind: 'number', default: 700, min: 300, max: 1200 });
    expect(r.decoderById('rtty').settings.map(s => s.default)).toEqual([45.45, 170, 1000, false]);
    expect(r.defaultDecoderSettings(r.decoderById('rtty'))).toEqual({ baud: 45.45, shiftHz: 170, centreHz: 1000, reverse: false });
    expect(r.defaultDecoderSettings(r.decoderById('ft8'))).toEqual({});
    // Every labelKey reads from the decoder's own namespace.
    // A hidden setting (dab's service) has no label.
    for (const e of r.DECODERS) for (const s of (e.settings ?? []).filter(x => !x.hidden)) expect(s.labelKey).toMatch(/^SdrDecoder[A-Z][a-zA-Z0-9]*\.settings\./);
  });

  it('the SSTV mode list is the ATS decoder\'s keys (the registry imports nothing to know them)', async () => {
    const r = await loadProductRegistry();
    const { SSTV_MODES } = await import('@/decoders/sstv/modes.js');
    expect([...r.SSTV_MODE_KEYS].sort()).toEqual(Object.values(SSTV_MODES).map(m => m.key).sort());
    expect(r.decoderById('sstv').settings[0].values).toEqual(['auto', ...r.SSTV_MODE_KEYS]);
  });

  it('visibleDecoders() is the seven plus [probe, probeWorker] with the flag, frozen to the leaves', async () => {
    const r = await loadProbeRegistry();
    const list = r.visibleDecoders();
    expect(list.map(e => e.id)).toEqual([...PRODUCT, 'probe', 'probeWorker']);
    expect(r.DECODERS.map(e => e.id)).toEqual(PRODUCT);
    for (const e of list) {
      expect(Object.isFrozen(e)).toBe(true);
      expect(Object.isFrozen(e.needs)).toBe(true);
      expect(Object.isFrozen(e.views)).toBe(true);
      expect(() => r.validateDecoderEntry(e)).not.toThrow();
    }
    expect(r.decoderById('probeWorker').legalClass).toBe('L0');
    expect(r.decoderById('probeWorker').exports).toEqual([]);
    expect(typeof (await r.decoderById('probe').load()).createDecoder).toBe('function');
  });
});

describe('validateDecoderEntry', () => {
  it.each([
    ['an unknown field', entry({ colour: 'red' }), 'colour'],
    ['an unknown needs field', entry({ needs: { tap: 'audio', rateHz: 48_000, gain: 3 } }), 'needs.gain'],
    ['a bad tap', entry({ needs: { tap: 'video', rateHz: 48_000 } }), 'needs.tap'],
    ['L2', entry({ legalClass: 'L2', exports: [] }), 'legalClass'],
    ['L1 (gone)', entry({ legalClass: 'L1', exports: [] }), 'legalClass'],
    ['a map without a table', entry({ views: ['list', 'map'] }), 'views.map'],
    ['a family not in the list', entry({ family: 'spy' }), 'family'],
    ['an unknown view', entry({ views: ['radar'] }), 'views'],
    ['an unknown export', entry({ exports: ['xls'] }), 'exports'],
    ['a bad runsIn', entry({ runsIn: 'gpu' }), 'runsIn'],
    ['no load', entry({ load: null }), 'load'],
    ['a zero rate', entry({ needs: { tap: 'audio', rateHz: 0 } }), 'needs.rateHz'],
    ['fixedHz on an audio tap', entry({ needs: { tap: 'audio', rateHz: 48_000, fixedHz: 1e6 } }), 'needs.fixedHz'],
    ['fixedHz on an fm tap', entry({ needs: { tap: 'fm', rateHz: 48_000, fixedHz: 1e6 } }), 'needs.fixedHz'],
    ['a capture tap without fixedHz', entry({ needs: { tap: 'capture', rateHz: 2.4e6, minCaptureRateHz: 2e6 } }), 'needs.fixedHz'],
    ['a capture tap without minCaptureRateHz', entry({ needs: { tap: 'capture', rateHz: 2.4e6, fixedHz: 1.09e9 } }), 'needs.minCaptureRateHz'],
    ['hintHz not an array', entry({ hintHz: 131.525e6 }), 'hintHz'],
    ['an empty hintHz', entry({ hintHz: [] }), 'hintHz'],
    ['a zero in hintHz', entry({ hintHz: [131.525e6, 0] }), 'hintHz'],
    ['a NaN in hintHz', entry({ hintHz: [Number.NaN] }), 'hintHz'],
    ['a string in hintHz', entry({ hintHz: ['131525000'] }), 'hintHz'],
    ['settings not an array', entry({ settings: {} }), 'settings'],
    ['a setting kind not in the list', entry({ settings: [{ key: 'a', kind: 'text', labelKey: 'x', default: 'y' }] }), 'settings.a.kind'],
    ['a setting with an unknown field', entry({ settings: [{ key: 'a', kind: 'bool', labelKey: 'x', default: true, colour: 1 }] }), 'settings.a.colour'],
    ['a bad setting key', entry({ settings: [{ key: 'A b', kind: 'bool', labelKey: 'x', default: true }] }), 'settings.key'],
    ['two settings with one key', entry({ settings: [{ key: 'a', kind: 'bool', labelKey: 'x', default: true }, { key: 'a', kind: 'bool', labelKey: 'x', default: false }] }), 'settings.a.duplicate'],
    ['a setting without a labelKey', entry({ settings: [{ key: 'a', kind: 'bool', labelKey: '', default: true }] }), 'settings.a.labelKey'],
    ['an enum default outside its values', entry({ settings: [{ key: 'a', kind: 'enum', labelKey: 'x', default: 3, values: [1, 2] }] }), 'settings.a.default'],
    ['an enum without values', entry({ settings: [{ key: 'a', kind: 'enum', labelKey: 'x', default: 1, values: [] }] }), 'settings.a.values'],
    ['an enum with repeated values', entry({ settings: [{ key: 'a', kind: 'enum', labelKey: 'x', default: 1, values: [1, 1] }] }), 'settings.a.values'],
    ['an enum with a range', entry({ settings: [{ key: 'a', kind: 'enum', labelKey: 'x', default: 1, values: [1, 2], min: 0 }] }), 'settings.a.range'],
    ['a number default below min', entry({ settings: [{ key: 'a', kind: 'number', labelKey: 'x', default: 1, min: 2, max: 5 }] }), 'settings.a.default'],
    ['a number default above max', entry({ settings: [{ key: 'a', kind: 'number', labelKey: 'x', default: 9, min: 2, max: 5 }] }), 'settings.a.default'],
    ['a number without a range', entry({ settings: [{ key: 'a', kind: 'number', labelKey: 'x', default: 1 }] }), 'settings.a.range'],
    ['a number with min above max', entry({ settings: [{ key: 'a', kind: 'number', labelKey: 'x', default: 3, min: 5, max: 2 }] }), 'settings.a.range'],
    ['a number with a zero step', entry({ settings: [{ key: 'a', kind: 'number', labelKey: 'x', default: 3, min: 2, max: 5, step: 0 }] }), 'settings.a.step'],
    ['a bool with a string default', entry({ settings: [{ key: 'a', kind: 'bool', labelKey: 'x', default: 'yes' }] }), 'settings.a.default'],
    ['a bool with values', entry({ settings: [{ key: 'a', kind: 'bool', labelKey: 'x', default: true, values: [true] }] }), 'settings.a.range'],
  ])('throws on %s', async (_, bad, field) => {
    const r = await loadProductRegistry();
    expect(() => r.validateDecoderEntry(bad)).toThrow(`decoder ${bad.id}: ${field}`);
  });

  it('accepts a good entry (positive control)', async () => {
    const r = await loadProductRegistry();
    expect(r.validateDecoderEntry(entry({ views: ['table', 'map'] }))).toBeTruthy();
    expect(r.validateDecoderEntry(entry({ needs: { tap: 'fm', rateHz: 48_000 } }))).toBeTruthy();
    expect(r.validateDecoderEntry(entry({ settings: [
      { key: 'a', kind: 'enum', labelKey: 'x', default: 'b', values: ['b', 2] },
      { key: 'n', kind: 'number', labelKey: 'x', default: 2, min: 2, max: 5, step: 0.5 },
      { key: 'f', kind: 'bool', labelKey: 'x', default: false },
    ] }))).toBeTruthy();
    expect(r.validateDecoderEntry(entry({ needs: { tap: 'capture', rateHz: 2.4e6, minCaptureRateHz: 2e6, fixedHz: 1.09e9, bwHz: 1.6e6 } }))).toBeTruthy();
    expect(r.validateDecoderEntry(entry({ needs: { tap: 'iq', rateHz: 24_000, bwHz: 20_000 }, hintHz: [131.525e6, 131.725e6] }))).toBeTruthy();
    expect(r.DECODER_TAPS).toEqual(['audio', 'composite', 'iq', 'fm', 'capture', 'captureIq']);
  });
});

describe('feedability', () => {
  const iq = entry({ needs: { tap: 'iq', rateHz: 250_000, bwHz: 200_000, minCaptureRateHz: 2_000_000 } });
  const fixed = entry({ needs: { tap: 'iq', rateHz: 48_000, fixedHz: 162_000_000 } });
  const wfm = entry({ needs: { tap: 'composite', rateHz: 200_000 } });
  const nfm = entry({ needs: { tap: 'audio', rateHz: 48_000, modes: ['nfm'] } });
  const fm = entry({ needs: { tap: 'fm', rateHz: 48_000 } });
  const ctx = { captureRateHz: 2_400_000, captureCentreHz: 145_000_000 };

  it('reads rate, noVfo, mode and outside', async () => {
    const { feedability } = await loadProductRegistry();
    expect(feedability(iq, { ...ctx, captureRateHz: 1_024_000, freqHz: 145e6 })).toEqual({ ok: false, reason: 'rate' });
    expect(feedability(iq, { ...ctx, freqHz: 145.5e6 })).toEqual({ ok: true });
    expect(feedability(iq, { ...ctx, freqHz: 146.15e6 })).toEqual({ ok: false, reason: 'outside' });
    expect(feedability(iq, ctx)).toEqual({ ok: false, reason: 'noVfo' });
    expect(feedability(nfm, ctx)).toEqual({ ok: false, reason: 'noVfo' });
    expect(feedability(nfm, { ...ctx, vfo: { freqHz: 145e6, mode: 'am' } })).toEqual({ ok: false, reason: 'mode' });
    expect(feedability(wfm, { ...ctx, vfo: { freqHz: 145e6, mode: 'nfm' } })).toEqual({ ok: false, reason: 'mode' });
    expect(feedability(wfm, { ...ctx, vfo: { freqHz: 145e6, mode: 'wfm' } })).toEqual({ ok: true });
    expect(feedability(nfm, { ...ctx, vfo: { freqHz: 147e6, mode: 'nfm' } })).toEqual({ ok: false, reason: 'outside' });
    expect(feedability(nfm, { ...ctx, vfo: { freqHz: 145.2e6, mode: 'nfm' } })).toEqual({ ok: true });
    // The fm tap needs an NFM VFO.
    for (const mode of ['wfm', 'am', 'usb', 'cw', 'raw']) expect(feedability(fm, { ...ctx, vfo: { freqHz: 145e6, mode } })).toEqual({ ok: false, reason: 'mode' });
    expect(feedability(fm, { ...ctx, vfo: { freqHz: 145e6, mode: 'nfm' } })).toEqual({ ok: true });
    expect(feedability(fm, { ...ctx, vfo: { freqHz: 147e6, mode: 'nfm' } })).toEqual({ ok: false, reason: 'outside' });
    expect(feedability(fm, ctx)).toEqual({ ok: false, reason: 'noVfo' });
  });

  it('judges a capture entry: rate, then hopping, then outside across its bwHz', async () => {
    const { feedability, decoderById } = await loadProductRegistry();
    const adsb = decoderById('adsb');
    const at = (centre, rate = 2_400_000, hopping = false) => feedability(adsb, { captureRateHz: rate, captureCentreHz: centre, hopping });
    expect(at(1090e6)).toEqual({ ok: true });
    expect(at(1090e6, 1_920_000)).toEqual({ ok: false, reason: 'rate' });
    expect(at(1090e6, 2_000_000)).toEqual({ ok: true });
    expect(at(145e6, 1_920_000, true)).toEqual({ ok: false, reason: 'rate' });
    expect(at(145e6, 2_400_000, true)).toEqual({ ok: false, reason: 'hopping' });
    // ±400 kHz off at 2.4 MS/s holds (0.4 + 0.8 = 1.2 MHz = half), a hertz more does not.
    expect(at(1090.4e6)).toEqual({ ok: true });
    expect(at(1089.6e6)).toEqual({ ok: true });
    expect(at(1090.4e6 + 1)).toEqual({ ok: false, reason: 'outside' });
    expect(at(1090.2e6, 2_000_000)).toEqual({ ok: true });
    expect(at(1090.2e6 + 1, 2_000_000)).toEqual({ ok: false, reason: 'outside' });
    // No VFO is needed: the frequency is the entry's.
    expect(feedability(adsb, { captureRateHz: 2.4e6, captureCentreHz: 1090e6, vfo: null, freqHz: null })).toEqual({ ok: true });
  });

  it('judges a fixedHz entry at its own frequency, whatever it is asked', async () => {
    const { feedability } = await loadProductRegistry();
    expect(feedability(fixed, { ...ctx, freqHz: 145e6 })).toEqual({ ok: false, reason: 'outside' });
    expect(feedability(fixed, { ...ctx, captureCentreHz: 162.5e6 })).toEqual({ ok: true });
  });
});

describe('multi-channel entries and the new entries', () => {
  const multi = (channels, needs = {}) => entry({ needs: { tap: 'iq', rateHz: 24_000, bwHz: 20_000, channels, ...needs } });

  it.each([
    ['channels on an audio tap', entry({ needs: { tap: 'audio', rateHz: 48_000, channels: { max: 2, spanHz: 1e5 } } }), 'needs.channels'],
    ['channels on an fm tap', entry({ needs: { tap: 'fm', rateHz: 48_000, channels: { max: 2, spanHz: 1e5 } } }), 'needs.channels'],
    ['channels with fixedHz', multi({ max: 2, spanHz: 4e5 }, { fixedHz: 131.5e6 }), 'needs.channels'],
    ['max 1', multi({ max: 1, spanHz: 4e5 }), 'needs.channels.max'],
    ['max above MAX_RUN_CHANNELS', multi({ max: 5, spanHz: 4e5 }), 'needs.channels.max'],
    ['a fractional max', multi({ max: 2.5, spanHz: 4e5 }), 'needs.channels.max'],
    ['a span no wider than one channel', multi({ max: 2, spanHz: 20_000 }), 'needs.channels.spanHz'],
    ['an unknown channels field', multi({ max: 2, spanHz: 4e5, step: 1 }), 'needs.channels.step'],
  ])('validateDecoderEntry throws on %s', async (_, bad, field) => {
    const r = await loadProductRegistry();
    expect(() => r.validateDecoderEntry(bad)).toThrow(`decoder ${bad.id}: ${field}`);
  });

  it('accepts a multi entry (positive control); MAX_RUN_CHANNELS is 4', async () => {
    const r = await loadProductRegistry();
    expect(r.MAX_RUN_CHANNELS).toBe(4);
    expect(r.validateDecoderEntry(multi({ max: 4, spanHz: 400_000 }))).toBeTruthy();
  });

  it('no entry is pending: a pending one would be found by id and never be in DECODERS or visibleDecoders()', async () => {
    const r = await loadProductRegistry();
    // Every entry is offered now, so the list is empty.
    expect([...r.PENDING_DECODER_IDS]).toEqual([]);
    for (const id of r.PENDING_DECODER_IDS.filter(x => !['vdl2', 'dab', 'dtmf', 'meteor', ...NAVAID_BEACON_IDS].includes(x))) {
      const e = r.decoderById(id);
      expect(e?.id).toBe(id);
      expect(e.legalClass).toBe('L0');
      expect(Object.isFrozen(e) && Object.isFrozen(e.needs)).toBe(true);
      expect(String(e.load)).toContain(`/${id}/load.js`);
      expect(r.DECODERS.some(d => d.id === id)).toBe(false);
      expect(r.visibleDecoders().some(d => d.id === id)).toBe(false);
      expect(typeof (await e.load()).createDecoder === 'function' || typeof (await e.load()).loadDecoder === 'function').toBe(true);
    }
  });

  it('each new entry is its specified row', async () => {
    const r = await loadProductRegistry();
    const row = id => {
      const e = r.decoderById(id);
      return [e.family, e.needs, e.runsIn, e.views, e.exports, (e.settings ?? []).map(s => s.key), e.hintHz ?? null];
    };
    expect(row('navtex')).toEqual(['maritime', { tap: 'iq', rateHz: 2_000, bwHz: 400, channels: { max: 3, spanHz: 60_000 } }, 'main', ['list'], ['csv', 'json'], ['stations', 'subjects'], [518_000, 490_000, 4_209_500]]);
    expect(row('dsc')).toEqual(['maritime', { tap: 'fm', rateHz: 48_000 }, 'main', ['list', 'table', 'map'], ['csv', 'json'], [], [156_525_000]]);
    expect(row('dscHf')).toEqual(['maritime', { tap: 'iq', rateHz: 2_000, bwHz: 400 }, 'main', ['list', 'table', 'map'], ['csv', 'json'], [], [2_187_500, 4_207_500, 6_312_000, 8_414_500, 12_577_000, 16_804_500]]);
    expect(row('wefax')).toEqual(['weather', { tap: 'audio', rateHz: 48_000, modes: ['usb'] }, 'main', ['image'], ['png'], ['lpm', 'manualStart'], [3_853_100, 7_878_100, 13_880_600, 4_233_100, 6_338_600, 9_108_100, 12_748_100, 4_344_100, 8_680_100, 12_784_100, 17_149_300, 22_525_100, 9_980_600, 11_088_100, 16_133_100, 3_620_600, 7_793_100, 13_986_600]]);
    expect(row('psk31')).toEqual(['amateur', { tap: 'audio', rateHz: 48_000, modes: ['usb', 'lsb'] }, 'main', ['list'], ['csv'], ['rate', 'audioHz'], null]);
    expect(row('ft4')).toEqual(['amateur', { tap: 'audio', rateHz: 48_000, modes: ['usb'], cleanAudio: true, passbandHz: 3_000 }, 'worker', ['list', 'table', 'map'], ['adif', 'csv', 'json'], [], [3_575_000, 7_047_500, 10_140_000, 14_080_000, 18_104_000, 21_140_000, 24_919_000, 28_180_000, 50_318_000, 144_170_000]]);
    expect(r.defaultDecoderSettings(r.decoderById('psk31'))).toEqual({ rate: 31, audioHz: 1000 });
    expect(r.decoderById('navtex').settings[0].values).toEqual(['all', ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ']);
    for (const id of r.PENDING_DECODER_IDS) for (const s of (r.decoderById(id)?.settings ?? []).filter(x => !x.hidden)) expect(s.labelKey).toMatch(/^SdrDecoder[A-Z][a-zA-Z0-9]*\.settings\./);
  });

  it('aprs offers 144.800, the ISS\'s 145.825 MHz and the other regions\' channels', async () => {
    const r = await loadProductRegistry();
    expect(r.decoderById('aprs').hintHz).toEqual([144_800_000, 145_825_000, 144_390_000, 144_575_000, 144_640_000, 144_660_000, 144_930_000, 145_175_000]);
  });

  it('acars (production) gains channels { max 4, span 400 kHz }, rate and bandwidth unchanged', async () => {
    const r = await loadProductRegistry();
    expect(r.decoderById('acars').needs).toEqual({ tap: 'iq', rateHz: 24_000, bwHz: 20_000, channels: { max: 4, spanHz: 400_000 } });
    expect(Object.isFrozen(r.decoderById('acars').needs.channels)).toBe(true);
    expect(r.DECODERS.some(e => e.id === 'acars')).toBe(true);
  });

  it('feedability of a multi entry: outside only when every channel is, partlyOutside when some are, the span needs a capture that wide', async () => {
    const r = await loadProductRegistry();
    const e = r.validateDecoderEntry(multi({ max: 4, spanHz: 400_000 }));
    const ctx = { captureRateHz: 480_000, captureCentreHz: 131_675_000 };
    expect(r.feedability(e, { ...ctx, freqsHz: [131_525_000, 131_825_000] })).toEqual({ ok: true });
    expect(r.feedability(e, { ...ctx, freqHz: 131_725_000 })).toEqual({ ok: true });
    expect(r.feedability(e, { ...ctx, freqsHz: [131_525_000, 132_500_000] })).toEqual({ ok: true, reason: 'partlyOutside' });
    expect(r.feedability(e, { ...ctx, freqsHz: [133e6, 134e6] })).toEqual({ ok: false, reason: 'outside' });
    expect(r.feedability(e, { ...ctx, captureRateHz: 300_000, freqsHz: [131_675_000] })).toEqual({ ok: false, reason: 'rate' });
    expect(r.feedability(e, { ...ctx, hopping: true, freqsHz: [131_675_000] })).toEqual({ ok: false, reason: 'hopping' });
    expect(r.feedability(e, { ...ctx })).toEqual({ ok: false, reason: 'noVfo' });
  });
});

describe('worker multi-channel entries, the pulses view and the new entries', () => {
  it('needs.channels is accepted on a worker entry (no longer rejected)', async () => {
    const r = await loadProductRegistry();
    const e = entry({ needs: { tap: 'iq', rateHz: 105_000, bwHz: 25_000, channels: { max: 4, spanHz: 1e6 } }, runsIn: 'worker' });
    expect(r.validateDecoderEntry(e)).toBe(e);
  });

  it('DECODER_VIEWS gains pulses', async () => {
    const r = await loadProductRegistry();
    expect([...r.DECODER_VIEWS].slice(0, 5)).toEqual(['list', 'table', 'image', 'map', 'pulses']);
  });

  it('rs41 is not registered; ism and wspr are their specified rows, offered with their names', async () => {
    const r = await loadProductRegistry();
    expect(r.decoderById('rs41')).toBe(null);
    const row = id => {
      const e = r.decoderById(id);
      return [e.family, e.legalClass, e.needs, e.runsIn, e.views, e.exports, (e.settings ?? []).map(s => [s.key, s.default, s.values]), e.hintHz];
    };
    expect(row('ism')).toEqual(['ism', 'L0', { tap: 'iq', rateHz: 250_000, bwHz: 200_000 }, 'main', ['list', 'pulses'], ['csv', 'json'],
      [['modulation', 'auto', ['auto', 'ook', 'fsk']], ['protocols', 'all', ['all', 'none', 'oregon']]], [433_920_000, 868_300_000, 315_000_000, 345_000_000, 915_000_000]]);
    expect(row('wspr')).toEqual(['amateur', 'L0', { tap: 'audio', rateHz: 48_000, modes: ['usb'] }, 'worker', ['table'], ['csv', 'adif'], [],
      [1_836_600, 3_568_600, 7_038_600, 10_138_700, 14_095_600, 18_104_600, 21_094_600, 24_924_600, 28_124_600]]);
    expect(r.decoderById('vdl2')).toMatchObject({ legalClass: 'L0', exports: ['csv', 'json'] }); // production
    for (const id of ['ism', 'wspr']) {
      expect(r.DECODERS.some(d => d.id === id)).toBe(true);
      expect(r.visibleDecoders().some(d => d.id === id)).toBe(true);
      expect(String(r.decoderById(id).load)).toContain(`/${id}/load.js`);
      // wspr's owner hands its decoder over lazily (loadDecoder).
      const m = await r.decoderById(id).load();
      expect(typeof (m.createDecoder ?? m.loadDecoder)).toBe('function');
    }
    expect((await r.decoderById('wspr').load()).workerTransport).toEqual({ ring: 8, minSamples: 90_000 });
    // An entry is offered only with its title in all four locales (vdl2's too).
    for (const locale of ['en', 'pl', 'de', 'it']) {
      const { names } = JSON.parse(readFileSync(`src/i18n/messages/${locale}/SdrDecoders.json`, 'utf8'));
      for (const id of ['ism', 'wspr', 'vdl2']) expect(names[id], `${locale} ${id}`).toMatch(/\S/);
    }
  });

  it('vdl2 is a production L0 worker multi-channel entry', async () => {
    const r = await loadProductRegistry();
    const e = r.decoderById('vdl2');
    expect([e.family, e.legalClass, e.needs, e.runsIn, e.views, e.exports, e.hintHz]).toEqual(['aviation', 'L0',
      { tap: 'iq', rateHz: 105_000, bwHz: 25_000, channels: { max: 4, spanHz: 1_000_000 } }, 'worker', ['list'], ['csv', 'json'],
      [136_975_000, 136_725_000, 136_775_000, 136_875_000]]);
    // Offered (no longer pending).
    expect(r.DECODERS.some(d => d.id === 'vdl2')).toBe(true);
    expect(r.DECODERS.some(d => d.id === 'acars')).toBe(true);
    const m = await e.load();
    expect(m.workerTransport).toEqual({ ring: 4, minSamples: 65_536 });
    // The decoder comes through loadDecoder().
    expect(typeof (m.createDecoder ?? m.loadDecoder)).toBe('function');
  });

  it('the ISM protocol table ids are registry ISM_PROTOCOL_IDS ', async () => {
    const r = await loadProductRegistry();
    const { ISM_PROTOCOLS } = await import('@/sdr/decoders/ism/protocols/index.js');
    for (const p of ISM_PROTOCOLS) expect(r.ISM_PROTOCOL_IDS).toContain(p.id);
    expect(new Set(ISM_PROTOCOLS.map(p => p.id)).size).toBe(ISM_PROTOCOLS.length);
  });
});

// DAB+ and DTMF.
const BAND_III = [
  174_928_000, 176_640_000, 178_352_000, 180_064_000, 181_936_000, 183_648_000, 185_360_000, 187_072_000,
  188_928_000, 190_640_000, 192_352_000, 194_064_000, 195_936_000, 197_648_000, 199_360_000, 201_072_000,
  202_928_000, 204_640_000, 206_352_000, 208_064_000, 209_936_000, 210_096_000, 211_648_000, 213_360_000,
  215_072_000, 216_928_000, 217_088_000, 218_640_000, 220_352_000, 222_064_000, 223_936_000, 224_096_000,
  225_648_000, 227_360_000, 229_072_000, 230_784_000, 232_496_000, 234_208_000, 235_776_000, 237_488_000, 239_200_000,
];

describe('captureIq, hidden settings, the audio view, dab and dtmf', () => {
  const ciq = (needs = {}, extra = {}) => entry({ needs: { tap: 'captureIq', rateHz: 2_048_000, bwHz: 1_536_000, ...needs }, runsIn: 'worker', views: ['table', 'audio'], ...extra });

  it('the tap and the view are in the lists', async () => {
    const r = await loadProductRegistry();
    expect(r.DECODER_TAPS.at(-1)).toBe('captureIq');
    expect(r.DECODER_VIEWS).toContain('audio');
    expect(r.validateDecoderEntry(ciq())).toBeTruthy();
  });

  it.each([
    ['a captureIq entry on the main thread', { runsIn: 'main' }, {}, 'needs.tap'],
    ['a captureIq entry with fixedHz', {}, { fixedHz: 2e8 }, 'needs.fixedHz'],
    ['a captureIq entry with channels', {}, { channels: { max: 2, spanHz: 4e6 } }, 'needs.channels'],
  ])('refuses %s', async (_, extra, needs, field) => {
    const r = await loadProductRegistry();
    const bad = ciq(needs, extra);
    expect(() => r.validateDecoderEntry(bad)).toThrow(`decoder ${bad.id}: ${field}`);
  });

  it('a setting may be hidden (any kind, no labelKey needed); hidden must be a boolean', async () => {
    const r = await loadProductRegistry();
    expect(r.validateDecoderEntry(entry({ settings: [
      { key: 'service', kind: 'number', hidden: true, min: 0, max: 4_294_967_295, step: 1, default: 0 },
      { key: 'e', kind: 'enum', hidden: true, default: 'a', values: ['a'] },
      { key: 'v', kind: 'bool', labelKey: 'x', hidden: false, default: true },
    ] }))).toBeTruthy();
    expect(() => r.validateDecoderEntry(entry({ settings: [{ key: 'a', kind: 'bool', hidden: 1, labelKey: 'x', default: true }] }))).toThrow('settings.a.hidden');
    // A visible setting still needs its label.
    expect(() => r.validateDecoderEntry(entry({ settings: [{ key: 'a', kind: 'bool', hidden: false, default: true }] }))).toThrow('settings.a.labelKey');
    // Still validated like any setting.
    expect(() => r.validateDecoderEntry(entry({ settings: [{ key: 'a', kind: 'number', hidden: true, min: 0, max: 1, default: 5 }] }))).toThrow('settings.a.default');
  });

  it('feedability of captureIq: the EXACT rate (< 1 Hz), then hopping, then a target, then outside across bwHz', async () => {
    const r = await loadProductRegistry();
    const e = ciq();
    const at = (o = {}) => r.feedability(e, { captureRateHz: 2_048_000, captureCentreHz: 200e6, freqHz: 200.1e6, ...o });
    expect(at()).toEqual({ ok: true });
    expect(at({ captureRateHz: 2_048_000.9 })).toEqual({ ok: true });
    expect(at({ captureRateHz: 2_048_001 })).toEqual({ ok: false, reason: 'rate' });
    expect(at({ captureRateHz: 2_400_000 })).toEqual({ ok: false, reason: 'rate' });
    expect(at({ captureRateHz: 1_024_000 })).toEqual({ ok: false, reason: 'rate' });
    expect(at({ hopping: true })).toEqual({ ok: false, reason: 'hopping' });
    expect(at({ freqHz: null })).toEqual({ ok: false, reason: 'noVfo' });
    // The VFO's frequency when no target is given.
    expect(at({ freqHz: null, vfo: { freqHz: 200e6, mode: 'wfm' } })).toEqual({ ok: true });
    // |target − centre| + bw/2 ≤ rate/2: 256 kHz is the most it may sit off.
    expect(at({ freqHz: 200e6 + 256_000 })).toEqual({ ok: true });
    expect(at({ freqHz: 200e6 + 256_001 })).toEqual({ ok: false, reason: 'outside' });
    expect(at({ freqHz: 200e6 - 256_001 })).toEqual({ ok: false, reason: 'outside' });
  });

  it('dab is its specified row, offered in production, its load.js exports the worker contract and no main decoder', async () => {
    const r = await loadProductRegistry();
    expect(r.PENDING_DECODER_IDS).not.toContain('dab');
    const e = r.decoderById('dab');
    expect([e.family, e.titleKey, e.legalClass, e.needs, e.runsIn, e.views, e.exports]).toEqual(['broadcast', 'dab', 'L0',
      { tap: 'captureIq', rateHz: 2_048_000, bwHz: 1_536_000 }, 'worker', ['table', 'audio'], ['csv', 'json']]);
    expect(e.settings).toEqual([{ key: 'service', kind: 'number', hidden: true, min: 0, max: 4_294_967_295, step: 1, default: 0 }]);
    expect(r.defaultDecoderSettings(e)).toEqual({ service: 0 });
    // Every Band III block centre (5A–13F, 10N–12N included), each once.
    expect([...e.hintHz].sort((a, b) => a - b)).toEqual(BAND_III);
    expect(new Set(e.hintHz).size).toBe(e.hintHz.length);
    expect(r.DECODERS.some(d => d.id === 'dab')).toBe(true);
    expect(r.visibleDecoders().some(d => d.id === 'dab')).toBe(true);
    expect(String(e.load)).toContain('/dab/load.js');
    const m = await e.load();
    expect(m.workerTransport).toEqual({ ring: 4, minSamples: 131_072 });
    expect(typeof m.createWorker).toBe('function');
    expect(m.createWorker.length).toBe(0);
    // No main-thread fallback.
    expect(m.createDecoder).toBeUndefined();
    expect(m.loadDecoder).toBeUndefined();
  });

  it('dtmf is a production main-thread entry', async () => {
    const r = await loadProductRegistry();
    expect(r.PENDING_DECODER_IDS).not.toContain('dtmf');
    const e = r.decoderById('dtmf');
    expect([e.family, e.titleKey, e.legalClass, e.needs, e.runsIn, e.views, e.exports, e.settings, e.hintHz]).toEqual(['utility', 'dtmf', 'L0',
      { tap: 'audio', rateHz: 48_000, modes: ['nfm', 'am', 'usb', 'lsb'] }, 'main', ['list'], ['csv', 'json'], undefined, undefined]);
    expect(r.DECODERS.some(d => d.id === 'dtmf')).toBe(true);
    expect(String(e.load)).toContain('/dtmf/load.js');
    const m = await e.load();
    expect(typeof m.createDecoder).toBe('function');
  });

  it('no decoder load sits behind an env flag but the probes (no legal-class ternary)', () => {
    const text = readFileSync('src/sdr/decoders/registry.js', 'utf8');
    expect(text).not.toMatch(/NEXT_PUBLIC_SDR_DECODER_L1/);
    const at = text.indexOf("process.env.NEXT_PUBLIC_SDR_DECODER_PROBE === '1'");
    const end = text.indexOf(': [])', at);
    for (const id of ['dtmf', 'tetra', 'dpmr', 'dstar', 'pocsag']) {
      expect(text).toMatch(new RegExp(`import\\('\\./${id}/load\\.js'\\)`));
      expect(text.slice(at, end)).not.toMatch(new RegExp(`${id}/`));
    }
  });
});

// The `dpmr` entry, offered in production.
describe('dpmr in production', () => {
  it('dpmr is a production L0 entry with CSV and JSON', async () => {
    const on = await loadProductRegistry();
    expect([...on.PENDING_DECODER_IDS]).toEqual([]); // dpmr offered, nothing pending
    const e = on.decoderById('dpmr');
    expect(e).toMatchObject({
      id: 'dpmr', family: 'professional', titleKey: 'dpmr', legalClass: 'L0', runsIn: 'main',
      needs: { tap: 'iq', rateHz: 24_000, bwHz: 6_250 },
    });
    expect([...e.views]).toEqual(['list', 'table']);
    expect([...e.exports]).toEqual(['csv', 'json']);
    expect(e.settings).toBeUndefined();
    expect(e.hintHz).toBeUndefined(); // no band table without a channel raster
    expect(Object.isFrozen(e) && Object.isFrozen(e.needs)).toBe(true);
    expect(on.DECODERS.some(d => d.id === 'dpmr')).toBe(true); // offered, in the signalling group
    expect(on.visibleDecoders().some(d => d.id === 'dpmr')).toBe(true);
  });

  it('dpmr/load.js is a main-thread module: createDecoder, no Worker stub', async () => {
    const r = await loadProductRegistry();
    const mod = await r.decoderById('dpmr').load();
    expect(typeof mod.createDecoder).toBe('function');
    expect(mod.createWorker).toBeUndefined();
    expect(mod.loadDecoder).toBeUndefined();
  });

  it('dpmr has its title in all four locales', async () => {
    for (const locale of ['en', 'pl', 'de', 'it']) {
      const { names } = JSON.parse(readFileSync(`src/i18n/messages/${locale}/SdrDecoders.json`, 'utf8'));
      expect(names.dpmr, `${locale} dpmr`).toMatch(/\S/);
      const copy = JSON.parse(readFileSync(`src/i18n/messages/${locale}/SdrDecoderDpmr.json`, 'utf8'));
      expect(copy.hfNote, `${locale} hfNote`).toMatch(/\S/);
      for (const kind of ['call', 'control', 'status', 'data', 'end', 'beacon']) {
        expect(copy.kinds[kind], `${locale} ${kind}`).toMatch(/\S/);
      }
    }
  });
});

// The `dstar` entry, offered in production.
describe('dstar in production', () => {
  it('dstar is a production L0 entry with CSV and JSON', async () => {
    const on = await loadProductRegistry();
    expect([...on.PENDING_DECODER_IDS]).toEqual([]); // dstar offered, nothing pending
    const e = on.decoderById('dstar');
    expect(e).toMatchObject({
      id: 'dstar', family: 'amateur', titleKey: 'dstar', legalClass: 'L0', runsIn: 'main',
      needs: { tap: 'iq', rateHz: 24_000, bwHz: 6_000 },
    });
    expect([...e.views]).toEqual(['list', 'table']);
    expect([...e.exports]).toEqual(['csv', 'json']);
    expect(e.settings).toBeUndefined();
    expect(e.hintHz).toBeUndefined(); // no repeater table without a channel raster
    expect(Object.isFrozen(e) && Object.isFrozen(e.needs)).toBe(true);
    expect(on.DECODERS.some(d => d.id === 'dstar')).toBe(true); // offered, in the signalling group
    expect(on.visibleDecoders().some(d => d.id === 'dstar')).toBe(true);
  });

  it('dstar/load.js is a main-thread module: createDecoder, no Worker stub', async () => {
    const r = await loadProductRegistry();
    const mod = await r.decoderById('dstar').load();
    expect(typeof mod.createDecoder).toBe('function');
    expect(mod.createWorker).toBeUndefined();
    expect(mod.loadDecoder).toBeUndefined();
  });

  it('dstar has its title in all four locales', async () => {
    for (const locale of ['en', 'pl', 'de', 'it']) {
      const { names } = JSON.parse(readFileSync(`src/i18n/messages/${locale}/SdrDecoders.json`, 'utf8'));
      expect(names.dstar, `${locale} dstar`).toMatch(/\S/);
      const copy = JSON.parse(readFileSync(`src/i18n/messages/${locale}/SdrDecoderDstar.json`, 'utf8'));
      expect(copy.hfNote, `${locale} hfNote`).toMatch(/\S/);
      for (const kind of ['call', 'data', 'end']) {
        expect(copy.kinds[kind], `${locale} ${kind}`).toMatch(/\S/);
      }
      for (const column of ['kind', 'from', 'to', 'lastAtMs', 'count']) {
        expect(copy.columns[column], `${locale} ${column}`).toMatch(/\S/);
      }
    }
  });
});

// The orbit need, the passes
// view, the meteor entry.
describe('needs.orbit, the passes view, meteor', () => {
  const orbitEntry = (overrides = {}) => entry({
    needs: { tap: 'iq', rateHz: 150_000, bwHz: 140_000, orbit: true },
    runsIn: 'worker',
    views: ['image', 'passes'],
    exports: ['png', 'csv'],
    ...overrides,
  });

  it('accepts orbit: true on an iq Worker entry, and the passes view', async () => {
    const r = await loadProductRegistry();
    expect(r.DECODER_VIEWS).toContain('passes');
    expect(r.validateDecoderEntry(orbitEntry())).toBeTruthy();
  });

  it.each([
    ['not true', { needs: { tap: 'iq', rateHz: 150_000, orbit: 1 } }],
    ['false', { needs: { tap: 'iq', rateHz: 150_000, orbit: false } }],
    ['on the main thread', { runsIn: 'main' }],
    ['on an audio tap', { needs: { tap: 'audio', rateHz: 48_000, orbit: true } }],
    ['on a captureIq tap', { needs: { tap: 'captureIq', rateHz: 2_048_000, orbit: true } }],
  ])('refuses needs.orbit %s', async (_, overrides) => {
    const r = await loadProductRegistry();
    expect(() => r.validateDecoderEntry(orbitEntry(overrides))).toThrow('decoder demo: needs.orbit');
  });

  it('meteor is its specified row, offered (in production), without the cut 80k mode', async () => {
    const r = await loadProductRegistry();
    const e = r.decoderById('meteor');
    expect(e).toMatchObject({ family: 'weather', titleKey: 'meteor', legalClass: 'L0', runsIn: 'worker' });
    expect(e.needs).toEqual({ tap: 'iq', rateHz: 150_000, bwHz: 140_000, orbit: true });
    expect([...e.views]).toEqual(['image', 'passes']);
    expect([...e.exports]).toEqual(['png', 'csv']);
    expect(e.settings.map(s => [s.key, s.kind, s.labelKey, s.default])).toEqual([['mode', 'enum', 'SdrDecoderMeteor.settings.mode', 'auto']]);
    expect(e.settings[0].values).toEqual(['auto', 'qpsk72', 'oqpsk72']); // oqpsk80i cut
    expect(e.hintHz.length).toBeGreaterThan(0);
    for (const hz of e.hintHz) expect(hz >= 137_000_000 && hz <= 138_000_000).toBe(true);
    expect(Object.isFrozen(e) && Object.isFrozen(e.needs)).toBe(true);
    expect(String(e.load)).toContain('/meteor/load.js');
    expect(r.PENDING_DECODER_IDS).not.toContain('meteor');
    expect(r.DECODERS.some(d => d.id === 'meteor')).toBe(true);
    expect(r.visibleDecoders().some(d => d.id === 'meteor')).toBe(true);
  });

  it('meteor\'s module is Worker only: workerTransport and createWorker, no createDecoder or loadDecoder', async () => {
    const r = await loadProductRegistry();
    const mod = await r.decoderById('meteor').load();
    expect(mod.workerTransport).toEqual({ ring: 4, minSamples: 16_384 });
    expect(typeof mod.createWorker).toBe('function');
    expect(mod.createDecoder).toBeUndefined();
    expect(mod.loadDecoder).toBeUndefined();
  });

  it('the vor, sarsat, elt, packet9600, ncdxf and selcall entries are offered: PENDING is empty again; all six are in DECODERS and visibleDecoders()', async () => {
    const r = await loadProductRegistry();
    expect([...r.PENDING_DECODER_IDS]).toEqual([]); // dmr offered, nothing pending
    for (const id of NAVAID_BEACON_IDS) {
      const e = r.decoderById(id);
      expect(e?.id).toBe(id);
      expect(e.legalClass).toBe('L0');
      expect(Object.isFrozen(e) && Object.isFrozen(e.needs)).toBe(true);
      expect(String(e.load)).toContain(`/${id}/load.js`);
      expect(r.DECODERS.some(d => d.id === id)).toBe(true);
      expect(r.visibleDecoders().some(d => d.id === id)).toBe(true);
    }
  });

  it('each of these six entries is its specified row', async () => {
    const r = await loadProductRegistry();
    const row = id => {
      const e = r.decoderById(id);
      return [e.family, e.needs, e.runsIn, [...e.views], [...e.exports], (e.settings ?? []).map(s => s.key), e.hintHz ? [...e.hintHz] : null];
    };
    expect(row('vor')).toEqual(['aviation', { tap: 'iq', rateHz: 32_000, bwHz: 25_000 }, 'worker', ['table', 'map'], ['csv', 'json'], [], null]);
    expect(row('sarsat')).toEqual(['utility', { tap: 'iq', rateHz: 120_000, bwHz: 100_000, fixedHz: 406_050_000 }, 'worker', ['list', 'table', 'map'], ['csv', 'kml', 'json'], [], null]);
    expect(row('elt')).toEqual(['aviation', { tap: 'audio', rateHz: 48_000, modes: ['am'] }, 'main', ['list'], ['csv'], [], [121_500_000, 243_000_000]]);
    expect(row('packet9600')).toEqual(['amateur', { tap: 'iq', rateHz: 48_000, bwHz: 25_000 }, 'main', ['list'], ['csv', 'json'], [], null]);
    expect(row('ncdxf')).toEqual(['amateur', { tap: 'audio', rateHz: 48_000, modes: ['cw'] }, 'main', ['table'], ['csv'], ['pitchHz'], [14_100_000, 18_110_000, 21_150_000, 24_930_000, 28_200_000]]);
    expect(r.decoderById('ncdxf').settings[0]).toMatchObject({ kind: 'number', default: 700, min: 300, max: 1200, step: 10 });
    for (const id of NAVAID_BEACON_IDS) for (const s of (r.decoderById(id).settings ?? [])) expect(s.labelKey).toMatch(/^SdrDecoder[A-Z][a-zA-Z0-9]*\.settings\./);
  });

  it('vor and sarsat are Worker modules; the others give a decoder', async () => {
    const r = await loadProductRegistry();
    const vor = await r.decoderById('vor').load();
    expect(typeof vor.createWorker).toBe('function');
    expect(vor.createDecoder).toBeUndefined(); // Worker only, so aviation/query.js stays out of the main graph
    expect(vor.loadDecoder).toBeUndefined();
    const sarsat = await r.decoderById('sarsat').load();
    expect(typeof sarsat.createWorker).toBe('function');
    expect(typeof sarsat.loadDecoder).toBe('function');
    for (const id of ['elt', 'packet9600', 'ncdxf']) expect(typeof (await r.decoderById(id).load()).createDecoder).toBe('function');
  });

  it('selcall is a production L0 entry with CSV and JSON', async () => {
    const on = await loadProductRegistry();
    const e = on.decoderById('selcall');
    expect(e).toMatchObject({ family: 'utility', legalClass: 'L0', runsIn: 'main', needs: { tap: 'audio', rateHz: 48_000, modes: ['nfm', 'am'] } });
    expect([...e.exports]).toEqual(['csv', 'json']);
    expect([...e.views]).toEqual(['list']);
    expect(e.settings[0]).toMatchObject({ key: 'standard', kind: 'enum', default: 'auto' });
    expect(e.settings[0].values[0]).toBe('auto');
    expect(typeof (await e.load()).createDecoder).toBe('function');
  });

  it('dmr is a production L0 entry with CSV and JSON', async () => {
    const on = await loadProductRegistry();
    expect([...on.PENDING_DECODER_IDS]).toEqual([]); // tetra offered, nothing pending
    const e = on.decoderById('dmr');
    expect(e).toMatchObject({
      id: 'dmr', family: 'professional', titleKey: 'dmr', legalClass: 'L0', runsIn: 'worker',
      needs: { tap: 'iq', rateHz: 24_000, bwHz: 12_500 },
    });
    expect([...e.views]).toEqual(['list', 'table']);
    expect([...e.exports]).toEqual(['csv', 'json']);
    expect(e.hintHz).toBeUndefined(); // no band to point at
    expect(Object.isFrozen(e) && Object.isFrozen(e.needs) && Object.isFrozen(e.settings)).toBe(true);
    expect(on.DECODERS.some(d => d.id === 'dmr')).toBe(true); // offered in the signalling group
    expect(on.visibleDecoders().some(d => d.id === 'dmr')).toBe(true);
  });

  it('dmr settings: colourCode any | 0 … 15 and slot both | 1 | 2, labels in SdrDecoderDmr, defaults any / both', async () => {
    const r = await loadProductRegistry();
    const e = r.decoderById('dmr');
    expect(e.settings.map(s => [s.key, s.kind, s.default])).toEqual([['colourCode', 'enum', 'any'], ['slot', 'enum', 'both']]);
    expect([...e.settings[0].values]).toEqual(['any', ...Array.from({ length: 16 }, (_, i) => i)]);
    expect([...e.settings[1].values]).toEqual(['both', 1, 2]);
    for (const s of e.settings) expect(s.labelKey).toMatch(/^SdrDecoderDmr\.settings\./);
    expect(r.defaultDecoderSettings(e)).toEqual({ colourCode: 'any', slot: 'both' });
  });

  it('dmr/load.js is the Worker-only stub: createWorker and workerTransport, no createDecoder, no loadDecoder', async () => {
    const r = await loadProductRegistry();
    const mod = await r.decoderById('dmr').load();
    expect(typeof mod.createWorker).toBe('function');
    expect(mod.createDecoder).toBeUndefined();
    expect(mod.loadDecoder).toBeUndefined();
    expect(mod.workerTransport.ring).toBeGreaterThanOrEqual(3); // 2 crashed take()
    expect(mod.workerTransport.minSamples).toBeGreaterThan(0);
  });
});
