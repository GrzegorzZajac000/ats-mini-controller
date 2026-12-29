/* Contract: the Events tab of the Output bar, the text twin of
 * the waterfall's marks (WCAG 1.1.1): a grid like Signals in view (one tab
 * stop, ↑/↓/Home/End, Enter tunes the active VFO and says
 * `radio:tuneStarted`), columns Time (UTC), Frequency, Width, Duration and
 * Source, a Clear button, updates held while focus is in the list (2.2.2)
 * and a tab count read on the Signals tab's rhythm (once after the first
 * event, then once a minute). And the phone's spectrum: edge to edge,
 * no dB rail, "Level range…" in "More spectrum tools". */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import sdrService from '@/sdr/SdrService';
import { MOBILE_QUERY } from '@/hooks/useMediaQuery';
import { renderWithDevice } from '../../../../tests/utils/contexts';
import { resetMedia, setMedia } from '../../../../tests/setup/browserStubs';
import { SdrProvider } from '../SdrProvider/SdrProvider';
import { resetWaterfallMarksForTests } from '../waterfallMarks';
import SdrCenterColumn from './SdrCenterColumn';
import EventsBody from './EventsBody';
import { addWaterfallMarks, attachMarksFeed, getWaterfallMarks } from '../waterfallMarks';
import { FILE_INFO, fileSession, keepService } from '../../../../tests/unit/helpers/sdrFileUi';

// The burst detector as it is, its calls counted (the file clock's pins).
const detector = vi.hoisted(() => ({ pushes: [], resets: 0 }));
vi.mock('@/sdr/display/burstDetector', async importOriginal => {
  const actual = await importOriginal();
  return {
    ...actual,
    createBurstDetector: config => {
      const real = actual.createBurstDetector(config);
      return {
        ...real,
        push: (db, atMs) => {
          detector.pushes.push(atMs);
          return real.push(db, atMs);
        },
        reset: next => {
          detector.resets += 1;
          return real.reset(next);
        },
      };
    },
  };
});

const T0 = Date.UTC(2026, 9, 16, 12, 10, 42);

