import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// Lazy SDR code must not import some initial-load modules (measured 2026-10-15). Turbopack partitions the shared chunks by the set of
// chunk groups that use each module; a lazy SDR import of an initial-load
// module changes that set, and the chunker re-split the pages' initial JS:
// - `@/i18n/navigation` (next/link + next-intl navigation), reached through
//   `@/ui/ListRow/ListRow` from the tune sheet: the layout's shared chunk
//   split in two, about +390 B gzip on every page. Use
//   `@/ui/ListRow/ListRowButton` (no Link) in SDR code.
// - `@/hooks/useSpotsFeed`: the controller page's shared chunk split in two,
//   +1 KB gzip on /en. SDR code uses its copy, src/features/sdr/stations/useSdrSpotsFeed.js.
// Every import form counts here, lazy ones too (a lazy chunk group changes
// the partition just the same).
//
// The resolver is the one of tests/unit/sdrLazyService.test.js (read as text,
// comments stripped, '@/x' -> src/x, extension and /index optional).
const ROOT = process.cwd();
const read = rel => readFileSync(path.join(ROOT, rel), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');
const anySpecs = source => [
  ...[...source.matchAll(/(?:^|[\s;}])(?:import|export)\s[^'"`;]*?from\s*['"]([^'"]+)['"]/g)].map(m => m[1]),
  ...[...source.matchAll(/(?:^|[\s;}])import\s*['"]([^'"]+)['"]/g)].map(m => m[1]),
  ...[...source.matchAll(/\bimport\(\s*['"]([^'"]+)['"]\s*\)/g)].map(m => m[1]),
];
// Static imports only (`import … from`, `export … from`, bare `import '…'`):
// for modules SDR code may still load through an `import()` of its own.
const staticSpecs = source => anySpecs(source.replace(/\bimport\(\s*['"][^'"]+['"]\s*\)/g, ''));
const isFile = rel => { try { return statSync(path.join(ROOT, rel)).isFile(); } catch { return false; } };
const resolveSpec = (fromFile, spec) => {
  let base;
  if (spec.startsWith('@/')) base = path.join('src', spec.slice(2));
  else if (spec.startsWith('.')) base = path.join(path.dirname(fromFile), spec);
  else return null;
  return [base, `${base}.js`, path.join(base, 'index.js')].find(isFile) ?? base;
};
const walk = dir => readdirSync(path.join(ROOT, dir)).flatMap(name => {
  const rel = path.join(dir, name);
  return statSync(path.join(ROOT, rel)).isDirectory() ? walk(rel) : [rel];
});

// Known paths that the measured baseline already holds: the status bar's Logbook dialog hosts the ATS
// LogbookPanel, whose Feed tab links with the locale Link
// (SdrLogbookDialog -> LogbookPanel -> FeedTab -> @/i18n/navigation). The walk
// does not enter these files, so a NEW path to a forbidden module is still
// caught; the last case below keeps the list honest.
// A second one: the Stations tab's EiBi
// list reuses the ATS filter hook, which offers "sort by distance" through
// useGeolocation (useStationsList -> useEibiList -> @/hooks/useGeolocation).
const BASELINE = new Set([
  'src/components/LogbookPanel/LogbookPanel.js',
  'src/hooks/stations/useEibiList.js',
]);

// Breadth-first from every SDR source file; `via` keeps one importer per file
// so a failure names the chain.
const reachFrom = (starts, skip = BASELINE, specsOf = anySpecs) => {
  const via = new Map(starts.map(file => [file, null]));
  const queue = [...starts];
  while (queue.length) {
    const file = queue.shift();
    if (skip.has(file)) continue;
    for (const spec of specsOf(read(file))) {
      const target = resolveSpec(file, spec);
      if (!target || /\.(s?css|json)$/.test(target) || !isFile(target) || via.has(target)) continue;
      via.set(target, file);
      queue.push(target);
    }
  }
  return via;
};
const chain = (via, file) => {
  const out = [];
  for (let at = file; at; at = via.get(at)) out.unshift(at);
  return out.join(' -> ');
};

const SDR_FILES = [...walk('src/features/sdr'), ...walk('src/sdr')]
  .filter(f => f.endsWith('.js') && !/\.test\.js$/.test(f));
// Also: the radio dock's store (the header's
// initial chunk; the SDR dock gets its pieces through RadioDock's `host`
// prop), the site location hook and the ATS PSK live hook (Aviation and
// SDR PSK read the saved location directly and load the PSK client lazily).
const FORBIDDEN = [
  'src/i18n/navigation.js',
  'src/hooks/useSpotsFeed.js',
  'src/shell/radioDockStore.js',
  'src/hooks/useGeolocation.js',
  'src/hooks/usePskLive.js',
];
// Each forbidden module and an initial-load file that reaches it: the probe
// that the resolver sees the import where it really is.
const INITIAL_OWNERS = {
  'src/i18n/navigation.js': 'src/ui/ListRow/ListRow.js',
  'src/hooks/useSpotsFeed.js': 'src/hooks/stations/useSpotSources.js',
  'src/shell/radioDockStore.js': 'src/shell/AppHeader/AppHeader.js',
  'src/hooks/useGeolocation.js': 'src/components/PropagationPanel/PropagationPanel.js',
  'src/hooks/usePskLive.js': 'src/hooks/stations/useSpotSources.js',
};

// Forbidden as a STATIC import only (measured 2026-10-24): the
// SDR dock's lazy group (RadioDock -> SdrDockEntry, a child of the layout)
// reached EibiService through sdrEibi.js, and Turbopack split /en's
// controller-page chunks for it: +976 B gzip. sdrEibi.js loads it through
// one cached `import()` instead (on /en it resolves from the module already
// loaded), which leaves the partition alone.
const FORBIDDEN_STATIC = {
  'src/services/EibiService.js': 'src/hooks/useEibi.js',
};

describe('lazy SDR code and the initial-load chunks', () => {
  it.each(Object.entries(FORBIDDEN_STATIC))('%s is a static import of its initial-load owner %s (positive probe)', (forbidden, owner) => {
    expect(isFile(forbidden)).toBe(true);
    expect(reachFrom([owner], new Set(), staticSpecs).has(forbidden)).toBe(true);
  });

  it.each(Object.keys(FORBIDDEN_STATIC))('no static import under src/features/sdr or src/sdr reaches %s', forbidden => {
    const via = reachFrom(SDR_FILES, BASELINE, staticSpecs);
    expect(via.has(forbidden) ? chain(via, forbidden) : null).toBeNull();
  });

  it('SDR code loads EibiService through exactly one import() site, in sdrEibi.js', () => {
    const sites = SDR_FILES.flatMap(file => [...read(file).matchAll(/\bimport\(\s*['"]@\/services\/EibiService['"]\s*\)/g)].map(() => file));
    expect(sites).toEqual(['src/features/sdr/stations/sdrEibi.js']);
  });

  it('finds the SDR sources and the forbidden modules (the pin is not vacuous)', () => {
    expect(SDR_FILES.length).toBeGreaterThan(100);
    expect(SDR_FILES).toContain('src/features/sdr/SdrTuneSheet/SdrTuneSheet.js');
    expect(SDR_FILES).toContain('src/features/sdr/SdrSidePanel/StationsTab/StationsTab.js');
    // The decoder framework and its probe are in the walk.
    expect(SDR_FILES).toContain('src/sdr/decoders/registry.js');
    expect(SDR_FILES).toContain('src/sdr/decoders/DecoderHost.js');
    expect(SDR_FILES).toContain('src/sdr/decoders/probe/decoder.js');
    // The audio queue (engine) and the own FEC (dab worker) are in the walk.
    expect(SDR_FILES).toContain('src/sdr/decoders/audioQueue.js');
    expect(SDR_FILES).toContain('src/sdr/decoders/fec/viterbi.js');
    expect(SDR_FILES).toContain('src/sdr/decoders/fec/rs.js');
    // The generic FEC, the TDMA library and the dmr stub are in the walk too.
    for (const f of ['fec/blockCode', 'fec/bptc', 'fec/crc', 'fec/lfsr', 'fec/puncture', 'tdma/syncSearch', 'tdma/slotClock', 'dmr/load']) expect(SDR_FILES).toContain(`src/sdr/decoders/${f}.js`);
    for (const file of FORBIDDEN) expect(isFile(file)).toBe(true);
    // The resolver sees each forbidden module where it is imported.
    expect(Object.keys(INITIAL_OWNERS).sort()).toEqual([...FORBIDDEN].sort());
  });

  it.each(Object.entries(INITIAL_OWNERS))('%s is reached from its initial-load owner %s (positive probe)', (forbidden, owner) => {
    expect(reachFrom([owner], new Set()).has(forbidden)).toBe(true);
  });

  it.each(FORBIDDEN)('nothing under src/features/sdr or src/sdr reaches %s', forbidden => {
    const via = reachFrom(SDR_FILES);
    expect(via.has(forbidden) ? chain(via, forbidden) : null).toBeNull();
  });

  it('the SDR files use the Link-free row and their own spots hook', () => {
    expect(read('src/features/sdr/SdrTuneSheet/SdrTuneSheet.js')).toMatch(/from '@\/ui\/ListRow\/ListRowButton'/);
    expect(read('src/features/sdr/SdrSidePanel/StationsTab/StationsTab.js')).toMatch(/from '\.\.\/\.\.\/stations\/useSdrSpotsFeed'/);
  });

  it('each baseline exception is still reached from SDR code and still reaches a forbidden module (else drop it)', () => {
    const via = reachFrom(SDR_FILES, new Set());
    for (const file of BASELINE) {
      expect(via.has(file)).toBe(true);
      const inner = reachFrom([file], new Set());
      expect(FORBIDDEN.some(f => inner.has(f))).toBe(true);
    }
  });
});
