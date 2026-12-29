import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';

// 1.8 MS/s is the default sample rate. The expected numbers
// below (centres, FFT geometry, call logs) are written around 2.4 MS/s, so
// these cases keep that rate as THEIR default; the default itself is pinned
// in sdrRtlsdrSettings.test.js and sdrConnectSampleRate.test.js.
vi.mock('@/sdr/sources/rtlsdr/rtlsdrCapabilities.js', async importOriginal => ({
  ...(await importOriginal()),
  RTLSDR_DEFAULT_SAMPLE_RATE: 2_400_000,
}));


// A preset is a named set of settings applied in one
// press, never a frequency. Up to three parts (the demodulator fields of a
// VFO, the Audio section, the Display section); six built-ins in code
// (src/sdr/presets.js) and up to MAX_PRESETS saved ones, global like the
// bookmarks, inside the settings key. The engine's Radio is faked as in
// sdrSessionSeams.test.js (tests/unit/helpers/fakeSdrRadio.js).
vi.mock('@/sdr/radio/radio.js', () => import('./helpers/fakeSdrRadio.js'));
vi.mock('@/sdr/device/rtl2832u.js', () => ({
  RTL2832U: { requestDevice: async () => { throw Object.assign(new Error('none'), { type: 'NoDeviceSelected' }); } },
}));

const { radios } = await import('./helpers/fakeSdrRadio.js');
const { default: sdrService } = await import('@/sdr/SdrService');
const {
  BUILTIN_PRESETS, MAX_PRESETS, MAX_PRESET_NAME, PRESET_AUDIO_FIELDS, PRESET_DEMOD_FIELDS, PRESET_DISPLAY_FIELDS,
  presetDemodFor, sanitizePreset,
} = await import('@/sdr/presets');

const STICK = Object.freeze({ vendorId: 0x0bda, productId: 0x2838, serialNumber: 'PRESET', productName: 'Blog V4', manufacturerName: 'RTLSDRBlog' });
const OTHER = Object.freeze({ ...STICK, serialNumber: 'OTHER' });
const SETTINGS_KEY = 'ats-mini-sdr-settings';
const ONE_WINDOW = Object.freeze({ fromHz: 144_606_250, toHz: 146_393_750, stepHz: 12_500 });

const FIRST = {
  vfos: JSON.stringify(sdrService.vfos),
  activeVfoId: sdrService.activeVfoId,
  settings: JSON.stringify(sdrService.settings),
};

