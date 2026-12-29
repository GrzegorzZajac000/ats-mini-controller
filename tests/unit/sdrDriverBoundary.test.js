// App code (not a port). The driver boundary: the generic SDR code
// (SdrService, the driver catalog, the device vocabulary under
// src/sdr/sources/ and every file of the SDR UI) never statically imports
// the RTL driver, i.e. the session shell (src/sdr/radio/), the RTL2832U and
// the filter orchestrator (src/sdr/device/), the USB transport
// (usb/rtl-com.js) and the tuner drivers (tuner/r8xx-base.js, r820t.js,
// tuner.js). The driver arrives with the first connect, through an
// import() in a lazy module: a static import puts ~27 KB raw of it into every
// SDR chunk before a stick is plugged in, and makes the service and the UI
// depend on one device.
//
// Three light files of those folders may be reached: tuner/blogV4.js (the V4
// identity, no imports), tuner/r8xx-filter.js (the clean-room filter rules,
// pure) and usb/constants.js (numbers). Once every rule is the driver's they
// are reached only through the RTL driver's own files in
// src/sdr/sources/rtlsdr/. The driver loads only through the
// catalog; the static list below holds what generic code still reaches
// directly, each entry with what removes it (this pin fails on an entry that
// is no longer needed).
//
// Same resolver as tests/unit/sdrLazyService.test.js, read as text with
// comments stripped (prose that explains a deleted line cannot satisfy a
// pin), except that only STATIC imports are followed: an import() is a lazy
// edge, judged on its own (the last test).
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = process.cwd();
const strip = source => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');
const readRaw = rel => readFileSync(path.join(ROOT, rel), 'utf8');
const isFile = rel => { try { return statSync(path.join(ROOT, rel)).isFile(); } catch { return false; } };

const staticSpecs = source => [
  ...[...source.matchAll(/(?:^|[\s;}])(?:import|export)\s[^'"`;]*?from\s*['"]([^'"]+)['"]/g)].map(m => m[1]),
  ...[...source.matchAll(/(?:^|[\s;}])import\s*['"]([^'"]+)['"]/g)].map(m => m[1]),
];
const dynamicSpecs = source => [...source.matchAll(/\bimport\(\s*['"]([^'"]+)['"]\s*\)/g)].map(m => m[1]);

// '@/x' -> src/x, './x' relative to the importing file; extension and
// /index optional. Packages resolve to null.
const resolveSpec = (fromFile, spec) => {
  let base;
  if (spec.startsWith('@/')) base = path.join('src', spec.slice(2));
  else if (spec.startsWith('.')) base = path.join(path.dirname(fromFile), spec);
  else return null;
  return [base, `${base}.js`, path.join(base, 'index.js')].find(isFile) ?? base;
};

const walk = dir => (isFile(dir) ? [dir] : readdirSync(path.join(ROOT, dir)).flatMap(name => {
  const rel = path.join(dir, name);
  return statSync(path.join(ROOT, rel)).isDirectory() ? walk(rel) : [rel];
}));

const DRIVER_DIR = /^src\/sdr\/(radio|device|usb|tuner)\//;
// The RTL driver's own files: its light policy files (capabilities, paths,
// settings, identity) and the adapter, the tools and load.js.
const RTL_DRIVER_DIR = /^src\/sdr\/sources\/rtlsdr\//;
// The heavy driver files the RTL adapter wraps; only sources/rtlsdr/load.js
// may reach them, and only as what an import() loads.
const RTL_DRIVER_ENTRY = /^src\/sdr\/sources\/rtlsdr\/(load|RtlSdrSource|rtlsdrTools)\.js$/;

// The IQ file driver: its light file (the descriptor, imported by the
// catalog) is generic; the parsers, the hints, the source and load.js are
// the driver, reached only through the catalog's load().
const FILE_DRIVER_ENTRY = /^src\/sdr\/sources\/file\/(load|IqFileSource|iqFileFormats|iqFileHints)\.js$/;
const FILE_HEAVY = [
  'src/sdr/sources/file/load.js',
  'src/sdr/sources/file/IqFileSource.js',
  'src/sdr/sources/file/iqFileFormats.js',
  'src/sdr/sources/file/iqFileHints.js',
];

