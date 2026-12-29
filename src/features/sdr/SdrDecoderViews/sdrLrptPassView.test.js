// App code (not a port).
// The lazy LrptView (composites from the
// decoder's planes, through ImageView) and PassView (the pass table, the locator,
// the orbital elements). Render counts through counted ImageView and
// DecoderTable stand-ins (the React 19 <Profiler> lesson), with positive
// controls.
import { act, fireEvent, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderWithIntl } from '../../../../tests/utils/render';

const counts = vi.hoisted(() => ({ image: 0, table: 0, lastImage: null, lastTable: null }));
vi.mock('./ImageView', () => ({
  default: props => {
    counts.image += 1;
    counts.lastImage = props;
    return props.image ? <canvas role="img" aria-label={props.altText} data-lines={props.image.lines} /> : <p>No image yet.</p>;
  },
}));
vi.mock('./DecoderTable', async importOriginal => {
  const Real = (await importOriginal()).default;
  return {
    default: props => {
      counts.table += 1;
      counts.lastTable = props;
      return <Real {...props} />;
    },
  };
});

const { default: LrptViewInner, compositesOf, compositeImage } = await import('./LrptView');
const { default: PassViewInner } = await import('./PassView');
const { default: ImageView } = await import('./ImageView');
const { default: DecoderTable } = await import('./DecoderTable');
const { LocatorForm } = await import('./MapView');
// The card hands the lazy views its own ImageView / DecoderTable / LocatorForm (no new shared chunk).
const LrptView = props => <LrptViewInner Picture={ImageView} {...props} />;
const PassView = props => <PassViewInner Table={DecoderTable} Locator={LocatorForm} {...props} />;

const plane = (width, lines, fill) => {
  const data = new Uint8Array(width * lines);
  for (let i = 0; i < data.length; i++) data[i] = typeof fill === 'function' ? fill(i) : fill;
  return Object.freeze({ width, lines, data });
};
const planes3 = (lines = 8) => Object.freeze({ apid65: plane(16, lines, 20), apid64: plane(16, lines, 10), apid66: plane(16, lines, 30) });
const LRPT = Object.freeze({ status: 'decoding', mode: 'qpsk72', freqOffsetHz: 1234, framesOk: 120, framesBad: 3, channels: [], truncated: false });

afterEach(() => {
  counts.image = 0;
  counts.table = 0;
  vi.restoreAllMocks();
});

describe('LrptView composites', () => {
  it('offers each channel in grey and, from three channels, RGB in APID order and one swap', () => {
    expect(compositesOf({ apid64: plane(8, 8, 1) }).map(c => c.key)).toEqual(['apid64']);
    const c = compositesOf(planes3());
    expect(c.map(x => x.key)).toEqual(['apid64', 'apid65', 'apid66', 'rgb', 'rgbSwap']);
    expect(c[3].planes).toEqual(['apid64', 'apid65', 'apid66']);
    expect(c[4].planes).toEqual(['apid66', 'apid65', 'apid64']);
    expect(compositesOf({ apid64: plane(8, 0, 0) })).toEqual([]);
    expect(compositesOf(null)).toEqual([]);
  });

  it('converts only the rows that arrived since the last call', () => {
    const cache = { current: null };
    const p = planes3(8);
    const rgb = compositesOf(p).find(x => x.key === 'rgb');
    const first = compositeImage(p, rgb, cache);
    expect(first).toMatchObject({ width: 16, height: 8, lines: 8 });
    expect([...first.rgba.subarray(0, 4)]).toEqual([10, 20, 30, 255]);
    // Grow: the old rows are kept as they were converted (not read again).
    const grown = { apid64: plane(16, 12, 99), apid65: plane(16, 12, 20), apid66: plane(16, 12, 30) };
    const second = compositeImage(grown, rgb, cache);
    expect(second.lines).toBe(12);
    expect(second.rgba[0]).toBe(10);
    expect(second.rgba[16 * 8 * 4]).toBe(99);
    // Another composite, or fewer lines (a seek), starts over.
    const grey = compositeImage(grown, { key: 'apid64', planes: ['apid64'] }, cache);
    expect([...grey.rgba.subarray(0, 4)]).toEqual([99, 99, 99, 255]);
    expect(compositeImage({ apid64: plane(16, 4, 7) }, { key: 'apid64', planes: ['apid64'] }, cache).rgba[0]).toBe(7);
    expect(compositeImage({ apid64: plane(16, 4, 7), apid65: plane(8, 4, 7) }, { key: 'x', planes: ['apid64', 'apid65'] }, cache)).toBeNull();
  });
});