beforeEach(() => {
  radios.length = 0;
  Object.defineProperty(navigator, 'usb', { value: {}, configurable: true });
  vi.spyOn(sdrService, 'ensureAudio').mockResolvedValue();
});
afterEach(async () => {
  sdrService.stopScan();
  if (sdrService.streamLoss) await sdrService.streamLoss;
  await sdrService.disconnect();
  sdrService.profiles.sticks = {};
  sdrService.vfos = JSON.parse(FIRST.vfos);
  sdrService.activeVfoId = FIRST.activeVfoId;
  sdrService.settings = JSON.parse(FIRST.settings);
  sdrService.presets = [];
  sdrService.persistPresets();
  localStorage.removeItem(SETTINGS_KEY);
  delete navigator.usb;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function connect(stick = STICK) {
  expect(await sdrService.connect({ ...stick })).toBe(true);
  await sdrService.recenter(145_500_000);
}

function listen(...names) {
  const seen = Object.fromEntries(names.map(name => [name, []]));
  const handlers = names.map(name => [name, detail => seen[name].push(detail)]);
  for (const [name, fn] of handlers) eventBus.on(name, fn);
  return { seen, off: () => { for (const [name, fn] of handlers) eventBus.off(name, fn); } };
}

const stored = () => JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? '{}').presets;
const saved = () => sdrService.snapshotSettings().presets.filter(p => !p.builtIn);

describe('the built-ins (code data)', () => {
  it('are six, in order, demodulator only, never a frequency or a capture setting', () => {
    expect(BUILTIN_PRESETS.map(p => p.id)).toEqual([
      'builtin:fm', 'builtin:air', 'builtin:voice', 'builtin:pmr', 'builtin:ssb', 'builtin:cw',
    ]);
    for (const preset of BUILTIN_PRESETS) {
      expect(preset.parts.audio).toBeNull();
      expect(preset.parts.display).toBeNull();
      for (const key of Object.keys(preset.parts.demod)) {
        expect([...PRESET_DEMOD_FIELDS, 'squelchAuto']).toContain(key);
      }
    }
    for (const list of [PRESET_DEMOD_FIELDS, PRESET_AUDIO_FIELDS, PRESET_DISPLAY_FIELDS]) {
      for (const never of ['freqHz', 'id', 'muted', 'solo', 'manualNotches', 'tuningMode', 'sampleRate', 'gain', 'decimation', 'centerHz']) {
        expect(list).not.toContain(never);
      }
    }
    expect(PRESET_DISPLAY_FIELDS).toEqual(['fftSize', 'fftWindow', 'averaging', 'colourMap', 'dbMode', 'dbTop', 'dbBottom', 'waterfallRows']);
    expect([MAX_PRESETS, MAX_PRESET_NAME]).toEqual([50, 40]);
  });

  it('Broadcast FM takes 50 µs in Europe and 75 µs in the Americas, by the VFO\'s RDS region', () => {
    const fm = BUILTIN_PRESETS.find(p => p.id === 'builtin:fm');
    expect(presetDemodFor(fm, { rdsRegion: 'europe' })).toMatchObject({ mode: 'wfm', bandwidth: 200_000, stereo: true, deEmphasisUs: 50 });
    expect(presetDemodFor(fm, { rdsRegion: 'americas' })).toMatchObject({ deEmphasisUs: 75 });
    expect(presetDemodFor(fm, { rdsRegion: 'off' })).toMatchObject({ deEmphasisUs: 50 });
  });
});

describe('savePreset, renamePreset, deletePreset', () => {
  it('stores only the parts asked for, with only their fields', () => {
    sdrService.setVfoMode('A', 'am', 6_000);
    sdrService.setAudioFilter('narrow');
    sdrService.setFftSize(4096);
    const combos = [
      { demod: true }, { audio: true }, { display: true },
      { demod: true, audio: true }, { demod: true, display: true }, { audio: true, display: true },
      { demod: true, audio: true, display: true },
    ];
    for (const [i, parts] of combos.entries()) {
      const id = sdrService.savePreset({ name: `P${i}`, parts, fromVfoId: 'A' });
      expect(id).toMatch(/^preset-/);
      const entry = stored().find(p => p.id === id);
      expect(Object.keys(entry.parts).sort()).toEqual(['audio', 'demod', 'display']);
      for (const [part, fields] of [['demod', PRESET_DEMOD_FIELDS], ['audio', PRESET_AUDIO_FIELDS], ['display', PRESET_DISPLAY_FIELDS]]) {
        if (parts[part]) expect(Object.keys(entry.parts[part]).sort()).toEqual([...fields].sort());
        else expect(entry.parts[part]).toBeNull();
      }
    }
    const all = stored().find(p => p.name === 'P6');
    expect(all.parts.demod).toMatchObject({ mode: 'am', bandwidth: 6_000, squelchDbfs: -60 });
    expect(all.parts.demod).not.toHaveProperty('freqHz');
    expect(all.parts.audio.audioFilter).toBe('narrow');
    expect(all.parts.display.fftSize).toBe(4096);
  });

  it('refuses an empty name, no parts, an unknown VFO and the 51st; trims and cuts the name', () => {
    expect(sdrService.savePreset({ name: '   ', parts: { demod: true } })).toBeNull();
    expect(sdrService.savePreset({ name: 'Nothing', parts: {} })).toBeNull();
    expect(sdrService.savePreset({ name: 'Ghost', parts: { demod: true }, fromVfoId: 'Z' })).toBeNull();
    const long = sdrService.savePreset({ name: `  ${'x'.repeat(60)}  `, parts: { audio: true } });
    expect(saved().find(p => p.id === long).name).toBe('x'.repeat(40));
    for (let i = 1; i < MAX_PRESETS; i++) expect(sdrService.savePreset({ name: `P${i}`, parts: { audio: true } })).not.toBeNull();
    expect(saved()).toHaveLength(50);
    expect(sdrService.savePreset({ name: 'One too many', parts: { audio: true } })).toBeNull();
    expect(stored()).toHaveLength(50);
  });

  it('defaults to the active VFO, and publishes the list on sdrSettings', () => {
    sdrService.addVfo(118_300_000, 'am');
    const settings = listen('sdrSettings');
    try {
      const id = sdrService.savePreset({ name: 'From B', parts: { demod: true } });
      expect(settings.seen.sdrSettings.at(-1).presets.find(p => p.id === id)).toMatchObject({ name: 'From B', builtIn: false, parts: { demod: { mode: 'am' } } });
    } finally {
      settings.off();
    }
  });

  it('renames and deletes saved presets only', () => {
    const id = sdrService.savePreset({ name: 'Old', parts: { audio: true } });
    expect(sdrService.renamePreset(id, '  New  ')).toBe(true);
    expect(stored()[0].name).toBe('New');
    expect(sdrService.renamePreset(id, '')).toBe(false);
    expect(sdrService.renamePreset('builtin:air', 'Mine')).toBe(false);
    expect(sdrService.renamePreset('nope', 'x')).toBe(false);
    expect(sdrService.deletePreset('builtin:air')).toBe(false);
    expect(sdrService.deletePreset(id)).toBe(true);
    expect(sdrService.deletePreset(id)).toBe(false);
    expect(stored()).toEqual([]);
  });

  it('the snapshot lists the built-ins first, as copies', () => {
    sdrService.savePreset({ name: 'Mine', parts: { audio: true } });
    const { presets } = sdrService.snapshotSettings();
    expect(presets.map(p => p.builtIn)).toEqual([true, true, true, true, true, true, false]);
    presets[0].parts.demod.mode = 'usb';
    presets[6].name = 'edited';
    const again = sdrService.snapshotSettings().presets;
    expect(again[0].parts.demod.mode).toBe('wfm');
    expect(again[6].name).toBe('Mine');
  });

  it('a reload reads them back; another stick keeps them (global)', async () => {
    const id = sdrService.savePreset({ name: 'Keep', parts: { demod: true, display: true } });
    const fresh = new sdrService.constructor();
    expect(fresh.presets.map(p => [p.id, p.name])).toEqual([[id, 'Keep']]);
    expect(fresh.presets[0].parts).toEqual(sdrService.presets[0].parts);
    await connect(STICK);
    await sdrService.disconnect();
    await connect(OTHER);
    expect(saved().map(p => p.id)).toEqual([id]);
  });
});

describe('stored presets are sanitised field by field', () => {
  it('drops bad fields, not the preset; drops a preset with no id, no name or nothing left', () => {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify({
      sticks: {},
      presets: [
        {
          id: 'p1', name: '  Mixed  ', extra: 1,
          parts: {
            demod: { mode: 'bogus', bandwidth: 12_500, squelchDbfs: -200.4, squelchSnrDb: 'x', agcPreset: 'slow', foo: 1, freqHz: 145_000_000 },
            audio: { audioFilter: 'nope', bassDb: 3 },
            display: 'garbage',
          },
        },
        { id: '', name: 'No id', parts: { audio: { bassDb: 1 } } },
        { id: 'p3', name: '   ', parts: { audio: { bassDb: 1 } } },
        { id: 'p4', name: 'Nothing left', parts: { demod: { mode: 'bogus' } } },
        { id: 'p1', name: 'Same id', parts: { display: { fftSize: 4096, colourMap: 'ember' } } },
        'not an object',
      ],
    }));
    const fresh = new sdrService.constructor();
    expect(fresh.presets).toHaveLength(2);
    expect(fresh.presets[0]).toEqual({
      id: 'p1', name: 'Mixed',
      parts: { demod: { bandwidth: 12_500, squelchDbfs: -120, agcPreset: 'slow' }, audio: { bassDb: 3 }, display: null },
    });
    expect(fresh.presets[1]).toMatchObject({ name: 'Same id', parts: { display: { fftSize: 4096, colourMap: 'ember' } } });
    expect(fresh.presets[1].id).not.toBe('p1');
  });

  it('sanitizePreset is the same rule for one entry', () => {
    expect(sanitizePreset(null)).toBeNull();
    expect(sanitizePreset({ id: 'x', name: 'n', parts: { demod: { stepHz: 7 } } })).toBeNull();
    expect(sanitizePreset({ id: 'x', name: 'n', parts: { demod: { stepHz: 8_330, cwPitchHz: 9_999 } } }))
      .toEqual({ id: 'x', name: 'n', parts: { demod: { stepHz: 8_330, cwPitchHz: 2_000 }, audio: null, display: null } });
  });
});

