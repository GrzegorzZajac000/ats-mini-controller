/* Contract: the side panel's Stations tab lists EiBi
 * stations on the air now (and starting within the hour) from this
 * browser's cache, downloads the schedule only on a press, tunes the active
 * VFO with EiBi's mode, offers Spots (the ATS POTA and DX Cluster
 * feeds, polled only while Spots shows) whose Tune tunes the active VFO
 * in the SDR mode for the spot (spotMode.js), says `radio:tuneStarted` on
 * every Tune (a phone sheet closes on it), and opens from anywhere on
 * `sdrOpenSidePanel`. */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import { utcMinuteOfDay } from '@/functions/isOnAirNow';
import sdrService, { SDR_STATUS } from '@/sdr/SdrService';
import eibiService from '@/services/EibiService';
import { renderWithDevice } from '../../../../tests/utils/contexts';
import { resetSdrEibi } from '../stations/sdrEibi';
import { sdrModeForSpot } from '../stations/spotMode';
import { SdrProvider } from '../SdrProvider/SdrProvider';
import SdrWorkspace from '../SdrWorkspace/SdrWorkspace';
import SdrSidePanel from './SdrSidePanel';
import { resetStationsTab } from './StationsTab/StationsTab';
import { resetStationsView } from './StationsTab/useStationsList';

// The PSK Reporter client (src/services/pskLiveClient.js, reached only
// through import()) as a fake: each connect is a session the test drives
// through the callbacks the feed handed it.
const psk = vi.hoisted(() => ({ sessions: [] }));
vi.mock('@/services/pskLiveClient', () => ({
  connectPskLive: options => {
    const session = { options, closed: false };
    session.close = () => { session.closed = true; };
    psk.sessions.push(session);
    return session;
  },
}));
const openSessions = () => psk.sessions.filter(s => !s.closed);

const record = (freqKHz, station, extra = {}) => ({
  freqKHz,
  freqHz: Math.round(freqKHz * 1000),
  startMin: -1,
  endMin: -1,
  days: '',
  itu: 'CAN',
  station,
  language: 'E',
  target: 'ENA',
  remarks: '',
  mode: 'AM',
  modeLabel: 'AM',
  ...extra,
});

const CFRX = record(6070, 'CFRX Toronto');
const ERT = record(9420, 'ERT Foní tis Elládas', { itu: 'GRC', language: 'Gr' });
// One that starts in 20 minutes (listed, "in 20 min") and one in three hours
// (not listed), relative to the minute the test starts in.
function timed() {
  const now = utcMinuteOfDay();
  return [
    record(11650, 'Radio Soon', { startMin: (now + 20) % 1440, endMin: (now + 80) % 1440 }),
    record(15400, 'Radio Later', { startMin: (now + 180) % 1440, endMin: (now + 240) % 1440 }),
  ];
}
const LATER_ONLY = () => timed()[1];
const DAY = 24 * 60 * 60 * 1000;
const META = { key: 'current', lastFetchedAt: Date.now() - 2 * DAY, publishDate: '20 Sep 2026' };

function Panel({ initialTab = 'stations' }) {
  const [tab, setTab] = useState(initialTab);
  return <SdrSidePanel tab={tab} onTabChange={setTab} onCollapse={() => {}} />;
}

const renderPanel = props => renderWithDevice(<Panel {...props} />, { wrapper: SdrProvider });

