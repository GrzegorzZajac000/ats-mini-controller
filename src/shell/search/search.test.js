import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import config from '@/const/config';
import { DEVICE_IDS, getDevice } from '@/devices/registry';
import useControllerSearch from '@/features/overlays/useControllerSearch';
import { useRouter } from '@/i18n/navigation';
import eibiService from '@/services/EibiService';
import { DEVICE_FAMILY_RTL_SDR, resetDeviceFamilyStore, setDeviceFamily } from '@/shell/deviceFamilyStore';
import { renderHookWithIntl, renderWithIntl } from '../../../tests/utils/render';
import SearchLauncher from './SearchLauncher';
import SearchPalette from './SearchPalette';
import {
  getSearchSources, getSearchTuneHandler, getSearchTuneOptions, registerSearchSource, setSearchTuneHandler,
} from './searchSources';

const STATIONS = [
  { station: 'Radio Romania Int.', freqKHz: 9420, freqHz: 9420000, mode: 'AM', language: 'English', target: 'Europe' },
  { station: 'Radio Romania Int.', freqKHz: 9420, freqHz: 9420000, mode: 'AM', language: 'French', target: 'Europe' },
  { station: 'Rádio Nacional da Amazônia', freqKHz: 11780, freqHz: 11780000, mode: 'AM', language: 'Portuguese' },
];

let cleanups = [];
beforeEach(() => {
  vi.spyOn(eibiService, 'peek').mockResolvedValue(STATIONS);
  useRouter().push.mockClear();
});
afterEach(() => {
  cleanups.forEach(fn => fn());
  cleanups = [];
});

async function openPalette() {
  const view = renderWithIntl(<SearchPalette open onClose={vi.fn()} />);
  const input = screen.getByRole('combobox', { name: 'Search pages and stations' });
  // The index arrives by dynamic import.
  await screen.findByRole('option', { name: /Guides/ });
  return { ...view, input };
}

const options = () => screen.getAllByRole('option');

describe('SearchLauncher', () => {
  it('Ctrl+K opens the palette; K alone is left to the radio', async () => {
    renderWithIntl(<SearchLauncher />);
    fireEvent.keyDown(window, { key: 'k' });
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    expect(await screen.findByRole('combobox', { name: 'Search pages and stations' })).toHaveFocus();
  });
});

