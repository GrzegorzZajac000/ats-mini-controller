/* Contract: the Stations tab's third source, Aviation.
 * Airports from OurAirports (the fixture built in memory, served through a
 * stubbed same-origin fetch), found by code, locator, "lat, lon", a name
 * near a place found, the browser's location (only on a press) or the saved
 * site location (read, never written). "Not for navigation" and the
 * attribution are always shown. Frequency rows tune in AM with the 8.33 /
 * 25 kHz rules, navaids tune too, Monitor sends an airport's frequencies to
 * the scanner (with Undo) or onto VFOs, the listed frequencies become the
 * spectrum's aviation labels while shown, results are announced once, and
 * rows are memoised by their fields. */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import sdrService from '@/sdr/SdrService';
import { resetAviationCache } from '@/sdr/aviation/load.js';
import { DATA_PATH } from '@/sdr/aviation/tiles.js';
import eibiService from '@/services/EibiService';
import { buildAviationData } from '../../../../../scripts/build-aviation-data.mjs';
import { renderWithDevice } from '../../../../../tests/utils/contexts';
import { getAviationLabels, resetAviationLabels as clearAviationLabels } from '../../stations/aviationLabels';
import { resetSdrEibi } from '../../stations/sdrEibi';
import { SdrProvider } from '../../SdrProvider/SdrProvider';
import SdrSidePanel from '../SdrSidePanel';
import { resetStationsTab } from './StationsTab';
import { resetStationsView } from './useStationsList';
import { airTuning, monitorEntries, toLocator, vfoFit, resetAviation } from './useAviation';

const renders = vi.hoisted(() => ({ byLabel: new Map() }));
vi.mock('@/ui/IconButton/IconButton', async importOriginal => {
  const actual = await importOriginal();
  const Real = actual.default;
  return {
    ...actual,
    default: function CountedIconButton(props) {
      if (typeof props.label === 'string' && props.label.startsWith('Tune to ')) {
        renders.byLabel.set(props.label, (renders.byLabel.get(props.label) ?? 0) + 1);
      }
      return <Real {...props} />;
    },
  };
});

const FIXTURE = path.resolve(__dirname, '../../../../../tests/fixtures/ourairports');
const read = name => readFileSync(path.join(FIXTURE, name), 'utf8');
const built = buildAviationData(
  { airports: read('airports.csv'), frequencies: read('airport-frequencies.csv'), navaids: read('navaids.csv') },
  { sourceDate: '2026-10-24' },
);
const FILES = new Map(built.files.map(f => [DATA_PATH + f.name, f.text]));

function Panel({ initialTab = 'stations' }) {
  const [tab, setTab] = useState(initialTab);
  const [open, setOpen] = useState(true);
  return (
    <>
      <button type="button" onClick={() => setTab('bookmarks')}>to bookmarks</button>
      <button type="button" onClick={() => setOpen(o => !o)}>toggle surface</button>
      <SdrSidePanel tab={tab} onTabChange={setTab} onCollapse={() => {}} open={open} />
    </>
  );
}
const renderPanel = () => renderWithDevice(<Panel />, { wrapper: SdrProvider });

const storageSnapshot = () => {
  const out = {};
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    out[key] = localStorage.getItem(key);
  }
  return out;
};

async function openAviation(user) {
  await user.click(await screen.findByRole('radio', { name: 'Aviation' }));
  return screen.findByRole('searchbox', { name: 'Airport, code, locator or lat, lon' });
}

async function find(user, text) {
  const field = await openAviation(user);
  await user.clear(field);
  await user.type(field, text);
  await user.click(screen.getByRole('button', { name: 'Find' }));
}

const airportHeadings = () => screen.getAllByRole('heading', { level: 3 }).filter(h => h.closest('[data-airport]'));

