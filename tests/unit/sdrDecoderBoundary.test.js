// App code (not a port). The decoder boundary: the registry imports only ./legal.js; every
// import() into a decoder's own folder is a registry `load`; `new Worker(`
// appears only in a decoder's load*.js; no UI file reaches a decoder
// implementation (any import form; the registry's own loads excepted); and
// nothing under src/sdr/decoders or the SdrDecoder* UI reaches src/bridge,
// the site location hook or the session store's writer. The resolver is the
// one of sdrInitialChunkImports.test.js (text, comments stripped, '@/x' →
// src/x, extension and /index optional).
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = process.cwd();
const strip = text => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');
const raw = rel => readFileSync(path.join(ROOT, rel), 'utf8');
const read = rel => strip(readFileSync(path.join(ROOT, rel), 'utf8'));
const staticRe = /(?:^|[\s;}])(?:import|export)\s[^'"`;]*?from\s*['"]([^'"]+)['"]/g;
const bareRe = /(?:^|[\s;}])import\s*['"]([^'"]+)['"]/g;
const dynamicRe = /\bimport\(\s*['"]([^'"]+)['"]\s*\)/g;
const specsOf = source => [
  ...[...source.matchAll(staticRe)].map(m => ({ spec: m[1], lazy: false })),
  ...[...source.matchAll(bareRe)].map(m => ({ spec: m[1], lazy: false })),
  ...[...source.matchAll(dynamicRe)].map(m => ({ spec: m[1], lazy: true })),
];
const isFile = rel => { try { return statSync(path.join(ROOT, rel)).isFile(); } catch { return false; } };
const resolveSpec = (fromFile, spec) => {
  let base;
  if (spec.startsWith('@/')) base = path.join('src', spec.slice(2));
  else if (spec.startsWith('.')) base = path.join(path.dirname(fromFile), spec);
  else return null;
  return [base, `${base}.js`, path.join(base, 'index.js')].find(isFile) ?? null;
};
const walkDir = dir => {
  if (!isFile(dir) && !(() => { try { return statSync(path.join(ROOT, dir)).isDirectory(); } catch { return false; } })()) return [];
  return readdirSync(path.join(ROOT, dir)).flatMap(name => {
    const rel = path.join(dir, name);
    return statSync(path.join(ROOT, rel)).isDirectory() ? walkDir(rel) : [rel];
  });
};
const sources = dir => walkDir(dir).filter(f => /\.(js|mjs)$/.test(f) && !/\.test\.js$/.test(f));

const REGISTRY = 'src/sdr/decoders/registry.js';
const DECODERS_DIR = 'src/sdr/decoders';
/** A decoder implementation: anything in a subfolder of src/sdr/decoders. */
const isImplementation = rel => rel.startsWith(`${DECODERS_DIR}/`) && rel.slice(DECODERS_DIR.length + 1).includes('/');

// Breadth-first over every import form; the registry's `load` import()s are
// the one sanctioned way into an implementation, so the walk does not take
// them. `textOf` lets a probe hand in a file that does not exist.
function reach(starts, { textOf = read, skipRegistryLoads = true } = {}) {
  const via = new Map(starts.map(f => [f, null]));
  const queue = [...starts];
  while (queue.length) {
    const file = queue.shift();
    for (const { spec, lazy } of specsOf(textOf(file))) {
      if (skipRegistryLoads && lazy && file === REGISTRY) continue;
      const target = resolveSpec(file, spec);
      if (!target || /\.(s?css|json)$/.test(target) || via.has(target)) continue;
      via.set(target, file);
      queue.push(target);
    }
  }
  return via;
}
const chain = (via, file) => {
  const out = [];
  for (let at = file; at; at = via.get(at)) out.unshift(at);
  return out.join(' -> ');
};

const DECODER_FILES = sources(DECODERS_DIR);
const DECODER_UI = [...sources('src/features/sdr')].filter(f => /^src\/features\/sdr\/SdrDecoder/.test(f));
// UI: every app file outside src/sdr (the panels, the shell, the pages).
const UI_FILES = ['src/features', 'src/shell', 'src/components', 'src/app', 'src/hooks', 'src/ui'].flatMap(sources);

