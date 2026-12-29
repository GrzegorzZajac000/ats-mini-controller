/* Contract: ⌘K in RTL-SDR mode. The workspace registers the
 * palette's tuner (the SDR syntax: "145.5 MHz nfm", "7074k usb",
 * "162.4/12.5k"; titled "Tune VFO A to 145.500 MHz, NFM"), the bookmarks and
 * scenes ("Bookmarks" group) and the SDR tools (actions). Without a running
 * stick a tune says why and tunes nothing. The ATS controller's actions and
 * tuner are not registered round a dashboard of its own, its favourite
 * alerts poll nothing there, and the palette's chunk carries no SDR code. */
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import config from '@/const/config';
import NextOverlays from '@/features/overlays/NextOverlays';
import useSdrSearch from '@/features/sdr/useSdrSearch';
import { SdrProvider } from '@/features/sdr/SdrProvider/SdrProvider';
import { resetLostStore } from '@/features/sdr/useReconnectLost';
import { parseSdrQuery } from '@/functions/sdrFormat';
import { usePathname, useRouter } from '@/i18n/navigation';
import sdrService from '@/sdr/SdrService';
import { SDR_STATUS } from '@/sdr/status';
import eibiService from '@/services/EibiService';
import favoritesService from '@/services/FavoritesService';
import { DEVICE_FAMILY_RTL_SDR, resetDeviceFamilyStore, setDeviceFamily } from '@/shell/deviceFamilyStore';
import SearchPalette from '@/shell/search/SearchPalette';
import HelpMenu from '@/shell/HelpMenu/HelpMenu';
import MoreSheet from '@/shell/MoreSheet/MoreSheet';
import ShellDialogs from '@/shell/ShellDialogs/ShellDialogs';
import { getSearchSources, getSearchTuneHandler, getSearchTuneOptions } from '@/shell/search/searchSources';
import { DeviceContexts, makeDeviceControl, makeDeviceStatus, renderWithDevice } from '../utils/contexts';
import { renderWithIntl } from '../utils/render';
import { render } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import plGlobal from '@/i18n/messages/pl/index.js';
import plSdr from '@/i18n/messages/pl/sdr.js';
import { registerSearchSource } from '@/shell/search/searchSources';
import { resetRadioDockStore, setRadioDockPresent } from '@/shell/radioDockStore';

describe('parseSdrQuery: the SDR frequency syntax in the palette', () => {
  it.each([
    ['145.5', { freqHz: 145_500_000, bandwidthHz: null, mode: null }],
    ['145.5 MHz nfm', { freqHz: 145_500_000, bandwidthHz: null, mode: 'nfm' }],
    ['145.5MHz NFM', { freqHz: 145_500_000, bandwidthHz: null, mode: 'nfm' }],
    ['7074k usb', { freqHz: 7_074_000, bandwidthHz: null, mode: 'usb' }],
    ['7074 kHz CW-R', { freqHz: 7_074_000, bandwidthHz: null, mode: 'cwr' }],
    ['162.4/12.5k', { freqHz: 162_400_000, bandwidthHz: 12_500, mode: null }],
    ['162.4 MHz/12.5 kHz wfm', { freqHz: 162_400_000, bandwidthHz: 12_500, mode: 'wfm' }],
    ['1.09 GHz', { freqHz: 1_090_000_000, bandwidthHz: null, mode: null }],
    ['9,58 MHz', { freqHz: 9_580_000, bandwidthHz: null, mode: null }],
    ['  121.5 am ', { freqHz: 121_500_000, bandwidthHz: null, mode: 'am' }],
    // A bare number above 2000 cannot be MHz in range: kHz (ATS habit).
    ['9580', { freqHz: 9_580_000, bandwidthHz: null, mode: null }],
    ['9580 am', { freqHz: 9_580_000, bandwidthHz: null, mode: 'am' }],
    ['9580/6k', { freqHz: 9_580_000, bandwidthHz: 6_000, mode: null }],
    ['2000', { freqHz: 2_000_000_000, bandwidthHz: null, mode: null }],
    // "fm": broadcast FM from 76 MHz up, narrow FM below.
    ['98.8 fm', { freqHz: 98_800_000, bandwidthHz: null, mode: 'wfm' }],
    ['76 FM', { freqHz: 76_000_000, bandwidthHz: null, mode: 'wfm' }],
    ['27.185 fm', { freqHz: 27_185_000, bandwidthHz: null, mode: 'nfm' }],
  ])('%j', (query, expected) => {
    expect(parseSdrQuery(query)).toEqual(expected);
  });

  it.each(['', 'radio', 'nfm', 'marine 16', '145.5 MHz MHz', '145.5 xyz', '145.5 nfm usb', '2.5 GHz', '162.4/900k', '-5',
    // Too little to be a frequency in a search: under 1 kHz, or one digit ("2m" is the band).
    '0', '5', '2m', '7 nfm', '0.5k', '999hz'])('%j is no frequency', query => {
    expect(parseSdrQuery(query)).toBeNull();
  });
});