describe('Stations → Aviation', () => {
  const savedVfos = JSON.parse(JSON.stringify(sdrService.vfos));
  const savedActive = sdrService.activeVfoId;
  const savedScanner = JSON.parse(JSON.stringify(sdrService.settings.scanner));
  const savedScanStatus = sdrService.scanStatus;
  let fetchCalls;
  let failIndex;
  let failTiles;
  beforeEach(() => {
    resetSdrEibi();
    resetStationsView();
    resetStationsTab();
    resetAviation();
    resetAviationCache();
    clearAviationLabels();
    renders.byLabel.clear();
    localStorage.removeItem('ats-mini-location');
    vi.spyOn(eibiService, 'peek').mockResolvedValue([]);
    vi.spyOn(eibiService, 'peekMeta').mockResolvedValue(null);
    vi.spyOn(eibiService, 'init').mockResolvedValue();
    vi.spyOn(eibiService, 'refresh').mockResolvedValue();
    fetchCalls = [];
    failIndex = 0;
    failTiles = false;
    vi.stubGlobal('fetch', vi.fn(async url => {
      fetchCalls.push(url);
      if (url.endsWith('index.json') && failIndex > 0) {
        failIndex -= 1;
        throw new TypeError('offline');
      }
      if (failTiles && !url.endsWith('index.json')) return { ok: false, status: 503, json: async () => ({}) };
      const text = FILES.get(url);
      return text == null
        ? { ok: false, status: 404, json: async () => ({}) }
        : { ok: true, status: 200, json: async () => JSON.parse(text) };
    }));
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    resetStationsTab();
    resetAviation();
    clearAviationLabels();
    localStorage.removeItem('ats-mini-location');
    sdrService.vfos = JSON.parse(JSON.stringify(savedVfos));
    sdrService.activeVfoId = savedActive;
    sdrService.settings.scanner = JSON.parse(JSON.stringify(savedScanner));
    sdrService.scanStatus = savedScanStatus;
    sdrService.persistSettings();
  });

  it('the source has EiBi, Spots and Aviation; the notice and the attribution with its date are always shown', async () => {
    const { user } = renderPanel();
    const group = await screen.findByRole('radiogroup', { name: 'Source' });
    expect(within(group).getAllByRole('radio').map(r => r.textContent)).toEqual(['EiBi', 'Spots', 'Aviation']);
    expect(screen.queryByText('Not for navigation')).not.toBeInTheDocument();
    await openAviation(user);
    expect(screen.getByText('Not for navigation')).toBeVisible();
    await waitFor(() => expect(screen.getByText(/^Data: OurAirports \(public domain\), .*2026/)).toBeInTheDocument());
    // Nothing but the index until a query.
    expect(fetchCalls).toEqual([`${DATA_PATH}index.json`]);
  });

  it('EPWA lists that airport first, its frequencies, navaids, and says so once', async () => {
    const { user } = renderPanel();
    await find(user, 'epwa');
    await waitFor(() => expect(airportHeadings().length).toBeGreaterThan(1));
    expect(airportHeadings()[0]).toHaveTextContent('EPWA');
    expect(airportHeadings()[0]).toHaveTextContent('Warsaw Chopin Airport');
    const status = screen.getByTestId('sdr-aviation-status');
    expect(status).toHaveAttribute('role', 'status');
    expect(status).toHaveTextContent(`${airportHeadings().length} airports near EPWA`);
    // Every request named a tile, nothing finer.
    expect(fetchCalls.every(u => /\/data\/aviation\/v1\/(index|t-?\d+_-?\d+)\.json$/.test(u))).toBe(true);

    const epwa = airportHeadings()[0].closest('[data-airport]');
    const twr = within(epwa).getByRole('button', { name: 'Tune to EPWA TWR, channel 118.305, 8.33 kHz spacing' });
    const row = twr.closest('li');
    expect(row).toHaveTextContent('TWR');
    expect(row).toHaveTextContent('118.305');
    expect(row).toHaveTextContent('8.33');
    // OTHER rows show the label as published.
    expect(within(epwa).getByRole('button', { name: /^Tune to EPWA INF, channel 118\.775, 25 kHz spacing$/ })).toBeInTheDocument();
    expect(within(epwa).getByRole('button', { name: /^Tune to EPWA VOLMET/ })).toBeInTheDocument();

    const navaids = screen.getByRole('list', { name: 'Navaids nearby' });
    const war = within(navaids).getByRole('button', { name: 'Tune to WAR VOR-DME, 114.90 MHz' });
    expect(war.closest('li')).toHaveTextContent(/km/);

    // A re-render (settings published) says nothing new.
    const before = status.textContent;
    act(() => { eventBus.emit('sdrSettings', sdrService.snapshotSettings()); });
    expect(status.textContent).toBe(before);
  });

  it('a locator lists the nearest airports with distances in the page language', async () => {
    const { user } = renderPanel();
    await find(user, 'JO91');
    await waitFor(() => expect(screen.getByTestId('sdr-aviation-status')).toHaveTextContent('6 airports near JO91'));
    expect(airportHeadings()).toHaveLength(6);
    // JO91 centre (51.5 N, 19 E): Łódź is nearest.
    expect(airportHeadings()[0]).toHaveTextContent('EPLL');
    expect(airportHeadings()[0].closest('[data-airport]')).toHaveTextContent(/\d+ km · \d+°/);
  });

  it('nothing within 250 km is said, and nothing farther is listed', async () => {
    const { user } = renderPanel();
    await find(user, '0, -150');
    await waitFor(() => expect(screen.getByTestId('sdr-aviation-status')).toHaveTextContent('No airports near 0, -150'));
    expect(screen.queryAllByRole('heading', { level: 3 }).filter(h => h.closest('[data-airport]'))).toHaveLength(0);
  });

  it('an unparseable query is explained, and nothing is listed', async () => {
    const { user } = renderPanel();
    await find(user, '???');
    const field = screen.getByRole('searchbox', { name: 'Airport, code, locator or lat, lon' });
    await waitFor(() => expect(field).toHaveAttribute('aria-invalid', 'true'));
    expect(field).toHaveAccessibleDescription(/^Nothing found for “\?\?\?”/);
    expect(screen.getByTestId('sdr-aviation-status')).toHaveTextContent(/^Nothing found for “\?\?\?”/);
    expect(screen.queryAllByRole('heading', { level: 3 }).filter(h => h.closest('[data-airport]'))).toHaveLength(0);
  });

  it('Use my location asks the browser only on the press; a denial is said politely once; storage untouched', async () => {
    const getCurrentPosition = vi.fn();
    vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { geolocation: { getCurrentPosition } }));
    const stored = storageSnapshot();
    const { user } = renderPanel();
    await openAviation(user);
    expect(getCurrentPosition).not.toHaveBeenCalled();
    getCurrentPosition.mockImplementation((ok, fail) => fail({ code: 1, message: 'denied' }));
    await user.click(screen.getByRole('button', { name: 'Use my location' }));
    expect(getCurrentPosition).toHaveBeenCalledTimes(1);
    expect(getCurrentPosition.mock.calls[0][2]).toMatchObject({ maximumAge: 600_000 });
    expect(screen.getByTestId('sdr-aviation-status')).toHaveTextContent('Location access was denied.');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    getCurrentPosition.mockImplementation(ok => ok({ coords: { latitude: 52.1657, longitude: 20.9671 } }));
    await user.click(screen.getByRole('button', { name: 'Use my location' }));
    await waitFor(() => expect(screen.getByTestId('sdr-aviation-status')).toHaveTextContent('6 airports near your location'));
    expect(airportHeadings()[0]).toHaveTextContent('EPWA');
    expect(storageSnapshot()).toEqual(stored);
  });

  it('the saved location is offered only when the site has one, and is only read', async () => {
    const { user, unmount } = renderPanel();
    await openAviation(user);
    expect(screen.queryByRole('button', { name: /Use your saved location/ })).not.toBeInTheDocument();
    unmount();

    localStorage.setItem('ats-mini-location', JSON.stringify({ latitude: 50.08, longitude: 19.78, source: 'auto' }));
    const stored = storageSnapshot();
    const second = renderPanel();
    await openAviation(second.user);
    const saved = screen.getByRole('button', { name: 'Use your saved location (JO90VB)' });
    await second.user.click(saved);
    await waitFor(() => expect(screen.getByTestId('sdr-aviation-status')).toHaveTextContent('6 airports near your saved location'));
    expect(airportHeadings()[0]).toHaveTextContent('EPKK');
    expect(storageSnapshot()).toEqual(stored);
  });

  it('Tune sets AM, the width and the step of the channel spacing, says radio:tuneStarted, through the guard', async () => {
    const tune = vi.spyOn(sdrService, 'tune').mockResolvedValue();
    const started = vi.fn();
    eventBus.on('radio:tuneStarted', started);
    const { user, control } = renderPanel();
    await find(user, 'EPWA');
    const epwa = (await screen.findAllByRole('heading', { level: 3 }))[0].closest('[data-airport]');
    const id = sdrService.activeVfoId;
    await user.click(within(epwa).getByRole('button', { name: 'Tune to EPWA TWR, channel 118.305, 8.33 kHz spacing' }));
    await waitFor(() => expect(tune).toHaveBeenCalledWith(id, 118_300_000));
    await waitFor(() => expect(sdrService.vfos.find(v => v.id === id)).toMatchObject({ mode: 'am', bandwidth: 6000, stepHz: 8330 }));
    expect(started).toHaveBeenCalledWith({ freqHz: 118_300_000 });

    await user.click(within(epwa).getByRole('button', { name: /^Tune to EPWA INF/ }));
    await waitFor(() => expect(sdrService.vfos.find(v => v.id === id)).toMatchObject({ mode: 'am', bandwidth: 8000, stepHz: 25000 }));

    // A refused tune toasts (the guard) and changes no mode.
    tune.mockRejectedValueOnce(new Error('no'));
    sdrService.setVfoMode(id, 'nfm');
    await user.click(within(epwa).getByRole('button', { name: /^Tune to EPWA GND/ }));
    await waitFor(() => expect(control.toast.showToast).toHaveBeenCalled());
    expect(sdrService.vfos.find(v => v.id === id).mode).toBe('nfm');

    const navaids = screen.getByRole('list', { name: 'Navaids nearby' });
    await user.click(within(navaids).getByRole('button', { name: 'Tune to WAR VOR-DME, 114.90 MHz' }));
    await waitFor(() => expect(tune).toHaveBeenCalledWith(id, 114_900_000));
    await waitFor(() => expect(sdrService.vfos.find(v => v.id === id).mode).toBe('am'));
    eventBus.off('radio:tuneStarted', started);
  });

  it('Monitor → Scan: preset, list, source, start in that order, the Scanner tab, a toast whose Undo restores it all', async () => {
    const id = sdrService.activeVfoId;
    sdrService.setVfoMode(id, 'nfm');
    sdrService.settings.scanner = { ...sdrService.settings.scanner, source: 'range', list: [{ freqHz: 145_500_000, bandwidthHz: null }] };
    const applyPreset = vi.spyOn(sdrService, 'applyPreset');
    const setOption = vi.spyOn(sdrService, 'setScannerOption');
    const startScan = vi.spyOn(sdrService, 'startScan').mockResolvedValue({ ok: true });
    const stopScan = vi.spyOn(sdrService, 'stopScan');
    const opened = vi.fn();
    eventBus.on('sdrOpenSidePanel', opened);
    const { user, control } = renderPanel();
    await find(user, 'EPWA');
    const epwa = (await screen.findAllByRole('heading', { level: 3 }))[0].closest('[data-airport]');
    await user.click(within(epwa).getByRole('button', { name: 'Monitor EPWA' }));
    await user.click(within(epwa).getByRole('button', { name: /^Scan these frequencies/ }));
    await waitFor(() => expect(startScan).toHaveBeenCalledTimes(1));

    expect(applyPreset).toHaveBeenCalledWith('builtin:air', id);
    const list = setOption.mock.calls.find(c => c[0] === 'list')[1];
    expect(list[0]).toEqual({ freqHz: 118_300_000, bandwidthHz: 6000 });
    expect(list.map(e => e.freqHz)).toContain(118_775_000);
    expect(list.length).toBeLessThanOrEqual(24);
    expect(new Set(list.map(e => e.freqHz)).size).toBe(list.length);
    const order = [
      applyPreset.mock.invocationCallOrder[0],
      setOption.mock.invocationCallOrder[setOption.mock.calls.findIndex(c => c[0] === 'list')],
      setOption.mock.invocationCallOrder[setOption.mock.calls.findIndex(c => c[0] === 'source')],
      startScan.mock.invocationCallOrder[0],
    ];
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(setOption).toHaveBeenCalledWith('source', 'list');
    expect(opened).toHaveBeenCalledWith({ tab: 'scanner' });
    expect(sdrService.settings.scanner.source).toBe('list');

    const call = control.toast.showToast.mock.calls.find(c => /^Scanning \d+ frequencies of EPWA$/.test(c[0]));
    expect(call).toBeTruthy();
    expect(call[2]).toBe(8000);
    expect(call[3].label).toBe('Undo');
    act(() => { call[3].onClick(); });
    expect(stopScan).toHaveBeenCalled();
    expect(sdrService.settings.scanner.source).toBe('range');
    expect(sdrService.settings.scanner.list).toEqual([{ freqHz: 145_500_000, bandwidthHz: null }]);
    expect(startScan).toHaveBeenCalledTimes(1);
    eventBus.off('sdrOpenSidePanel', opened);
  });

  it('Monitor on an AM VFO applies no preset', async () => {
    sdrService.setVfoMode(sdrService.activeVfoId, 'am');
    const applyPreset = vi.spyOn(sdrService, 'applyPreset');
    vi.spyOn(sdrService, 'startScan').mockResolvedValue({ ok: true });
    const { user } = renderPanel();
    await find(user, 'EPWA');
    const epwa = (await screen.findAllByRole('heading', { level: 3 }))[0].closest('[data-airport]');
    await user.click(within(epwa).getByRole('button', { name: 'Monitor EPWA' }));
    await user.click(within(epwa).getByRole('button', { name: /^Scan these frequencies/ }));
    await waitFor(() => expect(sdrService.startScan).toHaveBeenCalled());
    expect(applyPreset).not.toHaveBeenCalled();
  });

  it('Monitor → Listen on VFOs: none fit, some fit, at the cap (aria-disabled with the reason)', async () => {
    vi.spyOn(sdrService, 'effectiveRate').mockReturnValue(1_800_000);
    const centre = vi.spyOn(sdrService, 'displayCentreHz').mockReturnValue(100_000_000);
    const { user } = renderPanel();
    await find(user, 'EPWA');
    const epwa = (await screen.findAllByRole('heading', { level: 3 }))[0].closest('[data-airport]');
    await user.click(within(epwa).getByRole('button', { name: 'Monitor EPWA' }));
    let listen = within(epwa).getByRole('button', { name: /^Listen on VFOs/ });
    expect(listen).toHaveAttribute('aria-disabled', 'true');
    expect(listen).toHaveAccessibleDescription(/These frequencies span 12\.82 MHz; the capture is 1\.35 MHz wide/);

    centre.mockReturnValue(121_750_000);
    act(() => { eventBus.emit('sdrSettings', sdrService.snapshotSettings()); });
    listen = within(epwa).getByRole('button', { name: /^Listen on VFOs/ });
    expect(listen).not.toHaveAttribute('aria-disabled');
    expect(listen).toHaveAccessibleName(/2 of \d+ fit; the rest are not added/);
    const count = sdrService.vfos.length;
    await user.click(listen);
    const added = sdrService.vfos.slice(count);
    expect(added.map(v => v.freqHz).sort()).toEqual([121_600_000, 121_900_000]);
    expect(added.every(v => v.mode === 'am' && v.bandwidth === 6000 && v.stepHz === 8330)).toBe(true);

    while (sdrService.vfos.length < 6) sdrService.addVfo(145_000_000, 'nfm');
    await user.click(within(epwa).getByRole('button', { name: 'Monitor EPWA' }));
    listen = within(epwa).getByRole('button', { name: /^Listen on VFOs/ });
    expect(listen).toHaveAttribute('aria-disabled', 'true');
    expect(listen).toHaveAccessibleDescription(/Already at 6 VFOs/);
  });

  it('the index that did not load is asked again for a code; still failing, the data failure is said, never "nothing found"', async () => {
    failIndex = 1;
    const first = renderPanel();
    await find(first.user, 'EPWA');
    // The mount's index failed; the press asked again and got it.
    await waitFor(() => expect(airportHeadings()[0]).toHaveTextContent('EPWA'));
    first.unmount();

    resetAviation();
    resetAviationCache();
    failIndex = 99;
    const second = renderPanel();
    await find(second.user, 'EPWA');
    const status = screen.getByTestId('sdr-aviation-status');
    await waitFor(() => expect(status).toHaveTextContent('The airport data did not load. Check the connection and try again.'));
    expect(status).not.toHaveTextContent(/Nothing found/);
  });

  it('a tile that did not load is said politely (4.1.3)', async () => {
    failTiles = true;
    const { user } = renderPanel();
    await find(user, 'JO91');
    await waitFor(() => expect(screen.getByTestId('sdr-aviation-status')).toHaveTextContent('The airport data did not load.'));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('Undo puts the VFO\'s demodulator back as it was before Monitor', async () => {
    const id = sdrService.activeVfoId;
    sdrService.setVfoMode(id, 'nfm', 12_500);
    sdrService.setVfoStep(id, 12_500);
    sdrService.setVfoSquelchEnabled(id, false);
    sdrService.setVfoSquelchDb(id, -71);
    const before = JSON.parse(JSON.stringify(sdrService.vfos.find(v => v.id === id)));
    vi.spyOn(sdrService, 'startScan').mockResolvedValue({ ok: true });
    const { user, control } = renderPanel();
    await find(user, 'EPWA');
    const epwa = (await screen.findAllByRole('heading', { level: 3 }))[0].closest('[data-airport]');
    await user.click(within(epwa).getByRole('button', { name: 'Monitor EPWA' }));
    await user.click(within(epwa).getByRole('button', { name: /^Scan these frequencies/ }));
    await waitFor(() => expect(sdrService.vfos.find(v => v.id === id)).toMatchObject({ mode: 'am', bandwidth: 6000, stepHz: 8330, squelchEnabled: false }));
    const call = control.toast.showToast.mock.calls.find(c => /^Scanning/.test(c[0]));
    act(() => { call[3].onClick(); });
    expect(sdrService.vfos.find(v => v.id === id)).toEqual(before);
  });

  it('a scan that was running is stopped before the plan changes, and Undo starts it again', async () => {
    sdrService.scanStatus = { ...savedScanStatus, state: 'sweeping' };
    const stopScan = vi.spyOn(sdrService, 'stopScan').mockReturnValue(true);
    const setOption = vi.spyOn(sdrService, 'setScannerOption');
    const startScan = vi.spyOn(sdrService, 'startScan').mockResolvedValue({ ok: true });
    const { user, control } = renderPanel();
    await find(user, 'EPWA');
    const epwa = (await screen.findAllByRole('heading', { level: 3 }))[0].closest('[data-airport]');
    await user.click(within(epwa).getByRole('button', { name: 'Monitor EPWA' }));
    await user.click(within(epwa).getByRole('button', { name: /^Scan these frequencies/ }));
    await waitFor(() => expect(startScan).toHaveBeenCalledTimes(1));
    expect(stopScan).toHaveBeenCalledTimes(1);
    expect(stopScan.mock.invocationCallOrder[0]).toBeLessThan(setOption.mock.invocationCallOrder[0]);
    const call = control.toast.showToast.mock.calls.find(c => /^Scanning/.test(c[0]));
    act(() => { call[3].onClick(); });
    expect(stopScan).toHaveBeenCalledTimes(2);
    expect(startScan).toHaveBeenCalledTimes(2);
    // The old plan is back before the restart.
    expect(startScan.mock.invocationCallOrder[1]).toBeGreaterThan(setOption.mock.invocationCallOrder.at(-1));
  });

  it('Listen on VFOs: room for fewer than fit is said, and no fit at the press is toasted', async () => {
    vi.spyOn(sdrService, 'effectiveRate').mockReturnValue(1_800_000);
    const centre = vi.spyOn(sdrService, 'displayCentreHz').mockReturnValue(121_750_000);
    while (sdrService.vfos.length < 5) sdrService.addVfo(145_000_000, 'nfm');
    const { user, control } = renderPanel();
    await find(user, 'EPWA');
    const epwa = (await screen.findAllByRole('heading', { level: 3 }))[0].closest('[data-airport]');
    await user.click(within(epwa).getByRole('button', { name: 'Monitor EPWA' }));
    const listen = within(epwa).getByRole('button', { name: /^Listen on VFOs/ });
    expect(listen).toHaveAccessibleName(/2 of \d+ fit, room for 1; the rest are not added/);
    // The capture moved since the list was drawn: nothing fits any more.
    centre.mockReturnValue(100_000_000);
    const count = sdrService.vfos.length;
    await user.click(listen);
    expect(sdrService.vfos).toHaveLength(count);
    expect(control.toast.showToast).toHaveBeenCalledWith(
      expect.stringMatching(/^These frequencies span 12\.82 MHz; the capture is 1\.35 MHz wide/), 'info', expect.any(Number), null, { live: 'polite' },
    );
  });

  it('a saved location without coordinates is not offered (null is not 0)', async () => {
    localStorage.setItem('ats-mini-location', JSON.stringify({ latitude: null, longitude: null }));
    const { user } = renderPanel();
    await openAviation(user);
    expect(screen.queryByRole('button', { name: /Use your saved location/ })).not.toBeInTheDocument();
  });

  it('labels are published while the switch is on, and cleared only by the switch', async () => {
    const { user } = renderPanel();
    await find(user, 'EPWA');
    await waitFor(() => expect(getAviationLabels().length).toBeGreaterThan(0));
    expect(getAviationLabels()).toContainEqual({ freqHz: 118_300_000, text: 'EPWA TWR', spacing: 8.33 });
    expect(getAviationLabels()).toContainEqual({ freqHz: 127_600_000, text: 'EPWA VOLMET', spacing: 25 });
    const published = getAviationLabels();

    await user.click(screen.getByRole('switch', { name: 'Show on the spectrum' }));
    expect(getAviationLabels()).toEqual([]);
    await user.click(screen.getByRole('switch', { name: 'Show on the spectrum' }));
    expect(getAviationLabels()).toEqual(published);

    // Another source, another tab, a hidden surface (a closed drawer or
    // sheet): the body goes, the labels stay, the same reference.
    await user.click(screen.getByRole('radio', { name: 'EiBi' }));
    expect(getAviationLabels()).toBe(published);
    await user.click(screen.getByRole('radio', { name: 'Aviation' }));
    await screen.findByRole('switch', { name: 'Show on the spectrum' });
    expect(getAviationLabels()).toBe(published);
    await waitFor(() => expect(airportHeadings()[0]).toHaveTextContent('EPWA'));
    expect(getAviationLabels()).toBe(published);

    fireEvent.click(screen.getByRole('button', { name: 'toggle surface' }));
    expect(screen.queryByRole('switch', { name: 'Show on the spectrum' })).not.toBeInTheDocument();
    expect(getAviationLabels()).toBe(published);
    fireEvent.click(screen.getByRole('button', { name: 'to bookmarks' }));
    expect(getAviationLabels()).toBe(published);
    // Nothing is fetched while it is hidden.
    const calls = fetchCalls.length;
    await act(async () => { await new Promise(r => setTimeout(r, 50)); });
    expect(fetchCalls).toHaveLength(calls);
  });

  it('a new result with no airports clears the labels', async () => {
    const { user } = renderPanel();
    await find(user, 'EPWA');
    await waitFor(() => expect(getAviationLabels().length).toBeGreaterThan(0));
    await find(user, '-60, -150');
    await waitFor(() => expect(getAviationLabels()).toEqual([]));
  });

  it('the switch turned off while shown stays off after a remount, and nothing is published', async () => {
    const { user } = renderPanel();
    await find(user, 'EPWA');
    await waitFor(() => expect(getAviationLabels().length).toBeGreaterThan(0));
    await user.click(screen.getByRole('switch', { name: 'Show on the spectrum' }));
    await user.click(screen.getByRole('radio', { name: 'EiBi' }));
    await user.click(screen.getByRole('radio', { name: 'Aviation' }));
    const sw = await screen.findByRole('switch', { name: 'Show on the spectrum' });
    expect(sw).not.toBeChecked();
    await waitFor(() => expect(airportHeadings()[0]).toHaveTextContent('EPWA'));
    expect(getAviationLabels()).toEqual([]);
  });

  it('rows are memoised by their fields: settings snapshots render none, a new query renders them', async () => {
    const { user } = renderPanel();
    await find(user, 'EPWA');
    await waitFor(() => expect([...renders.byLabel.keys()].some(l => l.startsWith('Tune to EPWA TWR'))).toBe(true));
    renders.byLabel.clear();
    for (let i = 0; i < 10; i++) {
      act(() => { eventBus.emit('sdrSettings', sdrService.snapshotSettings()); });
    }
    expect(renders.byLabel.size).toBe(0);
    // Positive control: another query renders rows.
    await find(user, 'EPKK');
    await waitFor(() => expect(renders.byLabel.size).toBeGreaterThan(0));
  });
});