describe('SearchPalette', () => {
  it('starts with actions and pages; the field keeps focus and points at the active option', async () => {
    const { input } = await openPalette();
    expect(input).toHaveFocus();
    expect(screen.getByRole('group', { name: 'Actions' })).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Pages' })).toBeInTheDocument();
    expect(input).toHaveAttribute('aria-activedescendant', options()[0].id);
    expect(options()[0]).toHaveAttribute('aria-selected', 'true');
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(input).toHaveAttribute('aria-activedescendant', options()[1].id);
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    expect(input).toHaveAttribute('aria-activedescendant', options().at(-1).id);
  });

  it('phones: a back button closes it and a clear button empties the field, back into it', async () => {
    const onClose = vi.fn();
    renderWithIntl(<SearchPalette open onClose={onClose} />);
    const input = screen.getByRole('combobox');
    await screen.findByRole('option', { name: /Guides/ });
    expect(screen.queryByRole('button', { name: 'Clear the search' })).not.toBeInTheDocument();
    await act(async () => fireEvent.change(input, { target: { value: 'voice' } }));
    fireEvent.click(screen.getByRole('button', { name: 'Clear the search' }));
    expect(input).toHaveValue('');
    expect(input).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: 'Close search' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('ranks pages and guides, announces the count and opens the choice', async () => {
    const onClose = vi.fn();
    renderWithIntl(<SearchPalette open onClose={onClose} />);
    const input = screen.getByRole('combobox');
    await screen.findByRole('option', { name: /Guides/ });
    await act(async () => fireEvent.change(input, { target: { value: 'resources' } }));
    expect(options()[0]).toHaveTextContent('Resources');
    expect(screen.getByRole('status')).toHaveTextContent(/\d+ results?/);
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onClose).toHaveBeenCalled();
    await waitFor(() => expect(useRouter().push).toHaveBeenCalledWith('/resources'));
  });

  it('with RTL-SDR selected the ATS firmware installer page is not offered (its URL still works); with the ATS Mini it is', async () => {
    const { input } = await openPalette();
    const pages = () => within(screen.getByRole('group', { name: 'Pages' })).queryAllByRole('option').map(o => o.textContent);
    await act(async () => fireEvent.change(input, { target: { value: 'firmware installer' } }));
    expect(pages().join('|')).toMatch(/Firmware installer/);
    act(() => setDeviceFamily(DEVICE_FAMILY_RTL_SDR));
    await act(async () => fireEvent.change(input, { target: { value: 'firmware installer ' } }));
    expect(screen.queryByRole('group', { name: 'Pages' }) ? pages().join('|') : '').not.toMatch(/Firmware installer/);
    act(() => resetDeviceFamilyStore());
  });

  it("the palette's ATS-only pages are navConfig's (kept apart so the lazy palette never imports an initial-load module)", async () => {
    const { familyOnlyHrefs } = await import('../navConfig');
    const { readFileSync } = await import('node:fs');
    const source = readFileSync('src/shell/search/SearchPalette.js', 'utf8');
    const listed = JSON.parse(/const ATS_ONLY_HREFS = (\[[^\]]*\]);/.exec(source)[1].replace(/'/g, '"'));
    expect(listed).toEqual(familyOnlyHrefs('rtlsdr'));
    expect(source).not.toMatch(/from '\.\.\/navConfig'/);
  });

  it('finds stations already on this device, one per frequency, whatever the accents', async () => {
    const { input } = await openPalette();
    await act(async () => fireEvent.change(input, { target: { value: 'amazonia' } }));
    const stations = screen.getByRole('group', { name: 'Stations (EiBi)' });
    expect(within(stations).getByRole('option')).toHaveTextContent('Rádio Nacional da Amazônia');
    await act(async () => fireEvent.change(input, { target: { value: 'romania' } }));
    expect(within(screen.getByRole('group', { name: 'Stations (EiBi)' })).getAllByRole('option')).toHaveLength(1);
    expect(eibiService.peek).toHaveBeenCalled();
  });

  it('a frequency offers Tune to; with the controller on screen it tunes, elsewhere it opens it', async () => {
    const tune = vi.fn();
    cleanups.push(setSearchTuneHandler(tune));
    const { input } = await openPalette();
    await act(async () => fireEvent.change(input, { target: { value: '9.42 MHz' } }));
    expect(options()[0]).toHaveTextContent(/^Tune to 9420 kHz/);
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(tune).toHaveBeenCalledWith(9420000, null));
    cleanups.pop()();

    await act(async () => fireEvent.change(input, { target: { value: '103.9' } }));
    expect(options()[0]).toHaveTextContent(/Tune to .*FM/);
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(useRouter().push).toHaveBeenCalledWith('/?f=103900&mode=FM'));
  });

  it('a registered parse and describe make the frequency row; the handler gets what parse returned', async () => {
    const tune = vi.fn();
    const parse = query => (query === '2m calling' ? { freqHz: 145_500_000, mode: 'nfm', bandwidthHz: null } : null);
    cleanups.push(setSearchTuneHandler(tune, { parse, describe: entry => `Tune VFO A to ${entry.freqHz / 1e6} MHz` }));
    const { input } = await openPalette();
    await act(async () => fireEvent.change(input, { target: { value: '2m calling' } }));
    const frequency = screen.getByRole('group', { name: 'Frequency' });
    expect(within(frequency).getByRole('option')).toHaveTextContent(/^Tune VFO A to 145.5 MHz/);
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(tune).toHaveBeenCalledWith(145_500_000, 'nfm', { freqHz: 145_500_000, mode: 'nfm', bandwidthHz: null }));
    // The registered parse replaces the ATS one: "9420" is no frequency to it.
    await act(async () => fireEvent.change(input, { target: { value: '9420' } }));
    expect(screen.queryByRole('group', { name: 'Frequency' })).not.toBeInTheDocument();
  });

  it('a tuner registered while the palette is open shows at once (the SDR chunk arrives late)', async () => {
    const { input } = await openPalette();
    await act(async () => fireEvent.change(input, { target: { value: 'xyz' } }));
    expect(screen.queryByRole('group', { name: 'Frequency' })).not.toBeInTheDocument();
    act(() => { cleanups.push(setSearchTuneHandler(vi.fn(), { parse: () => ({ freqHz: 1 }), describe: () => 'Tune it' })); });
    expect(within(screen.getByRole('group', { name: 'Frequency' })).getByRole('option')).toHaveTextContent('Tune it');
    act(() => { cleanups.pop()(); });
    expect(screen.queryByRole('group', { name: 'Frequency' })).not.toBeInTheDocument();
  });

  describe('with RTL-SDR selected', () => {
    beforeEach(() => setDeviceFamily(DEVICE_FAMILY_RTL_SDR));
    afterEach(() => {
      resetDeviceFamilyStore();
      localStorage.removeItem(config.sdr.familyStorageKey);
    });

    it('and nothing registered (a content page), a number offers no "Tune to" and a station opens the controller', async () => {
      const { input } = await openPalette();
      await act(async () => fireEvent.change(input, { target: { value: '9.42 MHz' } }));
      expect(screen.queryByRole('group', { name: 'Frequency' })).not.toBeInTheDocument();
      expect(screen.queryByText(/^Tune to/)).not.toBeInTheDocument();
      await act(async () => fireEvent.change(input, { target: { value: 'romania' } }));
      fireEvent.keyDown(input, { key: 'Enter' });
      // Not /?f=9420: that link is an ATS share config.
      await waitFor(() => expect(useRouter().push).toHaveBeenCalledWith('/'));
    });

    it('a registered tuner still tunes, and gets a station with the schedule’s mode', async () => {
      const tune = vi.fn();
      cleanups.push(setSearchTuneHandler(tune, { parse: () => null, describe: () => '' }));
      const { input } = await openPalette();
      await act(async () => fireEvent.change(input, { target: { value: 'romania' } }));
      fireEvent.keyDown(input, { key: 'Enter' });
      await waitFor(() => expect(tune).toHaveBeenCalledWith(9420000, 'AM'));
      expect(useRouter().push).not.toHaveBeenCalled();
    });
  });

  it('a registered bookmarks source shows in its own group, between Memory and Stations', async () => {
    const onSelect = vi.fn();
    cleanups.push(registerSearchSource('test:memory', {
      group: 'memory', order: 2, items: [{ id: 'slot:1', title: 'Romania slot', keywords: ['9420'], onSelect: vi.fn() }],
    }));
    cleanups.push(registerSearchSource('test:bookmarks', {
      group: 'bookmarks', order: 3, items: [{ id: 'bm:1', title: 'Romania marine net', subtitle: '9.420 MHz · USB', onSelect }],
    }));
    const { input } = await openPalette();
    await act(async () => fireEvent.change(input, { target: { value: 'romania' } }));
    const names = screen.getAllByRole('group').map(group => group.getAttribute('aria-labelledby')).map(id => document.getElementById(id).textContent);
    expect(names.slice(names.indexOf('Memory'), names.indexOf('Stations (EiBi)') + 1)).toEqual(['Memory', 'Bookmarks', 'Stations (EiBi)']);
    fireEvent.click(within(screen.getByRole('group', { name: 'Bookmarks' })).getByRole('option', { name: /Romania marine net/ }));
    await waitFor(() => expect(onSelect).toHaveBeenCalled());
  });

  it('a registered action that replaces a shell action takes its place (one "Keyboard shortcuts", the page’s)', async () => {
    const onSelect = vi.fn();
    cleanups.push(registerSearchSource('test:actions', {
      group: 'actions', order: 1, items: [{ id: 'page:shortcuts', title: 'Keyboard shortcuts', replaces: 'shell:shortcuts', onSelect }],
    }));
    const { input } = await openPalette();
    await act(async () => fireEvent.change(input, { target: { value: 'keyboard' } }));
    const actions = screen.getByRole('group', { name: 'Actions' });
    expect(within(actions).getAllByRole('option', { name: /Keyboard shortcuts/ })).toHaveLength(1);
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(onSelect).toHaveBeenCalled());
  });

  it('shows what the page registered (the controller’s memory slots) and runs its action', async () => {
    const onSelect = vi.fn();
    cleanups.push(registerSearchSource('test:memory', {
      group: 'memory', order: 2, items: [{ id: 'slot:7', title: 'Radio Australia', subtitle: '#07 · 9 580 kHz · 31M · AM', keywords: ['9580'], onSelect }],
    }));
    const { input } = await openPalette();
    await act(async () => fireEvent.change(input, { target: { value: '9580' } }));
    const memory = screen.getByRole('group', { name: 'Memory' });
    fireEvent.click(within(memory).getByRole('option', { name: /Radio Australia/ }));
    await waitFor(() => expect(onSelect).toHaveBeenCalled());
  });

  it('says when nothing matches', async () => {
    const { input } = await openPalette();
    await act(async () => fireEvent.change(input, { target: { value: 'zzqx' } }));
    expect(screen.queryAllByRole('option')).toHaveLength(0);
    expect(screen.getByText(/Nothing matches “zzqx”/)).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('No results');
    expect(input).not.toHaveAttribute('aria-activedescendant');
  });
});

