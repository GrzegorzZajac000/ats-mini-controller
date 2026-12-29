import { screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import parseEibiLine from '@/functions/parseEibiLine';
import { EIBI_STATIONS } from '../../../e2e/fixtures/eibi.mjs';
import { TABLET_QUERY } from '@/hooks/useMediaQuery';
import { setMedia } from '../../../tests/setup/browserStubs';
import { renderHookWithIntl, renderWithIntl } from '../../../tests/utils/render';
import StationRow, { StationSubRow, useStationRowHeight } from './StationRow/StationRow';
import StationsPanel from './StationsPanel/StationsPanel';

const favorites = vi.hoisted(() => ({ keys: new Set(), toggle: vi.fn() }));
vi.mock('@/hooks/useFavorites', () => ({ default: () => ({ favorites: [], keys: favorites.keys, toggle: favorites.toggle }) }));
vi.mock('@/hooks/usePskLive', () => ({ default: () => ({ status: 'idle', spots: [] }) }));

const STATIONS = EIBI_STATIONS.map(parseEibiLine).filter(Boolean);
const eibi = (extra = {}) => ({ stations: STATIONS, meta: { publishDate: '20 Sep 2026', lastFetchedAt: Date.now() - 5 * 60_000 }, refreshing: false, refreshPhase: null, refreshPct: 0, error: null, refresh: vi.fn(), ...extra });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'], shouldAdvanceTime: true });
  vi.setSystemTime(new Date('2026-09-28T12:30:00Z'));
  favorites.keys = new Set();
  favorites.toggle.mockClear();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('StationRow', () => {
  it('names every action after the station; the favourite is a toggle', async () => {
    const onTune = vi.fn();
    const onSave = vi.fn();
    const { user } = renderWithIntl(
      <StationRow
        freq="9580" name="Radio Australia" meta="E · Pac · until 16:00" badge={{ tone: 'accent', label: 'On air' }}
        tuneLabel="Tune to Radio Australia, 9580 kHz AM" canTune onTune={onTune}
        save={{ label: 'Save Radio Australia to a memory slot', enabled: true, onSave }}
        favorite={{ name: 'Radio Australia', pressed: true, onToggle: () => {} }}
      />,
    );
    expect(screen.getByText('On air')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Favorite: Radio Australia' })).toHaveAttribute('aria-pressed', 'true');
    await user.click(screen.getByRole('button', { name: 'Save Radio Australia to a memory slot' }));
    await user.click(screen.getByRole('button', { name: 'Tune to Radio Australia, 9580 kHz AM' }));
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onTune).toHaveBeenCalledTimes(1);
  });

  it('row heights follow the layout: two lines narrow, one on a tablet; expanded groups cap at five', () => {
    const narrow = renderHookWithIntl(() => useStationRowHeight()).result.current;
    expect([narrow(), narrow(2), narrow(9)]).toEqual([80, 80 + 88 + 8, 80 + 220 + 8]);
    setMedia({ [TABLET_QUERY]: true });
    expect(renderHookWithIntl(() => useStationRowHeight()).result.current()).toBe(64);
  });

  it('a shared frequency expands into its stations, and says so', async () => {
    const onToggle = vi.fn();
    const props = { freq: '9420', name: 'ERT', meta: '', tuneLabel: 'Tune', canTune: true, onTune: () => {} };
    const { rerender, user } = renderWithIntl(<StationRow {...props} group={{ count: 2, expanded: false, onToggle }} />);
    const expand = screen.getByRole('button', { name: '2 stations' });
    expect(expand).toHaveAttribute('aria-expanded', 'false');
    await user.click(expand);
    expect(onToggle).toHaveBeenCalledTimes(1);
    rerender(
      <StationRow {...props} group={{ count: 2, expanded: true, onToggle }}>
        <StationSubRow name="ERT Foní" meta="GRC · Gr" onAir />
        <StationSubRow name="Other" meta="CYP · Gr" onAir={false} />
      </StationRow>,
    );
    const list = screen.getByRole('list', { name: 'Stations on 9420 kHz' });
    expect(expand).toHaveAttribute('aria-controls', list.id);
    expect(within(list).getAllByRole('listitem')).toHaveLength(2);
  });
});

describe('StationsPanel', () => {
  const panel = (props = {}) => (
    <StationsPanel eibi={eibi()} canTune canSave onTune={() => {}} onSave={() => {}} onOpenScanner={() => {}} currentBandName="" {...props} />
  );

  it('EiBi: on air now, with the time left and the count announced', () => {
    renderWithIntl(panel());
    expect(screen.getByRole('heading', { name: 'On air now' })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'EiBi' })).toBeChecked();
    expect(screen.getByRole('status')).toHaveTextContent('6 frequencies · 6 stations');
    const list = screen.getByRole('list', { name: 'EiBi stations' });
    const australia = within(list).getAllByRole('listitem').find(item => item.textContent.includes('Radio Australia'));
    expect(australia).toHaveTextContent(/On air/);
    expect(australia).toHaveTextContent(/until 16:00/);
  });

  it('EiBi: filters sit behind one disclosure that counts what is changed', async () => {
    const { user } = renderWithIntl(panel());
    const filters = screen.getByRole('button', { name: 'Filters' });
    expect(filters).toHaveAttribute('aria-expanded', 'false');
    await user.click(filters);
    await user.click(screen.getByRole('switch', { name: 'Currently on-air' }));
    expect(screen.getByRole('button', { name: 'Filters · 1' })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('switch', { name: 'Alerts for favorites' })).toBeInTheDocument();
  });

  it('EiBi: no data yet offers the download', async () => {
    const data = eibi({ stations: [], meta: null });
    const { user } = renderWithIntl(panel({ eibi: data }));
    await user.click(screen.getByRole('button', { name: 'Download now' }));
    expect(data.refresh).toHaveBeenCalledTimes(1);
  });

  it('POTA: the feed loads on selection and each spot tunes in the mode for its band', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      json: async () => ({ spots: [{ activator: 'K1ABC', reference: 'US-0001', park: 'Acadia', freqKHz: 14074, freqHz: 14074000, mode: 'FT8', spotTime: '2026-09-28T12:25:00' }] }),
    })));
    const onTune = vi.fn();
    const { user } = renderWithIntl(panel({ onTune }));
    await user.click(screen.getByRole('radio', { name: 'POTA' }));
    const row = await screen.findByText('K1ABC · US-0001');
    expect(row.closest('[role="listitem"]')).toHaveTextContent(/Acadia · 5 min ago/);
    await user.click(screen.getByRole('button', { name: 'Tune to K1ABC, 14074 kHz USB' }));
    expect(onTune).toHaveBeenCalledWith({ freqHz: 14074000, mode: 'USB' });
    expect(screen.getByRole('link', { name: /Parks on the Air/ })).toHaveAttribute('target', '_blank');
  });

  it('PSK: asks for a location before it can listen', async () => {
    const { user } = renderWithIntl(panel());
    await user.click(screen.getByRole('radio', { name: 'PSK' }));
    expect(screen.getByRole('button', { name: 'Auto-detect location' })).toBeInTheDocument();
  });
});