let saved;
beforeEach(() => {
  saved = {
    vfos: JSON.parse(JSON.stringify(sdrService.vfos)),
    active: sdrService.activeVfoId,
    scanHits: sdrService.scanHits,
    capture: sdrService.captureCenterHz,
    view: { ...sdrService.view },
  };
  resetWaterfallMarksForTests();
  sdrService.captureCenterHz = 145_500_000;
  sdrService.resetView();
});
afterEach(() => {
  resetWaterfallMarksForTests();
  sdrService.vfos = saved.vfos;
  sdrService.activeVfoId = saved.active;
  sdrService.scanHits = saved.scanHits;
  sdrService.captureCenterHz = saved.capture;
  sdrService.view = saved.view;
  resetMedia();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const hit = (id, freqHz, atMs) => ({ id: String(id), at: new Date(atMs).toISOString(), key: String(freqHz), freqHz, dbfs: -50, label: null, bookmarkId: null });
function publishHits(hits) {
  sdrService.scanHits = Object.freeze(hits);
  act(() => { eventBus.emit('sdrScanHits', sdrService.scanHits); });
}

function renderColumn() {
  return renderWithDevice(<SdrCenterColumn />, { wrapper: SdrProvider });
}

async function openEvents(user) {
  await user.click(screen.getByRole('tab', { name: /^Events/ }));
  return screen.getByRole('grid', { name: 'Events' });
}

const dataRows = grid => within(grid).getAllByRole('row').filter(row => row.hasAttribute('data-mark-id'));

describe('the Events tab', () => {
  it('lists the marks newest first in a grid with five columns and one tab stop', async () => {
    const { user } = renderColumn();
    publishHits([hit(1, 145_625_000, T0), hit(2, 145_350_000, T0 + 4000)]);
    const grid = await openEvents(user);
    expect(screen.getByRole('tab', { name: /^Events/ })).toHaveAttribute('aria-selected', 'true');
    const heads = within(grid).getAllByRole('columnheader').map(h => h.textContent);
    expect(heads).toEqual(['Time (UTC)', 'Frequency', 'Width', 'Duration', 'Source']);
    const rows = dataRows(grid);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent('12:10:46');
    expect(rows[0]).toHaveTextContent('145.350');
    expect(rows[0]).toHaveTextContent('Scanner hit');
    expect(rows[1]).toHaveTextContent('12:10:42');
    expect(rows.filter(row => row.tabIndex === 0)).toHaveLength(1);
  });

  it('moves with ↑/↓/Home/End; Enter tunes the active VFO and says radio:tuneStarted', async () => {
    const tune = vi.spyOn(sdrService, 'tune').mockResolvedValue(undefined);
    const started = vi.fn();
    eventBus.on('radio:tuneStarted', started);
    const { user } = renderColumn();
    publishHits([hit(1, 145_625_000, T0), hit(2, 145_350_000, T0 + 1000), hit(3, 145_800_000, T0 + 2000)]);
    const grid = await openEvents(user);
    const rows = dataRows(grid);
    act(() => rows[0].focus());
    fireEvent.keyDown(rows[0], { key: 'ArrowDown' });
    expect(rows[1]).toHaveFocus();
    fireEvent.keyDown(rows[1], { key: 'End' });
    expect(rows[2]).toHaveFocus();
    fireEvent.keyDown(rows[2], { key: 'Home' });
    expect(rows[0]).toHaveFocus();
    fireEvent.keyDown(rows[0], { key: 'ArrowUp' });
    expect(rows[0]).toHaveFocus();
    fireEvent.keyDown(rows[1], { key: 'Enter' });
    await act(async () => {});
    expect(tune).toHaveBeenCalledWith(sdrService.getActiveVfo().id, 145_350_000);
    expect(started).toHaveBeenCalledWith({ freqHz: 145_350_000 });
    eventBus.off('radio:tuneStarted', started);
  });

  it('a click on a row tunes the active VFO to that event, like Signals', async () => {
    const tune = vi.spyOn(sdrService, 'tune').mockResolvedValue(undefined);
    const started = vi.fn();
    eventBus.on('radio:tuneStarted', started);
    const { user } = renderColumn();
    publishHits([hit(1, 145_625_000, T0), hit(2, 145_350_000, T0 + 1000)]);
    const grid = await openEvents(user);
    // A click on any cell of the row, not only the frequency.
    await user.click(within(dataRows(grid)[1]).getByText('12:10:42'));
    await act(async () => {});
    expect(tune).toHaveBeenCalledTimes(1);
    expect(tune).toHaveBeenCalledWith(sdrService.getActiveVfo().id, 145_625_000);
    expect(started).toHaveBeenCalledWith({ freqHz: 145_625_000 });
    eventBus.off('radio:tuneStarted', started);
  });

  it('holds the list while focus is in it; Clear empties it and leaves focus on the grid', async () => {
    const { user } = renderColumn();
    publishHits([hit(1, 145_625_000, T0)]);
    const grid = await openEvents(user);
    const [row] = dataRows(grid);
    act(() => row.focus());
    publishHits([...sdrService.scanHits, hit(2, 145_350_000, T0 + 1000)]);
    expect(dataRows(grid)).toHaveLength(1);
    expect(screen.getByText('Updates paused while you are in the list')).toBeInTheDocument();
    act(() => row.blur());
    expect(dataRows(grid)).toHaveLength(2);

    await user.click(screen.getByRole('button', { name: 'Clear' }));
    expect(dataRows(grid)).toHaveLength(0);
    expect(grid).toHaveFocus();
    expect(within(grid).getByText(/^No events yet/)).toBeInTheDocument();
  });

  it('the tab count follows the Signals rhythm: once after the first event, then once a minute', () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'Date'] });
    vi.setSystemTime(T0);
    renderColumn();
    const button = () => screen.getByRole('tab', { name: /^Events/ });
    expect(button()).toHaveAccessibleName('Events 0');
    publishHits([hit(1, 145_625_000, T0)]);
    expect(button()).toHaveAccessibleName('Events 0');
    act(() => vi.advanceTimersByTime(1500));
    expect(button()).toHaveAccessibleName('Events 1');
    publishHits([...sdrService.scanHits, hit(2, 145_350_000, T0 + 2000)]);
    act(() => vi.advanceTimersByTime(30_000));
    expect(button()).toHaveAccessibleName('Events 1');
    act(() => vi.advanceTimersByTime(30_000));
    expect(button()).toHaveAccessibleName('Events 2');
  });
});

