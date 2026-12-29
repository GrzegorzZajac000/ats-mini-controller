// App code (not a port).
//
// RadioDock branches by device family. With RTL-SDR
// selected it renders the SDR dock's lazy entry while the stick streams or
// was just lost, on content pages only; with ATS it is the ATS dock as
// before (src/features/controller/radioDock.test.js, unchanged). The SDR
// entry is mocked here (src/features/sdr/SdrDock/).
import { Profiler } from 'react';
import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import { usePathname } from '@/i18n/navigation';
import { subscribe } from '@/sdr/sdrStore';
import { SDR_STATUS } from '@/sdr/status';
import { resetDeviceFamilyStore, setDeviceFamily } from '@/shell/deviceFamilyStore';
import { resetRadioDockStore } from '@/shell/radioDockStore';
import { useSdrDockState } from '@/shell/sdrChrome';
import RadioDock from '@/features/controller/RadioDock/RadioDock';
import { makeDeviceControl, renderWithDevice } from '../utils/contexts';

const seen = vi.hoisted(() => ({ hosts: [], states: [] }));
vi.mock('@/features/sdr/SdrDock/SdrDockEntry', () => ({
  default: function SdrDockEntry({ host, state }) {
    seen.hosts.push(host);
    seen.states.push(state);
    return <div data-testid="sdr-dock" data-state={state} />;
  },
}));

const LOST = { code: 'lost', at: '2026-10-24T10:00:00.000Z', recordingSaved: false };
const status = (value, error = null) => act(() => {
  eventBus.emit('sdrStatus', { status: value, error, deviceInfo: null });
});
// The store keeps its session between tests (module state): put it back to
// idle through its own event, which it hears while someone subscribes.
const resetSession = () => {
  const off = subscribe(() => {});
  eventBus.emit('sdrStatus', { status: SDR_STATUS.IDLE, error: null, deviceInfo: null });
  off();
};
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });

beforeEach(() => {
  resetSession();
  seen.hosts.length = 0;
  seen.states.length = 0;
  vi.mocked(usePathname).mockReturnValue('/guides');
});
afterEach(() => {
  resetSession();
  resetDeviceFamilyStore();
  resetRadioDockStore();
});

describe('RadioDock with RTL-SDR selected', () => {
  beforeEach(() => act(() => setDeviceFamily('rtlsdr')));

  it('renders the SDR dock entry while the stick streams, with a frozen host and state', async () => {
    renderWithDevice(<RadioDock />);
    expect(screen.queryByTestId('sdr-dock')).toBeNull();
    status(SDR_STATUS.RUNNING);
    expect(await screen.findByTestId('sdr-dock')).toHaveAttribute('data-state', 'live');
    const host = seen.hosts.at(-1);
    expect(Object.isFrozen(host)).toBe(true);
    expect(Object.keys(host).sort()).toEqual(['Link', 'attribute', 'id', 'setCollapsed', 'setPresent', 'useCollapsed', 'useRouter']);
    expect(host.id).toBe('radio-dock');
    expect(host.attribute).toBe('data-radio-dock');
    // One host object for the page's life: the dock's effects can key on it.
    status(SDR_STATUS.STOPPING);
    expect(screen.getByTestId('sdr-dock')).toHaveAttribute('data-state', 'live');
    expect(new Set(seen.hosts).size).toBe(1);
  });

  it('a loss keeps the dock as "lost", also through the reconnect (STARTING after a loss)', async () => {
    renderWithDevice(<RadioDock />);
    status(SDR_STATUS.RUNNING);
    await screen.findByTestId('sdr-dock');
    status(SDR_STATUS.ERROR, LOST);
    expect(screen.getByTestId('sdr-dock')).toHaveAttribute('data-state', 'lost');
    status(SDR_STATUS.STARTING);
    expect(screen.getByTestId('sdr-dock')).toHaveAttribute('data-state', 'lost');
    status(SDR_STATUS.RUNNING);
    expect(screen.getByTestId('sdr-dock')).toHaveAttribute('data-state', 'live');
    // RUNNING forgot the loss: a later STARTING is a fresh connect.
    status(SDR_STATUS.IDLE);
    expect(screen.queryByTestId('sdr-dock')).toBeNull();
    status(SDR_STATUS.STARTING);
    expect(screen.queryByTestId('sdr-dock')).toBeNull();
  });

  it('RUNNING forgets the loss on its own, without passing IDLE', async () => {
    renderWithDevice(<RadioDock />);
    status(SDR_STATUS.ERROR, LOST);
    await screen.findByTestId('sdr-dock');
    status(SDR_STATUS.RUNNING);
    expect(screen.getByTestId('sdr-dock')).toHaveAttribute('data-state', 'live');
    status(SDR_STATUS.STARTING);
    expect(screen.queryByTestId('sdr-dock')).toBeNull();
  });

  it('a failed reconnect (a plain ERROR after the loss) forgets the loss: the next STARTING is fresh', async () => {
    // useReconnectLost's rule: only ERROR + lost, then STARTING, is the lost layout.
    renderWithDevice(<RadioDock />);
    status(SDR_STATUS.ERROR, LOST);
    await screen.findByTestId('sdr-dock');
    status(SDR_STATUS.ERROR, { code: 'transfer', message: 'x' });
    expect(screen.queryByTestId('sdr-dock')).toBeNull();
    status(SDR_STATUS.STARTING);
    expect(screen.queryByTestId('sdr-dock')).toBeNull();
  });

  it('STOPPING after a loss forgets it too', async () => {
    renderWithDevice(<RadioDock />);
    status(SDR_STATUS.ERROR, LOST);
    await screen.findByTestId('sdr-dock');
    status(SDR_STATUS.STOPPING);
    status(SDR_STATUS.STARTING);
    expect(screen.queryByTestId('sdr-dock')).toBeNull();
  });

  it('a loss seen first in ERROR (no RUNNING on this page) still counts', async () => {
    renderWithDevice(<RadioDock />);
    status(SDR_STATUS.ERROR, LOST);
    expect(await screen.findByTestId('sdr-dock')).toHaveAttribute('data-state', 'lost');
  });

  for (const [name, value, error] of [
    ['IDLE', SDR_STATUS.IDLE, null],
    ['a plain ERROR', SDR_STATUS.ERROR, { code: 'transfer', message: 'x' }],
    ['a fresh STARTING', SDR_STATUS.STARTING, null],
  ]) {
    it(`nothing for ${name}`, async () => {
      const { container } = renderWithDevice(<RadioDock />);
      status(value, error);
      await settle();
      expect(container).toBeEmptyDOMElement();
    });
  }

  for (const path of ['/', '/firmware', '/firmware/x']) {
    it(`nothing on ${path}, streaming or lost`, async () => {
      vi.mocked(usePathname).mockReturnValue(path);
      const { container } = renderWithDevice(<RadioDock />);
      status(SDR_STATUS.RUNNING);
      await settle();
      expect(container).toBeEmptyDOMElement();
      status(SDR_STATUS.ERROR, LOST);
      await settle();
      expect(container).toBeEmptyDOMElement();
    });
  }

  it('an ATS port that is still open does not bring the ATS dock in RTL-SDR mode', async () => {
    const control = makeDeviceControl({ serial: { connected: true, transport: 'usb', baudRate: 115200 } });
    const { container } = renderWithDevice(<RadioDock />, { control });
    await settle();
    expect(container).toBeEmptyDOMElement();
  });
});