// --- the workspace's registration -------------------------------------------

const STATIONS = [{ station: 'Radio Romania Int.', freqKHz: 9420, freqHz: 9420000, mode: 'AM', language: 'English' }];
const MARINE = {
  id: 'bm-marine', kind: 'frequency', name: 'Marine 16', freqHz: 156_800_000, mode: 'nfm', bandwidthHz: 12_500, squelchDb: null,
  group: 'Marine', tags: ['distress'], colour: 'info', notes: '', showOnSpectrum: true, includeInScan: true,
};
const SCENE = {
  id: 'bm-scene', kind: 'scene', name: 'Two VFOs', freqHz: 145_000_000, mode: null, bandwidthHz: null, squelchDb: null,
  group: 'Favourites', tags: [], colour: 'accent', notes: '', showOnSpectrum: false, includeInScan: false,
  scene: { centerHz: 145_000_000, sampleRate: 2_400_000, decimation: 1, activeVfo: 0, vfos: [{ freqHz: 145_500_000, mode: 'nfm' }, { freqHz: 145_600_000, mode: 'nfm' }] },
};

function Host() {
  useSdrSearch();
  return null;
}

async function openWith(control = makeDeviceControl()) {
  const view = renderWithDevice(<><Host /><SearchPalette open onClose={vi.fn()} /></>, { wrapper: SdrProvider, control });
  const input = screen.getByRole('combobox', { name: 'Search pages and stations' });
  await screen.findByRole('option', { name: /Guides/ });
  const type = value => act(async () => fireEvent.change(input, { target: { value } }));
  return { ...view, input, type };
}

const group = name => screen.getByRole('group', { name });
const optionTitles = name => within(group(name)).getAllByRole('option').map(option => option.querySelector('span > span').textContent);