const LIGHT = new Set(['src/sdr/tuner/blogV4.js', 'src/sdr/tuner/r8xx-filter.js', 'src/sdr/usb/constants.js']);
const HEAVY_NAMED = [
  'src/sdr/radio/radio.js',
  'src/sdr/device/rtl2832u.js',
  'src/sdr/device/filter-measurement.js',
  'src/sdr/usb/rtl-com.js',
  'src/sdr/tuner/r8xx-base.js',
  'src/sdr/tuner/r820t.js',
  'src/sdr/tuner/tuner.js',
];

// Transitional: the light driver files generic code reached directly,
// without going through the RTL driver's files. Empty now: the V4
// identity goes through rtlsdrPaths.js, tuning.js holds no V4 fact, and
// the service takes the stored filter table's rules from rtlsdrSettings.js
// (the re-export). A new entry needs a reason that no driver file can hand
// the value on.
const TRANSITIONAL_STATIC = [];
// The catalog's load() closure is the one way in, for good: the
// service connects through it (the Radio + RTL2832U import() of connectOnce
// and the DirectSampling one of the HF path are gone).
const ALLOWED_DYNAMIC = [
  'src/sdr/sources/catalog.js -> src/sdr/sources/rtlsdr/load.js',
  'src/sdr/sources/catalog.js -> src/sdr/sources/file/load.js',
];

const GENERIC_ROOTS = () => [
  'src/sdr/SdrService.js',
  ...walk('src/sdr/sources').filter(f => f.endsWith('.js') && !RTL_DRIVER_DIR.test(f) && !FILE_DRIVER_ENTRY.test(f)),
  ...walk('src/features/sdr').filter(f => f.endsWith('.js') && !f.endsWith('.test.js')),
];
// The driver's light files are held to the hard rule too.
const RTL_LIGHT_ROOTS = () => walk('src/sdr/sources/rtlsdr').filter(f => f.endsWith('.js') && !RTL_DRIVER_ENTRY.test(f));

/**
 * The static import closure. `stopAt` files are recorded as reached but not
 * expanded; `overrides` stand in for a file's text (the probes).
 */
function reach(starts, { stopAt = () => false, overrides = {} } = {}) {
  const read = rel => strip(overrides[rel] ?? readRaw(rel));
  const seen = new Set();
  const missing = [];
  const dynamic = [];
  const queue = [...starts];
  while (queue.length) {
    const file = queue.shift();
    if (seen.has(file)) continue;
    seen.add(file);
    if (stopAt(file)) continue;
    const source = read(file);
    for (const spec of dynamicSpecs(source)) {
      const target = resolveSpec(file, spec);
      if (target) dynamic.push(`${file} -> ${target}`);
    }
    for (const spec of staticSpecs(source)) {
      const target = resolveSpec(file, spec);
      if (!target || /\.(s?css|json)$/.test(target)) continue;
      if (!isFile(target)) { missing.push(`${file}: ${spec}`); continue; }
      if (!seen.has(target)) queue.push(target);
    }
  }
  return { files: [...seen], missing, dynamic };
}

// Exact set comparison: what is reached and not allowed, and what is
// allowed but no longer reached (a stale entry must go).
const compare = (reached, allowed) => ({
  unexpected: [...new Set(reached)].filter(x => !allowed.includes(x)).sort(),
  stale: allowed.filter(x => !reached.includes(x)).sort(),
});

const heavyIn = files => files.filter(f => DRIVER_DIR.test(f) && !LIGHT.has(f)).sort();
const driverLoads = dynamic => dynamic.filter(edge => {
  const target = edge.split(' -> ')[1];
  return DRIVER_DIR.test(target) || RTL_DRIVER_ENTRY.test(target) || FILE_DRIVER_ENTRY.test(target);
});