describe('the phone spectrum, edge to edge', () => {
  it('drops the card edges and the dB rail, and offers "Level range…" in More spectrum tools', async () => {
    setMedia({ [MOBILE_QUERY]: true });
    const { user, container } = renderColumn();
    const card = container.querySelector('[data-sdr-spectrum]');
    expect(card.className).toMatch(/edge/);
    expect(screen.queryByTestId('sdr-db-rail')).toBeNull();
    // No rail at the axis's end: each frequency label carries the room on
    // either side of its tick, which the stylesheet clamps its centring by,
    // so the last one never sticks out of the screen (jsdom's canvas box is
    // the 664 px default).
    const ticks = [...screen.getByTestId('sdr-freq-axis').children];
    expect(ticks.length).toBeGreaterThan(0);
    for (const tick of ticks) {
      const x = parseFloat(tick.style.getPropertyValue('--x'));
      const room = parseFloat(tick.style.getPropertyValue('--room'));
      expect(x + room).toBeCloseTo(664, 3);
      expect(x).toBeCloseTo((parseFloat(tick.style.left) / 100) * 664, 3);
    }
    const css = readFileSync(path.join(process.cwd(), 'src/features/sdr/SdrSpectrum/SpectrumScreen.module.scss'), 'utf8');
    expect(css).toMatch(/transform: translateX\(clamp\(calc\(-1 \* var\(--x, 1000px\)\), -50%, calc\(var\(--room, 1000px\) - 100%\)\)\);/);
    await user.click(screen.getByRole('button', { name: 'More spectrum tools' }));
    await user.click(screen.getByRole('button', { name: 'Level range…' }));
    const dialog = screen.getByRole('dialog', { name: 'Level range' });
    expect(within(dialog).getByRole('slider', { name: /top/i })).toBeInTheDocument();
    expect(within(dialog).getByRole('slider', { name: /bottom/i })).toBeInTheDocument();
  });

  it('keeps the dB rail and the card edges from tablets up', () => {
    const { container } = renderColumn();
    expect(container.querySelector('[data-sdr-spectrum]').className).not.toMatch(/edge/);
    expect(screen.getByTestId('sdr-db-rail')).toBeInTheDocument();
  });
});


/* In a file session the marks run on the file's clock. Each
 * 'sdrSpectrum' frame carries `fileMs` (the recording's start + the frame's
 * position), which the burst detector takes as its time; a squelch opening
 * takes the newest frame's; a seek or a loop wrap (a new `seekEpoch` on
 * 'sdrPlayback') starts the feed over. The Events tab shows the position
 * in the file ("m:ss") and, when the file names its start, the UTC time. */