describe('a family switch while mounted', () => {
  it('swaps the ATS dock for the SDR dock and back; the ATS listeners go with it', async () => {
    const count = () => ['serialLog', 'deviceLost', 'connectionChange']
      .reduce((n, event) => n + (eventBus.listeners[event]?.length ?? 0), 0);
    const baseline = count();
    renderWithDevice(<RadioDock />);
    // The ATS dock's lost-radio memory listens (three events).
    expect(count()).toBe(baseline + 3);
    status(SDR_STATUS.RUNNING);
    act(() => setDeviceFamily('rtlsdr'));
    expect(await screen.findByTestId('sdr-dock')).toBeInTheDocument();
    expect(count()).toBe(baseline);
    act(() => setDeviceFamily('ats'));
    expect(screen.queryByTestId('sdr-dock')).toBeNull();
    expect(count()).toBe(baseline + 3);
  });
});

describe('RadioDock reads the dock state on every render', () => {
  it('no early return precedes useSdrDockState() in RadioDock (the selector keeps the loss memory)', async () => {
    const { readFileSync } = await import('node:fs');
    const source = readFileSync(`${process.cwd()}/src/features/controller/RadioDock/RadioDock.js`, 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');
    const body = source.match(/export default function RadioDock\(\) \{([\s\S]*?)\n\}/)[1];
    const hook = body.indexOf('useSdrDockState()');
    expect(hook).toBeGreaterThan(-1);
    expect(body.slice(0, hook)).not.toMatch(/\breturn\b|\bif\s*\(|\?/);
    // Positive probe: the same check sees an early return.
    const probe = "  if (x) return null;\n  const s = useSdrDockState();";
    expect(probe.slice(0, probe.indexOf('useSdrDockState()'))).toMatch(/\breturn\b/);
  });
});

describe('useSdrDockState', () => {
  it('renders its consumer only when the dock state changes (settings and levels never)', () => {
    let renders = 0;
    function Probe() {
      return <p data-testid="probe">{useSdrDockState() ?? 'none'}</p>;
    }
    // Counted with a Profiler: the hook is a useSyncExternalStore inside the
    // subtree, which a Profiler does count (docs/architecture/testing.md).
    render(<Profiler id="probe" onRender={() => { renders += 1; }}><Probe /></Profiler>);
    status(SDR_STATUS.RUNNING);
    expect(screen.getByTestId('probe')).toHaveTextContent('live');
    const before = renders;
    act(() => {
      for (let i = 0; i < 20; i += 1) eventBus.emit('sdrSettings', { sampleRate: 2_400_000 + i });
      for (let i = 0; i < 20; i += 1) eventBus.emit('sdrLevels', { A: { dbfs: -40 - i } });
      for (let i = 0; i < 5; i += 1) eventBus.emit('sdrVfos', { vfos: [{ id: 'A', freqHz: 145_500_000 + i }], activeVfoId: 'A' });
    });
    expect(renders - before).toBe(0);
    // Positive control: the counter moves on a real change.
    status(SDR_STATUS.ERROR, LOST);
    expect(screen.getByTestId('probe')).toHaveTextContent('lost');
    expect(renders - before).toBe(1);
  });

  it('is null on the server', async () => {
    const { renderToString } = await import('react-dom/server');
    function Probe() {
      return <p>{useSdrDockState() ?? 'none'}</p>;
    }
    // Streaming in the browser's store, yet the server render says no dock.
    const off = subscribe(() => {});
    eventBus.emit('sdrStatus', { status: SDR_STATUS.RUNNING, error: null, deviceInfo: null });
    expect(renderToString(<Probe />)).toContain('none');
    off();
  });
});
