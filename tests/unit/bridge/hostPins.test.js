// @vitest-environment node
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// Source pins for the host side of the remote bridge. Tripwires, not proofs:
// they read the files as text. Comments are stripped first, so prose that
// explains a deleted line cannot satisfy a pin.
const ROOT = fileURLToPath(new URL('../../..', import.meta.url));
const read = rel => readFileSync(path.join(ROOT, rel), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');
const walk = dir => readdirSync(path.join(ROOT, dir)).flatMap(name => {
  const rel = path.join(dir, name);
  return statSync(path.join(ROOT, rel)).isDirectory() ? walk(rel) : [rel];
});
const imports = rel => [...read(rel).matchAll(/(?:^|\n)\s*import[^'"]*['"]([^'"]+)['"]/g)].map(m => m[1]);

// Every import form: static (incl. side-effect), re-export, dynamic import().
const importSpecs = source => [
  ...[...source.matchAll(/(?:^|[\s;}])(?:import|export)\s[^'"`;]*?from\s*['"]([^'"]+)['"]/g)].map(m => ({ spec: m[1] })),
  ...[...source.matchAll(/(?:^|[\s;}])import\s*['"]([^'"]+)['"]/g)].map(m => ({ spec: m[1] })),
  ...[...source.matchAll(/\bimport\(\s*['"]([^'"]+)['"]\s*\)/g)].map(m => ({ spec: m[1] })),
];
// '@/x' -> src/x, './x' relative to the importing file; extension and
// /index optional. Packages resolve to null.
const resolveSpec = (fromFile, spec) => {
  let base;
  if (spec.startsWith('@/')) base = path.join('src', spec.slice(2));
  else if (spec.startsWith('.')) base = path.join(path.dirname(fromFile), spec);
  else return null;
  for (const candidate of [base, `${base}.js`, path.join(base, 'index.js')]) {
    try { if (statSync(path.join(ROOT, candidate)).isFile()) return candidate; } catch { /* next */ }
  }
  return base;
};

// Modules in the controller's initial bundle (or every page's) that touch
// the bridge: they may only use these, never the bridge code itself.
const INITIAL = [
  'src/features/bridge/BridgeHostMount.js',
  'src/features/bridge/SharingChip/SharingChip.js',
  'src/features/bridge/VolumeLockNote/VolumeLockNote.js',
  'src/features/bridge/VolumeLockNote/lockAttrs.js',
  'src/features/bridge/useShareEntry.js',
  'src/features/bridge/shareAvailability.js',
  'src/shell/bridgeStore.js',
  'src/hooks/controls/useVolumeLock.js',
  'src/services/volumeLock.js',
];
// What initial-load code may import from the bridge folders: the entry modules.
const ENTRY_ALLOW = new Set(INITIAL);
const CHUNK = [
  ...walk('src/bridge').filter(f => f.endsWith('.js') && !f.includes(`${path.sep}server${path.sep}`)),
  ...walk('src/features/bridge').filter(f => f.endsWith('.js') && !f.endsWith('.test.js') && !INITIAL.includes(f)),
];

describe('host bridge source pins', () => {
  it('the initial bundle never imports the bridge code', () => {
    for (const file of INITIAL) {
      const bad = imports(file).filter(spec => /^@\/bridge\/|\/(hostController|useBridgeHost|BridgeHost|ShareDialog|SharingPanel|StopDialog|parts\/)/.test(spec));
      expect(bad, file).toEqual([]);
    }
  });

  it('no initial-load file reaches the bridge chunk code, by any import form (resolved paths)', () => {
    const EDITED = [
      'src/features/controller/StatusBar/StatusBar.js', 'src/features/controller/StatusBar/RadioToolsMenu.js',
      'src/features/controller/DeviceSession/DeviceSession.js', 'src/features/overlays/ToastStack/ToastStack.js',
      'src/shell/AppHeader/AppHeader.js', 'src/shell/SearchButton/SearchButton.js', 'src/ui/MenuButton/MenuButton.js',
      'src/features/controller/ControlsCard/ControlsCard.js', 'src/features/controller/RadioDock/DockControls.js',
      'src/features/controller/RadioDock/ActiveDock.js', 'src/features/overlays/useQuickControls.js',
      'src/features/overlays/Cockpit/Cockpit.js', 'src/features/overlays/PipPanel/PipPanel.js',
      'src/components/AudioPanel/AudioPanel.js', 'src/hooks/useToast.js', 'src/hooks/useTuning.js',
      'src/hooks/useScreenshot.js', 'src/hooks/useWebMcp.js', 'src/functions/applyRadioConfig.js',
      'src/services/ConnectionService.js',
      // The More sheet's share tile.
      'src/shell/MoreSheet/MoreSheet.js', 'src/features/controller/ControllerView/useMoreSheetTiles.js', 'src/ui/Tile/Tile.js',
    ];
    const probe = (file, source) => {
      const violations = [];
      for (const { spec } of importSpecs(source)) {
        const target = resolveSpec(file, spec);
        if (target && !/\.s?css$/.test(target) && /^src\/(bridge|features\/bridge)\//.test(target) && !ENTRY_ALLOW.has(target)) violations.push(`${spec} -> ${target}`);
      }
      return violations;
    };
    for (const file of [...EDITED, ...INITIAL]) {
      const source = read(file);
      const bad = probe(file, source).filter(v => !(file === 'src/features/bridge/BridgeHostMount.js' && v.endsWith('src/features/bridge/BridgeHost.js')));
      expect(bad, file).toEqual([]);
    }
    // The probe itself: it must catch a relative import, a .js extension, a
    // re-export and a dynamic import() of chunk-only code.
    const here = 'src/features/controller/StatusBar/StatusBar.js';
    expect(probe(here, "import x from '../../bridge/useInputLevel';")).toHaveLength(1);
    expect(probe(here, "import x from '../../bridge/firmwareGuard.js';")).toHaveLength(1);
    expect(probe(here, "export { y } from '@/features/bridge/focusReturn';")).toHaveLength(1);
    expect(probe(here, "const m = () => import('@/bridge/host/qr.js');")).toHaveLength(1);
    expect(probe(here, "import x from '@/shell/bridgeStore';")).toEqual([]);
    const session = read('src/features/controller/DeviceSession/DeviceSession.js');
    expect(session).toMatch(/BridgeHostMount/);
  });

  it('BridgeHost is reached only through next/dynamic', () => {
    const mount = read('src/features/bridge/BridgeHostMount.js');
    // ONE import(), inline in dynamic(), no prefetch: a named loader that is
    // also called directly made Turbopack emit a 42.7 KB gzip SSR chunk of the
    // client-only host into the Worker.
    expect(mount).toMatch(/dynamic\(\(\) => import\('\.\/BridgeHost'\), \{ ssr: false \}\)/);
    expect(mount.match(/\bimport\(/g)).toHaveLength(1);
    expect(mount.replace(/\/\/.*$/gm, '')).not.toMatch(/\bloadHost\b|prefetch/i);
    expect(imports('src/features/bridge/BridgeHostMount.js')).not.toContain('./BridgeHost');
    const users = walk('src').filter(f => /\.js$/.test(f) && !f.endsWith('.test.js') && f !== 'src/features/bridge/BridgeHostMount.js');
    for (const file of users) {
      expect(imports(file).some(spec => /features\/bridge\/(BridgeHost|hostController|useBridgeHost)$/.test(spec)), file).toBe(false);
    }
  });

  it('nothing in the bridge chunk loads more code later (a deploy 404s old chunks)', () => {
    for (const file of CHUNK) expect(read(file), file).not.toMatch(/\bimport\(|next\/dynamic/);
  });

  it('src/bridge keeps relative .js imports (worker.ts bundles part of it)', () => {
    for (const file of walk('src/bridge').filter(f => f.endsWith('.js'))) {
      for (const spec of imports(file)) {
        expect(spec.startsWith('@/'), `${file}: ${spec}`).toBe(false);
        if (spec.startsWith('.')) expect(spec.endsWith('.js'), `${file}: ${spec}`).toBe(true);
      }
    }
  });

  it('the Worker half never reaches the browser-only bridge modules', () => {
    for (const file of walk('src/bridge/server').filter(f => f.endsWith('.js'))) {
      expect(imports(file).filter(spec => /(handshake|rtc|cpace|\/host\/)/.test(spec)), file).toEqual([]);
    }
  });

  it('ConnectionService checks the volume lock before any transport is used', () => {
    const src = read('src/services/ConnectionService.js');
    const send = src.slice(src.indexOf('async sendCommand('), src.indexOf('async writeRaw('));
    expect(send.indexOf('this._volumeLock.refuses(volumeKey)')).toBeGreaterThan(-1);
    expect(send.indexOf('this._volumeLock.refuses(volumeKey)')).toBeLessThan(send.indexOf('this.activeTransport'));
    const raw = src.slice(src.indexOf('async writeRaw('), src.indexOf('setRawTap('));
    expect(raw.indexOf('isVolumeWrite(char')).toBeGreaterThan(-1);
    expect(raw.indexOf('isVolumeWrite(char')).toBeLessThan(raw.indexOf('this.activeTransport'));
  });

  it('guest tunes run through useTuning (toast off, the auto-capture left on), never straight to the radio', () => {
    const src = read('src/features/bridge/hostController.js');
    expect(src).toMatch(/tuneToFreqHz\(hz, mode, \{ notify: false \}\)/);
    // guest commands are quiet one by one; ONE trailing capture follows the last (GUEST_CAPTURE_DELAY_MS)
    expect(src).toMatch(/command: name, screenshot: false/);
    expect(src).not.toMatch(/writeRaw|tuneToFrequency\(/);
  });

  it('the QR code is drawn black on white with literal colours, whatever the theme', () => {
    const src = read('src/bridge/host/qr.js');
    expect(src).toMatch(/QR_DARK = '#000000'/);
    expect(src).toMatch(/QR_LIGHT = '#ffffff'/);
    expect(src).not.toMatch(/var\(--|data-theme|prefers-color-scheme/);
  });
});
