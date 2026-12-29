import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { act, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import messagesEn from '@/i18n/messages/en/index.js';

// What `next/dynamic` is in the App Router (React.lazy: a failed load throws
// into the tree). Plain vitest resolves the Pages Router one, which swallows
// load errors into its `loading` component and would hide a crash.
vi.mock('next/dynamic', async () => {
  const app = await import('next/dist/shared/lib/app-dynamic');
  return { default: app.default.default ?? app.default };
});

// --- the import graph ------------------------------------------------------
//
// Source pins, read as text with comments stripped (prose that explains a
// deleted line cannot satisfy a pin). The same resolver as
// tests/unit/bridge/hostPins.test.js.
// jsdom gives import.meta.url an http: scheme; vitest runs from the repo root.
const ROOT = process.cwd();
const read = rel => readFileSync(path.join(ROOT, rel), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');

// A `next/dynamic` loader with `ssr: false` is a lazy chunk: it is neither in
// the page's initial JS nor rendered on the server. Every other import form
// (static, side-effect, re-export, a plain import(), React.lazy, a dynamic()
// that renders on the server) counts as reached.
const LAZY = /\bdynamic\(\s*\(\)\s*=>\s*import\(\s*['"][^'"]+['"]\s*\)\s*,\s*\{[\s\S]{0,200}?\bssr:\s*false\b/g;
const anySpecs = source => [
  ...[...source.matchAll(/(?:^|[\s;}])(?:import|export)\s[^'"`;]*?from\s*['"]([^'"]+)['"]/g)].map(m => m[1]),
  ...[...source.matchAll(/(?:^|[\s;}])import\s*['"]([^'"]+)['"]/g)].map(m => m[1]),
  ...[...source.matchAll(/\bimport\(\s*['"]([^'"]+)['"]\s*\)/g)].map(m => m[1]),
];
const importSpecs = source => anySpecs(source.replace(LAZY, 'LAZY_CHUNK'));
const isFile = rel => { try { return statSync(path.join(ROOT, rel)).isFile(); } catch { return false; } };
// '@/x' -> src/x, './x' relative to the importing file; extension and
// /index optional. Packages resolve to null.
const resolveSpec = (fromFile, spec) => {
  let base;
  if (spec.startsWith('@/')) base = path.join('src', spec.slice(2));
  else if (spec.startsWith('.')) base = path.join(path.dirname(fromFile), spec);
  else return null;
  return [base, `${base}.js`, path.join(base, 'index.js')].find(isFile) ?? base;
};
const reach = starts => {
  const seen = new Set();
  const missing = [];
  const queue = [...starts];
  while (queue.length) {
    const file = queue.shift();
    if (seen.has(file)) continue;
    seen.add(file);
    for (const spec of importSpecs(read(file))) {
      const target = resolveSpec(file, spec);
      if (!target || /\.(s?css|json)$/.test(target)) continue;
      if (!isFile(target)) { missing.push(`${file}: ${spec}`); continue; }
      if (!seen.has(target)) queue.push(target);
    }
  }
  return { files: [...seen], missing };
};

const walk = dir => readdirSync(path.join(ROOT, dir)).flatMap(name => {
  const rel = path.join(dir, name);
  return statSync(path.join(ROOT, rel)).isDirectory() ? walk(rel) : [rel];
});
// Every route's page and layout (the locale layout is every page's; a
// content view that one day imports SDR code is caught here), plus the three
// shell pieces that touch the SDR session.
const APP_ROOTS = walk('src/app').filter(f => /(^|\/)(page|layout)\.js$/.test(f));
const INITIAL_ROOTS = [
  ...APP_ROOTS,
  'src/features/controller/DeviceSession/DeviceSession.js',
  'src/features/controller/StatusBar/StatusBar.js',
  'src/shell/DeviceSwitcher/DeviceSwitcher.js',
];
// What the initial load may hold of the SDR: the status constants and the
// light store; of the SDR UI, only the provider. Not src/sdr/tuning.js
// either, though it is constants only: Turbopack ships it whole for one
// imported constant, ~2.9 KB gzip on every page (measured 2026-10-14).
const SDR_ALLOWED = new Set([
  'src/sdr/status.js',
  'src/sdr/sdrStore.js',
  'src/features/sdr/SdrProvider/SdrProvider.js',
]);

describe('the SDR engine stays out of the initial load', () => {
  it('no initial-load file reaches src/sdr/ or src/features/sdr/ beyond the light allowlist', () => {
    // The route walk found the routes (the controller, the guides, the guest page…).
    expect(APP_ROOTS).toEqual(expect.arrayContaining([
      'src/app/[locale]/layout.js', 'src/app/[locale]/page.js', 'src/app/[locale]/guides/page.js', 'src/app/[locale]/remote/page.js',
    ]));
    const { files, missing } = reach(INITIAL_ROOTS);
    // A walker that silently skips unresolved files proves nothing.
    expect(missing).toEqual([]);
    expect(files.length).toBeGreaterThan(50);
    const bad = files.filter(f => /^src\/(sdr|features\/sdr)\//.test(f) && !SDR_ALLOWED.has(f));
    expect(bad).toEqual([]);
    // Nor the SDR messages (sdr.js, ~9 KB gzip): SdrMessages loads them.
    expect(files.filter(f => /^src\/i18n\/messages\/[^/]+\/sdr\.js$/.test(f))).toEqual([]);
    expect(files).toContain('src/i18n/messages/en/index.js');
    // The provider IS reached (from DeviceSession), so the allowlist is live.
    expect(files).toContain('src/features/sdr/SdrProvider/SdrProvider.js');
    expect(files).toContain('src/sdr/sdrStore.js');
  });

  it('the decoder libraries (generic fec/, tdma/, the dmr stub) are reached by no initial-load file', () => {
    const { files } = reach(INITIAL_ROOTS);
    expect(files.filter(f => /^src\/sdr\/decoders\/(tdma|dmr)\//.test(f) || /^src\/sdr\/decoders\/fec\/(blockCode|bptc|crc|lfsr|puncture)\.js$/.test(f))).toEqual([]);
    for (const f of ['fec/blockCode', 'tdma/slotClock', 'dmr/load']) expect(isFile(`src/sdr/decoders/${f}.js`)).toBe(true); // the pin is not vacuous
  });

  it('the walker itself follows every eager import form and skips only ssr:false loaders', () => {
    const here = 'src/features/controller/StatusBar/StatusBar.js';
    const specs = source => importSpecs(source).map(spec => resolveSpec(here, spec));
    expect(specs("import x from '../../sdr/SdrProvider/SdrProvider';")).toEqual(['src/features/sdr/SdrProvider/SdrProvider.js']);
    expect(specs("export { y } from '@/sdr/SdrService';")).toEqual(['src/sdr/SdrService.js']);
    expect(specs("import '@/sdr/SdrService.js';")).toEqual(['src/sdr/SdrService.js']);
    expect(specs("const m = () => import('@/sdr/SdrService');")).toEqual(['src/sdr/SdrService.js']);
    expect(specs("const L = lazy(() => import('@/sdr/SdrService'));")).toEqual(['src/sdr/SdrService.js']);
    expect(specs("const D = dynamic(() => import('@/sdr/SdrService'));")).toEqual(['src/sdr/SdrService.js']);
    expect(specs("const D = dynamic(() => import('@/sdr/SdrService'), { ssr: false });")).toEqual([]);
    expect(specs("const D = dynamic(\n  () => import('@/sdr/SdrService'),\n  { ssr: false, loading: () => <p className={S.x} /> },\n);")).toEqual([]);
  });

  it('app code outside src/features/sdr reaches the SDR UI only through its four entries', () => {
    // tests/utils/render.js gives every component test the SDR messages, so
    // a component test cannot see an SDR component rendered outside
    // SdrMessages; this pin is that guard. Any import form counts, lazy
    // dynamic() included.
    const ENTRIES = new Set([
      'src/features/sdr/SdrWorkspace/SdrWorkspace.js',
      'src/features/sdr/SdrStatusBar/SdrStatusBarEntry.js',
      'src/features/sdr/SdrProvider/SdrProvider.js',
      // The SDR dock on content pages, from RadioDock.
      'src/features/sdr/SdrDock/SdrDockEntry.js',
      // The decoder views' section of the dev-only UI gallery
      // (404 in production unless NEXT_PUBLIC_UI_GALLERY=1).
      'src/features/sdr/SdrDecoderViews/DecoderViewsGallery.js',
    ]);
    const outside = file => {
      const bad = [];
      for (const spec of anySpecs(read(file))) {
        const target = resolveSpec(file, spec);
        if (target && /^src\/features\/sdr\//.test(target) && !/\.s?css$/.test(target) && !ENTRIES.has(target)) bad.push(`${spec} -> ${target}`);
      }
      return bad;
    };
    const files = walk('src').filter(f => f.endsWith('.js') && !f.endsWith('.test.js') && !f.startsWith('src/features/sdr/'));
    expect(files.length).toBeGreaterThan(300);
    for (const file of files) expect(outside(file), file).toEqual([]);
    // The entries are really used, and the probe catches a stray one.
    expect(files.some(f => /SdrWorkspace\/SdrWorkspace'/.test(read(f)))).toBe(true);
    expect(files.filter(f => /SdrDock\/SdrDockEntry'/.test(read(f)))).toEqual(['src/features/controller/RadioDock/RadioDock.js']);
    expect(files.filter(f => /SdrDecoderViews\/DecoderViewsGallery'/.test(read(f)))).toEqual(['src/features/dev/UiGallery/UiGallery.js']);
    const probeFile = 'src/features/controller/StatusBar/StatusBar.js';
    const probe = source => anySpecs(source).map(spec => resolveSpec(probeFile, spec)).filter(t => /^src\/features\/sdr\//.test(t) && !ENTRIES.has(t));
    expect(probe("import SdrStatusBar from '@/features/sdr/SdrStatusBar/SdrStatusBar';")).toHaveLength(1);
    expect(probe("const X = dynamic(() => import('../../sdr/SdrTuning/SdrTuning'), { ssr: false });")).toHaveLength(1);
    expect(probe("const X = dynamic(() => import('@/features/sdr/SdrStatusBar/SdrStatusBarEntry'), { ssr: false });")).toHaveLength(0);
    expect(probe("const X = dynamic(() => import('@/features/sdr/SdrDock/SdrDockEntry'), { ssr: false });")).toHaveLength(0);
    expect(probe("import SdrDock from '@/features/sdr/SdrDock/SdrDock';")).toHaveLength(1);
  });

  it('the session host, the status strip, the workspace and the SDR dock load through ONE inline ssr:false dynamic() each', () => {
    // A named loader shared with a prefetch, or a second import() site, made
    // Turbopack emit an SSR chunk of client-only code (docs/architecture/bundle-size.md).
    const provider = read('src/features/sdr/SdrProvider/SdrProvider.js');
    expect(provider).toMatch(/dynamic\(\(\) => import\('\.\/SdrSessionHost'\), \{ ssr: false \}\)/);
    expect(provider.match(/\bimport\(/g)).toHaveLength(1);
    expect(provider).not.toMatch(/prefetch|@\/sdr\/SdrService/);
    const bar = read('src/features/controller/StatusBar/StatusBar.js');
    expect(bar).toMatch(/dynamic\(\(\) => import\('@\/features\/sdr\/SdrStatusBar\/SdrStatusBarEntry'\), \{ ssr: false(, loading: StripFrame)? \}\)/);
    expect(bar.match(/\bimport\(/g)).toHaveLength(1);
    expect(bar).not.toMatch(/prefetch/);
    // The workspace: ONE inline ssr:false dynamic() in the section registry.
    const registry = read('src/features/controller/sectionRegistry.js');
    expect(registry).toMatch(/dynamic\(\(\) => import\('@\/features\/sdr\/SdrWorkspace\/SdrWorkspace'\), \{ ssr: false \}\)/);
    expect(registry.match(/\bimport\(/g)).toHaveLength(1);
    expect(registry).not.toMatch(/prefetch/);
    // The SDR dock: RadioDock holds exactly two import() sites, the
    // ATS dock's and this one, each inline ssr:false, to two modules.
    const dock = read('src/features/controller/RadioDock/RadioDock.js');
    expect(dock).toMatch(/dynamic\(\(\) => import\('@\/features\/sdr\/SdrDock\/SdrDockEntry'\), \{ ssr: false \}\)/);
    expect(dock).toMatch(/dynamic\(\(\) => import\('\.\/ActiveDock'\), \{ ssr: false \}\)/);
    const dockSites = [...dock.matchAll(/\bimport\(\s*['"]([^'"]+)['"]/g)].map(m => m[1]);
    expect(dockSites).toEqual(['./ActiveDock', '@/features/sdr/SdrDock/SdrDockEntry']);
    expect(dock.match(/\bimport\(/g)).toHaveLength(2);
    expect(dock).not.toMatch(/prefetch/);
    // Nobody else in src names the three lazy entries as a module, by any
    // import form: a second site is exactly the SSR-chunk trap.
    const owners = new Set([
      'src/features/sdr/SdrProvider/SdrProvider.js',
      'src/features/controller/StatusBar/StatusBar.js',
      'src/features/controller/sectionRegistry.js',
      // Safe as an owner: its ONE SdrDockEntry site is the inline ssr:false form pinned above.
      'src/features/controller/RadioDock/RadioDock.js',
    ]);
    const others = walk('src').filter(f => f.endsWith('.js') && !f.endsWith('.test.js') && !owners.has(f));
    expect(others.length).toBeGreaterThan(300);
    for (const file of others) {
      expect(read(file), file).not.toMatch(/['"][^'"]*\/(SdrSessionHost|SdrStatusBarEntry|SdrWorkspace\/SdrWorkspace|SdrDockEntry)(\.js)?['"]/);
    }
    // The pattern catches the dock entry in any import form (positive probe).
    const named = /['"][^'"]*\/(SdrSessionHost|SdrStatusBarEntry|SdrWorkspace\/SdrWorkspace|SdrDockEntry)(\.js)?['"]/;
    expect("export { default } from '../sdr/SdrDock/SdrDockEntry.js';").toMatch(named);
    expect("const L = lazy(() => import('@/features/sdr/SdrDock/SdrDockEntry'));").toMatch(named);
  });
});

// --- behaviour: a fresh module registry per test ---------------------------
//
// Each test imports the modules anew, so "the engine was never loaded" is
// observable: a fresh SdrService registers itself with the fresh store.

const FAMILY_KEY = 'ats-mini-device-family';

function WithIntl({ children }) {
  return <NextIntlClientProvider locale="en" messages={messagesEn} timeZone="UTC">{children}</NextIntlClientProvider>;
}

describe('the light SDR store and the lazy session host', () => {
  beforeEach(() => {
    vi.resetModules();
  });
  afterEach(async () => {
    localStorage.removeItem(FAMILY_KEY);
    // A case that rendered the provider with RTL-SDR selected started the
    // host's lazy load (the whole engine). Left in flight, it finished under
    // the next case's vi.resetModules() and registered its SdrService in
    // that case's fresh store ("…before the engine ever loaded" then found
    // one, under load and in some orders). Finish it here: the same module,
    // so the same in-flight load (in a case that started none, it loads now).
    await import('@/features/sdr/SdrProvider/SdrSessionHost');
  });

  it('the store starts idle with no service, built without the engine', async () => {
    const store = await import('@/sdr/sdrStore');
    const { SDR_STATUS } = await import('@/sdr/status');
    expect(store.getService()).toBeNull();
    const snap = store.getSnapshot();
    expect(snap.ready).toBe(false);
    expect(snap.status).toBe(SDR_STATUS.IDLE);
    expect(snap.error).toBeNull();
    expect(snap.deviceInfo).toBeNull();
    expect(snap.vfos.map(v => v.id)).toEqual([snap.activeVfoId]);
    // Stable between reads (useSyncExternalStore loops on a fresh object).
    expect(store.getSnapshot()).toBe(snap);
  });

  // A stand-in engine: the four reads the store makes, nothing else.
  function fakeService() {
    return {
      status: 'idle',
      snapshotStatus() { return { status: this.status, error: null, deviceInfo: null }; },
      getVfos() { return [{ id: 'A', freqHz: 7_100_000, mode: 'usb' }]; },
      getActiveVfo() { return { id: 'A' }; },
      snapshotSettings() { return { sampleRate: 2_400_000 }; },
    };
  }

  it('a levels tick leaves the session snapshot the same object (meters only wake the meters)', async () => {
    const store = await import('@/sdr/sdrStore');
    const { default: eventBus } = await import('@/class/EventBus');
    store.registerService(fakeService());
    const onSession = vi.fn();
    const onLevels = vi.fn();
    const offSession = store.subscribe(onSession);
    const offLevels = store.subscribeLevels(onLevels);
    const before = store.getSnapshot();
    eventBus.emit('sdrLevels', { A: { dbfs: -40 } });
    expect(store.getSnapshot()).toBe(before);
    expect(store.getLevelsSnapshot()).toEqual({ A: { dbfs: -40 } });
    expect(onLevels).toHaveBeenCalledTimes(1);
    expect(onSession).not.toHaveBeenCalled();
    // A session event wakes the session listeners only.
    eventBus.emit('sdrStatus', { status: 'running', error: null, deviceInfo: null });
    expect(store.getSnapshot().status).toBe('running');
    expect(onSession).toHaveBeenCalledTimes(1);
    expect(onLevels).toHaveBeenCalledTimes(1);
    offSession();
    offLevels();
  });

  it('with nobody subscribed, the next read takes the live service state', async () => {
    const store = await import('@/sdr/sdrStore');
    const { default: eventBus } = await import('@/class/EventBus');
    const service = fakeService();
    store.registerService(service);
    const off = store.subscribe(() => {});
    off();
    // Unsubscribed: no event reaches the store any more…
    service.status = 'running';
    eventBus.emit('sdrStatus', { status: 'running', error: null, deviceInfo: null });
    // …yet the first read after the quiet spell is live, and stable after that.
    const snap = store.getSnapshot();
    expect(snap.status).toBe('running');
    expect(store.getSnapshot()).toBe(snap);
  });

  it('registering the same service twice notifies nothing the second time', async () => {
    const store = await import('@/sdr/sdrStore');
    const listener = vi.fn();
    const off = store.subscribe(listener);
    const service = fakeService();
    store.registerService(service);
    expect(listener).toHaveBeenCalledTimes(1);
    const snap = store.getSnapshot();
    store.registerService(service);
    store.registerService(null);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(store.getSnapshot()).toBe(snap);
    expect(store.getService()).toBe(service);
    off();
  });

  it('SdrService re-exports the same SDR_STATUS and registers itself on load', async () => {
    const store = await import('@/sdr/sdrStore');
    const { SDR_STATUS } = await import('@/sdr/status');
    const [idleVfo] = store.getSnapshot().vfos;
    const service = await import('@/sdr/SdrService');
    expect(service.SDR_STATUS).toBe(SDR_STATUS);
    expect(store.getService()).toBe(service.default);
    expect(store.getSnapshot().ready).toBe(true);
    // The idle VFO is the factory VFO's subset (no stored profile here), so
    // nothing jumps when the engine arrives.
    expect(service.default.getVfos()[0]).toMatchObject(idleVfo);
  });

  it('switching back to ATS before the engine ever loaded resolves true and never throws', async () => {
    const store = await import('@/sdr/sdrStore');
    const { default: connectionService } = await import('@/services/ConnectionService');
    const { DEFAULT_DEVICE_ID, DEVICE_IDS } = await import('@/devices/registry');
    const { switchDeviceFamily } = await import('@/shell/deviceFamily');
    localStorage.setItem(FAMILY_KEY, 'rtlsdr');
    connectionService.setProfile(DEVICE_IDS.RTL_SDR, { silent: true });
    await expect(switchDeviceFamily('ats')).resolves.toBe(true);
    expect(connectionService.profile.id).toBe(DEFAULT_DEVICE_ID);
    expect(localStorage.getItem(FAMILY_KEY)).toBe('ats');
    expect(store.getService()).toBeNull();
  });

  it('a fresh load with RTL-SDR stored loads the engine through the host, and the session becomes ready', async () => {
    localStorage.setItem(FAMILY_KEY, 'rtlsdr');
    const errors = vi.spyOn(console, 'error');
    const { SdrProvider, useSdr } = await import('@/features/sdr/SdrProvider/SdrProvider');
    const store = await import('@/sdr/sdrStore');
    const seen = [];
    function Probe() {
      const { ready, service, status } = useSdr();
      seen.push({ ready, service });
      return <p data-testid="probe">{ready ? `ready ${status}` : 'waiting'}</p>;
    }
    // Under the intl provider, as in the [locale] layout: the host reads the
    // page's locale for the service.
    render(<WithIntl><SdrProvider><Probe /></SdrProvider></WithIntl>);
    expect(seen[0]).toEqual({ ready: false, service: null });
    await waitFor(() => expect(screen.getByTestId('probe')).toHaveTextContent('ready idle'));
    const { default: sdrService } = await import('@/sdr/SdrService');
    expect(store.getService()).toBe(sdrService);
    expect(seen.at(-1).service).toBe(sdrService);
    // The workspace then renders its first real screen (the connect card).
    const { default: SdrWorkspace } = await import('@/features/sdr/SdrWorkspace/SdrWorkspace');
    const { DeviceContexts } = await import('../utils/contexts');
    render(<WithIntl><DeviceContexts><SdrProvider><SdrWorkspace /></SdrProvider></DeviceContexts></WithIntl>);
    expect(await screen.findByTestId('sdr-connect')).toBeInTheDocument();
    expect(screen.queryByRole('status', { name: /loading the receiver/i })).toBeNull();
    expect(errors).not.toHaveBeenCalled();
  });

  it('a fresh load inside the real DeviceSession applies the stored RTL-SDR family to the providers', async () => {
    // The restore must run after the providers subscribe to `profileChanged`
    // (useFirmware): applied from a child's effect, the event fired before
    // they listened and a fresh load stayed on the ATS dashboard.
    localStorage.setItem(FAMILY_KEY, 'rtlsdr');
    const errors = vi.spyOn(console, 'error');
    const { default: DeviceSession } = await import('@/features/controller/DeviceSession/DeviceSession');
    const { useDeviceStatusContext } = await import('@/context/DeviceStatusContext');
    const { useSdr } = await import('@/features/sdr/SdrProvider/SdrProvider');
    const { DEVICE_IDS } = await import('@/devices/registry');
    function Probe() {
      const { device } = useDeviceStatusContext();
      const { ready } = useSdr();
      return <p data-testid="probe">{`${device.id} ${ready ? 'ready' : 'waiting'}`}</p>;
    }
    render(<WithIntl><DeviceSession><Probe /></DeviceSession></WithIntl>);
    await waitFor(() => expect(screen.getByTestId('probe')).toHaveTextContent(`${DEVICE_IDS.RTL_SDR} ready`));
    expect(errors).not.toHaveBeenCalled();
  });

  it('providers remounted with RTL-SDR active (the language switch) keep the SDR device, not the official one', async () => {
    // A language switch remounts the [locale] layout: the providers start
    // again while ConnectionService keeps its profile, and setProfile with
    // the same id emits nothing. useFirmware must start from the live one.
    localStorage.setItem(FAMILY_KEY, 'rtlsdr');
    const { default: DeviceSession } = await import('@/features/controller/DeviceSession/DeviceSession');
    const { useDeviceStatusContext } = await import('@/context/DeviceStatusContext');
    function Probe() {
      const { device } = useDeviceStatusContext();
      return <p data-testid="probe">{`${device.id} ${device.dashboardComponent}`}</p>;
    }
    const ui = <WithIntl><DeviceSession><Probe /></DeviceSession></WithIntl>;
    const first = render(ui);
    await waitFor(() => expect(screen.getByTestId('probe')).toHaveTextContent('rtlsdr sdr'));
    first.unmount();
    const seen = [];
    function Watch() {
      const { device } = useDeviceStatusContext();
      seen.push(device.id);
      return null;
    }
    render(<WithIntl><DeviceSession><Probe /><Watch /></DeviceSession></WithIntl>);
    expect(screen.getByTestId('probe')).toHaveTextContent('rtlsdr sdr');
    await act(() => new Promise(resolve => { setTimeout(resolve, 20); }));
    expect(screen.getByTestId('probe')).toHaveTextContent('rtlsdr sdr');
    // Not even one frame of the ATS device in between.
    expect(seen.filter(id => id !== 'rtlsdr')).toEqual([]);
  });

  it('ATS → RTL-SDR with an ATS port open ends on the SDR device, even when the port reports closing late', async () => {
    // switchDeviceFamily disconnects the ATS port, then applies the RTL-SDR
    // profile. useFirmware resets its profile on connectionChange(false);
    // a transport that announces the close a tick later must not drop the
    // session back to the official ATS device.
    const { default: DeviceSession } = await import('@/features/controller/DeviceSession/DeviceSession');
    const { useDeviceStatusContext } = await import('@/context/DeviceStatusContext');
    const { default: connectionService } = await import('@/services/ConnectionService');
    const { default: eventBus } = await import('@/class/EventBus');
    const { switchDeviceFamily } = await import('@/shell/deviceFamily');
    const { DEVICE_IDS } = await import('@/devices/registry');
    // The real USB transport, open as far as the service can tell, whose
    // teardown announces itself on the next task.
    const usb = connectionService.transports.usb;
    usb._connected = true;
    usb.disconnect = async () => {
      usb._connected = false;
      setTimeout(() => eventBus.emit('connectionChange', false), 0);
    };
    connectionService.active = 'usb';
    function Probe() {
      return <p data-testid="probe">{useDeviceStatusContext().device.id}</p>;
    }
    render(<WithIntl><DeviceSession><Probe /></DeviceSession></WithIntl>);
    expect(screen.getByTestId('probe')).toHaveTextContent('official');
    await act(async () => { await switchDeviceFamily('rtlsdr'); });
    await act(() => new Promise(resolve => { setTimeout(resolve, 20); }));
    expect(connectionService.connected).toBe(false);
    expect(screen.getByTestId('probe')).toHaveTextContent(DEVICE_IDS.RTL_SDR);
  });

  it('with ATS selected the engine never loads', async () => {
    const { SdrProvider, useSdr } = await import('@/features/sdr/SdrProvider/SdrProvider');
    const store = await import('@/sdr/sdrStore');
    function Probe() {
      const { ready, service } = useSdr();
      return <p data-testid="probe">{ready || service ? 'loaded' : 'idle'}</p>;
    }
    render(<SdrProvider><Probe /></SdrProvider>);
    await act(() => new Promise(resolve => { setTimeout(resolve, 50); }));
    expect(screen.getByTestId('probe')).toHaveTextContent('idle');
    expect(store.getService()).toBeNull();
  });

  it('switching to ATS while the host is still loading does not throw', async () => {
    localStorage.setItem(FAMILY_KEY, 'rtlsdr');
    const errors = vi.spyOn(console, 'error');
    const { SdrProvider } = await import('@/features/sdr/SdrProvider/SdrProvider');
    const { switchDeviceFamily } = await import('@/shell/deviceFamily');
    render(<SdrProvider><p>page</p></SdrProvider>);
    let result;
    await act(async () => { result = await switchDeviceFamily('ats'); });
    expect(result).toBe(true);
    await act(() => new Promise(resolve => { setTimeout(resolve, 50); }));
    expect(screen.getByText('page')).toBeInTheDocument();
    expect(errors).not.toHaveBeenCalled();
  });

  // "The workspace shows a loading status, and nothing else, until the
  // session is ready" lives in sdrWorkspaceLoading.test.js: it mocks the
  // provider, and a vi.doMock here outlived vi.doUnmock + vi.resetModules
  // (the mocked module stays cached), so the cases after it got the mock in
  // some orders (--sequence.shuffle).
});