describe('the driver boundary', () => {
  it('the walk is live: it finds the roots, resolves every import and reaches the generic engine', () => {
    const roots = GENERIC_ROOTS();
    expect(roots).toEqual(expect.arrayContaining([
      'src/sdr/SdrService.js',
      'src/sdr/sources/capabilities.js',
      'src/features/sdr/useSdrCapabilities.js',
      'src/features/sdr/SdrWorkspace/SdrWorkspace.js',
    ]));
    const { files, missing } = reach([...roots, ...RTL_LIGHT_ROOTS()]);
    // A walker that silently skips unresolved files proves nothing.
    expect(missing).toEqual([]);
    expect(files).toEqual(expect.arrayContaining(['src/sdr/tuning.js', 'src/sdr/vfo/vfo-channel.js', 'src/sdr/sources/rtlsdr/rtlsdrCapabilities.js']));
    // The heavy files exist where this pin looks for them.
    for (const file of HEAVY_NAMED) expect(isFile(file), file).toBe(true);
  });

  it('nothing generic, and none of the driver\'s light files, statically reaches the RTL driver', () => {
    const { files } = reach([...GENERIC_ROOTS(), ...RTL_LIGHT_ROOTS()]);
    expect(heavyIn(files)).toEqual([]);
    for (const file of HEAVY_NAMED) expect(files, file).not.toContain(file);
  });

  it('generic code reaches the light driver files directly only through the transitional list', () => {
    const { files } = reach(GENERIC_ROOTS(), { stopAt: f => RTL_DRIVER_DIR.test(f) });
    expect(compare(files.filter(f => DRIVER_DIR.test(f)), TRANSITIONAL_STATIC)).toEqual({ unexpected: [], stale: [] });
  });

  it('rtlsdrCapabilities.js imports only tuning.js numbers and the Blog V4 identity', () => {
    const file = 'src/sdr/sources/rtlsdr/rtlsdrCapabilities.js';
    const targets = staticSpecs(strip(readRaw(file))).map(spec => resolveSpec(file, spec)).sort();
    expect(targets).toEqual(['src/sdr/tuner/blogV4.js', 'src/sdr/tuning.js']);
    expect(dynamicSpecs(strip(readRaw(file)))).toEqual([]);
  });

  it('the driver loads through import() only from the catalog', () => {
    const { dynamic } = reach([...GENERIC_ROOTS(), ...RTL_LIGHT_ROOTS()], { stopAt: f => RTL_DRIVER_ENTRY.test(f) || FILE_DRIVER_ENTRY.test(f) });
    // Exactly the catalog's closure: nothing else, and that one still there.
    expect(compare(driverLoads(dynamic), ALLOWED_DYNAMIC)).toEqual({ unexpected: [], stale: [] });
  });
});

describe('the IQ file driver', () => {
  it('its heavy files exist, and nothing generic statically reaches them', () => {
    for (const file of FILE_HEAVY) expect(isFile(file), file).toBe(true);
    const { files, missing } = reach([...GENERIC_ROOTS(), ...RTL_LIGHT_ROOTS()]);
    expect(missing).toEqual([]);
    expect(files).toContain('src/sdr/sources/file/iqFileCapabilities.js');
    expect(files.filter(f => FILE_DRIVER_ENTRY.test(f))).toEqual([]);
  });

  it('iqFileCapabilities.js imports only ../capabilities.js', () => {
    const file = 'src/sdr/sources/file/iqFileCapabilities.js';
    expect(staticSpecs(strip(readRaw(file))).map(spec => resolveSpec(file, spec))).toEqual(['src/sdr/sources/capabilities.js']);
    expect(dynamicSpecs(strip(readRaw(file)))).toEqual([]);
  });

  it('the file driver reaches nothing of the RTL driver, and nothing of the UI', () => {
    const { files, dynamic, missing } = reach(FILE_HEAVY);
    expect(missing).toEqual([]);
    expect(heavyIn(files)).toEqual([]);
    expect(files.filter(f => RTL_DRIVER_DIR.test(f) || f.startsWith('src/features/'))).toEqual([]);
    expect(dynamic).toEqual([]);
  });
});