// Complex noise (uniform, seeded), as the scan service tests feed it.
let seed = 1;
function noiseBlock(n = 16_384, amp = 0.01) {
  const I = new Float32Array(n);
  const Q = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    I[i] = ((seed / 4294967296) * 2 - 1) * amp;
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    Q[i] = ((seed / 4294967296) * 2 - 1) * amp;
  }
  return { type: 'samples', I, Q };
}
const feedNoise = blocks => { for (let i = 0; i < blocks; i++) sdrService.radio.emit(noiseBlock()); };

describe('applyPreset', () => {
  // The squelch is off by default, so no built-in turns it
  // on. (Before, Airband carried `squelchAuto` and parked Auto over the AM
  // channel's floor; the mechanism stays for presets that name it.)
  it('no built-in preset touches the squelch switch or its thresholds', async () => {
    await connect();
    sdrService.setVfoMode('A', 'wfm', 200_000);
    feedNoise(10);
    for (const preset of BUILTIN_PRESETS) {
      expect(preset.parts.demod).not.toHaveProperty('squelchEnabled');
      expect(preset.parts.demod).not.toHaveProperty('squelchAuto');
      const before = { ...sdrService.vfos[0] };
      expect(await sdrService.applyPreset(preset.id, 'A')).toEqual({ ok: true });
      expect(sdrService.vfos[0]).toMatchObject({
        squelchEnabled: before.squelchEnabled, squelchDbfs: before.squelchDbfs, squelchSnrDb: before.squelchSnrDb,
      });
    }
    expect(sdrService.vfos[0].squelchEnabled).toBe(false);
  });

  it('Airband on VFO A: AM, 6 kHz, 8.33 kHz step, the squelch left off, one event each, the scan keeps running', async () => {
    await connect();
    for (const [key, value] of Object.entries(ONE_WINDOW)) sdrService.setScannerOption(key, value);
    expect(await sdrService.startScan()).toEqual({ ok: true });
    const events = listen('sdrVfos', 'sdrSettings', 'sdrPresetApplied');
    try {
      expect(await sdrService.applyPreset('builtin:air', 'A')).toEqual({ ok: true });
      expect(sdrService.vfos[0]).toMatchObject({
        mode: 'am', bandwidth: 6_000, stepHz: 8_330, squelchEnabled: false, squelchDbfs: -60,
      });
      expect(sdrService.channels.get('A').getMode()).toBe('am');
      expect(events.seen.sdrVfos).toHaveLength(1);
      expect(events.seen.sdrSettings).toHaveLength(1);
      expect(events.seen.sdrPresetApplied).toEqual([{ presetId: 'builtin:air', vfoId: 'A' }]);
      expect(sdrService.scan.state).not.toBe('idle');
    } finally {
      events.off();
    }
  });

  it('refuses an unknown preset and a VFO that is not there, and never rejects', async () => {
    expect(await sdrService.applyPreset('nope', 'A')).toEqual({ ok: false, reason: 'unknown' });
    expect(await sdrService.applyPreset('builtin:air', 'Z')).toEqual({ ok: false, reason: 'noVfo' });
  });

  it('applies while idle: the receiver and the settings change, as other setters do; Auto keeps the level it has', async () => {
    sdrService.setVfoSquelchDb('A', -55);
    sdrService.setFftSize(16_384);
    const id = sdrService.savePreset({ name: 'All', parts: { demod: true, audio: true, display: true } });
    sdrService.setVfoMode('A', 'usb');
    sdrService.setAudioFilter('broadcast');
    sdrService.setTrebleDb(-6);
    sdrService.setFftSize(2048);
    sdrService.setColourMap('ember');
    sdrService.setDbMode('manual');
    expect(await sdrService.applyPreset(id, 'A')).toEqual({ ok: true });
    expect(sdrService.vfos[0]).toMatchObject({ mode: 'nfm', bandwidth: 12_500, squelchDbfs: -55 });
    expect(sdrService.settings).toMatchObject({ audioFilter: 'voice', trebleDb: 2, fftSize: 16_384, colourMap: 'ionosphere', dbMode: 'auto' });
    expect(await sdrService.applyPreset('builtin:air', 'A')).toEqual({ ok: true });
    expect(sdrService.vfos[0]).toMatchObject({ mode: 'am', squelchEnabled: false, squelchDbfs: -55 });
  });

  it('a demodulator preset leaves the frequency, mute, solo, notches and tuning mode alone; the active VFO by default', async () => {
    await connect();
    sdrService.setVfoMuted('A', true);
    sdrService.setVfoSolo('A', true);
    sdrService.addManualNotch('A', 1000);
    sdrService.setVfoTuningMode('A', 'free');
    expect(await sdrService.applyPreset('builtin:cw')).toEqual({ ok: true });
    expect(sdrService.vfos[0]).toMatchObject({
      freqHz: 145_500_000, mode: 'cw', bandwidth: 500, cwPitchHz: 700,
      muted: true, solo: true, manualNotches: [1000], tuningMode: 'free',
    });
  });

  it('the audio and display parts drive the master bus and the display', async () => {
    await connect();
    sdrService.setAudioFilter('narrow');
    sdrService.setBassDb(4);
    const id = sdrService.savePreset({ name: 'Sound', parts: { audio: true } });
    sdrService.setAudioFilter('none');
    const setFilter = vi.spyOn(sdrService.master, 'setFilter');
    const setBass = vi.spyOn(sdrService.master, 'setBassDb');
    expect(await sdrService.applyPreset(id, 'A')).toEqual({ ok: true });
    expect(setFilter).toHaveBeenCalledWith('narrow');
    expect(setBass).toHaveBeenCalledWith(4);
    expect(sdrService.vfos[0].mode).toBe('nfm');
  });
});