describe('useSdrSearch', () => {
  const saved = {
    status: sdrService.status,
    error: sdrService.error,
    vfos: JSON.parse(JSON.stringify(sdrService.vfos)),
    active: sdrService.activeVfoId,
    bookmarks: sdrService.bookmarks.map(b => ({ ...b })),
    recentTunes: sdrService.recentTunes.map(r => ({ ...r })),
    profileRecent: sdrService.profiles.recentTunes,
  };
  const running = () => { sdrService.status = SDR_STATUS.RUNNING; };
  beforeEach(() => {
    vi.spyOn(eibiService, 'peek').mockResolvedValue(STATIONS);
    useRouter().push.mockClear();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    resetLostStore();
    sdrService.status = saved.status;
    sdrService.error = saved.error;
    sdrService.vfos = JSON.parse(JSON.stringify(saved.vfos));
    sdrService.activeVfoId = saved.active;
    sdrService.bookmarks = saved.bookmarks.map(b => ({ ...b }));
    sdrService.recentTunes = saved.recentTunes.map(r => ({ ...r }));
    sdrService.profiles.recentTunes = saved.profileRecent;
  });

  it('registers a tuner with the SDR syntax and titles, and takes it all away on unmount', async () => {
    const { unmount } = renderWithDevice(<Host />, { wrapper: SdrProvider });
    const { parse, describe: title } = getSearchTuneOptions();
    expect(title(parse('145.5 MHz nfm'))).toBe('Tune VFO A to 145.500 MHz, NFM');
    expect(title(parse('145.8'))).toBe('Tune VFO A to 145.800 MHz');
    expect(title(parse('162.4/12.5k'))).toBe('Tune VFO A to 162.400 MHz, 12.5 kHz wide');
    expect(title(parse('162.4/12.5k nfm'))).toBe('Tune VFO A to 162.400 MHz, NFM, 12.5 kHz wide');
    // A frequency finer than 1 kHz is shown as typed, not rounded to the kHz.
    expect(title(parse('7074.5k usb'))).toBe('Tune VFO A to 7.0745 MHz, USB');
    unmount();
    expect(getSearchTuneHandler()).toBeNull();
    expect(getSearchSources()).toEqual([]);
  });

  it('a typed frequency tunes the active VFO with its mode, remembers it and closes a phone sheet', async () => {
    running();
    const tune = vi.spyOn(sdrService, 'tune');
    const setMode = vi.spyOn(sdrService, 'setVfoMode');
    const setWidth = vi.spyOn(sdrService, 'setVfoBandwidth');
    const remember = vi.spyOn(sdrService, 'rememberRecentTune');
    const started = vi.fn();
    const { input, type } = await openWith();
    eventBus.on('radio:tuneStarted', started);
    await type('7074k usb');
    expect(optionTitles('Frequency')).toEqual(['Tune VFO A to 7.074 MHz, USB']);
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(remember).toHaveBeenCalledWith(7_074_000, 'usb'));
    expect(tune).toHaveBeenCalledWith('A', 7_074_000);
    expect(setMode).toHaveBeenCalledWith('A', 'usb');
    expect(setWidth).not.toHaveBeenCalled();
    expect(started).toHaveBeenCalledWith({ freqHz: 7_074_000 });
    expect(sdrService.getActiveVfo()).toMatchObject({ freqHz: 7_074_000, mode: 'usb' });
  });

  it('a typed width sets the bandwidth after the tune; the same mode keeps the VFO’s own', async () => {
    running();
    const setMode = vi.spyOn(sdrService, 'setVfoMode');
    const setWidth = vi.spyOn(sdrService, 'setVfoBandwidth');
    const { input, type } = await openWith();
    await type('162.4/12.5k');
    expect(optionTitles('Frequency')).toEqual(['Tune VFO A to 162.400 MHz, 12.5 kHz wide']);
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(setWidth).toHaveBeenCalledWith('A', 12_500));
    expect(setMode).not.toHaveBeenCalled();
    expect(sdrService.getActiveVfo()).toMatchObject({ freqHz: 162_400_000, bandwidth: 12_500 });
  });

  it('an EiBi station tunes in the schedule’s mode and is not a typed tune', async () => {
    running();
    const remember = vi.spyOn(sdrService, 'rememberRecentTune');
    const { input, type } = await openWith();
    await type('romania');
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(sdrService.getActiveVfo()).toMatchObject({ freqHz: 9_420_000, mode: 'am' }));
    expect(remember).not.toHaveBeenCalled();
    expect(useRouter().push).not.toHaveBeenCalled();
  });

  it('a refused tune says so once and leaves the VFO where it was', async () => {
    running();
    const control = makeDeviceControl();
    vi.spyOn(sdrService, 'tune').mockRejectedValue(new Error('usb'));
    const remember = vi.spyOn(sdrService, 'rememberRecentTune');
    const { input, type } = await openWith(control);
    await type('145.8');
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(control.toast.showToast).toHaveBeenCalledWith(
      'Could not tune VFO A to 145.800 MHz.', 'warning', 6000, null, { live: 'polite' },
    ));
    expect(remember).not.toHaveBeenCalled();
  });

  it.each([
    ['without a stick', () => {}, 'Connect the receiver to tune from search.'],
    ['with the stick lost', () => Object.assign(sdrService, { status: SDR_STATUS.ERROR, error: { code: 'lost', at: '2026-10-15T10:00:00.000Z' } }), 'Reconnect the receiver to tune from search.'],
  ])('%s a frequency or a bookmark toasts why, politely, and tunes nothing', async (_, setUp, text) => {
    setUp();
    sdrService.bookmarks = [MARINE];
    const control = makeDeviceControl();
    const tune = vi.spyOn(sdrService, 'tune');
    const apply = vi.spyOn(sdrService, 'applyBookmark');
    const { input, type } = await openWith(control);
    await type('145.8 MHz');
    expect(optionTitles('Frequency')).toEqual(['Tune VFO A to 145.800 MHz']);
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(control.toast.showToast).toHaveBeenCalledWith(text, 'info', 6000, null, { live: 'polite' }));
    await type('marine');
    fireEvent.keyDown(input, { key: 'Enter' });
    await act(() => new Promise(requestAnimationFrame));
    expect(tune).not.toHaveBeenCalled();
    expect(apply).not.toHaveBeenCalled();
  });

  it('lists bookmarks and scenes in the Bookmarks group; a bookmark tunes through applyBookmark', async () => {
    running();
    sdrService.bookmarks = [MARINE, SCENE];
    const apply = vi.spyOn(sdrService, 'applyBookmark').mockResolvedValue(true);
    const started = vi.fn();
    const { input, type } = await openWith();
    eventBus.on('radio:tuneStarted', started);
    await type('marine');
    const bookmarks = group('Bookmarks');
    expect(within(bookmarks).getByRole('option', { name: /Marine 16/ })).toHaveTextContent('156.800 MHz · NFM · 12.5 kHz · Marine');
    // Found by the frequency and the tag as well as the name.
    await type('156.8');
    expect(optionTitles('Bookmarks')).toEqual(['Marine 16']);
    await type('distress');
    expect(optionTitles('Bookmarks')).toEqual(['Marine 16']);
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(apply).toHaveBeenCalledWith('bm-marine'));
    expect(started).toHaveBeenCalledWith({ freqHz: 156_800_000 });
    await type('two');
    expect(within(group('Bookmarks')).getByRole('option', { name: /Two VFOs/ })).toHaveTextContent('Scene · 2 VFOs');
  });

  it('a scene applies through applyScene: a success is said politely, a refusal with its reason', async () => {
    running();
    sdrService.bookmarks = [SCENE];
    const control = makeDeviceControl();
    const apply = vi.spyOn(sdrService, 'applyScene')
      .mockResolvedValueOnce({ ok: false, reason: 'busy' })
      .mockResolvedValueOnce({ ok: true });
    const { input, type } = await openWith(control);
    await type('two vfos');
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(control.toast.showToast).toHaveBeenCalledWith(
      'Scene Two VFOs not applied: the receiver is busy (a measurement, a test or another scene). Try again in a moment.',
      'warning', 6000, null, { live: 'polite' },
    ));
    expect(apply).toHaveBeenCalledWith('bm-scene');
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(control.toast.showToast).toHaveBeenCalledWith(
      'Scene Two VFOs applied: 2 VFOs.', 'success', undefined, null, { live: 'polite' },
    ));
  });

  it('a scene without a streaming receiver says why and applies nothing', async () => {
    sdrService.bookmarks = [SCENE];
    const control = makeDeviceControl();
    const apply = vi.spyOn(sdrService, 'applyScene');
    const { input, type } = await openWith(control);
    await type('two vfos');
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(control.toast.showToast).toHaveBeenCalledWith(
      'Connect the receiver to apply a scene.', 'info', 6000, null, { live: 'polite' },
    ));
    expect(apply).not.toHaveBeenCalled();
  });

  it('the SDR tools are the actions, and no ATS ones; each asks for its surface', async () => {
    running();
    const heard = [];
    const events = ['sdrOpenSidePanel', 'sdrOpenSettings', 'sdrOpenOutput', 'sdrOpenTool', 'sdrOpenLogbook', 'sdrOpenShortcuts'];
    const { input, type } = await openWith();
    for (const name of events) eventBus.on(name, payload => heard.push([name, payload]));
    await type('');
    const shown = optionTitles('Actions');
    // Decoders right after Scanner; the group shows six,
    // so Logbook is found by typing (below).
    expect(shown.slice(0, 6)).toEqual(['Scanner', 'Decoders', 'Receiver settings', 'Recordings', 'Calibrate frequency', 'Device info and USB test']);
    const choose = async (query, title) => {
      await type(query);
      const option = within(group('Actions')).getByRole('option', { name: new RegExp(`^${title}`) });
      fireEvent.click(option);
      await act(() => new Promise(requestAnimationFrame));
    };
    await choose('scanner', 'Scanner');
    await choose('receiver settings', 'Receiver settings');
    await choose('recordings', 'Recordings');
    await choose('calibrate', 'Calibrate frequency');
    await choose('device info', 'Device info');
    await choose('logbook', 'Logbook');
    await type('keyboard');
    // One "Keyboard shortcuts": the SDR list's, not the site's ATS one.
    expect(within(group('Actions')).getAllByRole('option', { name: /Keyboard shortcuts/ })).toHaveLength(1);
    await choose('keyboard', 'Keyboard shortcuts');
    expect(heard).toEqual([
      ['sdrOpenSidePanel', { tab: 'scanner' }],
      ['sdrOpenSettings', {}],
      ['sdrOpenOutput', { tab: 'recordings' }],
      ['sdrOpenTool', { tool: 'calibrate' }],
      ['sdrOpenTool', { tool: 'deviceInfo' }],
      ['sdrOpenLogbook', undefined],
      ['sdrOpenShortcuts', undefined],
    ]);
    expect(input).toBeInTheDocument();
  });

  it('a Preferences action opens the preferences dialog', async () => {
    running();
    const heard = vi.fn();
    const { type } = await openWith();
    eventBus.on('sdrOpenPreferences', heard);
    await type('screen awake');
    fireEvent.click(within(group('Actions')).getByRole('option', { name: /^Preferences/ }));
    await act(() => new Promise(requestAnimationFrame));
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it('without the workspace grid, Scanner, settings, Recordings and the shortcuts say to connect first', async () => {
    const control = makeDeviceControl();
    const opened = vi.fn();
    const { type } = await openWith(control);
    eventBus.on('sdrOpenSidePanel', opened);
    await type('scanner');
    fireEvent.click(within(group('Actions')).getByRole('option', { name: /^Scanner/ }));
    await waitFor(() => expect(control.toast.showToast).toHaveBeenCalledWith('Connect the receiver first', 'info', 6000, null, { live: 'polite' }));
    expect(opened).not.toHaveBeenCalled();
  });
});