describe('the pin catches a stray import (probes over in-memory sources)', () => {
  const sdrServiceText = readRaw('src/sdr/SdrService.js');
  const uiFile = 'src/features/sdr/useSdrCapabilities.js';
  const uiText = readRaw(uiFile);

  it('a static import of the tuner driver from the service', () => {
    const overrides = { 'src/sdr/SdrService.js': `${sdrServiceText}\nimport { R820T } from './tuner/r820t.js';\n` };
    const { files } = reach(GENERIC_ROOTS(), { overrides });
    expect(heavyIn(files)).toEqual(expect.arrayContaining(['src/sdr/tuner/r820t.js', 'src/sdr/tuner/r8xx-base.js']));
  });

  it('a static import of the RTL2832U from a panel, any import form', () => {
    for (const line of [
      "import { RTL2832U } from '@/sdr/device/rtl2832u.js';",
      "export { RTL2832U } from '../../sdr/device/rtl2832u';",
      "import '@/sdr/radio/radio.js';",
    ]) {
      const { files } = reach(GENERIC_ROOTS(), { overrides: { [uiFile]: `${uiText}\n${line}\n` } });
      expect(heavyIn(files).length, line).toBeGreaterThan(0);
    }
  });

  it('a driver file reached through one of the RTL driver\'s light files still counts', () => {
    const lightFile = 'src/sdr/sources/rtlsdr/rtlsdrIdentity.js';
    const overrides = { [lightFile]: `${readRaw(lightFile)}\nimport { Radio } from '../../radio/radio.js';\n` };
    expect(heavyIn(reach(RTL_LIGHT_ROOTS(), { overrides }).files)).toContain('src/sdr/radio/radio.js');
  });

  it('an import() of the driver from a panel', () => {
    const overrides = { [uiFile]: `${uiText}\nconst load = () => import('@/sdr/radio/radio.js');\n` };
    const loads = driverLoads(reach(GENERIC_ROOTS(), { overrides }).dynamic);
    expect(compare(loads, ALLOWED_DYNAMIC).unexpected)
      .toEqual([`${uiFile} -> src/sdr/radio/radio.js`]);
  });

  it('the service loading the driver itself again, past the catalog (the old connect)', () => {
    const overrides = {
      'src/sdr/SdrService.js': `${sdrServiceText}\nconst load = () => Promise.all([import('./radio/radio.js'), import('./device/rtl2832u.js'), import('./sources/rtlsdr/load.js')]);\n`,
    };
    const loads = driverLoads(reach(GENERIC_ROOTS(), { overrides }).dynamic);
    expect(compare(loads, ALLOWED_DYNAMIC).unexpected).toEqual([
      'src/sdr/SdrService.js -> src/sdr/device/rtl2832u.js',
      'src/sdr/SdrService.js -> src/sdr/radio/radio.js',
      'src/sdr/SdrService.js -> src/sdr/sources/rtlsdr/load.js',
    ]);
  });

  it('a panel reaching the file driver, statically or by import()', () => {
    for (const line of [
      "import { probeIqFile } from '@/sdr/sources/file/load.js';",
      "export { IqFileSource } from '../../sdr/sources/file/IqFileSource';",
      "import '@/sdr/sources/file/iqFileFormats.js';",
    ]) {
      const { files } = reach(GENERIC_ROOTS(), { overrides: { [uiFile]: `${uiText}\n${line}\n` } });
      expect(files.filter(f => FILE_DRIVER_ENTRY.test(f)).length, line).toBeGreaterThan(0);
    }
    const overrides = { [uiFile]: `${uiText}\nconst load = () => import('@/sdr/sources/file/load.js');\n` };
    const loads = driverLoads(reach(GENERIC_ROOTS(), { overrides, stopAt: f => FILE_DRIVER_ENTRY.test(f) }).dynamic);
    expect(compare(loads, ALLOWED_DYNAMIC).unexpected).toEqual([`${uiFile} -> src/sdr/sources/file/load.js`]);
  });

  it('a commented-out import does not count, and an allowlist entry nothing needs is stale', () => {
    const overrides = { [uiFile]: `${uiText}\n// import { R820T } from '@/sdr/tuner/r820t.js';\n/* import '@/sdr/radio/radio.js'; */\n` };
    expect(heavyIn(reach(GENERIC_ROOTS(), { overrides }).files)).toEqual([]);
    expect(compare(['a'], ['a', 'b'])).toEqual({ unexpected: [], stale: ['b'] });
  });
});