describe('LrptView (lazy view)', () => {
  it('shows the decoder state in words, the composite choice and the picture named by run and composite', () => {
    const { container } = renderWithIntl(<LrptView planes={planes3()} lrpt={LRPT} name="Meteor-M LRPT" />);
    expect(screen.getByText('Decoding pictures · QPSK 72k · Offset 1.2 kHz · 120 frames good, 3 bad')).toBeInTheDocument();
    const group = screen.getByRole('group', { name: 'Picture' });
    expect(group.querySelectorAll('button')).toHaveLength(5);
    expect(screen.getByRole('button', { name: 'Channel 64' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('img')).toHaveAccessibleName('Meteor-M LRPT · Channel 64');
    fireEvent.click(screen.getByRole('button', { name: 'Colour (RGB)' }));
    expect(screen.getByRole('img')).toHaveAccessibleName('Meteor-M LRPT · Colour (RGB)');
    expect(container.querySelector('[aria-live], [role="status"], [role="alert"]')).toBeNull();
  });

  it('Save gives the blob with the shown composite; without onSave there is none', () => {
    const onSave = vi.fn();
    renderWithIntl(<LrptView planes={planes3()} lrpt={LRPT} name="M" onSave={onSave} />);
    fireEvent.click(screen.getByRole('button', { name: 'Colour, swapped (BGR)' }));
    counts.lastImage.onSave('blob');
    expect(onSave).toHaveBeenCalledWith('blob', 'rgbSwap');
    renderWithIntl(<LrptView planes={planes3()} lrpt={LRPT} name="M" />);
    expect(counts.lastImage.onSave).toBeUndefined();
  });

  it('says when the planes hit their memory cap, and shows no picture before any row', () => {
    const first = renderWithIntl(<LrptView planes={planes3()} truncated lrpt={LRPT} name="M" />);
    expect(screen.getByText('Image memory is full: new lines are no longer added.')).toBeInTheDocument();
    first.unmount();
    renderWithIntl(<LrptView planes={null} lrpt={{ ...LRPT, status: 'searching' }} name="M" />);
    expect(screen.getByText('Searching for the signal · QPSK 72k · 120 frames good, 3 bad')).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Picture' })).toBeNull();
  });

  it('render counts: the same planes render nothing again; new rows render (positive control)', () => {
    const p = planes3(8);
    const control = {};
    function Harness() {
      const [state, set] = useState({ planes: p, tick: 0 });
      control.set = set;
      return <LrptViewInner Picture={ImageView} planes={state.planes} lrpt={LRPT} name="M" />;
    }
    renderWithIntl(<Harness />);
    const before = counts.image;
    for (let i = 1; i < 5; i++) act(() => control.set({ planes: p, tick: i }));
    expect(counts.image).toBe(before);
    act(() => control.set({ planes: planes3(16), tick: 9 }));
    expect(counts.image).toBeGreaterThan(before);
    expect(counts.lastImage.image.lines).toBe(16);
  });
});

const COLUMNS = Object.freeze([
  { key: 'aos_utc', labelKey: 'SdrDecoderMeteor.columns.aos_utc', kind: 'time' },
  { key: 'satellite', labelKey: 'SdrDecoderMeteor.columns.satellite', kind: 'text' },
  { key: 'max_el_deg', labelKey: 'SdrDecoderMeteor.columns.max_el_deg', kind: 'deg' },
  { key: 'aos_az_deg', labelKey: 'SdrDecoderMeteor.columns.aos_az_deg', kind: 'deg' },
  { key: 'los_az_deg', labelKey: 'SdrDecoderMeteor.columns.los_az_deg', kind: 'deg' },
  { key: 'duration_s', labelKey: 'SdrDecoderMeteor.columns.duration_s', kind: 'int' },
  { key: 'los_utc', labelKey: 'SdrDecoderMeteor.columns.los_utc', kind: 'time' },
  { key: 'state', labelKey: 'SdrDecoderMeteor.columns.state', kind: 'text', valuesKey: 'SdrDecoderMeteor.passState' },
]);
const ROWS = Object.freeze([
  { key: 'p1', cells: { aos_utc: Date.UTC(2026, 9, 30, 9, 12, 5), satellite: 'METEOR-LIKE', max_el_deg: 47.3, aos_az_deg: 12, los_az_deg: 171, duration_s: 812, los_utc: Date.UTC(2026, 9, 30, 9, 25, 37), state: 'next' }, noradId: 99101, tleAgeDays: 1 },
]);
const TABLE = Object.freeze({ columns: COLUMNS, rows: ROWS });
const NOW = Date.UTC(2026, 9, 30, 8, 0, 0);
const pass = (props = {}) => (
  <PassView table={TABLE} receiver={{ grid: 'KO02md' }} tle={{ count: 2, oldestEpochMs: NOW - 3 * 86_400_000 }} receiverGrid="KO02md" onSetReceiver={() => {}} tleText="" onSetTle={() => ({ ok: true, count: 2 })} nowMs={NOW} labelledBy="t" {...props} />
);

// The engine's frozen pass columns (meteor/passes.js) name keys the four
// locales have: a valuesKey that resolves nowhere shows the raw value ("next").
describe('the pass columns and the messages agree', () => {
  it('every labelKey, and every value of each valuesKey, exists in en, pl, de and it', async () => {
    const { PASS_COLUMNS } = await import('@/sdr/decoders/meteor/passes.js');
    const at = (obj, dotted) => dotted.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
    for (const locale of ['en', 'pl', 'de', 'it']) {
      const messages = { SdrDecoderMeteor: (await import(`@/i18n/messages/${locale}/SdrDecoderMeteor.json`)).default };
      for (const col of PASS_COLUMNS) {
        expect(typeof at(messages, col.labelKey), `${locale} ${col.labelKey}`).toBe('string');
        if (col.valuesKey) for (const v of ['now', 'next', 'later']) expect(typeof at(messages, `${col.valuesKey}.${v}`), `${locale} ${col.valuesKey}.${v}`).toBe('string');
      }
    }
    // Positive control: a key that is not there is caught.
    expect(at({ SdrDecoderMeteor: {} }, 'SdrDecoderMeteor.state.next')).toBeUndefined();
  });

  // The pass angles are rounded to 0.1° by the
  // Worker, so a whole number keeps its ".0" next to "10.8°" in the table.
  it('pass angles always show one decimal; other degree columns keep 0 … 1', async () => {
    const { PASS_COLUMNS } = await import('@/sdr/decoders/meteor/passes.js');
    const { cellText } = await import('./viewFormat');
    const fmt = { number: (v, min, max) => v.toLocaleString('en', { minimumFractionDigits: min, maximumFractionDigits: max, useGrouping: false }) };
    const t = (key, { value } = {}) => (key === 'units.deg' ? `${value}°` : key);
    const el = PASS_COLUMNS.find(c => c.key === 'max_el_deg');
    expect(cellText(el, 11, fmt, t)).toBe('11.0°');
    expect(cellText(el, 10.8, fmt, t)).toBe('10.8°');
    for (const key of ['aos_az_deg', 'los_az_deg']) expect(cellText(PASS_COLUMNS.find(c => c.key === key), 270, fmt, t)).toBe('270.0°');
    // Positive control: a plain degree column (ADS-B heading) is unchanged.
    expect(cellText({ key: 'heading', kind: 'deg' }, 270, fmt, t)).toBe('270°');
  });
});

describe('PassView (lazy view)', () => {
  it('lists the passes with translated columns and states, and the elements\' age', () => {
    renderWithIntl(pass());
    expect(screen.getByRole('columnheader', { name: /Highest elevation/ })).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: 'Next' })).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: 'METEOR-LIKE' })).toBeInTheDocument();
    expect(screen.getByText('2 satellites, oldest elements 3 days old.')).toBeInTheDocument();
    expect(screen.queryByText(/more than 14 days old/)).toBeNull();
    expect(screen.getByText('Receiver locator: KO02md')).toBeInTheDocument();
  });

  it('without a locator: the locator control asks for one and the table stays empty', () => {
    renderWithIntl(pass({ receiverGrid: null, receiver: null }));
    expect(screen.getAllByText('Set your locator to see when satellites pass over you. It stays on this device.').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByRole('textbox', { name: 'Locator' })).toBeInTheDocument();
    expect(screen.queryByRole('cell', { name: 'METEOR-LIKE' })).toBeNull();
  });

  it('without elements it says so; old elements get the 14-day warning', () => {
    renderWithIntl(pass({ tle: null, table: { columns: COLUMNS, rows: [] } }));
    expect(screen.getByText('No orbital elements yet.')).toBeInTheDocument();
    expect(screen.getByText('Paste orbital elements (TLEs) to see passes.')).toBeInTheDocument();
    renderWithIntl(pass({ tle: { count: 1, oldestEpochMs: NOW - 20 * 86_400_000 } }));
    expect(screen.getByText(/more than 14 days old/)).toBeInTheDocument();
  });

  it('pasting elements saves them through onSetTle; a refusal is named and focuses the field', () => {
    const onSetTle = vi.fn(text => (text?.includes('bad') ? { ok: false, reason: 'checksum' } : { ok: true, count: 1 }));
    renderWithIntl(pass({ onSetTle }));
    const area = screen.getByRole('textbox', { name: 'Orbital elements (TLE)' });
    fireEvent.change(area, { target: { value: 'bad lines' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save elements' }));
    expect(onSetTle).toHaveBeenCalledWith('bad lines');
    expect(screen.getByRole('alert')).toHaveTextContent('checksum does not match');
    expect(area).toHaveAttribute('aria-invalid', 'true');
    expect(area).toHaveFocus();
    fireEvent.change(area, { target: { value: '1 good\n2 good' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save elements' }));
    expect(screen.getByRole('status')).toHaveTextContent('1 satellite saved.');
    fireEvent.change(area, { target: { value: '   ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save elements' }));
    expect(onSetTle).toHaveBeenLastCalledWith(null);
  });

  it('Fetch shows only when offered, says what it sends, and reports the answer', async () => {
    renderWithIntl(pass());
    expect(screen.queryByRole('button', { name: 'Fetch from CelesTrak' })).toBeNull();
    const onFetchTle = vi.fn(async () => ({ ok: true, count: 2 }));
    renderWithIntl(pass({ onFetchTle }));
    const button = screen.getByRole('button', { name: 'Fetch from CelesTrak' });
    expect(button).toHaveAccessibleDescription(/your locator is not sent/);
    await act(async () => { fireEvent.click(button); });
    expect(onFetchTle).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('status')).toHaveTextContent('2 satellites fetched.');
  });

  // The Button's own `loading` aria-disabled must not be
  // overridden by the wait's aria-disabled while a fetch is under way.
  it('while a fetch runs the button stays focusable, aria-busy and aria-disabled', async () => {
    let finish;
    const onFetchTle = vi.fn(() => new Promise(resolve => { finish = resolve; }));
    renderWithIntl(pass({ onFetchTle }));
    const button = screen.getByRole('button', { name: 'Fetch from CelesTrak' });
    await act(async () => { fireEvent.click(button); });
    expect(button).toHaveAttribute('aria-busy', 'true');
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button).not.toBeDisabled();
    await act(async () => { finish({ ok: true, count: 1 }); });
    expect(button).not.toHaveAttribute('aria-busy');
  });

  // Fetch refusals are one polite
  // toast each, and the button waits out CelesTrak's 2 h interval with its
  // reason, aria-disabled (focusable), never calling the service meanwhile.
  it('a refused fetch is a polite toast naming the reason; the paste field stays clean', async () => {
    const answers = [
      [{ ok: false, reason: 'network' }, 'CelesTrak could not be reached.'],
      [{ ok: false, reason: 'catalogue' }, 'CelesTrak cannot be asked for these satellites: paste their elements instead.'],
      [{ ok: false, reason: 'tooLong' }, 'CelesTrak\'s answer was too long.'],
      [{ ok: false, reason: 'checksum' }, 'A line\'s checksum does not match: copy the elements again.'],
      [{ ok: false, reason: 'whatever' }, 'The elements could not be saved.'],
    ];
    for (const [answer, text] of answers) {
      const showToast = vi.fn(); // showOnce keeps its 6 s memory per toast queue
      const onFetchTle = vi.fn(async () => answer);
      const view = renderWithIntl(pass({ onFetchTle, showToast }));
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Fetch from CelesTrak' })); });
      const [message, , , , options] = showToast.mock.calls.at(-1);
      expect(message, answer.reason).toBe(text);
      expect(options).toEqual({ live: 'polite' });
      expect(screen.getByRole('textbox', { name: 'Orbital elements (TLE)' })).not.toHaveAttribute('aria-invalid', 'true');
      expect(screen.queryByRole('status')).toBeNull();
      expect(showToast).toHaveBeenCalledTimes(1);
      view.unmount();
    }
  });

  it('after a fetch the button waits out 2 h: aria-disabled with the time, no call, a toast; then usable again', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      vi.setSystemTime(NOW);
      const showToast = vi.fn();
      const onFetchTle = vi.fn(async () => ({ ok: true, count: 1 }));
      renderWithIntl(pass({ onFetchTle, showToast, tleFetchedAt: new Date(NOW - 30 * 60_000).toISOString() }));
      const button = screen.getByRole('button', { name: 'Fetch from CelesTrak' });
      expect(button).toHaveAttribute('aria-disabled', 'true');
      expect(button).toHaveAccessibleDescription(/fetch again after 09:30 UTC\./);
      await act(async () => { fireEvent.click(button); });
      expect(onFetchTle).not.toHaveBeenCalled();
      expect(showToast).toHaveBeenCalledTimes(1);
      expect(showToast.mock.calls[0][0]).toMatch(/09:30 UTC/);
      await act(async () => { vi.advanceTimersByTime(90 * 60_000 + 1); });
      expect(button).not.toHaveAttribute('aria-disabled');
      await act(async () => { fireEvent.click(button); });
      expect(onFetchTle).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a `recent` or HTTP refusal starts the wait (positive control: a network failure does not)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      vi.setSystemTime(NOW);
      for (const [answer, waits] of [
        [{ ok: false, reason: 'recent', nextAtMs: NOW + 45 * 60_000 }, '08:45'],
        [{ ok: false, reason: 'status', status: 503 }, '10:00'],
        [{ ok: false, reason: 'network' }, null],
      ]) {
        const showToast = vi.fn();
        const view = renderWithIntl(pass({ onFetchTle: vi.fn(async () => answer), showToast }));
        const button = screen.getByRole('button', { name: 'Fetch from CelesTrak' });
        await act(async () => { fireEvent.click(button); });
        if (answer.reason === 'status') expect(showToast.mock.calls[0][0]).toBe('CelesTrak answered 503. It is not asked again for 2 hours.');
        if (waits) {
          expect(button, answer.reason).toHaveAttribute('aria-disabled', 'true');
          expect(button).toHaveAccessibleDescription(new RegExp(`fetch again after ${waits} UTC`));
        } else {
          expect(button, answer.reason).not.toHaveAttribute('aria-disabled');
        }
        view.unmount();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('makes no network request on render, paste or save', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() => Promise.reject(new Error('no')));
    renderWithIntl(pass({ receiverGrid: null, receiver: null }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Orbital elements (TLE)' }), { target: { value: 'x' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save elements' }));
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('render counts: the same props render the table nothing again; a new table renders (positive control)', () => {
    const control = {};
    const onSetReceiver = () => {};
    const onSetTle = () => ({ ok: true, count: 1 });
    const tle = { count: 2, oldestEpochMs: NOW };
    const receiver = { grid: 'KO02md' };
    function Harness() {
      const [state, set] = useState({ table: TABLE, tick: 0 });
      control.set = set;
      return <PassViewInner Table={DecoderTable} Locator={LocatorForm} table={state.table} receiver={receiver} tle={tle} receiverGrid="KO02md" onSetReceiver={onSetReceiver} tleText="" onSetTle={onSetTle} nowMs={NOW} labelledBy="t" />;
    }
    renderWithIntl(<Harness />);
    const before = counts.table;
    for (let i = 1; i < 5; i++) act(() => control.set({ table: TABLE, tick: i }));
    expect(counts.table).toBe(before);
    act(() => control.set({ table: { columns: COLUMNS, rows: [...ROWS] }, tick: 9 }));
    expect(counts.table).toBeGreaterThan(before);
  });
});
