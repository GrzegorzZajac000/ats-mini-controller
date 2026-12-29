import { afterEach, describe, expect, it } from 'vitest';
import {
  BOOKMARK_EXPORT_TYPE,
  BOOKMARK_EXPORT_VERSION,
  detectBookmarkFormat,
  parseBookmarkFile,
  serializeBookmarks,
} from '@/sdr/bookmarkImport';
import sdrService from '@/sdr/SdrService';

const APP_JSON = JSON.stringify({
  type: BOOKMARK_EXPORT_TYPE,
  version: BOOKMARK_EXPORT_VERSION,
  exportedAt: '2026-10-13T00:00:00.000Z',
  bookmarks: [
    {
      id: 'bm-old', freqHz: 145500000, mode: 'nfm', name: 'S20', bandwidthHz: 12500,
      squelchDb: -62, group: 'Favourites', tags: ['calling'], colour: 'info',
      notes: 'hi', showOnSpectrum: true, includeInScan: false,
    },
    { freqHz: -5, name: 'bad' },
    { freqHz: 446006250, name: '  ' },
  ],
});

const SDRPP_JSON = JSON.stringify({
  bookmarkDisplayMode: 1,
  lists: {
    Ham: {
      showOnWaterfall: true,
      bookmarks: {
        'S20': { frequency: 145500000, bandwidth: 12500, mode: 0 },
        'Odd mode': { frequency: 145525000, bandwidth: 12500, mode: 42 },
      },
    },
    Airband: {
      showOnWaterfall: false,
      bookmarks: {
        Tower: { frequency: 118300000, bandwidth: 8000, mode: 2 },
      },
    },
  },
});

const SDRSHARP_XML = `<?xml version="1.0" encoding="utf-8"?>
<MemoryEntries>
  <MemoryEntry>
    <IsFavourite>true</IsFavourite>
    <Name>PI2NOS</Name>
    <GroupName>Repeaters</GroupName>
    <Frequency>430025000</Frequency>
    <DetectorType>NFM</DetectorType>
    <FilterBandwidth>12500</FilterBandwidth>
    <Shift>-1600000</Shift>
  </MemoryEntry>
  <MemoryEntry>
    <Name>NoQRG</Name>
    <GroupName>x</GroupName>
    <Frequency>0</Frequency>
    <DetectorType>WFM</DetectorType>
    <FilterBandwidth>180000</FilterBandwidth>
    <Shift>0</Shift>
  </MemoryEntry>
</MemoryEntries>`;

const SDRSHARP_TYPO_XML = `<MemoryEntries>
  <MermoryEntry>
    <Name>Typo</Name>
    <Frequency>145500000</Frequency>
    <DetectorType>NFM</DetectorType>
    <FilterBandwidth>12500</FilterBandwidth>
  </MermoryEntry>
</MemoryEntries>`;

const SDRSHARP_MISMATCH_XML = `<MemoryEntries>
  <MemoryEntry>
    <Name>Split</Name>
    <Frequency>145500000</Frequency>
    <DetectorType>NFM</DetectorType>
    <FilterBandwidth>12500</FilterBandwidth>
  </MermoryEntry>
</MemoryEntries>`;

const GQRX_CSV = `# Tag name            ;  color
Untagged            ; #c0c0c0
Ham                 ; #00ff00

# Frequency ; Name ; Modulation ; Bandwidth; Tags
145500000 ; S20 ; Narrow FM ; 12000 ; Ham
10489625000 ; QO-100 ; USB ; 2700 ; Ham, Sat
broken line
97000000 ; Eddy ; Demod Off ; 180000 ; Untagged`;

const HEADER_CSV = `Frequency,Name,Modulation,Bandwidth,Group,Tags,Notes
145500000,S20,Narrow FM,12500,Ham,calling,Voice calling
446.00625M,PMR446 ch1,NFM,12.5k,,,
88.1M,Local,WFM,,,,
nope,Bad row,NFM,,,,`;

const HEADERLESS_CSV = `145500000,S20,NFM
446006250
bad-row-here`;