describe('the Stations tab', () => {
  const savedVfos = JSON.parse(JSON.stringify(sdrService.vfos));
  const savedActive = sdrService.activeVfoId;
  let peek;
  let refresh;
  beforeEach(() => {
    resetSdrEibi();
    resetStationsView();
    resetStationsTab();
    peek = vi.spyOn(eibiService, 'peek').mockResolvedValue([CFRX, ERT, ...timed()]);
    vi.spyOn(eibiService, 'peekMeta').mockResolvedValue(META);
    vi.spyOn(eibiService, 'init').mockResolvedValue();
    refresh = vi.spyOn(eibiService, 'refresh').mockResolvedValue();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    resetSdrEibi();
    resetStationsView();
    resetStationsTab();
    sdrService.vfos = JSON.parse(JSON.stringify(savedVfos));
    sdrService.activeVfoId = savedActive;
    sdrService.persistSettings();
  });

  it('no cache: the line, Download with its note, and nothing fetched until the press', async () => {
    peek.mockResolvedValue([]);
    vi.mocked(eibiService.peekMeta).mockResolvedValue(null);
    const { user } = renderPanel();
    expect(await screen.findByText('No EiBi schedule in this browser yet.')).toBeInTheDocument();
    expect(screen.getByText('About 1 MB from EiBi (eibispace.de) through this site, kept in this browser.')).toBeInTheDocument();
    expect(refresh).not.toHaveBeenCalled();
    expect(screen.getByRole('tab', { name: 'Stations' })).toBeInTheDocument();

    refresh.mockImplementation(() => new Promise(() => {}));
    const download = screen.getByRole('button', { name: 'Download the schedule' });
    await user.click(download);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledWith({ reason: 'manual' });
    const status = screen.getByRole('status');
    expect(status).toHaveTextContent('Downloading the schedule…');
    // What the press costs is the button's description.
    expect(download).toHaveAccessibleDescription('About 1 MB from EiBi (eibispace.de) through this site, kept in this browser.');
    // The button keeps focus while it works (loading, not disabled).
    expect(download).toHaveFocus();
    expect(download).toHaveAttribute('aria-busy', 'true');
  });

  it('a failed download says why, politely, and the button tries again', async () => {
    peek.mockResolvedValue([]);
    refresh.mockRejectedValue(new Error('EiBi proxy error: 502'));
    const { user } = renderPanel();
    await user.click(await screen.findByRole('button', { name: 'Download the schedule' }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('The schedule did not download: EiBi proxy error: 502'));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it('after a download the rows replace the empty state and focus moves to Update', async () => {
    peek.mockResolvedValue([]);
    const { user } = renderPanel();
    const download = await screen.findByRole('button', { name: 'Download the schedule' });
    peek.mockResolvedValue([CFRX]);
    await user.click(download);
    const update = await screen.findByRole('button', { name: 'Update' });
    await waitFor(() => expect(update).toHaveFocus());
    // The same polite line that said "Downloading…" says it worked, once.
    expect(screen.getByRole('status')).toHaveTextContent('Schedule downloaded: 1 entry.');
    expect(within(screen.getByRole('list', { name: 'On air now' })).getAllByRole('listitem')[0]).toHaveTextContent('CFRX Toronto');
  });

  it('lists what is on the air and what starts within the hour, by frequency, with words for the state', async () => {
    renderPanel();
    const list = await screen.findByRole('list', { name: 'On air now' });
    const rows = within(list).getAllByRole('listitem');
    expect(rows.map(r => within(r).getByText(/Radio|CFRX|ERT/).textContent)).toEqual([
      'CFRX Toronto', 'ERT Foní tis Elládas', 'Radio Soon',
    ]);
    expect(rows[0]).toHaveTextContent('6070');
    expect(within(rows[0]).getByText('CAN · E · 00:00–24:00')).toBeInTheDocument();
    expect(within(rows[0]).getByText('On air')).toBeInTheDocument();
    // 19 only if the minute turned between the fixture and the render.
    expect(within(rows[2]).getByText(/^in (19|20) min$/)).toBeInTheDocument();
    // The tab counts the rows listed.
    expect(screen.getByRole('tab', { name: 'Stations 3' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText(/^EiBi schedule, cached offline\. Updated 2 days ago\.$/)).toBeInTheDocument();
    expect(screen.getByText(/\d\d:\d\d/, { selector: 'time' })).toBeInTheDocument();
  });

  it('Update refreshes on the press only', async () => {
    const { user } = renderPanel();
    await screen.findByRole('list', { name: 'On air now' });
    expect(refresh).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Update' }));
    expect(refresh).toHaveBeenCalledWith({ reason: 'manual' });
  });

  it('"This band" with VFO A at 145.5 MHz is unavailable and says why', async () => {
    sdrService.getActiveVfo().freqHz = 145_500_000;
    const { user } = renderPanel();
    await screen.findByRole('list', { name: 'On air now' });
    const band = screen.getByRole('radio', { name: 'This band' });
    expect(band).toHaveAttribute('aria-disabled', 'true');
    expect(band).toHaveAccessibleDescription('This band needs a VFO on a broadcast band.');
    expect(screen.getByText('This band needs a VFO on a broadcast band.')).toBeVisible();
    await user.click(band);
    expect(band).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByRole('radio', { name: 'All' })).toHaveAttribute('aria-checked', 'true');
  });

  it('"This band" at 6.07 MHz lists the 49 m stations only; the choice survives a remount', async () => {
    sdrService.getActiveVfo().freqHz = 6_070_000;
    const { user, unmount } = renderPanel();
    await screen.findByRole('list', { name: 'On air now' });
    const band = screen.getByRole('radio', { name: 'This band' });
    expect(band).not.toHaveAttribute('aria-disabled');
    await user.click(band);
    expect(band).toHaveAttribute('aria-checked', 'true');
    let list = screen.getByRole('list', { name: 'On air now' });
    expect(within(list).getAllByRole('listitem').map(r => r.textContent)).toEqual([expect.stringContaining('CFRX Toronto')]);
    unmount();
    renderPanel();
    list = await screen.findByRole('list', { name: 'On air now' });
    expect(screen.getByRole('radio', { name: 'This band' })).toHaveAttribute('aria-checked', 'true');
    expect(within(list).getAllByRole('listitem')).toHaveLength(1);
  });

  it('"This band" chosen, then the VFO leaves the broadcast bands: the reason shows once, no second empty line', async () => {
    sdrService.getActiveVfo().freqHz = 6_070_000;
    const { user } = renderPanel();
    await screen.findByRole('list', { name: 'On air now' });
    await user.click(screen.getByRole('radio', { name: 'This band' }));
    act(() => {
      sdrService.getActiveVfo().freqHz = 145_500_000;
      sdrService.emitVfos();
    });
    expect(screen.getByRole('radio', { name: 'This band' })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getAllByText('This band needs a VFO on a broadcast band.')).toHaveLength(1);
    expect(screen.queryByRole('list', { name: 'On air now' })).not.toBeInTheDocument();
    expect(screen.queryByText('No station on air here now.')).not.toBeInTheDocument();
  });

  it('"In view" lists the stations inside the spectrum view only', async () => {
    const savedView = { ...sdrService.view };
    sdrService.view = { centerHz: 6_100_000, widthHz: 1_000_000 };
    try {
      const { user } = renderPanel();
      await screen.findByRole('list', { name: 'On air now' });
      await user.click(screen.getByRole('radio', { name: 'In view' }));
      expect(screen.getByRole('radio', { name: 'In view' })).toHaveAttribute('aria-checked', 'true');
      const rows = within(screen.getByRole('list', { name: 'On air now' })).getAllByRole('listitem');
      expect(rows.map(r => r.textContent)).toEqual([expect.stringContaining('CFRX Toronto')]);
      // The view moves (a pan, a zoom, a recentre): the list follows.
      act(() => {
        sdrService.view = { centerHz: 9_400_000, widthHz: 1_000_000 };
        eventBus.emit('sdrSettings', sdrService.snapshotSettings());
      });
      const moved = within(screen.getByRole('list', { name: 'On air now' })).getAllByRole('listitem');
      expect(moved.map(r => r.textContent)).toEqual([expect.stringContaining('ERT')]);
    } finally {
      sdrService.view = savedView;
    }
  });

  it('searches station names and frequencies', async () => {
    const { user } = renderPanel();
    await screen.findByRole('list', { name: 'On air now' });
    const search = screen.getByRole('searchbox', { name: 'Station, language, frequency' });
    await user.type(search, 'cfrx');
    await waitFor(() => expect(within(screen.getByRole('list', { name: 'On air now' })).getAllByRole('listitem')).toHaveLength(1));
    await user.clear(search);
    await user.type(search, '942');
    await waitFor(() => {
      const rows = within(screen.getByRole('list', { name: 'On air now' })).getAllByRole('listitem');
      expect(rows.map(r => r.textContent)).toEqual([expect.stringContaining('ERT')]);
    });
  });

  it('Tune tunes the active VFO, sets EiBi\'s mode and says the tune started, once', async () => {
    const tune = vi.spyOn(sdrService, 'tune').mockResolvedValue();
    const setMode = vi.spyOn(sdrService, 'setVfoMode').mockImplementation(() => {});
    const started = vi.fn();
    eventBus.on('radio:tuneStarted', started);
    const { user } = renderPanel();
    await user.click(await screen.findByRole('button', { name: 'Tune to CFRX Toronto, 6070 kHz' }));
    expect(tune).toHaveBeenCalledWith(sdrService.activeVfoId, 6_070_000);
    // Right after the tune is asked for, not when it lands.
    expect(started).toHaveBeenCalledTimes(1);
    expect(started).toHaveBeenCalledWith({ freqHz: 6_070_000 });
    await waitFor(() => expect(setMode).toHaveBeenCalledWith(sdrService.activeVfoId, 'am'));
  });

  it('a refused tune toasts politely and sets no mode', async () => {
    vi.spyOn(sdrService, 'tune').mockRejectedValue(new Error('PLL not locked'));
    const setMode = vi.spyOn(sdrService, 'setVfoMode').mockImplementation(() => {});
    const { control, user } = renderPanel();
    await user.click(await screen.findByRole('button', { name: 'Tune to CFRX Toronto, 6070 kHz' }));
    await waitFor(() => expect(control.toast.showToast).toHaveBeenCalledWith(
      `Could not tune VFO ${sdrService.activeVfoId} to 6.070 MHz.`, 'warning', 6000, null, { live: 'polite' },
    ));
    expect(setMode).not.toHaveBeenCalled();
  });

  it('a focused row that leaves the list hands focus to the nearest row, never to <body>', async () => {
    renderPanel();
    const list = await screen.findByRole('list', { name: 'On air now' });
    const tune = within(list).getByRole('button', { name: 'Tune to CFRX Toronto, 6070 kHz' });
    act(() => tune.focus());
    expect(tune).toHaveFocus();
    // The schedule changes under it (a download elsewhere): CFRX is gone.
    peek.mockResolvedValue([ERT]);
    await act(async () => { eventBus.emit('eibi:refreshDone', { count: 1 }); });
    await waitFor(() => expect(within(screen.getByRole('list', { name: 'On air now' })).getAllByRole('listitem')).toHaveLength(1));
    expect(screen.getByRole('button', { name: 'Tune to ERT Foní tis Elládas, 9420 kHz' })).toHaveFocus();
  });

  it('with no row left, focus goes to the search field', async () => {
    renderPanel();
    const list = await screen.findByRole('list', { name: 'On air now' });
    act(() => within(list).getByRole('button', { name: 'Tune to CFRX Toronto, 6070 kHz' }).focus());
    peek.mockResolvedValue([LATER_ONLY()]);
    await act(async () => { eventBus.emit('eibi:refreshDone', { count: 1 }); });
    await waitFor(() => expect(screen.getByText('No station on air here now.')).toBeInTheDocument());
    expect(screen.getByRole('searchbox', { name: 'Station, language, frequency' })).toHaveFocus();
  });

  it('focus that left the list for nowhere is not pulled back when its row goes later', async () => {
    renderPanel();
    const list = await screen.findByRole('list', { name: 'On air now' });
    const tune = within(list).getByRole('button', { name: 'Tune to CFRX Toronto, 6070 kHz' });
    act(() => tune.focus());
    act(() => tune.blur());
    peek.mockResolvedValue([ERT]);
    await act(async () => { eventBus.emit('eibi:refreshDone', { count: 1 }); });
    await waitFor(() => expect(within(screen.getByRole('list', { name: 'On air now' })).getAllByRole('listitem')).toHaveLength(1));
    expect(screen.getByRole('button', { name: 'Tune to ERT Foní tis Elládas, 9420 kHz' })).not.toHaveFocus();
    expect(document.activeElement).toBe(document.body);
  });

  it('Spots is a live choice: no pending reason, and EiBi is checked first', async () => {
    renderPanel();
    await screen.findByRole('list', { name: 'On air now' });
    const group = screen.getByRole('radiogroup', { name: 'Source' });
    const spots = within(group).getByRole('radio', { name: 'Spots' });
    expect(spots).not.toHaveAttribute('aria-disabled');
    expect(spots).not.toHaveAccessibleDescription('Arrives later in this delivery');
    expect(screen.queryByText('Arrives later in this delivery')).not.toBeInTheDocument();
    expect(document.getElementById('sdr-side-pending')).toBeNull();
    expect(within(group).getByRole('radio', { name: 'EiBi' })).toHaveAttribute('aria-checked', 'true');
    expect(spots).toHaveAttribute('aria-checked', 'false');
  });
});

// A POTA activation in the ATS stations spec's shape (/api/pota's `spots`).
const POTA_FT8 = { activator: 'K1ABC', reference: 'US-0001', park: 'Acadia', freqKHz: 7074, freqHz: 7_074_000, mode: 'FT8', spotTime: '2026-09-28T12:25:00' };
const POTA_CW = { activator: 'W2XYZ', reference: 'US-0002', park: 'Baxter', freqKHz: 14_062, freqHz: 14_062_000, mode: 'CW', spotTime: '2026-09-28T12:26:00' };
const DXC = { dx: 'JA1AAA', country: 'Japan', band: '20m', spotter: 'K9ZZZ', freqKHz: 14_200, freqHz: 14_200_000, mode: 'SSB', time: '2026-09-28T12:27:00Z' };

/**
 * fetch answering /api/pota and /api/dxc from `feeds` (url → spots, or a
 * function of how many went out; null is a failed answer). A request counts once it goes out: one
 * cancelled first never reaches the server. StrictMode (tests/utils/render.js)
 * mounts every effect twice, and the feed's clean-up aborts the first ask in
 * between, as it should; a production page asks once (stations.spec.mjs).
 */
function stubFeeds(feeds) {
  const sent = [];
  const fetchMock = vi.fn(async (input, init) => {
    const url = typeof input === 'string' ? input : input?.url;
    const answer = feeds[url];
    if (!answer) throw new Error(`Unmocked fetch in a unit test: ${url}`);
    await Promise.resolve();
    if (init?.signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
    sent.push(url);
    const count = sent.filter(u => u === url).length;
    const spots = typeof answer === 'function' ? answer(count) : answer;
    // null: the proxy answered with an error.
    if (spots === null) return { ok: false, json: async () => ({ error: 'upstream' }) };
    // A new array each time, as JSON parsing gives.
    return { ok: true, json: async () => ({ spots: [...spots] }) };
  });
  fetchMock.sent = sent;
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}
const requestsTo = (fetchMock, url) => fetchMock.sent.filter(u => u === url).length;

describe('Spots in the Stations tab', () => {
  const savedVfos = JSON.parse(JSON.stringify(sdrService.vfos));
  const savedActive = sdrService.activeVfoId;
  beforeEach(() => {
    resetSdrEibi();
    resetStationsView();
    resetStationsTab();
    vi.spyOn(eibiService, 'peek').mockResolvedValue([CFRX]);
    vi.spyOn(eibiService, 'peekMeta').mockResolvedValue(META);
    vi.spyOn(eibiService, 'init').mockResolvedValue();
    vi.spyOn(eibiService, 'refresh').mockResolvedValue();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    resetSdrEibi();
    resetStationsView();
    resetStationsTab();
    sdrService.vfos = JSON.parse(JSON.stringify(savedVfos));
    sdrService.activeVfoId = savedActive;
    sdrService.persistSettings();
  });

  it('asks for nothing until Spots is chosen; then POTA once, listed in the feed', async () => {
    const fetchMock = stubFeeds({ '/api/pota': [POTA_FT8] });
    const { user } = renderPanel();
    await screen.findByRole('list', { name: 'On air now' });
    expect(fetchMock).not.toHaveBeenCalled();
    await user.click(screen.getByRole('radio', { name: 'Spots' }));
    expect(screen.getByRole('radio', { name: 'Spots' })).toHaveAttribute('aria-checked', 'true');
    const feed = await screen.findByRole('list', { name: 'Live spots' });
    expect(within(feed).getAllByRole('listitem')).toHaveLength(1);
    expect(feed).toHaveTextContent('K1ABC · US-0001');
    expect(requestsTo(fetchMock, '/api/pota')).toBe(1);
    expect(requestsTo(fetchMock, '/api/dxc')).toBe(0);
    // The EiBi list and its controls give way to the feed.
    expect(screen.queryByRole('list', { name: 'On air now' })).not.toBeInTheDocument();
    expect(screen.queryByRole('searchbox', { name: 'Station, language, frequency' })).not.toBeInTheDocument();
    // The feed's own source choice, POTA first.
    const sources = screen.getByRole('radiogroup', { name: 'Spots source' });
    // PSK Reporter too (its client is a lazy module of its own).
    expect(within(sources).getAllByRole('radio').map(r => r.textContent)).toEqual(['POTA', 'DX Cluster', 'PSK']);
    expect(within(sources).getByRole('radio', { name: 'POTA' })).toHaveAttribute('aria-checked', 'true');
  });

  it('the tab\'s count is EiBi\'s: it goes while Spots shows and comes back with EiBi', async () => {
    stubFeeds({ '/api/pota': [POTA_FT8] });
    const { user } = renderPanel();
    await screen.findByRole('list', { name: 'On air now' });
    expect(screen.getByRole('tab', { name: 'Stations 1' })).toHaveAttribute('aria-selected', 'true');
    await user.click(screen.getByRole('radio', { name: 'Spots' }));
    await screen.findByRole('button', { name: 'Tune to K1ABC, 7074 kHz' });
    expect(screen.getByRole('tab', { name: 'Stations' })).toHaveAttribute('aria-selected', 'true');
    await user.click(screen.getByRole('radio', { name: 'EiBi' }));
    expect(screen.getByRole('tab', { name: 'Stations 1' })).toBeInTheDocument();
  });

  it('Spots remembered across a remount: the panel has no EiBi count from the first paint', async () => {
    stubFeeds({ '/api/pota': [POTA_FT8] });
    const { user, unmount } = renderPanel();
    await screen.findByRole('list', { name: 'On air now' });
    await user.click(screen.getByRole('radio', { name: 'Spots' }));
    await screen.findByRole('button', { name: 'Tune to K1ABC, 7074 kHz' });
    unmount();
    renderPanel();
    expect(screen.getByRole('radio', { name: 'Spots' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('tab', { name: 'Stations' })).toBeInTheDocument();
    // The schedule read finishes: still no count while Spots shows.
    await act(async () => {});
    expect(screen.queryByRole('tab', { name: 'Stations 1' })).not.toBeInTheDocument();
  });

  it('a spot\'s Tune tunes the active VFO in USB for FT8 and says the tune started, once', async () => {
    stubFeeds({ '/api/pota': [POTA_FT8] });
    const tune = vi.spyOn(sdrService, 'tune').mockResolvedValue();
    const setMode = vi.spyOn(sdrService, 'setVfoMode').mockImplementation(() => {});
    const started = vi.fn();
    eventBus.on('radio:tuneStarted', started);
    const { user } = renderPanel();
    await user.click(await screen.findByRole('radio', { name: 'Spots' }));
    // The SDR's own name for it: no ATS mode in it (CW is CW here, not USB).
    await user.click(await screen.findByRole('button', { name: 'Tune to K1ABC, 7074 kHz' }));
    expect(tune).toHaveBeenCalledWith(sdrService.activeVfoId, 7_074_000);
    expect(started).toHaveBeenCalledTimes(1);
    expect(started).toHaveBeenCalledWith({ freqHz: 7_074_000 });
    await waitFor(() => expect(setMode).toHaveBeenCalledWith(sdrService.activeVfoId, 'usb'));
    // No "Save to a memory slot" (ATS only), no "Open in scanner", no favourite.
    expect(screen.queryByRole('button', { name: /memory slot/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /scanner/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /favou?rite/i })).not.toBeInTheDocument();
  });

  it('a CW spot tunes in CW (the spot\'s own mode, not the ATS fallback to USB)', async () => {
    stubFeeds({ '/api/pota': [POTA_CW] });
    vi.spyOn(sdrService, 'tune').mockResolvedValue();
    const setMode = vi.spyOn(sdrService, 'setVfoMode').mockImplementation(() => {});
    const { user } = renderPanel();
    await user.click(await screen.findByRole('radio', { name: 'Spots' }));
    await user.click(await screen.findByRole('button', { name: 'Tune to W2XYZ, 14062 kHz' }));
    await waitFor(() => expect(setMode).toHaveBeenCalledWith(sdrService.activeVfoId, 'cw'));
  });

  it('a refused spot tune toasts politely and sets no mode', async () => {
    stubFeeds({ '/api/pota': [POTA_FT8] });
    vi.spyOn(sdrService, 'tune').mockRejectedValue(new Error('PLL not locked'));
    const setMode = vi.spyOn(sdrService, 'setVfoMode').mockImplementation(() => {});
    const { control, user } = renderPanel();
    await user.click(await screen.findByRole('radio', { name: 'Spots' }));
    await user.click(await screen.findByRole('button', { name: 'Tune to K1ABC, 7074 kHz' }));
    await waitFor(() => expect(control.toast.showToast).toHaveBeenCalledWith(
      `Could not tune VFO ${sdrService.activeVfoId} to 7.074 MHz.`, 'warning', 6000, null, { live: 'polite' },
    ));
    expect(setMode).not.toHaveBeenCalled();
  });

  it('DX Cluster asks /api/dxc and POTA stops; the choice survives a remount', async () => {
    const fetchMock = stubFeeds({ '/api/pota': [POTA_FT8], '/api/dxc': [DXC] });
    const { user, unmount } = renderPanel();
    await user.click(await screen.findByRole('radio', { name: 'Spots' }));
    await screen.findByRole('button', { name: 'Tune to K1ABC, 7074 kHz' });
    await user.click(screen.getByRole('radio', { name: 'DX Cluster' }));
    expect(await screen.findByRole('button', { name: 'Tune to JA1AAA, 14200 kHz' })).toBeInTheDocument();
    expect(requestsTo(fetchMock, '/api/pota')).toBe(1);
    expect(requestsTo(fetchMock, '/api/dxc')).toBe(1);
    unmount();
    renderPanel();
    expect(screen.getByRole('radio', { name: 'Spots' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('radio', { name: 'DX Cluster' })).toHaveAttribute('aria-checked', 'true');
    expect(await screen.findByRole('button', { name: 'Tune to JA1AAA, 14200 kHz' })).toBeInTheDocument();
    expect(requestsTo(fetchMock, '/api/pota')).toBe(1);
  });

  it('polls while Spots shows; EiBi, another tab or a closed panel stop it (fake timers)', async () => {
    vi.useFakeTimers();
    const fetchMock = stubFeeds({ '/api/pota': [POTA_FT8] });
    const { rerender } = renderWithDevice(<SdrSidePanel tab="stations" onTabChange={() => {}} onCollapse={() => {}} />, { wrapper: SdrProvider });
    await act(async () => {});
    fireEvent.click(screen.getByRole('radio', { name: 'Spots' }));
    await act(async () => {});
    expect(requestsTo(fetchMock, '/api/pota')).toBe(1);
    // The ATS feed's own 60 s refresh.
    await act(async () => { vi.advanceTimersByTime(60_000); });
    expect(requestsTo(fetchMock, '/api/pota')).toBe(2);

    // EiBi again: the feed is gone, and so is its timer.
    fireEvent.click(screen.getByRole('radio', { name: 'EiBi' }));
    expect(screen.queryByRole('radiogroup', { name: 'Spots source' })).not.toBeInTheDocument();
    await act(async () => { vi.advanceTimersByTime(180_000); });
    expect(requestsTo(fetchMock, '/api/pota')).toBe(2);

    // Spots again (asks once more), then the Bookmarks tab: nothing polls
    // behind a hidden tab.
    fireEvent.click(screen.getByRole('radio', { name: 'Spots' }));
    await act(async () => {});
    expect(requestsTo(fetchMock, '/api/pota')).toBe(3);
    rerender(<SdrSidePanel tab="bookmarks" onTabChange={() => {}} onCollapse={() => {}} />);
    await act(async () => { vi.advanceTimersByTime(180_000); });
    expect(requestsTo(fetchMock, '/api/pota')).toBe(3);

    // Back on Stations, Spots still chosen: one ask; then the panel closes
    // (a collapse, a closed drawer or sheet): nothing more.
    rerender(<SdrSidePanel tab="stations" onTabChange={() => {}} onCollapse={() => {}} />);
    await act(async () => {});
    expect(requestsTo(fetchMock, '/api/pota')).toBe(4);
    rerender(<SdrSidePanel tab="stations" open={false} onTabChange={() => {}} onCollapse={() => {}} />);
    await act(async () => { vi.advanceTimersByTime(180_000); });
    expect(requestsTo(fetchMock, '/api/pota')).toBe(4);
  });

  it('a refresh that puts a new spot on top keeps the focused spot\'s row: the same element, still focused', async () => {
    vi.useFakeTimers();
    stubFeeds({ '/api/pota': calls => (calls <= 1 ? [POTA_FT8] : [POTA_CW, POTA_FT8]) });
    renderPanel();
    await act(async () => {});
    fireEvent.click(screen.getByRole('radio', { name: 'Spots' }));
    await act(async () => {});
    const tune = screen.getByRole('button', { name: 'Tune to K1ABC, 7074 kHz' });
    act(() => tune.focus());
    // Rows are keyed by the spot, not by their place.
    await act(async () => { vi.advanceTimersByTime(60_000); });
    expect(screen.getByRole('button', { name: 'Tune to W2XYZ, 14062 kHz' })).toBeInTheDocument();
    expect(tune.isConnected).toBe(true);
    expect(tune).toHaveFocus();
  });

  it('focus that left the feed for nowhere is not pulled back when its row goes a minute later', async () => {
    vi.useFakeTimers();
    stubFeeds({ '/api/pota': calls => (calls <= 1 ? [POTA_FT8] : [POTA_CW]) });
    renderPanel();
    await act(async () => {});
    fireEvent.click(screen.getByRole('radio', { name: 'Spots' }));
    await act(async () => {});
    const tune = screen.getByRole('button', { name: 'Tune to K1ABC, 7074 kHz' });
    act(() => tune.focus());
    // A press on empty page: focus goes to <body>, the button stays.
    act(() => tune.blur());
    await act(async () => { vi.advanceTimersByTime(60_000); });
    expect(tune.isConnected).toBe(false);
    expect(screen.getByRole('button', { name: 'Tune to W2XYZ, 14062 kHz' })).not.toHaveFocus();
    expect(document.activeElement).toBe(document.body);
  });

  it('the count is plain text: a minute\'s refresh is not announced; the first spots, a Refresh press, a failure and the recovery are', async () => {
    vi.useFakeTimers();
    // 1 the first ask, 2 a minute on, 3 the Refresh press, 4 a minute on
    // (fails), 5 a minute on (back).
    const answers = [null, [POTA_FT8], [POTA_CW, POTA_FT8], [POTA_CW, POTA_FT8], null, [POTA_FT8]];
    stubFeeds({ '/api/pota': calls => answers[calls] });
    renderPanel();
    await act(async () => {});
    fireEvent.click(screen.getByRole('radio', { name: 'Spots' }));
    await act(async () => {});
    const body = screen.getByTestId('sdr-spots');
    const status = within(body).getByRole('status');
    const shownCount = text => within(body).getAllByText(text).filter(el => !el.closest('[role="status"]'));
    expect(status).toHaveTextContent('1 spot');
    expect(shownCount('1 spot')).toHaveLength(1);

    await act(async () => { vi.advanceTimersByTime(60_000); });
    expect(shownCount('2 spots')).toHaveLength(1);
    expect(status).toHaveTextContent(/^1 spot$/);

    fireEvent.click(within(body).getByRole('button', { name: 'Refresh' }));
    await act(async () => {});
    expect(status).toHaveTextContent(/^2 spots$/);

    await act(async () => { vi.advanceTimersByTime(60_000); });
    expect(status).toHaveTextContent(/^Could not refresh\. These spots are from \d\d:\d\d UTC\.$/);
    // The list stays, and says why it is not new (not live: the status said it).
    const note = within(body).getAllByText(/^Could not refresh/).filter(el => !el.closest('[role="status"]'));
    expect(note).toHaveLength(1);
    expect(shownCount('2 spots')).toHaveLength(1);

    await act(async () => { vi.advanceTimersByTime(60_000); });
    expect(status).toHaveTextContent(/^1 spot$/);
    expect(within(body).queryAllByText(/^Could not refresh/)).toHaveLength(0);
  });

  it('a Refresh that brings the same count is still heard (the text alternates)', async () => {
    vi.useFakeTimers();
    stubFeeds({ '/api/pota': [POTA_FT8] });
    renderPanel();
    await act(async () => {});
    fireEvent.click(screen.getByRole('radio', { name: 'Spots' }));
    await act(async () => {});
    const status = within(screen.getByTestId('sdr-spots')).getByRole('status');
    const first = status.textContent;
    fireEvent.click(within(screen.getByTestId('sdr-spots')).getByRole('button', { name: 'Refresh' }));
    await act(async () => {});
    expect(status).toHaveTextContent('1 spot');
    expect(status.textContent).not.toBe(first);
  });

  it('no spots at first: the failure is said once, politely', async () => {
    stubFeeds({ '/api/pota': null });
    const { user } = renderPanel();
    await user.click(await screen.findByRole('radio', { name: 'Spots' }));
    const status = within(screen.getByTestId('sdr-spots')).getByRole('status');
    await waitFor(() => expect(status).toHaveTextContent('Failed to load spots.'));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('the ages keep moving while a refresh fails', async () => {
    vi.useFakeTimers();
    const fresh = { ...POTA_FT8, spotTime: new Date(Date.now() - 60_000).toISOString().slice(0, 19) };
    stubFeeds({ '/api/pota': calls => (calls <= 1 ? [fresh] : null) });
    renderPanel();
    await act(async () => {});
    fireEvent.click(screen.getByRole('radio', { name: 'Spots' }));
    await act(async () => {});
    const list = screen.getByRole('list', { name: 'Live spots' });
    expect(list).toHaveTextContent('1 min ago');
    await act(async () => { vi.advanceTimersByTime(120_000); });
    expect(list).toHaveTextContent('3 min ago');
  });

  // The ATS list sends its batches on spots:data for the favourite alerts;
  // those are off in RTL-SDR mode (useFavoriteAlerts is gated round a
  // dashboard of its own), so the SDR feeds send nothing nobody hears.
  it('the feeds\' spots go out on no spots:data (the favourite alerts are off in RTL-SDR mode)', async () => {
    stubFeeds({ '/api/pota': [POTA_FT8], '/api/dxc': [DXC] });
    const seen = vi.fn();
    eventBus.on('spots:data', seen);
    const { user } = renderPanel();
    await user.click(await screen.findByRole('radio', { name: 'Spots' }));
    await screen.findByRole('button', { name: 'Tune to K1ABC, 7074 kHz' });
    await user.click(screen.getByRole('radio', { name: 'DX Cluster' }));
    await screen.findByRole('button', { name: 'Tune to JA1AAA, 14200 kHz' });
    expect(seen).not.toHaveBeenCalled();
  });

  it('a focused spot that leaves the feed hands focus to the row now at its place, else the feed\'s source', async () => {
    vi.useFakeTimers();
    stubFeeds({ '/api/pota': calls => (calls <= 1 ? [POTA_FT8] : calls === 2 ? [POTA_CW] : []) });
    renderPanel();
    await act(async () => {});
    fireEvent.click(screen.getByRole('radio', { name: 'Spots' }));
    await act(async () => {});
    act(() => screen.getByRole('button', { name: 'Tune to K1ABC, 7074 kHz' }).focus());
    await act(async () => { vi.advanceTimersByTime(60_000); });
    expect(screen.getByRole('button', { name: 'Tune to W2XYZ, 14062 kHz' })).toHaveFocus();
    await act(async () => { vi.advanceTimersByTime(60_000); });
    expect(screen.queryByRole('button', { name: /^Tune to/ })).not.toBeInTheDocument();
    expect(within(screen.getByRole('radiogroup', { name: 'Spots source' })).getByRole('radio', { name: 'POTA' })).toHaveFocus();
  });
});

// A PSK Reporter spot in the client's shape (the MQTT payload's fields).
const pskSpot = (sq, extra = {}) => ({
  sq, f: 7_074_000, md: 'FT8', rp: -12, t: Math.floor(Date.now() / 1000) - 30,
  sc: 'SP5ABC', sl: 'KO02', rc: 'DL1XYZ', rl: 'JO62', b: '40m', ...extra,
});
const SAVED_LOCATION = JSON.stringify({ latitude: 52.23, longitude: 21.01 }); // KO02

describe('PSK Reporter in Spots', () => {
  const savedVfos = JSON.parse(JSON.stringify(sdrService.vfos));
  const savedActive = sdrService.activeVfoId;
  beforeEach(() => {
    psk.sessions.length = 0;
    localStorage.removeItem('ats-mini-location');
    resetSdrEibi();
    resetStationsView();
    resetStationsTab();
    vi.spyOn(eibiService, 'peek').mockResolvedValue([CFRX]);
    vi.spyOn(eibiService, 'peekMeta').mockResolvedValue(META);
    vi.spyOn(eibiService, 'init').mockResolvedValue();
    vi.spyOn(eibiService, 'refresh').mockResolvedValue();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.removeItem('ats-mini-location');
    resetSdrEibi();
    resetStationsView();
    resetStationsTab();
    sdrService.vfos = JSON.parse(JSON.stringify(savedVfos));
    sdrService.activeVfoId = savedActive;
    sdrService.persistSettings();
  });

  // Spots opens on POTA first: answer it, then PSK.
  beforeEach(() => { stubFeeds({ '/api/pota': [], '/api/dxc': [] }); });
  const choosePsk = async user => {
    await user.click(await screen.findByRole('radio', { name: 'Spots' }));
    await user.click(screen.getByRole('radio', { name: 'PSK' }));
  };

  it('no saved location and nothing typed: the prompt and its field, and no connection', async () => {
    const { user } = renderPanel();
    await choosePsk(user);
    const body = screen.getByTestId('sdr-spots-psk');
    expect(body).toHaveTextContent('Type your locator to see what is heard near you.');
    expect(within(body).getByRole('textbox', { name: 'Locator' })).toBeInTheDocument();
    await act(async () => {});
    expect(psk.sessions).toHaveLength(0);
  });

  it('a typed locator: an invalid one says why and connects nothing; a valid one connects with its first four characters, uppercased', async () => {
    const { user } = renderPanel();
    await choosePsk(user);
    const field = screen.getByRole('textbox', { name: 'Locator' });
    await user.type(field, 'XX9');
    await user.click(screen.getByRole('button', { name: 'Show spots' }));
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(field).toHaveAccessibleDescription(/two letters A–R and two digits/);
    await act(async () => {});
    expect(psk.sessions).toHaveLength(0);
    await user.clear(field);
    await user.type(field, 'jo91ab{Enter}');
    await waitFor(() => expect(openSessions()).toHaveLength(1));
    expect(openSessions()[0].options.grid4).toBe('JO91');
    const body = screen.getByTestId('sdr-spots-psk');
    expect(body).toHaveTextContent('Heard in grid JO91');
    // The field gives way to its line; focus goes to the button that brings it back.
    expect(screen.queryByRole('textbox', { name: 'Locator' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Change locator' })).toHaveFocus();
    expect(localStorage.getItem('ats-mini-location')).toBeNull();
  });

  it('the saved site location gives the grid (read, never written)', async () => {
    localStorage.setItem('ats-mini-location', SAVED_LOCATION);
    const before = JSON.stringify({ ...localStorage });
    const { user } = renderPanel();
    await choosePsk(user);
    await waitFor(() => expect(openSessions()).toHaveLength(1));
    expect(openSessions()[0].options.grid4).toBe('KO02');
    expect(screen.getByTestId('sdr-spots-psk')).toHaveTextContent('Heard in grid KO02');
    expect(JSON.stringify({ ...localStorage })).toBe(before);
  });

  it('connects only while PSK is chosen, the tab is active and the surface shown', async () => {
    localStorage.setItem('ats-mini-location', SAVED_LOCATION);
    const { rerender } = renderWithDevice(<SdrSidePanel tab="stations" onTabChange={() => {}} onCollapse={() => {}} />, { wrapper: SdrProvider });
    await act(async () => {});
    fireEvent.click(screen.getByRole('radio', { name: 'Spots' }));
    await act(async () => {});
    expect(psk.sessions).toHaveLength(0);
    fireEvent.click(screen.getByRole('radio', { name: 'PSK' }));
    // Positive control: shown, chosen, active → one session.
    await waitFor(() => expect(openSessions()).toHaveLength(1));
    // POTA again: the session goes.
    fireEvent.click(screen.getByRole('radio', { name: 'POTA' }));
    expect(openSessions()).toHaveLength(0);
    fireEvent.click(screen.getByRole('radio', { name: 'PSK' }));
    await waitFor(() => expect(openSessions()).toHaveLength(1));
    // Another tab: closed, and nothing opens behind it.
    rerender(<SdrSidePanel tab="bookmarks" onTabChange={() => {}} onCollapse={() => {}} />);
    await act(async () => {});
    expect(openSessions()).toHaveLength(0);
    rerender(<SdrSidePanel tab="stations" onTabChange={() => {}} onCollapse={() => {}} />);
    await waitFor(() => expect(openSessions()).toHaveLength(1));
    // The panel closed (a collapse, a closed drawer or sheet).
    rerender(<SdrSidePanel tab="stations" open={false} onTabChange={() => {}} onCollapse={() => {}} />);
    await act(async () => {});
    expect(openSessions()).toHaveLength(0);
    // EiBi: nothing.
    rerender(<SdrSidePanel tab="stations" onTabChange={() => {}} onCollapse={() => {}} />);
    await waitFor(() => expect(openSessions()).toHaveLength(1));
    fireEvent.click(screen.getByRole('radio', { name: 'EiBi' }));
    await act(async () => {});
    expect(openSessions()).toHaveLength(0);
  });

  it('asks the client for spots up to the receiver\'s own top (capabilities.maxTuneHz), not the ATS 30 MHz', async () => {
    localStorage.setItem('ats-mini-location', SAVED_LOCATION);
    const { user } = renderPanel();
    await choosePsk(user);
    await waitFor(() => expect(openSessions()).toHaveLength(1));
    const { maxTuneHz } = sdrService.capabilities;
    expect(maxTuneHz).toBeGreaterThan(440_000_000);
    expect(openSessions()[0].options.maxFreqHz).toBe(maxTuneHz);
  });

  it('lists the spots heard; Tune tunes the active VFO in the spot\'s SDR mode and says the tune started', async () => {
    localStorage.setItem('ats-mini-location', SAVED_LOCATION);
    const tune = vi.spyOn(sdrService, 'tune').mockResolvedValue();
    const setMode = vi.spyOn(sdrService, 'setVfoMode').mockImplementation(() => {});
    const started = vi.fn();
    eventBus.on('radio:tuneStarted', started);
    const { user } = renderPanel();
    await choosePsk(user);
    await waitFor(() => expect(openSessions()).toHaveLength(1));
    const session = openSessions()[0];
    act(() => {
      session.options.onStatus('live');
      session.options.onSpots([pskSpot(1)]);
      session.options.onSpots([pskSpot(2, { f: 10_136_000, sc: 'OK1AAA', md: 'CW' })]);
    });
    const list = await screen.findByRole('list', { name: 'Live spots' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(2);
    expect(list).toHaveTextContent('SP5ABC → DL1XYZ');
    await user.click(screen.getByRole('button', { name: 'Tune to SP5ABC, 7074 kHz' }));
    expect(tune).toHaveBeenCalledWith(sdrService.activeVfoId, 7_074_000);
    expect(started).toHaveBeenCalledWith({ freqHz: 7_074_000 });
    await waitFor(() => expect(setMode).toHaveBeenCalledWith(sdrService.activeVfoId, sdrModeForSpot({ mode: 'FT8', freqHz: 7_074_000 })));
    await user.click(screen.getByRole('button', { name: 'Tune to OK1AAA, 10136 kHz' }));
    await waitFor(() => expect(setMode).toHaveBeenCalledWith(sdrService.activeVfoId, 'cw'));
    expect(screen.getByTestId('sdr-spots-psk')).toHaveTextContent('Data: PSK Reporter');
  });

  it('announces transitions only: the first spots, a failure and the recovery; a stream of spots is not news', async () => {
    localStorage.setItem('ats-mini-location', SAVED_LOCATION);
    const { user } = renderPanel();
    await choosePsk(user);
    await waitFor(() => expect(openSessions()).toHaveLength(1));
    const body = screen.getByTestId('sdr-spots-psk');
    const status = within(body).getByRole('status');
    expect(status).toHaveTextContent(/^$/);
    let session = openSessions()[0];
    act(() => session.options.onStatus('live'));
    expect(status).toHaveTextContent(/^$/);
    act(() => session.options.onSpots([pskSpot(1)]));
    await waitFor(() => expect(status).toHaveTextContent(/^1 spot$/));
    // More spots: the visible count moves, the polite line does not.
    act(() => session.options.onSpots([pskSpot(2), pskSpot(3)]));
    await waitFor(() => expect(body).toHaveTextContent('3 spots'));
    expect(status).toHaveTextContent(/^1 spot$/);
    // A failure, once.
    act(() => session.options.onStatus('error'));
    expect(status).toHaveTextContent('Could not connect to PSK Reporter.');
    // Try again: a fresh session; live again is the recovery.
    await user.click(within(body).getByRole('button', { name: 'Try again' }));
    // The button goes with the error; focus is not left on <body>.
    expect(within(body).getByRole('button', { name: 'Change locator' })).toHaveFocus();
    await waitFor(() => expect(openSessions()).toHaveLength(1));
    session = openSessions()[0];
    act(() => session.options.onStatus('live'));
    expect(status).toHaveTextContent('Connected to PSK Reporter again.');
  });

  it('the typed locator outlives a remount (session memory); Change locator brings the field back', async () => {
    const { user, unmount } = renderPanel();
    await choosePsk(user);
    await user.type(screen.getByRole('textbox', { name: 'Locator' }), 'JN58{Enter}');
    await waitFor(() => expect(openSessions()).toHaveLength(1));
    unmount();
    expect(openSessions()).toHaveLength(0);
    const second = renderPanel();
    await waitFor(() => expect(openSessions()).toHaveLength(1));
    expect(openSessions()[0].options.grid4).toBe('JN58');
    await second.user.click(screen.getByRole('button', { name: 'Change locator' }));
    expect(screen.getByRole('button', { name: 'Change locator' })).toHaveAttribute('aria-expanded', 'true');
    const field = screen.getByRole('textbox', { name: 'Locator' });
    expect(field).toHaveValue('JN58');
    expect(localStorage.getItem('ats-mini-location')).toBeNull();
  });
});

describe('sdrModeForSpot (spotMode.js)', () => {
  it.each([
    ['CW', 7_030_000, 'cw'],
    ['cw', 14_062_000, 'cw'],
    ['FT8', 7_074_000, 'usb'],
    ['FT4', 3_575_000, 'usb'],
    ['PSK31', 7_040_000, 'usb'],
    ['RTTY', 14_080_000, 'usb'],
    ['DATA', 3_580_000, 'usb'],
    ['JS8', 7_078_000, 'usb'],
    ['WSPR', 10_138_700, 'usb'],
    ['SSB', 7_150_000, 'lsb'],
    ['SSB', 9_999_999, 'lsb'],
    ['SSB', 10_000_000, 'usb'],
    ['SSB', 14_250_000, 'usb'],
    ['LSB', 14_250_000, 'lsb'],
    ['USB', 3_700_000, 'usb'],
    ['AM', 3_885_000, 'am'],
    ['FM', 29_600_000, 'nfm'],
    ['FM', 145_500_000, 'nfm'],
    ['', 7_100_000, 'lsb'],
    [null, 21_300_000, 'usb'],
  ])('%s at %d Hz → %s', (mode, freqHz, expected) => {
    expect(sdrModeForSpot({ mode, freqHz })).toBe(expected);
  });
});

describe('sdrOpenSidePanel', () => {
  const saved = { status: sdrService.status, error: sdrService.error };
  beforeEach(() => {
    resetSdrEibi();
    resetStationsView();
    resetStationsTab();
    vi.spyOn(eibiService, 'peek').mockResolvedValue([CFRX]);
    vi.spyOn(eibiService, 'peekMeta').mockResolvedValue(META);
    vi.spyOn(eibiService, 'refresh').mockResolvedValue();
  });
  afterEach(() => {
    Object.assign(sdrService, saved);
    vi.restoreAllMocks();
    resetSdrEibi();
    resetStationsView();
    resetStationsTab();
  });

  it('opens a collapsed panel on Stations and puts focus on the tab', async () => {
    Object.assign(sdrService, { status: SDR_STATUS.RUNNING, error: null });
    const { user } = renderWithDevice(<SdrWorkspace />, { wrapper: SdrProvider });
    await screen.findByTestId('sdr-side-panel');
    // Collapsed from the start, the panel stays mounted (its tabs keep their state)
    // but is hidden: not shown and not exposed to assistive technology.
    expect(screen.getByTestId('sdr-side-panel')).not.toBeVisible();
    expect(screen.queryByRole('complementary', { name: 'Bookmarks, stations and scanner' })).toBeNull();
    expect(screen.queryByRole('tab', { name: /^Stations/ })).toBeNull();
    act(() => eventBus.emit('sdrOpenSidePanel', { tab: 'stations' }));
    const tab = within(screen.getByTestId('sdr-side-panel')).getByRole('tab', { name: /^Stations/ });
    expect(tab).toHaveAttribute('aria-selected', 'true');
    expect(tab).toHaveFocus();
  });

  it('keeps the tab across a collapse, and asking again focuses it again', async () => {
    Object.assign(sdrService, { status: SDR_STATUS.RUNNING, error: null });
    const { user } = renderWithDevice(<SdrWorkspace />, { wrapper: SdrProvider });
    await user.click(await screen.findByRole('button', { name: 'Side panel' }));
    const panel = screen.getByTestId('sdr-side-panel');
    await user.click(within(panel).getByRole('tab', { name: /^Stations/ }));
    await user.click(within(panel).getByRole('button', { name: 'Side panel' }));
    await user.click(screen.getByRole('button', { name: 'Side panel' }));
    const tab = within(screen.getByTestId('sdr-side-panel')).getByRole('tab', { name: /^Stations/ });
    expect(tab).toHaveAttribute('aria-selected', 'true');
    act(() => tab.blur());
    act(() => eventBus.emit('sdrOpenSidePanel', { tab: 'stations' }));
    expect(tab).toHaveFocus();
  });

  it('collapsing or expanding a rail leaves focus on the button that replaced the pressed one', async () => {
    Object.assign(sdrService, { status: SDR_STATUS.RUNNING, error: null });
    const { user } = renderWithDevice(<SdrWorkspace />, { wrapper: SdrProvider });
    await screen.findByTestId('sdr-side-panel');
    await user.click(screen.getByRole('button', { name: 'Side panel' }));
    const collapse = within(screen.getByTestId('sdr-side-panel')).getByRole('button', { name: 'Side panel' });
    expect(collapse).toHaveAttribute('aria-expanded', 'true');
    expect(collapse).toHaveFocus();
    await user.click(collapse);
    const expand = screen.getByRole('button', { name: 'Side panel' });
    expect(expand).toHaveAttribute('aria-expanded', 'false');
    expect(expand).toHaveFocus();

    const rail = screen.getByTestId('sdr-settings-rail');
    await user.click(within(rail).getByRole('button', { name: 'Settings panel' }));
    const railExpand = screen.getByRole('button', { name: 'Settings panel' });
    expect(railExpand).toHaveFocus();
    await user.click(railExpand);
    const railCollapse = within(screen.getByTestId('sdr-settings-rail')).getByRole('button', { name: 'Settings panel' });
    expect(railCollapse).toHaveFocus();
    // Found by its own attribute, not by its name.
    expect(railCollapse).toHaveAttribute('data-sdr-rail-collapse');
  });

  it('ignores a tab it does not have', async () => {
    Object.assign(sdrService, { status: SDR_STATUS.RUNNING, error: null });
    const { user } = renderWithDevice(<SdrWorkspace />, { wrapper: SdrProvider });
    await user.click(await screen.findByRole('button', { name: 'Side panel' }));
    const panel = screen.getByTestId('sdr-side-panel');
    act(() => eventBus.emit('sdrOpenSidePanel', { tab: 'nope' }));
    expect(within(panel).getByRole('tab', { name: /^Bookmarks/ })).toHaveAttribute('aria-selected', 'true');
  });
});

describe('the side panel tab row when the counts do not fit', () => {
  afterEach(() => vi.restoreAllMocks());

  it('marks the row tight, so only the selected tab shows its count (each count stays in its tab\'s name)', () => {
    // jsdom lays nothing out: the tablist reports a row wider than its box.
    vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function scrollWidth() {
      return this.getAttribute('role') === 'tablist' ? 320 : 0;
    });
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function clientWidth() {
      return this.getAttribute('role') === 'tablist' ? 294 : 0;
    });
    renderWithDevice(<SdrSidePanel onCollapse={() => {}} />, { wrapper: SdrProvider });
    const row = screen.getByRole('tablist').parentElement;
    expect(row).toHaveAttribute('data-tight');
    expect(screen.getByRole('tab', { name: /^Bookmarks \d+$/ })).toBeInTheDocument();
  });

  it('measures again once the web fonts are in: a late font swap leaves the row\'s box as it was', async () => {
    let wide = 290;
    vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function scrollWidth() {
      return this.getAttribute('role') === 'tablist' ? wide : 0;
    });
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function clientWidth() {
      return this.getAttribute('role') === 'tablist' ? 294 : 0;
    });
    let fontsIn;
    const ready = new Promise(resolve => { fontsIn = resolve; });
    Object.defineProperty(document, 'fonts', { configurable: true, value: { ready } });
    try {
      renderWithDevice(<SdrSidePanel onCollapse={() => {}} />, { wrapper: SdrProvider });
      const row = screen.getByRole('tablist').parentElement;
      expect(row).not.toHaveAttribute('data-tight');
      // The web font is wider than the fallback the first measure saw.
      wide = 320;
      await act(async () => { fontsIn(); await ready; });
      expect(row).toHaveAttribute('data-tight');
    } finally {
      delete document.fonts;
    }
  });

  it('leaves the row alone when everything fits', () => {
    renderWithDevice(<SdrSidePanel onCollapse={() => {}} />, { wrapper: SdrProvider });
    expect(screen.getByRole('tablist').parentElement).not.toHaveAttribute('data-tight');
  });
});