// --- the dock's registration on a content page ----------------------

describe('useSdrSearch({ scope: "dock" }): the palette on a content page with the SDR dock', () => {
  const saved = {
    status: sdrService.status,
    error: sdrService.error,
    vfos: JSON.parse(JSON.stringify(sdrService.vfos)),
    active: sdrService.activeVfoId,
    bookmarks: sdrService.bookmarks.map(b => ({ ...b })),
  };
  afterEach(() => {
    vi.restoreAllMocks();
    resetLostStore();
    sdrService.status = saved.status;
    sdrService.error = saved.error;
    sdrService.vfos = JSON.parse(JSON.stringify(saved.vfos));
    sdrService.activeVfoId = saved.active;
    sdrService.bookmarks = saved.bookmarks.map(b => ({ ...b }));
  });

  function DockHost({ push }) {
    useSdrSearch({ scope: 'dock', push });
    return null;
  }
  const actionIds = () => (getSearchSources().find(source => source.group === 'actions')?.items ?? []).map(item => item.id);
  const action = id => getSearchSources().find(source => source.group === 'actions').items.find(item => item.id === id);

  it('registers the tuner with the SDR syntax, titled in the page language (pl: decimal comma)', () => {
    render(
      <NextIntlClientProvider locale="pl" messages={{ ...plGlobal, ...plSdr }} timeZone="UTC">
        <DeviceContexts control={makeDeviceControl()}>
          <SdrProvider><DockHost push={vi.fn()} /></SdrProvider>
        </DeviceContexts>
      </NextIntlClientProvider>,
    );
    const { parse, describe: title } = getSearchTuneOptions();
    expect(title(parse('145,5 nfm'))).toBe('Dostrój VFO A do 145,500 MHz, NFM');
    expect(title(parse('145.5'))).toBe('Dostrój VFO A do 145,500 MHz');
    expect(getSearchTuneHandler()).toBeTypeOf('function');
  });

  it('a typed frequency tunes the active VFO and emits radio:tuneStarted, as in the workspace', async () => {
    sdrService.status = SDR_STATUS.RUNNING;
    const tune = vi.spyOn(sdrService, 'tune').mockResolvedValue(undefined);
    vi.spyOn(sdrService, 'setVfoMode').mockImplementation(() => {});
    const remember = vi.spyOn(sdrService, 'rememberRecentTune').mockImplementation(() => null);
    const started = vi.fn();
    eventBus.on('radio:tuneStarted', started);
    renderWithDevice(<DockHost push={vi.fn()} />, { wrapper: SdrProvider });
    const entry = getSearchTuneOptions().parse('145,5 nfm');
    await act(async () => getSearchTuneHandler()(entry.freqHz, entry.mode, entry));
    expect(tune).toHaveBeenCalledWith('A', 145_500_000);
    expect(started).toHaveBeenCalledWith({ freqHz: 145_500_000 });
    // Typed and tuned: offered again by the keypad's recent list.
    expect(remember).toHaveBeenCalledTimes(1);
    expect(remember.mock.calls[0][0]).toBe(145_500_000);
    expect(['nfm', sdrService.vfos[0].mode]).toContain(remember.mock.calls[0][1]);
    // A station is picked, not typed: never remembered.
    remember.mockClear();
    await act(async () => getSearchTuneHandler()(9_420_000, 'AM'));
    expect(tune).toHaveBeenLastCalledWith('A', 9_420_000);
    expect(remember).not.toHaveBeenCalled();
    eventBus.off('radio:tuneStarted', started);
  });

  it('offers bookmarks, scenes, "Open the receiver" and "Keyboard shortcuts", and no grid-bound tool', () => {
    sdrService.bookmarks = [MARINE, SCENE];
    renderWithDevice(<DockHost push={vi.fn()} />, { wrapper: SdrProvider });
    const bookmarks = getSearchSources().find(source => source.group === 'bookmarks');
    expect(bookmarks.items.map(item => item.id)).toEqual(['sdr-bookmark:bm-marine', 'sdr-bookmark:bm-scene']);
    expect(actionIds()).toEqual(['sdr-dock:open', 'sdr-tool:shortcuts']);
    for (const id of ['scanner', 'settings', 'recordings', 'preferences', 'calibrate', 'deviceInfo', 'logbook']) {
      expect(actionIds()).not.toContain(`sdr-tool:${id}`);
    }
    expect(action('sdr-dock:open').title).toBe('Open the receiver');
    expect(action('sdr-tool:shortcuts').title).toBe('Keyboard shortcuts');
  });

  it('"Open the receiver" pushes "/"; "Keyboard shortcuts" asks the dock for its list and replaces the site item', () => {
    const push = vi.fn();
    const asked = vi.fn();
    eventBus.on('sdrOpenShortcuts', asked);
    // Not streaming: the shortcuts list is the dock's, never grid-bound.
    sdrService.status = SDR_STATUS.ERROR;
    sdrService.error = { code: 'lost', at: '2026-10-24T10:00:00.000Z' };
    const { control } = renderWithDevice(<DockHost push={push} />, { wrapper: SdrProvider });
    act(() => action('sdr-dock:open').onSelect());
    expect(push).toHaveBeenCalledWith('/');
    expect(action('sdr-tool:shortcuts').replaces).toBe('shell:shortcuts');
    act(() => action('sdr-tool:shortcuts').onSelect());
    expect(asked).toHaveBeenCalledTimes(1);
    expect(control.toast.showToast).not.toHaveBeenCalled();
    eventBus.off('sdrOpenShortcuts', asked);
  });

  it('unmount removes only its own registrations', () => {
    const other = { group: 'pages', order: 0, items: [] };
    const release = registerSearchSource('other', other);
    const { unmount } = renderWithDevice(<DockHost push={vi.fn()} />, { wrapper: SdrProvider });
    expect(getSearchSources()).toContain(other);
    unmount();
    expect(getSearchSources()).toEqual([other]);
    expect(getSearchTuneHandler()).toBeNull();
    release();
  });
});