describe('detectBookmarkFormat', () => {
  it('detects all five formats from content, not the extension', () => {
    expect(detectBookmarkFormat(APP_JSON)).toBe('app');
    expect(detectBookmarkFormat(SDRPP_JSON)).toBe('sdrpp');
    expect(detectBookmarkFormat(SDRSHARP_XML)).toBe('sdrsharp');
    expect(detectBookmarkFormat(GQRX_CSV)).toBe('gqrx');
    expect(detectBookmarkFormat(HEADER_CSV)).toBe('csv');
    expect(detectBookmarkFormat(HEADERLESS_CSV)).toBe('csv');
  });

  it('returns null for empty, unknown and foreign shapes', () => {
    expect(detectBookmarkFormat('')).toBe(null);
    expect(detectBookmarkFormat('   ')).toBe(null);
    expect(detectBookmarkFormat('just some words')).toBe(null);
    expect(detectBookmarkFormat('{"a": 1}')).toBe(null);
    expect(detectBookmarkFormat('<config><a/></config>')).toBe(null);
  });
});

describe('parseBookmarkFile', () => {
  it('reads our own JSON and drops stored ids', () => {
    const parsed = parseBookmarkFile(APP_JSON);
    expect(parsed.format).toBe('app');
    expect(parsed.error).toBe(null);
    expect(parsed.skipped).toBe(2);
    expect(parsed.entries).toHaveLength(1);
    const [entry] = parsed.entries;
    expect(entry.id).toBe(undefined);
    expect(entry).toMatchObject({ freqHz: 145500000, mode: 'nfm', name: 'S20', group: 'Favourites' });
    expect(entry.tags).toEqual(['calling']);
    expect(entry.includeInScan).toBe(false);
  });

  it('rejects a newer export version', () => {
    const parsed = parseBookmarkFile(JSON.stringify({ type: BOOKMARK_EXPORT_TYPE, version: 99, bookmarks: [] }));
    expect(parsed.format).toBe('app');
    expect(parsed.error).toBe('version');
    expect(parsed.entries).toEqual([]);
  });

  it('reads SDR++ lists, groups and the mode table', () => {
    const parsed = parseBookmarkFile(SDRPP_JSON);
    expect(parsed.format).toBe('sdrpp');
    expect(parsed.error).toBe(null);
    expect(parsed.skipped).toBe(0);
    expect(parsed.entries).toHaveLength(3);
    const byName = Object.fromEntries(parsed.entries.map(e => [e.name, e]));
    expect(byName.S20).toMatchObject({ freqHz: 145500000, mode: 'nfm', group: 'Ham', showOnSpectrum: true });
    expect(byName['Odd mode'].mode).toBe(null);
    expect(byName.Tower).toMatchObject({ freqHz: 118300000, mode: 'am', group: 'Airband', showOnSpectrum: false });
  });

  it('reads SDR# entries and keeps the repeater shift in the notes', () => {
    const parsed = parseBookmarkFile(SDRSHARP_XML);
    expect(parsed.format).toBe('sdrsharp');
    expect(parsed.error).toBe(null);
    expect(parsed.skipped).toBe(1);
    expect(parsed.entries).toHaveLength(1);
    expect(parsed.entries[0]).toMatchObject({
      freqHz: 430025000,
      mode: 'nfm',
      name: 'PI2NOS',
      group: 'Repeaters',
      bandwidthHz: 12500,
      notes: 'Shift: −1600 kHz',
    });
  });

  it('tolerates a misspelled entry tag, even mismatched', () => {
    for (const xml of [SDRSHARP_TYPO_XML, SDRSHARP_MISMATCH_XML]) {
      const parsed = parseBookmarkFile(xml);
      expect(parsed.format).toBe('sdrsharp');
      expect(parsed.error).toBe(null);
      expect(parsed.entries).toHaveLength(1);
      expect(parsed.entries[0]).toMatchObject({ freqHz: 145500000, mode: 'nfm' });
    }
  });

  it('reads GQRX tags and modulations, skipping malformed rows', () => {
    const parsed = parseBookmarkFile(GQRX_CSV);
    expect(parsed.format).toBe('gqrx');
    expect(parsed.error).toBe(null);
    expect(parsed.skipped).toBe(1);
    expect(parsed.entries).toHaveLength(3);
    const byName = Object.fromEntries(parsed.entries.map(e => [e.name, e]));
    expect(byName.S20).toMatchObject({ freqHz: 145500000, mode: 'nfm', bandwidthHz: 12000 });
    expect(byName.S20.tags).toEqual(['Ham']);
    expect(byName['QO-100'].tags).toEqual(['Ham', 'Sat']);
    expect(byName.Eddy.mode).toBe(null);
  });

  it('reads header CSV with units and reports a missing frequency column', () => {
    const parsed = parseBookmarkFile(HEADER_CSV);
    expect(parsed.format).toBe('csv');
    expect(parsed.error).toBe(null);
    expect(parsed.entries).toHaveLength(3);
    const byName = Object.fromEntries(parsed.entries.map(e => [e.name, e]));
    expect(byName.S20).toMatchObject({ freqHz: 145500000, mode: 'nfm', bandwidthHz: 12500, group: 'Ham' });
    expect(byName.S20.tags).toEqual(['calling']);
    expect(byName['PMR446 ch1'].freqHz).toBe(446006250);
    expect(byName['PMR446 ch1'].bandwidthHz).toBe(12500);
    expect(byName.Local).toMatchObject({ freqHz: 88100000, mode: 'wfm' });
    expect(parsed.skipped).toBe(1);

    const noFreq = parseBookmarkFile('Name,Mode\nx,y');
    expect(noFreq.format).toBe('csv');
    expect(noFreq.error).toBe('nofreq');
  });

  it('reads headerless CSV positionally with default names', () => {
    const parsed = parseBookmarkFile(HEADERLESS_CSV);
    expect(parsed.format).toBe('csv');
    expect(parsed.error).toBe(null);
    expect(parsed.skipped).toBe(1);
    expect(parsed.entries).toHaveLength(2);
    expect(parsed.entries[0]).toMatchObject({ freqHz: 145500000, name: 'S20', mode: 'nfm' });
    expect(parsed.entries[1]).toMatchObject({ freqHz: 446006250, name: '446.00625 MHz' });
  });

  it('reports empty, broken and unknown files', () => {
    expect(parseBookmarkFile('  ').error).toBe('empty');
    expect(parseBookmarkFile('{"bookmarks": [').error).toBe('syntax');
    expect(parseBookmarkFile('just some words').error).toBe('unknown');
    expect(parseBookmarkFile('<config><a/></config>').error).toBe('unknown');
  });

  it('round-trips through our own export', () => {
    const json = serializeBookmarks([
      {
        id: 'bm-1', freqHz: 145500000, mode: 'nfm', name: 'S20', bandwidthHz: 12500,
        squelchDb: null, group: 'Favourites', tags: [], colour: 'accent', notes: '',
        showOnSpectrum: true, includeInScan: true,
      },
    ]);
    const parsed = parseBookmarkFile(json);
    expect(parsed.format).toBe('app');
    expect(parsed.entries).toHaveLength(1);
    expect(parsed.entries[0]).toMatchObject({ freqHz: 145500000, mode: 'nfm', name: 'S20' });
  });
});

describe('sdrService.importBookmarks', () => {
  const savedBookmarks = sdrService.bookmarks.map(b => ({ ...b }));
  afterEach(() => {
    sdrService.bookmarks = savedBookmarks.map(b => ({ ...b }));
    sdrService.persistBookmarks();
  });

  const drafts = [
    { freqHz: 145500000, name: 'S20', mode: 'nfm' },
    { freqHz: 145500000, name: 's20', mode: 'nfm' },
    { freqHz: 0, name: 'bad' },
  ];

  it('skips duplicates and garbage by default', () => {
    sdrService.bookmarks = [];
    const result = sdrService.importBookmarks(drafts);
    expect(result).toEqual({ added: 1, replaced: 0, skipped: 2, folded: 0, scenesFull: 0 });
    expect(sdrService.bookmarks).toHaveLength(1);
  });

  it('adds duplicates when asked (keep)', () => {
    sdrService.bookmarks = [];
    const added = sdrService.importBookmarks(drafts, { duplicates: 'keep' });
    expect(added).toEqual({ added: 2, replaced: 0, skipped: 1, folded: 0, scenesFull: 0 });
    expect(sdrService.bookmarks.map(bm => bm.name)).toEqual(['S20', 's20']);
  });
});