describe('aviation helpers', () => {
  it('airTuning: AM, 6 kHz on 8.33, 8 kHz on 25 and literal, the step by spacing', () => {
    expect(airTuning({ hz: 132_008_333, spacing: 8.33 })).toEqual({ freqHz: 132_008_333, mode: 'am', bandwidth: 6000, stepHz: 8330 });
    expect(airTuning({ hz: 118_100_000, spacing: 25 })).toEqual({ freqHz: 118_100_000, mode: 'am', bandwidth: 8000, stepHz: 25000 });
    expect(airTuning({ hz: 131_120_000, spacing: null })).toEqual({ freqHz: 131_120_000, mode: 'am', bandwidth: 8000, stepHz: null });
  });

  it('monitorEntries: TWR GND APP DEP ATIS DEL first, each Hz once, at most 24, only tunable', () => {
    const f = (code, hz, spacing = 25) => ({ code, hz, spacing });
    const list = monitorEntries([f('OTHER', 130_000_000), f('CTAF', 122_800_000), f('DEL', 121_600_000), f('TWR', 118_300_000, 8.33), f('TWR', 118_300_000, 8.33), f('ATIS', 120_450_000)], 2e9);
    expect(list.map(e => e.freqHz)).toEqual([118_300_000, 120_450_000, 121_600_000, 130_000_000, 122_800_000]);
    expect(list[0]).toEqual({ freqHz: 118_300_000, bandwidthHz: 6000 });
    expect(monitorEntries(Array.from({ length: 40 }, (_, i) => f('APP', 118e6 + i * 25_000)), 2e9)).toHaveLength(24);
    expect(monitorEntries([f('TWR', 300e6)], 200e6)).toEqual([]);
  });

  it('vfoFit: the usable share of the rate around the centre', () => {
    const entries = [{ freqHz: 121_600_000, bandwidthHz: 6000 }, { freqHz: 121_900_000, bandwidthHz: 6000 }, { freqHz: 128_800_000, bandwidthHz: 6000 }];
    const fit = vfoFit(entries, { centreHz: 121_750_000, rateHz: 1_800_000, vfoCount: 5 });
    expect(fit.fitting.map(e => e.freqHz)).toEqual([121_600_000, 121_900_000]);
    expect(fit.add.map(e => e.freqHz)).toEqual([121_600_000]);
    expect(fit.room).toBe(1);
    expect(fit.widthHz).toBe(1_350_000);
    expect(fit.spanHz).toBe(7_200_000);
  });

  it('toLocator: six characters', () => {
    expect(toLocator(52.2297, 21.0122)).toBe('KO02MF');
    expect(toLocator(50.08, 19.78)).toBe('JO90VB');
  });
});