// --- the ATS overlays round the SDR dashboard --------------------------------

describe('NextOverlays round a dashboard of its own (RTL-SDR)', () => {
  let fetchSpy;
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'Date'] });
    fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify({ spots: [] }), { status: 200 }));
    vi.spyOn(favoritesService, 'init').mockResolvedValue();
    vi.spyOn(favoritesService, 'getAll').mockReturnValue([{ type: 'callsign', callsign: 'SP5ABC', key: 'callsign|SP5ABC' }]);
    vi.spyOn(eibiService, 'init').mockResolvedValue();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    resetDeviceFamilyStore();
    localStorage.removeItem(config.sdr.familyStorageKey);
  });

  const spotPolls = () => fetchSpy.mock.calls.map(([url]) => String(url)).filter(url => /\/api\/(pota|dxc)\b/.test(url));

  it('registers no ATS search and polls no spot feed for favourite alerts', () => {
    setDeviceFamily(DEVICE_FAMILY_RTL_SDR);
    renderWithDevice(<NextOverlays />, { status: makeDeviceStatus({ deviceId: 'rtlsdr' }) });
    act(() => { vi.advanceTimersByTime(10 * 60_000); });
    expect(getSearchSources()).toEqual([]);
    expect(getSearchTuneHandler()).toBeNull();
    expect(spotPolls()).toEqual([]);
  });

  it('a family switch at runtime swaps the registrations, and leaves nothing of the other behind', () => {
    const control = makeDeviceControl();
    const page = sdr => (
      <DeviceContexts status={makeDeviceStatus({ deviceId: sdr ? 'rtlsdr' : undefined })} control={control}>
        <SdrProvider>
          <NextOverlays />
          {sdr && <Host />}
        </SdrProvider>
      </DeviceContexts>
    );
    const ids = () => getSearchSources().flatMap(source => source.items.map(item => item.id));
    const { rerender } = renderWithIntl(page(false));
    expect(ids()).toContain('tool:cockpit');
    expect(getSearchTuneHandler()).toBeTypeOf('function');
    expect(getSearchTuneOptions()).toBeNull();

    act(() => setDeviceFamily(DEVICE_FAMILY_RTL_SDR));
    rerender(page(true));
    expect(ids().length).toBeGreaterThan(0);
    expect(ids().every(id => id.startsWith('sdr-'))).toBe(true);
    // The SDR syntax with the source's top: the RTL stick's 1766 MHz.
    expect(getSearchTuneOptions()?.parse('145.5 MHz nfm')).toEqual(parseSdrQuery('145.5 MHz nfm'));
    expect(getSearchTuneOptions()?.parse('1800 MHz')).toBeNull();

    act(() => setDeviceFamily('ats'));
    rerender(page(false));
    expect(ids()).toContain('tool:cockpit');
    expect(ids().filter(id => id.startsWith('sdr-'))).toEqual([]);
    expect(getSearchTuneHandler()).toBeTypeOf('function');
    expect(getSearchTuneOptions()).toBeNull();
  });

  it('the ATS controller keeps both (the control case)', () => {
    renderWithDevice(<NextOverlays />, { status: makeDeviceStatus() });
    act(() => { vi.advanceTimersByTime(10 * 60_000); });
    expect(getSearchSources().map(source => source.group)).toContain('actions');
    expect(getSearchTuneHandler()).toBeTypeOf('function');
    expect(spotPolls().length).toBeGreaterThan(0);
  });
});

