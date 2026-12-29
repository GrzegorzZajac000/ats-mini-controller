import { afterEach, describe, expect, it, vi } from 'vitest';

// Scenes as they come back from storage. Each case loads
// a fresh SdrService (its constructor is the load path), so this file holds
// only these: a vi.resetModules() next to the long-lived service of
// sdrScenes.test.js handed that service a second fake radio module.

const SETTINGS_KEY = 'ats-mini-sdr-settings';

const VFO = Object.freeze({ freqHz: 145_500_000, mode: 'nfm', bandwidth: 12_500, stepHz: 12_500, squelch: 0, muted: false });
const GOOD = Object.freeze({
  id: 'bm-good', kind: 'scene', freqHz: 1, mode: 'nfm', name: 'Good', showOnSpectrum: true, includeInScan: true,
  scene: { centerHz: 145_500_000, sampleRate: 2_400_000, decimation: 2, activeIndex: 9, vfos: [VFO, { ...VFO, freqHz: 145_400_000, mode: 'am', solo: true }] },
});

async function loadWith(bookmarks) {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify({ sticks: {}, bookmarks }));
  vi.resetModules();
  const { default: fresh, MAX_SCENES, MAX_VFOS } = await import('@/sdr/SdrService');
  return { fresh, MAX_SCENES, MAX_VFOS };
}

afterEach(() => {
  localStorage.removeItem(SETTINGS_KEY);
});

describe('stored scenes', () => {
  it('drops a damaged stored scene and keeps old bookmarks as frequency bookmarks', async () => {
    const scene = (id, patch) => ({ ...GOOD, id, name: id, scene: { ...GOOD.scene, ...patch } });
    const { fresh, MAX_VFOS } = await loadWith([
      { id: 'bm-empty', kind: 'scene', freqHz: 145_500_000, name: 'Empty', scene: { vfos: [] } },
      { id: 'bm-none', kind: 'scene', freqHz: 145_500_000, name: 'None' },
      scene('bm-rate', { sampleRate: 1_234_567 }),
      scene('bm-dec', { decimation: 3 }),
      scene('bm-centre', { centerHz: -5 }),
      scene('bm-many', { vfos: Array.from({ length: 7 }, () => VFO) }), // one past MAX_VFOS
      scene('bm-mode', { vfos: [{ ...VFO, mode: 'bogus' }] }),
      scene('bm-freq', { vfos: [{ ...VFO, freqHz: Number.NaN }] }),
      { id: 'bm-old', freqHz: 7_074_000, mode: 'usb', name: 'FT8' },
      GOOD,
    ]);
    expect(MAX_VFOS).toBe(6);
    expect(fresh.bookmarks.map(b => [b.id, b.kind])).toEqual([['bm-old', 'frequency'], ['bm-good', 'scene']]);
    const back = fresh.bookmarks[1];
    // Shaped like a new one: its centre, no mode, hidden, the VFOs filled in.
    expect(back).toMatchObject({
      freqHz: 145_500_000, mode: null, showOnSpectrum: false, includeInScan: false,
      scene: { centerHz: 145_500_000, sampleRate: 2_400_000, decimation: 2, activeIndex: 0 },
    });
    // The stored level 0 comes back as the squelch off at −60 dBFS.
    expect(back.scene.vfos[1]).toMatchObject({ freqHz: 145_400_000, mode: 'am', solo: true, squelchEnabled: false, squelchDbfs: -60, agcPreset: 'medium' });
    expect(fresh.matchingBookmark(145_500_000, 12_500)).toBeNull();
  });

  it('keeps the first MAX_SCENES scenes of a hand-edited file and every frequency bookmark', async () => {
    const scenes = Array.from({ length: 103 }, (_, i) => ({ ...GOOD, id: `bm-s${i}`, name: `S${i}` }));
    const { fresh, MAX_SCENES } = await loadWith([...scenes, { id: 'bm-old', freqHz: 7_074_000, mode: 'usb', name: 'FT8' }]);
    const kept = fresh.bookmarks.filter(b => b.kind === 'scene');
    expect(kept).toHaveLength(MAX_SCENES);
    expect(kept.at(-1).id).toBe(`bm-s${MAX_SCENES - 1}`);
    expect(fresh.bookmarks.some(b => b.id === 'bm-old')).toBe(true);
    expect(fresh.scenesFull()).toBe(true);
  });
});