describe('useControllerSearch', () => {
  const official = getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL);
  const props = enabled => ({
    capabilities: official.resolveCapabilities(238),
    serial: { connected: true },
    memory: { memorySlots: [{ slotNumber: 1, frequency: 9420000, band: '31M', mode: 'AM' }], recallSlot: vi.fn() },
    tuning: { tuneToFreqHz: vi.fn() },
    showToast: vi.fn(),
    eibiStations: [],
    enabled,
  });

  it('registers the ATS tools, slots and tuner, and nothing at all when not enabled (a device with its own dashboard)', () => {
    const on = renderHookWithIntl(() => useControllerSearch(props(true)));
    expect(getSearchSources().map(source => source.group).sort()).toEqual(['actions', 'memory']);
    expect(getSearchSources().find(s => s.group === 'actions').items.map(item => item.title)).toContain('Cockpit view');
    expect(getSearchTuneHandler()).toBeTypeOf('function');
    on.unmount();
    expect(getSearchSources()).toEqual([]);
    expect(getSearchTuneHandler()).toBeNull();

    const off = renderHookWithIntl(() => useControllerSearch(props(false)));
    expect(getSearchSources()).toEqual([]);
    expect(getSearchTuneHandler()).toBeNull();
    expect(getSearchTuneOptions()).toBeNull();
    off.unmount();
  });
});
