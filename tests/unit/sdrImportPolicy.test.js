import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  BOOKMARK_EXPORT_TYPE,
  BOOKMARK_EXPORT_VERSION,
  parseBookmarkFile,
  serializeBookmarks,
} from '@/sdr/bookmarkImport';
import sdrService, { MAX_SCENES } from '@/sdr/SdrService';

// One duplicate policy per import, a
// preview of what the file holds and of what the import will do, and scenes
// carried by the app's own JSON only. No stick: the import path is plain data.

const entry = (freqHz, name, extra = {}) => ({ freqHz, name, mode: 'nfm', group: 'Favourites', ...extra });
const outcome = (added, replaced, skipped, folded = 0, scenesFull = 0) => ({ added, replaced, skipped, folded, scenesFull });

const saved = {
  bookmarks: sdrService.bookmarks.map(b => ({ ...b })),
  vfos: JSON.stringify(sdrService.vfos),
  activeVfoId: sdrService.activeVfoId,
};

afterEach(() => {
  sdrService.bookmarks = saved.bookmarks.map(b => ({ ...b }));
  sdrService.persistBookmarks();
  sdrService.vfos = JSON.parse(saved.vfos);
  sdrService.activeVfoId = saved.activeVfoId;
});

describe('import policy', () => {
  beforeEach(() => {
    sdrService.bookmarks = [];
    sdrService.addBookmark({ freqHz: 145_500_000, name: 'S20', mode: 'nfm', notes: 'mine' });
  });

  it('previews the count, the groups and the duplicates, inside the file too', () => {
    const file = [entry(145_500_000, 's20'), entry(144_800_000, 'APRS', { group: 'Digital' }), entry(144_800_000, 'aprs')];
    expect(sdrService.previewImport(file)).toMatchObject({ valid: 3, groups: 2, duplicates: 2, matches: 1, repeats: 1 });
  });

  it('a preview counts only valid rows, and changes nothing', () => {
    const before = sdrService.bookmarks.map(b => ({ ...b }));
    const file = [entry(-1, 'bad'), entry(145_000_000, '  '), entry(145_000_000, 'x', { mode: 'bogus' }), entry(433_000_000, 'LPD', { group: '' })];
    expect(sdrService.previewImport(file)).toMatchObject({ valid: 1, groups: 1, duplicates: 0, matches: 0, repeats: 0, skipped: 3 });
    expect(sdrService.previewImport(null)).toMatchObject({ valid: 0, groups: 0, duplicates: 0, added: 0, skipped: 0 });
    expect(sdrService.bookmarks).toEqual(before);
  });

  it.each([
    ['keep', outcome(2, 0, 0), 3],
    ['replace', outcome(1, 1, 0), 2],
    ['skip', outcome(1, 0, 1), 2],
  ])('%s', (duplicates, result, total) => {
    const keptId = sdrService.bookmarks[0].id;
    expect(sdrService.importBookmarks([entry(145_500_000, 'S20', { notes: 'theirs' }), entry(144_800_000, 'APRS')], { duplicates })).toEqual(result);
    expect(sdrService.bookmarks).toHaveLength(total);
    if (duplicates === 'replace') expect(sdrService.bookmarks[0]).toMatchObject({ id: keptId, notes: 'theirs' });
  });

  it('the 4-row case: what the preview says is what each policy then does, and every row is accounted for', () => {
    // A match of a kept bookmark, a new one, a repeat of the new one, a repeat of the match.
    const file = () => [entry(145_500_000, 's20', { notes: 'a' }), entry(144_800_000, 'APRS'), entry(144_800_000, 'aprs'), entry(145_500_000, 'S20', { notes: 'b' })];
    const kept = sdrService.bookmarks.map(b => ({ ...b }));
    const expected = {
      keep: outcome(4, 0, 0),
      replace: outcome(1, 1, 0, 2),
      skip: outcome(1, 0, 3),
    };
    for (const duplicates of ['keep', 'replace', 'skip']) {
      sdrService.bookmarks = kept.map(b => ({ ...b }));
      const preview = sdrService.previewImport(file(), { duplicates });
      expect(preview).toMatchObject({ valid: 4, matches: 1, repeats: 2, duplicates: 3, ...expected[duplicates] });
      const done = sdrService.importBookmarks(file(), { duplicates });
      expect(done).toEqual(expected[duplicates]);
      expect(done.added + done.replaced + done.skipped + done.folded).toBe(4);
      expect(sdrService.bookmarks).toHaveLength(1 + done.added);
    }
    // Replace mine: the last copy of each key wins, in the kept bookmark's place.
    expect(sdrService.bookmarks.map(b => [b.name, b.notes])).toEqual([['S20', 'mine'], ['APRS', '']]);
    sdrService.bookmarks = kept.map(b => ({ ...b }));
    sdrService.importBookmarks(file(), { duplicates: 'replace' });
    expect(sdrService.bookmarks.map(b => [b.id, b.name, b.notes])).toEqual([[kept[0].id, 'S20', 'b'], [expect.any(String), 'aprs', '']]);
  });

  it('duplicates inside the file follow the same policy; a second copy replaces the first one\'s result', () => {
    const file = () => [
      entry(145_500_000, 's20', { notes: 'theirs' }),
      entry(144_800_000, 'APRS', { notes: 'first' }),
      entry(144_800_000, 'aprs', { notes: 'second' }),
      entry(0, 'broken'),
    ];
    const keptId = sdrService.bookmarks[0].id;
    const kept = sdrService.bookmarks.map(b => ({ ...b }));

    expect(sdrService.importBookmarks(file(), { duplicates: 'replace' })).toEqual(outcome(1, 1, 1, 1));
    expect(sdrService.bookmarks.map(b => [b.name, b.notes])).toEqual([['s20', 'theirs'], ['aprs', 'second']]);
    expect(sdrService.bookmarks[0].id).toBe(keptId);

    sdrService.bookmarks = kept.map(b => ({ ...b }));
    expect(sdrService.importBookmarks(file(), { duplicates: 'skip' })).toEqual(outcome(1, 0, 3));
    expect(sdrService.bookmarks.map(b => [b.name, b.notes])).toEqual([['S20', 'mine'], ['APRS', 'first']]);

    sdrService.bookmarks = kept.map(b => ({ ...b }));
    expect(sdrService.importBookmarks(file(), { duplicates: 'keep' })).toEqual(outcome(3, 0, 1));
    expect(sdrService.bookmarks).toHaveLength(4);
    expect(new Set(sdrService.bookmarks.map(b => b.id)).size).toBe(4);
  });

  it('a replaced bookmark keeps its place and what the file does not carry at all', () => {
    sdrService.addBookmark({ freqHz: 118_300_000, name: 'Tower', mode: 'am', colour: 'info', tags: ['air'], notes: 'ATIS after' });
    sdrService.addBookmark({ freqHz: 446_006_250, name: 'PMR 1', mode: 'nfm' });
    const ids = sdrService.bookmarks.map(b => b.id);
    // An SDR++ row: frequency, name, mode, bandwidth, list and the waterfall
    // flag; no colour, tags or notes keys.
    const sdrpp = { freqHz: 118_300_000, name: 'TOWER', mode: 'am', bandwidthHz: 8000, group: 'Airband', showOnSpectrum: false };
    expect(sdrService.importBookmarks([sdrpp], { duplicates: 'replace' })).toEqual(outcome(0, 1, 0));
    expect(sdrService.bookmarks.map(b => b.id)).toEqual(ids);
    expect(sdrService.bookmarks[1]).toMatchObject({
      id: ids[1], kind: 'frequency', name: 'TOWER', bandwidthHz: 8000, group: 'Airband', showOnSpectrum: false,
      colour: 'info', tags: ['air'], notes: 'ATIS after',
    });
  });

  it('Replace mine from a CSV or SDR# file never wipes a value the file leaves empty (notes, mode, group, tags)', () => {
    sdrService.bookmarks = [];
    sdrService.addBookmark({ freqHz: 145_500_000, name: 'S20', mode: 'nfm', notes: 'mine', group: 'Ham', tags: ['calling'], bandwidthHz: 12_500, squelchDb: -62 });
    const id = sdrService.bookmarks[0].id;
    // A CSV row with only a frequency and a name: the parser still fills
    // mode null, notes '', group '', tags [] and bandwidth null.
    const csv = parseBookmarkFile('Frequency,Name,Mode,Notes\n145500000,s20,,');
    expect(csv.entries[0]).toMatchObject({ mode: null, notes: '', group: '', tags: [] });
    expect(sdrService.importBookmarks(csv.entries, { duplicates: 'replace' })).toEqual(outcome(0, 1, 0));
    expect(sdrService.bookmarks[0]).toMatchObject({
      id, name: 's20', mode: 'nfm', notes: 'mine', group: 'Ham', tags: ['calling'], bandwidthHz: 12_500, squelchDb: -62,
    });
    // SDR# with an unknown detector and no shift: notes '' and mode null too.
    const xml = parseBookmarkFile(`<?xml version="1.0"?><MemoryEntries><MemoryEntry><Name>S20</Name><Frequency>145500000</Frequency>
      <DetectorType>FOO</DetectorType><FilterBandwidth>10000</FilterBandwidth><GroupName>Repeaters</GroupName><Shift>0</Shift></MemoryEntry></MemoryEntries>`);
    expect(xml.entries[0]).toMatchObject({ mode: null, notes: '' });
    expect(sdrService.importBookmarks(xml.entries, { duplicates: 'replace' })).toEqual(outcome(0, 1, 0));
    // What the file does say wins: the width and the group.
    expect(sdrService.bookmarks[0]).toMatchObject({ id, mode: 'nfm', notes: 'mine', bandwidthHz: 10_000, group: 'Repeaters' });
  });

  it('takes only `duplicates`: the old names (mode, skipDuplicates, replaceAll) mean nothing, the default is Skip', () => {
    sdrService.addBookmark({ freqHz: 118_300_000, name: 'Tower', mode: 'am' });
    const kept = sdrService.bookmarks.map(b => b.name);
    expect(sdrService.importBookmarks([entry(145_500_000, 'S20'), entry(144_800_000, 'APRS')], { mode: 'replace', replaceAll: true, skipDuplicates: false }))
      .toEqual(outcome(1, 0, 1));
    expect(sdrService.bookmarks.map(b => b.name)).toEqual([...kept, 'APRS']);
    expect(sdrService.previewImport([entry(145_500_000, 'S20')], { replaceAll: true })).toMatchObject({ matches: 1, skipped: 1, added: 0 });
    expect(sdrService.importBookmarks([entry(145_500_000, 'S20')])).toEqual(outcome(0, 0, 1));
    expect(sdrService.importBookmarks([entry(145_500_000, 'S20')], { duplicates: 'bogus' })).toEqual(outcome(0, 0, 1));
  });

  it(`imports no scene past ${MAX_SCENES}: the row is skipped and counted as scenesFull`, () => {
    sdrService.bookmarks = [];
    for (let i = 0; i < MAX_SCENES - 1; i++) sdrService.addBookmark({ kind: 'scene', name: `S${i}` });
    const template = sdrService.addBookmark({ kind: 'scene', name: 'Template' });
    sdrService.removeBookmark(template.id);
    const sceneRow = name => ({ kind: 'scene', name, freqHz: template.freqHz, scene: template.scene });
    const rows = [sceneRow('Fits'), sceneRow('Too many'), entry(144_800_000, 'APRS')];
    expect(sdrService.previewImport(rows, { duplicates: 'keep' })).toMatchObject({ valid: 3, added: 2, skipped: 1, scenesFull: 1 });
    expect(sdrService.importBookmarks(rows, { duplicates: 'keep' })).toEqual(outcome(2, 0, 1, 0, 1));
    expect(sdrService.bookmarks.filter(b => b.kind === 'scene')).toHaveLength(MAX_SCENES);
    expect(sdrService.bookmarks.map(b => b.name)).not.toContain('Too many');
    // At the cap, a scene row may still replace a kept scene (no new scene), and a
    // frequency row replacing a scene makes room for the next one.
    expect(sdrService.importBookmarks([sceneRow('S0')], { duplicates: 'replace' })).toEqual(outcome(0, 1, 0));
    expect(sdrService.importBookmarks([{ ...entry(template.freqHz, 'S1') }, sceneRow('Room now')], { duplicates: 'replace' }))
      .toEqual(outcome(1, 1, 0));
    expect(sdrService.bookmarks.find(b => b.name === 'S1').kind).toBe('frequency');
  });

  it('round-trips a scene through the app JSON; the other formats never make one', () => {
    const scene = sdrService.addBookmark({ kind: 'scene', name: 'Airport', group: 'Air', notes: 'two VFOs' });
    const freq = sdrService.bookmarks[0];
    expect(scene).toMatchObject({ kind: 'scene' });
    const parsed = parseBookmarkFile(serializeBookmarks([scene, freq]));
    expect(parsed).toMatchObject({ format: 'app', error: null, skipped: 0 });
    expect(parsed.entries.map(e => e.kind)).toEqual(['scene', 'frequency']);

    sdrService.bookmarks = [];
    expect(sdrService.importBookmarks(parsed.entries, { duplicates: 'keep' })).toEqual(outcome(2, 0, 0));
    const [back, backFreq] = sdrService.bookmarks;
    expect(back).toMatchObject({
      kind: 'scene', name: 'Airport', group: 'Air', notes: 'two VFOs', freqHz: scene.freqHz,
      mode: null, showOnSpectrum: false, includeInScan: false,
    });
    expect(back.scene).toEqual(scene.scene);
    expect(back.id).not.toBe(scene.id);
    expect(backFreq).toMatchObject({ kind: 'frequency', freqHz: 145_500_000, name: 'S20', notes: 'mine' });

    // Every foreign format yields frequency drafts only, even a file that
    // tries to smuggle a scene in.
    const scenePayload = { ...scene.scene };
    const foreign = [
      JSON.stringify({
        lists: {
          Ham: {
            showOnWaterfall: true,
            bookmarks: { S20: { frequency: 145_500_000, bandwidth: 12_500, mode: 0, kind: 'scene', scene: scenePayload } },
          },
        },
      }),
      `<?xml version="1.0"?><MemoryEntries><MemoryEntry><Name>PI2NOS</Name><Frequency>430025000</Frequency>
        <DetectorType>NFM</DetectorType><FilterBandwidth>12500</FilterBandwidth><Kind>scene</Kind></MemoryEntry></MemoryEntries>`,
      '# Tag name ; color\nHam ; #00ff00\n\n# Frequency ; Name ; Modulation ; Bandwidth; Tags\n145500000 ; S20 ; Narrow FM ; 12000 ; Ham',
      'Frequency,Name,Mode,Kind\n145500000,S20,NFM,scene',
    ];
    for (const text of foreign) {
      const { format, entries, error } = parseBookmarkFile(text);
      expect(error).toBe(null);
      expect(format).not.toBe('app');
      expect(entries.length).toBeGreaterThan(0);
      expect(entries.every(e => e.kind === 'frequency' && e.scene === undefined)).toBe(true);
      sdrService.bookmarks = [];
      sdrService.importBookmarks(entries, { duplicates: 'keep' });
      expect(sdrService.bookmarks.every(b => b.kind === 'frequency' && b.scene === undefined)).toBe(true);
    }
  });

  it('an app JSON written before scenes imports as frequency bookmarks; a damaged scene row is skipped', () => {
    const old = JSON.stringify({
      type: BOOKMARK_EXPORT_TYPE,
      version: BOOKMARK_EXPORT_VERSION,
      bookmarks: [
        { freqHz: 145_500_000, mode: 'nfm', name: 'S20', group: 'Ham', showOnSpectrum: true, includeInScan: true },
        { freqHz: 118_300_000, mode: 'am', name: 'Tower' },
      ],
    });
    const parsed = parseBookmarkFile(old);
    expect(parsed.entries.map(e => e.kind)).toEqual(['frequency', 'frequency']);
    sdrService.bookmarks = [];
    expect(sdrService.importBookmarks(parsed.entries)).toEqual(outcome(2, 0, 0));
    expect(sdrService.bookmarks.map(b => b.kind)).toEqual(['frequency', 'frequency']);

    const damaged = JSON.stringify({
      type: BOOKMARK_EXPORT_TYPE,
      version: BOOKMARK_EXPORT_VERSION,
      bookmarks: [
        { kind: 'scene', freqHz: 145_500_000, mode: null, name: 'No VFOs', scene: { centerHz: 145_500_000, sampleRate: 2_400_000, decimation: 1, activeIndex: 0, vfos: [] } },
        { kind: 'scene', freqHz: 145_500_000, mode: null, name: 'Odd rate', scene: { centerHz: 145_500_000, sampleRate: 1_234_567, decimation: 1, activeIndex: 0, vfos: [{ freqHz: 145_500_000, mode: 'nfm' }] } },
        { freqHz: 446_006_250, mode: 'nfm', name: 'PMR 1' },
      ],
    });
    const rows = parseBookmarkFile(damaged).entries;
    expect(sdrService.previewImport(rows)).toMatchObject({ valid: 1, groups: 1, duplicates: 0, skipped: 2 });
    sdrService.bookmarks = [];
    expect(sdrService.importBookmarks(rows)).toEqual(outcome(1, 0, 2));
    expect(sdrService.bookmarks.map(b => b.name)).toEqual(['PMR 1']);
  });

  it('the export says where a reader without scenes puts one: a hidden bookmark at its centre, no mode', () => {
    const scene = sdrService.addBookmark({ kind: 'scene', name: 'Here' });
    const [row] = JSON.parse(serializeBookmarks([scene])).bookmarks;
    expect(row).toMatchObject({
      kind: 'scene', freqHz: scene.scene.centerHz, mode: null, bandwidthHz: null, squelchDb: null,
      showOnSpectrum: false, includeInScan: false, scene: scene.scene,
    });
    expect(JSON.parse(serializeBookmarks([scene])).version).toBe(1);
  });
});