// --- the palette's chunk ------------------------------------------------------
//
// The palette loads on the first ⌘K (SearchLauncher's ssr:false dynamic()):
// its chunk is every file it reaches. The SDR parser, titles and actions come
// with the workspace's registration, so that chunk reaches no file of
// src/sdr/ or src/features/sdr/ and not the SDR formatter either. The same
// resolver as tests/unit/sdrLazyService.test.js, here with every import form
// counted (the palette's own lazy loads would land in its chunk group too).

const ROOT = process.cwd();
const read = rel => readFileSync(path.join(ROOT, rel), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');
const specsOf = source => [
  ...[...source.matchAll(/(?:^|[\s;}])(?:import|export)\s[^'"`;]*?from\s*['"]([^'"]+)['"]/g)].map(m => m[1]),
  ...[...source.matchAll(/(?:^|[\s;}])import\s*['"]([^'"]+)['"]/g)].map(m => m[1]),
  ...[...source.matchAll(/\bimport\(\s*['"]([^'"]+)['"]\s*\)/g)].map(m => m[1]),
];
const isFile = rel => { try { return statSync(path.join(ROOT, rel)).isFile(); } catch { return false; } };
const resolveSpec = (fromFile, spec) => {
  let base;
  if (spec.startsWith('@/')) base = path.join('src', spec.slice(2));
  else if (spec.startsWith('.')) base = path.join(path.dirname(fromFile), spec);
  else return null;
  return [base, `${base}.js`, path.join(base, 'index.js')].find(isFile) ?? base;
};
function reach(start) {
  const seen = new Set();
  const missing = [];
  const queue = [start];
  while (queue.length) {
    const file = queue.shift();
    if (seen.has(file)) continue;
    seen.add(file);
    for (const spec of specsOf(read(file))) {
      const target = resolveSpec(file, spec);
      if (!target || /\.(s?css|json)$/.test(target)) continue;
      if (!isFile(target)) { missing.push(`${file}: ${spec}`); continue; }
      if (!seen.has(target)) queue.push(target);
    }
  }
  return { files: [...seen], missing };
}

describe('the palette chunk carries no SDR code', () => {
  it('nothing SearchPalette.js reaches is under src/sdr/ or src/features/sdr/, nor the SDR formatter', () => {
    const { files, missing } = reach('src/shell/search/SearchPalette.js');
    expect(missing).toEqual([]);
    // The walk is live: it reaches the store, the ranker and the device family.
    expect(files).toEqual(expect.arrayContaining([
      'src/shell/search/searchSources.js', 'src/functions/search/rank.js', 'src/shell/deviceFamilyStore.js',
    ]));
    expect(files.filter(f => /^src\/(sdr|features\/sdr)\//.test(f) || f === 'src/functions/sdrFormat.js')).toEqual([]);
  });

  it('the walker sees a stray SDR import in any form', () => {
    const here = 'src/shell/search/SearchPalette.js';
    const probe = source => specsOf(source).map(spec => resolveSpec(here, spec));
    expect(probe("import { parseSdrQuery } from '@/functions/sdrFormat';")).toEqual(['src/functions/sdrFormat.js']);
    expect(probe("import x from '../../features/sdr/useSdrSearch';")).toEqual(['src/features/sdr/useSdrSearch.js']);
    expect(probe("const m = () => import('@/sdr/tuning');")).toEqual(['src/sdr/tuning.js']);
  });
});

// --- the site's "Keyboard shortcuts" in RTL-SDR mode ---------------------------
//
// The site's list is the ATS keys. With RTL-SDR selected, the Help menu and
// the More sheet open the workspace's own list on the controller page (while
// the workspace's grid, which owns that list, is there), and offer no item
// on a content page (the SDR list lives in the lazy sdr.js). The palette
// drops the site's item in that mode (the workspace registers its own).

describe('"Keyboard shortcuts" from the site chrome with RTL-SDR selected', () => {
  const savedStatus = { status: sdrService.status, error: sdrService.error };
  beforeEach(() => {
    localStorage.setItem('ats-mini-welcome-dismissed', 'true');
    vi.spyOn(eibiService, 'peek').mockResolvedValue([]);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    act(() => sdrService.setStatus(savedStatus.status, savedStatus.error));
    resetDeviceFamilyStore();
    localStorage.removeItem(config.sdr.familyStorageKey);
    vi.mocked(usePathname).mockReturnValue('/');
    resetRadioDockStore();
  });

  const helpItems = () => screen.queryAllByRole('button', { name: 'Keyboard shortcuts', hidden: true });

  it('ATS: the Help menu item opens the site list (unchanged)', () => {
    renderWithIntl(<><HelpMenu /><ShellDialogs /></>);
    expect(helpItems()).toHaveLength(1);
    act(() => eventBus.emit('shortcuts:open'));
    expect(screen.getByRole('heading', { name: 'Keyboard shortcuts', hidden: true }).closest('dialog')).toHaveAttribute('open');
  });

  it('the controller page with a streaming stick: the item opens the SDR list, never the ATS one', () => {
    setDeviceFamily(DEVICE_FAMILY_RTL_SDR);
    act(() => sdrService.setStatus(SDR_STATUS.RUNNING, null));
    const sdr = vi.fn();
    eventBus.on('sdrOpenShortcuts', sdr);
    renderWithIntl(<><HelpMenu /><ShellDialogs /></>);
    fireEvent.click(helpItems()[0]);
    expect(sdr).toHaveBeenCalledTimes(1);
    // Any other `shortcuts:open` (an older opener) goes the same way.
    act(() => eventBus.emit('shortcuts:open'));
    expect(sdr).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('heading', { name: 'Keyboard shortcuts', hidden: true }).closest('dialog')).not.toHaveAttribute('open');
  });

  it.each([
    ['a content page', '/guides', SDR_STATUS.RUNNING],
    ['the controller page without a stick', '/', SDR_STATUS.IDLE],
  ])('%s: no item in the Help menu or the More sheet, and nothing opens', (_, path, status) => {
    vi.mocked(usePathname).mockReturnValue(path);
    setDeviceFamily(DEVICE_FAMILY_RTL_SDR);
    act(() => sdrService.setStatus(status, null));
    const sdr = vi.fn();
    eventBus.on('sdrOpenShortcuts', sdr);
    renderWithIntl(<><HelpMenu /><MoreSheet open onClose={() => {}} /><ShellDialogs /></>);
    expect(helpItems()).toEqual([]);
    act(() => eventBus.emit('shortcuts:open'));
    // A content page asks for nothing; the controller page asks the
    // workspace's list, which is not there without a stick (no listener).
    expect(sdr).toHaveBeenCalledTimes(path === '/' ? 1 : 0);
    expect(screen.getByRole('heading', { name: 'Keyboard shortcuts', hidden: true }).closest('dialog')).not.toHaveAttribute('open');
  });

  it('a content page with the SDR dock: the item opens the dock\'s SDR list', () => {
    vi.mocked(usePathname).mockReturnValue('/guides');
    setDeviceFamily(DEVICE_FAMILY_RTL_SDR);
    act(() => sdrService.setStatus(SDR_STATUS.RUNNING, null));
    const sdr = vi.fn();
    eventBus.on('sdrOpenShortcuts', sdr);
    renderWithIntl(<><HelpMenu /><MoreSheet open onClose={() => {}} /><ShellDialogs /></>);
    // No dock yet (its chunk has not mounted): no item.
    expect(helpItems()).toEqual([]);
    act(() => setRadioDockPresent(true));
    expect(helpItems()).toHaveLength(2);
    fireEvent.click(helpItems()[0]);
    expect(sdr).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('heading', { name: 'Keyboard shortcuts', hidden: true }).closest('dialog')).not.toHaveAttribute('open');
    // The dock gone: no item again.
    act(() => setRadioDockPresent(false));
    expect(helpItems()).toEqual([]);
    eventBus.off('sdrOpenShortcuts', sdr);
  });

  it('ATS with an ATS dock on a content page: the site list, as before', () => {
    vi.mocked(usePathname).mockReturnValue('/guides');
    act(() => setRadioDockPresent(true));
    renderWithIntl(<><HelpMenu /><ShellDialogs /></>);
    expect(helpItems()).toHaveLength(1);
    fireEvent.click(helpItems()[0]);
    expect(screen.getByRole('heading', { name: 'Keyboard shortcuts', hidden: true }).closest('dialog')).toHaveAttribute('open');
  });

  it('the palette drops the site item on a content page', async () => {
    vi.mocked(usePathname).mockReturnValue('/guides');
    setDeviceFamily(DEVICE_FAMILY_RTL_SDR);
    renderWithIntl(<SearchPalette open onClose={vi.fn()} />);
    const input = screen.getByRole('combobox', { name: 'Search pages and stations' });
    await screen.findByRole('option', { name: /Guides/ });
    await act(async () => fireEvent.change(input, { target: { value: 'keyboard' } }));
    const actions = screen.queryByRole('group', { name: 'Actions' });
    expect(actions ? within(actions).queryAllByRole('option', { name: /Keyboard shortcuts/ }) : []).toEqual([]);
  });
});