describe('the file clock', () => {
  const START = Date.parse(FILE_INFO.file.startedAt);
  let restore;
  let detach = () => {};
  beforeEach(() => {
    restore = keepService(sdrService);
    detector.pushes = [];
    detector.resets = 0;
  });
  afterEach(() => {
    detach();
    detach = () => {};
    restore();
  });
  const frame = fileMs => ({ db: new Float32Array(256).fill(-90), fftSize: 256, sampleRate: 1_024_000, centerHz: 145_000_000, fileMs });
  const PLAYBACK = { playing: true, ended: false, durationSec: 605, loop: false, speed: 1, speeds: [0.5, 1, 2], canSeek: true, seekReason: null, speedReason: null, seekEpoch: 0 };

  it('feeds the detector the frame\'s file time, and a live frame wall time (positive control)', () => {
    fileSession(sdrService);
    detach = attachMarksFeed();
    act(() => eventBus.emit('sdrSpectrum', frame(START + 3000)));
    act(() => eventBus.emit('sdrSpectrum', frame(START + 3100)));
    expect(detector.pushes).toEqual([START + 3000, START + 3100]);
    detach();
    detach = () => {};
    detector.pushes = [];
    detach = attachMarksFeed();
    const before = Date.now();
    act(() => eventBus.emit('sdrSpectrum', frame(null)));
    expect(detector.pushes[0]).toBeGreaterThanOrEqual(before);
  });

  it('starts over on a new seekEpoch, not on a pause', () => {
    fileSession(sdrService);
    detach = attachMarksFeed();
    act(() => eventBus.emit('sdrSpectrum', frame(START + 3000)));
    act(() => eventBus.emit('sdrPlayback', PLAYBACK));
    const resets = detector.resets;
    act(() => eventBus.emit('sdrPlayback', { ...PLAYBACK, playing: false }));
    expect(detector.resets).toBe(resets);
    act(() => eventBus.emit('sdrPlayback', { ...PLAYBACK, seekEpoch: 1 }));
    expect(detector.resets).toBe(resets + 1);
  });

  it('a squelch opening carries the file time, and a seek ends it', () => {
    fileSession(sdrService);
    const vfo = sdrService.getActiveVfo();
    const keep = { squelchEnabled: vfo.squelchEnabled, muted: vfo.muted };
    vfo.squelchEnabled = true;
    vfo.muted = false;
    try {
      detach = attachMarksFeed();
      act(() => eventBus.emit('sdrPlayback', PLAYBACK));
      act(() => eventBus.emit('sdrSpectrum', frame(START + 12_000)));
      act(() => eventBus.emit('sdrLevels', { [vfo.id]: { dbfs: -90, open: false, outside: false } }));
      act(() => eventBus.emit('sdrLevels', { [vfo.id]: { dbfs: -40, open: true, outside: false } }));
      const [mark] = getWaterfallMarks();
      expect(mark).toMatchObject({ source: 'squelch', fileMs: START + 12_000, fileStartMs: START, fileEndMs: null });
      act(() => eventBus.emit('sdrSpectrum', frame(START + 14_500)));
      act(() => eventBus.emit('sdrPlayback', { ...PLAYBACK, seekEpoch: 1 }));
      expect(getWaterfallMarks()[0]).toMatchObject({ fileEndMs: START + 14_500 });
    } finally {
      Object.assign(vfo, keep);
    }
  });

  it('lists a file mark by its place in the file and its UTC time; "Time in file"', () => {
    fileSession(sdrService);
    act(() => {
      addWaterfallMarks([{ source: 'burst', freqHz: 145_250_000, widthHz: 12_000, startMs: Date.now(), endMs: Date.now() + 900, fileMs: START + 83_000, fileEndMs: START + 84_800, fileStartMs: START }]);
    });
    renderWithDevice(<EventsBody />, { wrapper: SdrProvider });
    const grid = screen.getByRole('grid', { name: 'Events' });
    expect(within(grid).getAllByRole('columnheader')[0]).toHaveTextContent('Time in file');
    const [row] = dataRows(grid);
    expect(row).toHaveTextContent('1:23 · 12:12:05 UTC');
    // The file's duration, not the wall clock's.
    expect(row).toHaveTextContent('1.8 s');
  });

  it('shows the position alone when the file names no start', () => {
    fileSession(sdrService, { info: { ...FILE_INFO, file: { ...FILE_INFO.file, startedAt: null } } });
    act(() => {
      addWaterfallMarks([{ source: 'burst', freqHz: 145_250_000, widthHz: 12_000, startMs: Date.now(), endMs: null, fileMs: 65_000, fileStartMs: null }]);
    });
    renderWithDevice(<EventsBody />, { wrapper: SdrProvider });
    const [row] = dataRows(screen.getByRole('grid', { name: 'Events' }));
    expect(row.cells[0]).toHaveTextContent(/^1:05$/);
  });

  it('keeps live marks in UTC wall time (positive control)', () => {
    act(() => {
      addWaterfallMarks([{ source: 'burst', freqHz: 145_250_000, widthHz: 12_000, startMs: T0, endMs: T0 + 1800 }]);
    });
    renderWithDevice(<EventsBody />, { wrapper: SdrProvider });
    const grid = screen.getByRole('grid', { name: 'Events' });
    expect(within(grid).getAllByRole('columnheader')[0]).toHaveTextContent('Time (UTC)');
    const [row] = dataRows(grid);
    expect(row.cells[0]).toHaveTextContent(/^12:10:42$/);
    expect(row).toHaveTextContent('1.8 s');
  });
});