/** The UI files that reach an implementation (the finding list). */
function uiFindings(files, textOf) {
  const via = reach(files, { textOf });
  return [...via.keys()].filter(isImplementation).map(f => chain(via, f));
}

describe('the decoder registry', () => {
  it('imports only ./legal.js and ./channelSet.js statically (the channel-set rules), which imports nothing', () => {
    const statics = specsOf(read(REGISTRY)).filter(s => !s.lazy).map(s => s.spec);
    expect([...new Set(statics)].sort()).toEqual(['./channelSet.js', './legal.js']);
    expect(specsOf(read(REGISTRY.replace('registry.js', 'channelSet.js')))).toEqual([]);
  });

  it('every import() into a decoder folder is a registry load, `load: () => import(\'./<id>/load….js\')`', () => {
    const sites = [];
    for (const file of [...DECODER_FILES, ...UI_FILES, ...sources('src/sdr')]) {
      for (const { spec, lazy } of specsOf(read(file))) {
        if (!lazy) continue;
        const target = resolveSpec(file, spec);
        if (target && isImplementation(target)) sites.push(`${file}: ${spec}`);
      }
    }
    expect(sites.length).toBeGreaterThanOrEqual(2);
    // Besides the registry, a worker decoder's own load.js may
    // hand its decoder to the main-thread fallback: `loadDecoder = () => import('./decoder.js')`.
    for (const site of new Set(sites)) expect(site).toMatch(/^(src\/sdr\/decoders\/registry\.js: \.\/[a-zA-Z0-9]+\/load[A-Za-z]*\.js|src\/sdr\/decoders\/[a-z0-9]+\/load\.js: \.\/decoder\.js)$/);
    const text = read(REGISTRY);
    const loads = [...text.matchAll(/load:\s*\(\)\s*=>\s*import\(\s*'([^']+)'\s*\)/g)].map(m => m[1]);
    expect(loads.length).toBe([...text.matchAll(dynamicRe)].length);
  });
});

describe('the probes stay out of a production build', () => {
  it('their loads sit only inside the literal flag ternary (the form Turbopack folds away)', () => {
    const text = read(REGISTRY);
    const at = text.indexOf("process.env.NEXT_PUBLIC_SDR_DECODER_PROBE === '1'");
    expect(at).toBeGreaterThan(0);
    const branch = text.slice(at, text.indexOf(': [])', at));
    expect(branch).toMatch(/import\('\.\/probe\/load\.js'\)/);
    expect(branch).toMatch(/import\('\.\/probe\/loadWorker\.js'\)/);
    const outside = text.slice(0, at) + text.slice(text.indexOf(': [])', at));
    expect(outside).not.toMatch(/probe\//);
  });

  it('no page or layout reaches the registry statically (it rides lazy engine code only)', () => {
    const pages = sources('src/app').filter(f => /\/(page|layout)\.js$/.test(f));
    const statics = files => {
      const via = new Map(files.map(f => [f, null]));
      const queue = [...files];
      while (queue.length) {
        const file = queue.shift();
        for (const { spec, lazy } of specsOf(read(file))) {
          if (lazy) continue;
          const target = resolveSpec(file, spec);
          if (!target || /\.(s?css|json)$/.test(target) || via.has(target)) continue;
          via.set(target, file);
          queue.push(target);
        }
      }
      return via;
    };
    const via = statics(pages);
    expect(pages.length).toBeGreaterThan(5);
    expect(via.has(REGISTRY) ? chain(via, REGISTRY) : null).toBeNull();
  });
});

describe('workers', () => {
  it('`new Worker(` appears only in a decoder\'s own load*.js', () => {
    const all = ['src'].flatMap(sources).filter(f => /\bnew Worker\(/.test(read(f)));
    for (const file of all) expect(file).toMatch(/^src\/sdr\/decoders\/[a-zA-Z0-9]+\/load[A-Za-z]*\.js$/);
  });
});

describe('UI and the decoder implementations', () => {
  it('finds the files it guards (not vacuous)', () => {
    expect(DECODER_FILES).toContain('src/sdr/decoders/probe/decoder.js');
    expect(isImplementation('src/sdr/decoders/probe/decoder.js')).toBe(true);
    expect(isImplementation('src/sdr/decoders/registry.js')).toBe(false);
    expect(UI_FILES.length).toBeGreaterThan(300);
  });

  it('no UI file reaches a decoder implementation, in any import form', () => {
    expect(uiFindings(UI_FILES)).toEqual([]);
  });

  it('a panel\'s import(\'@/sdr/decoders/probe/load.js\') is caught (positive probe), and a static import too', () => {
    const fake = 'src/features/sdr/FakePanel.js';
    for (const line of ["const m = import('@/sdr/decoders/probe/load.js');", "import { createDecoder } from '@/sdr/decoders/probe/decoder.js';"]) {
      const textOf = f => (f === fake ? line : read(f));
      const findings = uiFindings([fake], textOf);
      expect(findings.length).toBeGreaterThan(0);
      expect(findings[0]).toMatch(/^src\/features\/sdr\/FakePanel\.js -> src\/sdr\/decoders\/probe\//);
    }
  });

  it('a UI file reaching the registry does not count as reaching its probes', () => {
    const fake = 'src/features/sdr/FakeMenu.js';
    const textOf = f => (f === fake ? "import { visibleDecoders } from '@/sdr/decoders/registry.js';" : read(f));
    expect(uiFindings([fake], textOf)).toEqual([]);
  });
});

describe('what decoder code never reaches', () => {
  const FORBIDDEN = [
    [/^src\/bridge\//, 'src/bridge'],
    [/^src\/hooks\/useGeolocation\.js$/, 'useGeolocation'],
    [/^src\/sdr\/sdrStore\.js$/, 'sdrStore'],
  ];

  it('nothing under src/sdr/decoders reaches src/bridge, useGeolocation or sdrStore; the SdrDecoder* UI no bridge, no useGeolocation, no store writer', () => {
    const engine = reach(DECODER_FILES, { skipRegistryLoads: false });
    for (const [re, name] of FORBIDDEN) {
      const hit = [...engine.keys()].find(f => re.test(f));
      expect(hit ? chain(engine, hit) : null, name).toBeNull();
    }
    if (DECODER_UI.length) {
      const ui = reach(DECODER_UI, { skipRegistryLoads: false });
      for (const [re, name] of FORBIDDEN.slice(0, 2)) {
        const hit = [...ui.keys()].find(f => re.test(f));
        expect(hit ? chain(ui, hit) : null, name).toBeNull();
      }
      for (const file of DECODER_UI) expect(read(file), file).not.toMatch(/\bregisterService\b/);
    }
  });

  it('the forbidden targets are seen where they are (positive probe)', () => {
    const fake = 'src/sdr/decoders/fake.js';
    const textOf = f => (f === fake ? "import '../../bridge/lease.js'; import x from '@/hooks/useGeolocation'; import('../sdrStore.js');" : read(f));
    const via = reach([fake], { textOf, skipRegistryLoads: false });
    for (const [re] of FORBIDDEN) expect([...via.keys()].some(f => re.test(f))).toBe(true);
  });
});

// Who may import the ATS decoders, the HDLC core and
// what the VFO tone badge's hook may reach.
describe('boundaries: the ATS decoders, the HDLC core, the tone badge', () => {
  const SDR_FILES = sources('src/sdr');
  const ATS_DECODERS = /^src\/decoders\//;
  const ADAPTERS = /^src\/sdr\/decoders\/(cw|rtty|sstv|ft8|ft4|morse)\//; // morse/ident.js reads src/decoders/morse.js, the code table
  const directImports = (files, textOf = read) => files.flatMap(file => specsOf(textOf(file))
    .map(({ spec }) => ({ file, target: resolveSpec(file, spec) }))
    .filter(({ target }) => target));

  it('under src/sdr, only the cw/rtty/sstv/ft8/ft4 adapters import src/decoders (imported, never edited)', () => {
    const hits = directImports(SDR_FILES).filter(({ target }) => ATS_DECODERS.test(target));
    expect(hits.length).toBeGreaterThanOrEqual(4);
    expect(hits.filter(({ file }) => !ADAPTERS.test(file)).map(h => `${h.file} -> ${h.target}`)).toEqual([]);
    expect(new Set(hits.map(h => h.file.split('/')[3]))).toEqual(new Set(['cw', 'rtty', 'sstv', 'ft8', 'ft4', 'morse']));
  });

  // The FT4 port reads exactly FT8's LDPC, CRC, message and
  // constants modules and the shared dsp helpers, read-only, and only from ft4/.
  it('ft4/ imports only src/decoders/{dsp,ft8/constants,ft8/ldpc,ft8/crc,ft8/message,ft8/subtract}.js', () => {
    const hits = directImports(SDR_FILES).filter(({ file, target }) => /^src\/sdr\/decoders\/ft4\//.test(file) && ATS_DECODERS.test(target));
    expect([...new Set(hits.map(h => h.target))].sort()).toEqual([
      'src/decoders/dsp.js', 'src/decoders/ft8/constants.js', 'src/decoders/ft8/crc.js', 'src/decoders/ft8/ldpc.js', 'src/decoders/ft8/message.js', 'src/decoders/ft8/subtract.js',
    ]);
    expect(hits.every(h => h.file === 'src/sdr/decoders/ft4/decode.js')).toBe(true);
  });

  it('a framework file importing an ATS decoder is caught (positive probe)', () => {
    const fake = 'src/sdr/decoders/fakeFramework.js';
    const textOf = f => (f === fake ? "import CwDecoder from '../../decoders/CwDecoder.js';" : read(f));
    const hits = directImports([fake], textOf).filter(({ target }) => ATS_DECODERS.test(target));
    expect(hits.map(h => h.file)).toEqual([fake]);
    expect(ADAPTERS.test(fake)).toBe(false);
  });

  it('hdlc/ is imported only by aprs/, ais/ and packet9600/', () => {
    const hits = directImports(SDR_FILES).filter(({ target }) => /^src\/sdr\/decoders\/hdlc\//.test(target));
    expect(hits.filter(({ file }) => !/^src\/sdr\/decoders\/(aprs|ais|packet9600|hdlc)\//.test(file)).map(h => `${h.file} -> ${h.target}`)).toEqual([]);
  });

  it('useDecoderTone.js (once it exists) reaches no decoder module and nothing of SdrDecoders/ or SdrDecoderViews/', () => {
    const hook = 'src/features/sdr/useDecoderTone.js';
    if (!isFile(hook)) return;
    const via = reach([hook], { skipRegistryLoads: false });
    const bad = [...via.keys()].filter(f => /^src\/sdr\/decoders\//.test(f) || /^src\/features\/sdr\/SdrDecoder(s|Views)\//.test(f));
    expect(bad.map(f => chain(via, f))).toEqual([]);
  });
});

// The own FEC
// and the audio queue import nothing; dab/** and fec/** never reach
// dsp/filters.js (it would ride the dab worker whole).
describe('boundaries: the own FEC, the audio queue, DAB', () => {
  const FEC = sources('src/sdr/decoders/fec');
  const DAB = sources('src/sdr/decoders/dab');
  const FILTERS = 'src/sdr/dsp/filters.js';

  it('fec/viterbi.js, fec/rs.js and audioQueue.js import nothing; fec/ccsds.js only ./rs.js; the generic block-code files nothing', () => {
    // blockCode, bptc, crc, lfsr, puncture are protocol-free and import nothing, not even each other.
    expect(FEC.sort()).toEqual([
      'src/sdr/decoders/fec/blockCode.js', 'src/sdr/decoders/fec/bptc.js', 'src/sdr/decoders/fec/ccsds.js', 'src/sdr/decoders/fec/crc.js',
      'src/sdr/decoders/fec/lfsr.js', 'src/sdr/decoders/fec/puncture.js', 'src/sdr/decoders/fec/rs.js', 'src/sdr/decoders/fec/viterbi.js',
    ]);
    for (const file of [...FEC, 'src/sdr/decoders/audioQueue.js']) {
      const specs = specsOf(read(file)).map(({ spec }) => spec);
      expect(specs, file).toEqual(file.endsWith('/ccsds.js') ? ['./rs.js'] : []);
    }
  });

  it('nothing under dab/ or fec/ reaches dsp/filters.js, in any import form', () => {
    expect(DAB.length).toBeGreaterThan(0);
    const via = reach([...DAB, ...FEC]);
    expect(via.has(FILTERS) ? chain(via, FILTERS) : null).toBeNull();
  });

  it('a dab file importing dsp/filters.js is caught (positive probe)', () => {
    const probe = 'src/sdr/decoders/dab/probe-not-a-file.js';
    const textOf = file => (file === probe ? "import { FIRFilter } from '../../dsp/filters.js';" : read(file));
    expect(reach([probe], { textOf }).has(FILTERS)).toBe(true);
  });

  it('the engine reaches the audio queue only from DecoderHost, and the FEC not at all (it rides the dab worker)', () => {
    const importers = sources('src/sdr').filter(f => specsOf(read(f)).some(({ spec }) => resolveSpec(f, spec) === 'src/sdr/decoders/audioQueue.js'));
    expect(importers).toEqual(['src/sdr/decoders/DecoderHost.js']);
    const engine = reach(['src/sdr/SdrService.js']);
    for (const file of FEC) expect(engine.has(file), file).toBe(false);
  });
});

// `vor` lives in a
// Worker graph, so the aviation tile lookup stays out of every main-thread
// graph; vor/ and morse/ never reach dsp/filters.js or the React
// loader aviation/load.js; morse/ident.js reads only the code table of
// src/decoders and, since CwDecoder did not hold the ident budget, not CwDecoder.
const directImportsOf = file => specsOf(read(file)).map(({ spec }) => resolveSpec(file, spec)).filter(Boolean);

describe('boundaries: vor and morse', () => {
  const VOR = sources('src/sdr/decoders/vor');
  const MORSE = sources('src/sdr/decoders/morse');
  const FILTERS = 'src/sdr/dsp/filters.js';
  const AVIATION_LOAD = 'src/sdr/aviation/load.js';
  const QUERY = 'src/sdr/aviation/query.js';

  it('vor/ and morse/ reach neither dsp/filters.js nor aviation/load.js, nor React', () => {
    expect(VOR.length).toBeGreaterThanOrEqual(5);
    expect(MORSE).toEqual(['src/sdr/decoders/morse/ident.js']);
    const via = reach([...VOR, ...MORSE]);
    expect(via.has(FILTERS) ? chain(via, FILTERS) : null).toBeNull();
    expect(via.has(AVIATION_LOAD) ? chain(via, AVIATION_LOAD) : null).toBeNull();
    for (const f of [...VOR, ...MORSE]) expect(specsOf(read(f)).map(x => x.spec).filter(x => x === 'react' || x.startsWith('react/')), f).toEqual([]);
  });

  it('a vor file importing dsp/filters.js or aviation/load.js is caught (positive probes)', () => {
    const probe = 'src/sdr/decoders/vor/probe-not-a-file.js';
    const textOf = file => (file === probe ? "import { FIRFilter } from '../../dsp/filters.js';\nimport { useAviationTiles } from '../../aviation/load.js';" : read(file));
    const via = reach([probe], { textOf });
    expect(via.has(FILTERS) && via.has(AVIATION_LOAD)).toBe(true);
  });

  it('only vor/lookup.js and adsb/aircraft.js import aviation/query.js among the decoders; vor/ is not reached from the engine', () => {
    const importers = sources(DECODERS_DIR).filter(f => specsOf(read(f)).some(({ spec }) => resolveSpec(f, spec) === QUERY));
    expect(importers.sort()).toEqual(['src/sdr/decoders/adsb/aircraft.js', 'src/sdr/decoders/vor/lookup.js']);
    const engine = reach(['src/sdr/SdrService.js']);
    for (const file of VOR) expect(engine.has(file), file).toBe(false);
    expect(engine.has('src/sdr/decoders/morse/ident.js')).toBe(false);
  });

  it('vor/load.js is Worker only (no createDecoder, no loadDecoder export) and imports nothing', () => {
    const text = read('src/sdr/decoders/vor/load.js');
    expect(specsOf(text)).toEqual([]);
    expect(text).not.toMatch(/export\s+(?:const|function)\s+(?:createDecoder|loadDecoder)\b/);
    expect(text).toMatch(/new Worker\(new URL\('\.\/worker\.js', import\.meta\.url\)/);
  });

  it('morse/ident.js imports only src/decoders/morse.js (not CwDecoder)', () => {
    expect(directImportsOf('src/sdr/decoders/morse/ident.js')).toEqual(['src/decoders/morse.js']);
  });
});

// Fec/ and tdma/ hold no
// protocol constant and reach nothing else; the engine never reaches them
// (they ride a Worker graph); neither opens with a clean-room header, since
// they are own textbook code.
describe('boundaries: the generic FEC, tdma and dmr', () => {
  const TDMA = sources('src/sdr/decoders/tdma');
  const FEC = sources('src/sdr/decoders/fec');
  const GENERIC_FEC = FEC.filter(f => /\/(blockCode|bptc|crc|lfsr|puncture)\.js$/.test(f));

  it('tdma/ is syncSearch.js and slotClock.js, each importing nothing', () => {
    expect(TDMA.sort()).toEqual(['src/sdr/decoders/tdma/slotClock.js', 'src/sdr/decoders/tdma/syncSearch.js']);
    for (const file of TDMA) expect(specsOf(read(file)), file).toEqual([]);
  });

  it('the generic FEC and tdma files open with the own-code line, name no protocol, and the engine never reaches them', () => {
    expect(GENERIC_FEC.length).toBe(5);
    for (const file of [...GENERIC_FEC, ...TDMA]) {
      expect(raw(file).split('\n')[0], file).toBe('// App code (not a port).');
      // Protocol-free: the DMR/TETRA names live in dmr/ and tetra/ and the tests, not here.
      expect(read(file), file).not.toMatch(/dmr|tetra|golay|slot ?type/i);
    }
    const engine = reach(['src/sdr/SdrService.js']);
    for (const file of [...GENERIC_FEC, ...TDMA]) expect(engine.has(file), file).toBe(false);
  });

  it('nothing in fec/ or tdma/ reaches dsp/filters.js, and a probe that does is caught', () => {
    const via = reach([...FEC, ...TDMA]);
    expect(via.has('src/sdr/dsp/filters.js')).toBe(false);
    const probe = 'src/sdr/decoders/tdma/probe-not-a-file.js';
    const textOf = file => (file === probe ? "import { FIRFilter } from '../../dsp/filters.js';" : read(file));
    expect(reach([probe], { textOf }).has('src/sdr/dsp/filters.js')).toBe(true);
  });

  it('dmr/load.js opens with the three-line clean-room header and builds its Worker from ./worker.js', () => {
    const text = raw('src/sdr/decoders/dmr/load.js');
    expect(text.split('\n').slice(0, 3)).toEqual([
      '// Clean-room implementation of DMR Tier II/III signalling decoding, written',
      '// from a specification built on ETSI TS 102 361-1/-2/-4',
      '// and textbooks. No GPL/LGPL decoder source was consulted.',
    ]);
    expect(text).toMatch(/new Worker\(new URL\('\.\/worker\.js', import\.meta\.url\), \{ type: 'module' \}\)/);
    expect(specsOf(strip(text)).filter(s => !s.lazy)).toEqual([]);
  });
});
