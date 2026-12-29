// App code (not a port).
// The decoder views render props
// only; the list and the table hold still while focused and with the Pause
// toggle (WCAG 2.2.2), never on <body> when a row leaves; no live region on
// decoder output; the image's alt text carries the pass; the map always
// has its table twin and loads its renderer only when shown; exports only
// for L0.
import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithIntl } from '../../../../tests/utils/render';
import {
  ENCRYPTED_ROW, FIXTURE_GRID, TABLE_COLUMNS, imageInProgress, listRows, mapView, tableRows,
} from '../../../../tests/unit/helpers/decoderOutputFixtures';
import en from '@/i18n/messages/en/SdrDecoderViews.json';
import pl from '@/i18n/messages/pl/SdrDecoderViews.json';
import de from '@/i18n/messages/de/SdrDecoderViews.json';
import it_ from '@/i18n/messages/it/SdrDecoderViews.json';
import { MAP_KEYS } from './map/mapKeys';
import { SurfaceShownProvider } from '../surfaceShown';

// The map renderer is a lazy chunk: the factory runs only when MapView imports it.
const mapImports = vi.hoisted(() => ({ count: 0 }));
vi.mock('./map/MapCanvas', () => {
  mapImports.count += 1;
  return {
    default: function FakeMapCanvas({ label, receiver, points, onSetReceiver }) {
      return (
        <div role="group" aria-label={label} tabIndex={0} data-testid="fake-map" data-receiver={receiver ? `${receiver.lat.toFixed(2)},${receiver.lon.toFixed(2)}` : ''} data-points={points.length}>
          {onSetReceiver ? <button type="button" onClick={() => onSetReceiver('JO91aa')}>Use my location</button> : null}
        </div>
      );
    },
  };
});
const mapLoads = vi.hoisted(() => ({ count: 0 }));
vi.mock('./map/mapData', () => ({
  loadMapData: () => {
    mapLoads.count += 1;
    return Promise.resolve({ v: 1, layers: { land: [], coast: [], borders: [] } });
  },
}));

const { default: MessageList } = await import('./MessageList');
const { default: DecoderTable } = await import('./DecoderTable');
const { default: ImageView } = await import('./ImageView');
const { default: MapView } = await import('./MapView');
const { default: ExportMenu } = await import('./ExportMenu');

const Caption = ({ id = 'cap', children = 'Output' }) => <h3 id={id}>{children}</h3>;

const domRows = container => container.querySelectorAll('[role="row"][data-key]');

describe('MessageList', () => {
  it('windows a fixed number of DOM rows, caps at 500 and says how many were dropped', () => {
    const { container } = renderWithIntl(<><Caption /><MessageList rows={listRows(600)} dropped={7} labelledBy="cap" /></>);
    const grid = screen.getByRole('grid', { name: 'Output' });
    // 500 shown + the header row.
    expect(grid).toHaveAttribute('aria-rowcount', '501');
    const n = domRows(container).length;
    expect(n).toBeGreaterThan(0);
    expect(n).toBeLessThanOrEqual(40);
    // 100 over the cap plus 7 the decoder already dropped.
    expect(screen.getByText('107 older messages are no longer shown.')).toBeInTheDocument();
    // Newest first: the first row is message 600.
    expect(domRows(container)[0]).toHaveTextContent('Message 600');
    // No live region on decoder output.
    expect(container.querySelector('[aria-live]')).toBeNull();
    expect(container.querySelector('[role="log"], [role="status"], [role="alert"]')).toBeNull();
  });

  it('is one tab stop; arrows, Home and End move; End renders the far row (windowing keeps the cursor)', async () => {
    const { container, user } = renderWithIntl(<><Caption /><MessageList rows={listRows(600)} dropped={0} labelledBy="cap" /></>);
    const rows = [...domRows(container)];
    expect(rows.filter(r => r.tabIndex === 0)).toHaveLength(1);
    rows[0].focus();
    await user.keyboard('{ArrowDown}');
    expect(document.activeElement).toHaveTextContent('Message 599');
    await user.keyboard('{End}');
    expect(document.activeElement).toHaveTextContent('Message 101');
    expect(document.activeElement).toHaveAttribute('aria-rowindex', '501');
    await user.keyboard('{Home}');
    expect(document.activeElement).toHaveTextContent('Message 600');
  });

  it('freezes while focus is inside and resumes when it leaves', () => {
    const { container, rerender } = renderWithIntl(<><Caption /><MessageList rows={listRows(10)} dropped={0} labelledBy="cap" /><button type="button">elsewhere</button></>);
    act(() => domRows(container)[0].focus());
    expect(screen.getByText('Updates pause while you are in the list.')).toBeInTheDocument();
    rerender(<><Caption /><MessageList rows={listRows(12)} dropped={0} labelledBy="cap" /><button type="button">elsewhere</button></>);
    expect(domRows(container)[0]).toHaveTextContent('Message 10');
    act(() => screen.getByRole('button', { name: 'elsewhere' }).focus());
    expect(domRows(container)[0]).toHaveTextContent('Message 12');
    expect(screen.queryByText('Updates pause while you are in the list.')).toBeNull();
  });

  it('the Pause toggle holds the rows (aria-pressed) until pressed again', async () => {
    vi.useFakeTimers();
    try {
      const { container, rerender } = renderWithIntl(<><Caption /><MessageList rows={listRows(5)} dropped={0} labelledBy="cap" /></>);
      const toggle = screen.getByRole('button', { name: 'Pause updates' });
      expect(toggle).toHaveAttribute('aria-pressed', 'false');
      fireEvent.click(toggle);
      expect(toggle).toHaveAttribute('aria-pressed', 'true');
      rerender(<><Caption /><MessageList rows={listRows(9)} dropped={0} labelledBy="cap" /></>);
      act(() => vi.advanceTimersByTime(5000));
      expect(domRows(container)[0]).toHaveTextContent('Message 5');
      // The paused note sits below the list, never above it.
      const note = screen.getByText(/Updates paused/);
      expect(screen.getByRole('grid').compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      fireEvent.click(toggle);
      expect(toggle).toHaveAttribute('aria-pressed', 'false');
      expect(domRows(container)[0]).toHaveTextContent('Message 9');
    } finally {
      vi.useRealTimers();
    }
  });

  it('a focused row that leaves hands focus to the nearest row, never <body>', () => {
    const { container, rerender } = renderWithIntl(<><Caption /><MessageList rows={listRows(5)} dropped={0} labelledBy="cap" /></>);
    const target = [...domRows(container)].find(r => r.textContent.includes('Message 3'));
    act(() => target.focus());
    // The window loses focus: focus leaves for nowhere, the list resumes.
    act(() => { fireEvent.blur(target, { relatedTarget: null }); });
    const without = listRows(5).filter(r => r.key !== 'm2');
    rerender(<><Caption /><MessageList rows={without} dropped={0} labelledBy="cap" /></>);
    expect(document.activeElement).not.toBe(document.body);
    expect(container.contains(document.activeElement)).toBe(true);
    expect(document.activeElement.getAttribute('role')).toBe('row');
  });

  it('an encrypted row reads "encrypted" and shows no payload', () => {
    const { container } = renderWithIntl(<><Caption /><MessageList rows={[ENCRYPTED_ROW]} dropped={0} labelledBy="cap" /></>);
    expect(within(container).getByText('encrypted')).toBeInTheDocument();
    expect(container.textContent).not.toContain('SECRET');
    expect(container.innerHTML).not.toContain('SECRET');
  });

  it('a row with a labelKey shows its translation (an ADS-B alert), the aircraft as its meta', () => {
    const alert = Object.freeze({
      key: 'x1', atMs: 0, freqHz: 1_090_000_000, kind: 'alert', alert: 'sq7700', icao: '48AF00', call: 'LOT123',
      labelKey: 'SdrDecoderAdsb.alerts.sq7700', text: '48AF00 LOT123 · 7700',
    });
    const { container } = renderWithIntl(<><Caption /><MessageList rows={[alert]} dropped={0} labelledBy="cap" /></>);
    const row = container.querySelector('[data-key="x1"]');
    expect(row).toHaveTextContent('Squawk 7700: emergency');
    expect(row).toHaveTextContent('48AF00 LOT123');
    expect(row).not.toHaveTextContent('· 7700');
    expect(row).toHaveTextContent('1090.000 MHz');
  });

  it('POCSAG rows carry RIC, function and kind; ACARS rows mark a failed check and an incomplete message', () => {
    const rows = [
      Object.freeze({ key: 'p1', atMs: 0, freqHz: 439_987_500, ric: 2504, func: 'D', kind: 'alpha', text: 'DAPNET TEST 1200', truncated: false }),
      Object.freeze({ key: 'p2', atMs: 1000, freqHz: 439_987_500, ric: 8, func: 'A', kind: 'tone', text: '', truncated: true }),
      Object.freeze({ key: 'a1', atMs: 2000, freqHz: 131_725_000, text: 'FUEL 12.4', bcsOk: false, incomplete: false, blocks: 1 }),
      Object.freeze({ key: 'a2', atMs: 3000, freqHz: 131_725_000, text: 'ETA 1432', bcsOk: true, incomplete: true, blocks: 2 }),
      Object.freeze({ key: 'a3', atMs: 4000, freqHz: 131_725_000, text: 'OK', bcsOk: true, incomplete: false, blocks: 1 }),
    ];
    const { container } = renderWithIntl(<><Caption /><MessageList rows={rows} dropped={0} labelledBy="cap" /></>);
    const row = key => container.querySelector(`[data-key="${key}"]`);
    expect(row('p1')).toHaveTextContent('RIC 2504');
    expect(row('p1')).toHaveTextContent('Function D');
    expect(row('p1')).toHaveTextContent('Text');
    expect(row('p1')).toHaveTextContent('DAPNET TEST 1200');
    expect(row('p2')).toHaveTextContent('Tone only');
    expect(row('p2')).toHaveTextContent('Message cut off');
    expect(row('a1')).toHaveTextContent('Check failed');
    expect(row('a2')).toHaveTextContent('Message incomplete');
    expect(row('a3')).not.toHaveTextContent('Check failed');
    expect(row('a3')).not.toHaveTextContent('Message incomplete');
    // Still exactly three cells a row: the meta is part of the message cell.
    expect(row('p1').querySelectorAll('[role="gridcell"]')).toHaveLength(3);
  });

  it('shows an empty state', () => {
    renderWithIntl(<><Caption /><MessageList rows={[]} dropped={0} labelledBy="cap" /></>);
    expect(screen.getByText('No messages yet.')).toBeInTheDocument();
  });

  it('a Mode A/C row shows its squawk, reply count, SPI, match and Mode C altitude', () => {
    const rows = [
      Object.freeze({ key: 'ac:1234', atMs: 0, kind: 'modeAC', code: '1234', altitudeFt: 32400, spi: false, count: 3, matched: null, emergency: null }),
      Object.freeze({ key: 'ac:2077', atMs: 1000, kind: 'modeAC', code: '2077', altitudeFt: null, spi: true, count: 1, matched: 'AABBCC', emergency: null }),
    ];
    const { container } = renderWithIntl(<><Caption /><MessageList rows={rows} dropped={0} labelledBy="cap" /></>);
    const row = key => container.querySelector(`[data-key="${key}"]`);
    expect(row('ac:1234')).toHaveTextContent('Squawk 1234');
    expect(row('ac:1234')).toHaveTextContent('3 replies');
    expect(row('ac:1234')).toHaveTextContent('if Mode C');
    expect(row('ac:1234')).not.toHaveTextContent('Ident (SPI)');
    expect(row('ac:2077')).toHaveTextContent('Squawk 2077');
    expect(row('ac:2077')).toHaveTextContent('1 reply');
    expect(row('ac:2077')).toHaveTextContent('Ident (SPI)');
    expect(row('ac:2077')).toHaveTextContent('Same code as aircraft AABBCC');
    expect(row('ac:2077')).not.toHaveTextContent('if Mode C');
  });
});

describe('DecoderTable', () => {
  const header = name => screen.getByRole('columnheader', { name: new RegExp(`^${name}`) });

  it('a <table> with keyed rows, numbers through the page locale', () => {
    const { container } = renderWithIntl(<><Caption /><DecoderTable columns={TABLE_COLUMNS} rows={tableRows(3)} labelledBy="cap" /></>);
    const table = screen.getByRole('table', { name: 'Output' });
    expect(table.tagName).toBe('TABLE');
    const rows = container.querySelectorAll('tbody tr');
    expect([...rows].map(r => r.dataset.key)).toEqual(['r0', 'r1', 'r2']);
    expect(rows[1]).toHaveTextContent('144.825 MHz');
    expect(rows[1]).toHaveTextContent('10:01:00');
    expect(rows[1]).toHaveTextContent('43.75 km');
    expect(rows[1]).toHaveTextContent('47°');
    expect(container.querySelector('[aria-live]')).toBeNull();
  });

  it('narrow-ready: explicit table roles survive the stacked layout, each cell names its column, a wide table is marked', () => {
    const wide = [...TABLE_COLUMNS, ...TABLE_COLUMNS.map(c => ({ ...c, key: `${c.key}2` }))].slice(0, 11);
    const { container, rerender } = renderWithIntl(<><Caption /><DecoderTable columns={TABLE_COLUMNS} rows={tableRows(2)} labelledBy="cap" /></>);
    const table = container.querySelector('table');
    expect(table).toHaveAttribute('role', 'table');
    expect(table).not.toHaveAttribute('data-wide');
    expect(container.querySelector('thead')).toHaveAttribute('role', 'rowgroup');
    expect(container.querySelector('tbody tr')).toHaveAttribute('role', 'row');
    expect(container.querySelector('th')).toHaveAttribute('role', 'columnheader');
    const cells = container.querySelectorAll('tbody tr:first-child td');
    expect([...cells].every(td => td.getAttribute('role') === 'cell')).toBe(true);
    const names = [...container.querySelectorAll('th')].map(th => th.textContent);
    expect([...cells].map(td => td.dataset.label)).toEqual(names);
    rerender(<><Caption /><DecoderTable columns={wide} rows={tableRows(2)} labelledBy="cap" /></>);
    expect(container.querySelector('table')).toHaveAttribute('data-wide', 'true');
  });

  it('a very wide table (12 or more columns, ADS-B has 15) is marked for the card layout below 60rem too', async () => {
    const many = n => Array.from({ length: n }, (_, i) => ({ ...TABLE_COLUMNS[i % TABLE_COLUMNS.length], key: `c${i}` }));
    const { container, rerender } = renderWithIntl(<><Caption /><DecoderTable columns={many(11)} rows={tableRows(2)} labelledBy="cap" /></>);
    expect(container.querySelector('table')).toHaveAttribute('data-wide', 'true');
    expect(container.querySelector('table')).not.toHaveAttribute('data-very-wide');
    rerender(<><Caption /><DecoderTable columns={many(12)} rows={tableRows(2)} labelledBy="cap" /></>);
    expect(container.querySelector('table')).toHaveAttribute('data-very-wide', 'true');
    rerender(<><Caption /><DecoderTable columns={many(11)} rows={tableRows(2)} labelledBy="cap" rowAction={() => null} /></>);
    expect(container.querySelector('table')).toHaveAttribute('data-very-wide', 'true');
    // The stylesheet stacks a very wide table from 60rem down (the card rules are one mixin).
    const { readFileSync } = await import('node:fs');
    const scss = readFileSync('src/features/sdr/SdrDecoderViews/DecoderTable.module.scss', 'utf8');
    expect(scss).toMatch(/@container \(max-width: 60rem\)\s*\{\s*\.table\[data-very-wide\]\s*\{\s*@include card-rows;/);
    expect(scss).toMatch(/@container \(max-width: 22rem\)\s*\{\s*\.table\[data-wide\]\s*\{\s*@include card-rows;/);
  });

  it('uses the decimal comma in Polish', async () => {
    const { NextIntlClientProvider } = await import('next-intl');
    const messagesPl = (await import('@/i18n/messages/pl/sdr.js')).default;
    const { render } = await import('@testing-library/react');
    const { container } = render(
      <NextIntlClientProvider locale="pl" messages={messagesPl} timeZone="UTC">
        <Caption /><DecoderTable columns={TABLE_COLUMNS} rows={tableRows(2)} labelledBy="cap" />
      </NextIntlClientProvider>,
    );
    expect(container.querySelectorAll('tbody tr')[1]).toHaveTextContent('43,75 km');
  });

  it('cycles aria-sort none → ascending → descending → none on a column button', async () => {
    const { container, user } = renderWithIntl(<><Caption /><DecoderTable columns={TABLE_COLUMNS} rows={tableRows(6)} labelledBy="cap" /></>);
    const keys = () => [...container.querySelectorAll('tbody tr')].map(r => r.dataset.key);
    expect(header('Count')).not.toHaveAttribute('aria-sort');
    const button = within(header('Count')).getByRole('button');
    await user.click(button);
    expect(header('Count')).toHaveAttribute('aria-sort', 'ascending');
    const counts = () => [...container.querySelectorAll('tbody tr')].map(r => Number(r.children[2].textContent));
    expect(counts()).toEqual([...counts()].sort((a, b) => a - b));
    await user.click(button);
    expect(header('Count')).toHaveAttribute('aria-sort', 'descending');
    expect(counts()).toEqual([...counts()].sort((a, b) => b - a));
    await user.click(button);
    expect(header('Count')).not.toHaveAttribute('aria-sort');
    expect(keys()).toEqual(['r0', 'r1', 'r2', 'r3', 'r4', 'r5']);
    // Only one column is sorted at a time.
    await user.click(within(header('Call sign')).getByRole('button'));
    expect(container.querySelectorAll('[aria-sort]')).toHaveLength(1);
  });

  it('freezes while focused and with the toggle, then resumes', async () => {
    vi.useFakeTimers();
    try {
      const { container, rerender } = renderWithIntl(<><Caption /><DecoderTable columns={TABLE_COLUMNS} rows={tableRows(2)} labelledBy="cap" /><button type="button">elsewhere</button></>);
      const count = () => container.querySelectorAll('tbody tr').length;
      act(() => within(header('Count')).getByRole('button').focus());
      rerender(<><Caption /><DecoderTable columns={TABLE_COLUMNS} rows={tableRows(4)} labelledBy="cap" /><button type="button">elsewhere</button></>);
      expect(count()).toBe(2);
      act(() => screen.getByRole('button', { name: 'elsewhere' }).focus());
      expect(count()).toBe(4);
      const toggle = screen.getByRole('button', { name: 'Pause updates' });
      fireEvent.click(toggle);
      expect(toggle).toHaveAttribute('aria-pressed', 'true');
      rerender(<><Caption /><DecoderTable columns={TABLE_COLUMNS} rows={tableRows(6)} labelledBy="cap" /><button type="button">elsewhere</button></>);
      act(() => vi.advanceTimersByTime(3000));
      expect(count()).toBe(4);
      fireEvent.click(toggle);
      expect(count()).toBe(6);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('ImageView', () => {
  it('a role="img" canvas whose alt text holds mode, size, lines, time and frequency', () => {
    renderWithIntl(<ImageView image={imageInProgress()} />);
    const img = screen.getByRole('img');
    const alt = img.getAttribute('aria-label');
    expect(alt).toContain('Robot36');
    expect(alt).toContain('320 × 256');
    expect(alt).toContain('120 of 256');
    expect(alt).toContain('10:00:00 UTC');
    expect(alt).toContain('137.100 MHz');
    expect(screen.queryByRole('button', { name: 'Save PNG' })).toBeNull();
  });

  it('a given altText leads the alt text', () => {
    renderWithIntl(<ImageView image={imageInProgress()} altText="NOAA 19 pass" />);
    expect(screen.getByRole('img').getAttribute('aria-label')).toMatch(/^NOAA 19 pass\. Robot36/);
  });

  it('"Save PNG" only with onSave, and it hands over a PNG blob', async () => {
    const blob = new Blob(['x'], { type: 'image/png' });
    const spy = vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function toBlob(cb, type) {
      expect(type).toBe('image/png');
      cb(blob);
    });
    const onSave = vi.fn();
    const { user } = renderWithIntl(<ImageView image={imageInProgress()} onSave={onSave} />);
    await user.click(screen.getByRole('button', { name: 'Save PNG' }));
    expect(onSave).toHaveBeenCalledWith(blob);
    spy.mockRestore();
  });

  it('says so when there is no image yet', () => {
    renderWithIntl(<ImageView image={null} />);
    expect(screen.getByText('No image yet.')).toBeInTheDocument();
  });
});

describe('MapView', () => {
  beforeEach(() => {
    mapImports.count = 0;
    mapLoads.count = 0;
  });

  it('a point known only by its locator (FT8, FT4) shows the locator in the twin, never degrees', () => {
    const points = [{ key: 'SP5ABC', label: 'SP5ABC', grid: 'KO02', lat: 52.5, lon: 21, atMs: 1 }];
    renderWithIntl(<MapView map={{ points, tracks: [], ringsKm: [1000], fit: 'points' }} receiver={null} onSetReceiver={() => {}} />);
    const twin = screen.getByRole('table', { name: 'Positions on the map' });
    expect(within(twin).getByRole('columnheader', { name: /Locator/ })).toBeInTheDocument();
    expect(within(twin).queryByRole('columnheader', { name: /Latitude/ })).toBeNull();
    expect(within(twin).getByRole('cell', { name: 'KO02' })).toBeInTheDocument();
  });

  it('always renders the table twin and the summary, with distances when a locator is set', async () => {
    renderWithIntl(<MapView map={mapView()} receiver={FIXTURE_GRID} onSetReceiver={() => {}} />);
    expect(screen.getByText('5 positions, nearest 19.5 km.')).toBeInTheDocument();
    const twin = screen.getByRole('table', { name: 'Positions on the map' });
    expect(within(twin).getAllByRole('row')).toHaveLength(6);
    expect(within(twin).getByRole('columnheader', { name: /Distance/ })).toBeInTheDocument();
    expect(await screen.findByTestId('fake-map')).toBeInTheDocument();
  });

  it('without a receiver: no distances, the "set your locator" form, and a valid entry is handed up', async () => {
    const onSetReceiver = vi.fn();
    const { user } = renderWithIntl(<MapView map={mapView()} receiver={null} onSetReceiver={onSetReceiver} />);
    expect(screen.getByText('5 positions.')).toBeInTheDocument();
    expect(screen.getByText('Set your locator to see distances and range rings.')).toBeInTheDocument();
    const twin = screen.getByRole('table', { name: 'Positions on the map' });
    expect(within(twin).queryByRole('columnheader', { name: /Distance/ })).toBeNull();
    const field = screen.getByRole('textbox', { name: 'Locator' });
    await user.type(field, 'nonsense{Enter}');
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(onSetReceiver).not.toHaveBeenCalled();
    await user.clear(field);
    await user.type(field, 'ko02ME{Enter}');
    expect(onSetReceiver).toHaveBeenCalledWith('KO02me');
    expect(document.activeElement).not.toBe(document.body);
  });

  it('loads the renderer and the data only when shown, once (import spy)', async () => {
    // A fresh module registry, so the lazy import() of the renderer is
    // this test's own whatever ran before (React and next-intl are external
    // and stay shared).
    vi.resetModules();
    mapImports.count = 0;
    mapLoads.count = 0;
    vi.doMock('./map/MapCanvas', () => {
      mapImports.count += 1;
      return { default: ({ label }) => <div role="group" aria-label={label} data-testid="fake-map" /> };
    });
    // The real data loader, with fetch spied: one request, on first show.
    vi.doUnmock('./map/mapData');
    const json = { v: 1, source: { name: 'Natural Earth', version: 't', scale: '1:50m', url: 'https://example.invalid/' }, quant: 0.01, layers: { land: [], coast: [], borders: [] } };
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify(json), { status: 200 }));
    const { default: FreshMapView } = await import('./MapView');
    const { SurfaceShownProvider: Shown } = await import('../surfaceShown');
    const view = mapView();
    const { rerender } = renderWithIntl(<Shown value={false}><FreshMapView map={view} receiver={null} /></Shown>);
    await act(async () => { await Promise.resolve(); });
    expect(mapImports.count).toBe(0);
    expect(fetchSpy).not.toHaveBeenCalled();
    // The twin is there even before the map: never the only way to read it.
    expect(screen.getByRole('table', { name: 'Positions on the map' })).toBeInTheDocument();
    rerender(<Shown value><FreshMapView map={view} receiver={null} /></Shown>);
    expect(await screen.findByTestId('fake-map')).toBeInTheDocument();
    expect(mapImports.count).toBe(1);
    await act(async () => { await Promise.resolve(); });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy.mock.calls[0][0]).toBe('/data/map/v1/ne50m.json');
    rerender(<Shown value><FreshMapView map={mapView()} receiver={null} /></Shown>);
    rerender(<Shown value={false}><FreshMapView map={mapView()} receiver={null} /></Shown>);
    rerender(<Shown value><FreshMapView map={mapView()} receiver={null} /></Shown>);
    await act(async () => { await Promise.resolve(); });
    expect(mapImports.count).toBe(1);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    fetchSpy.mockRestore();
  });

  it('a set locator can be changed or removed; focus follows, never <body>', async () => {
    const onSetReceiver = vi.fn();
    const { rerender, user } = renderWithIntl(<MapView map={mapView()} receiver="KO02me" onSetReceiver={onSetReceiver} />);
    expect(screen.getByText('Receiver locator: KO02me')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Remove locator' }));
    expect(onSetReceiver).toHaveBeenCalledWith(null);
    rerender(<MapView map={mapView()} receiver={null} onSetReceiver={onSetReceiver} />);
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Locator' }));
    rerender(<MapView map={mapView()} receiver="JO91aa" onSetReceiver={onSetReceiver} />);
    await user.click(screen.getByRole('button', { name: 'Change locator' }));
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Locator' }));
    expect(screen.getByRole('textbox', { name: 'Locator' })).toHaveValue('JO91aa');
  });

  it('hands the receiver position from the locator to the canvas', async () => {
    renderWithIntl(<MapView map={mapView()} receiver="KO02me" onSetReceiver={() => {}} />);
    const map = await screen.findByTestId('fake-map');
    expect(map.dataset.receiver).toBe('52.19,21.04');
  });
});

describe('ExportMenu', () => {
  it('lists only the given formats and hands the choice over', async () => {
    const onExport = vi.fn();
    const { user } = renderWithIntl(<ExportMenu formats={['csv', 'gpx']} onExport={onExport} />);
    await user.click(screen.getByRole('button', { name: 'Export' }));
    expect(screen.getByRole('button', { name: /^CSV/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^GPX/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^KML/ })).toBeNull();
    await user.click(screen.getByRole('button', { name: /^GPX/ }));
    expect(onExport).toHaveBeenCalledWith('gpx');
  });

  it('is absent only with no formats (no class hides it)', () => {
    const { container } = renderWithIntl(<ExportMenu formats={[]} onExport={() => {}} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('a disabled reason keeps the items focusable, aria-disabled, and does nothing', async () => {
    const onExport = vi.fn();
    const { user } = renderWithIntl(<ExportMenu formats={['csv']} onExport={onExport} disabledReason="Nothing to export yet." />);
    await user.click(screen.getByRole('button', { name: 'Export' }));
    const item = screen.getByRole('button', { name: /^CSV/ });
    expect(item).toHaveAttribute('aria-disabled', 'true');
    await user.click(item);
    expect(onExport).not.toHaveBeenCalled();
  });
});

describe('messages', () => {
  const flat = (obj, prefix = '') => Object.entries(obj).flatMap(([k, v]) => (typeof v === 'object' ? flat(v, `${prefix}${k}.`) : [`${prefix}${k}`]));

  it('the four locales carry the same keys, the map keys MapCanvas reads among them', () => {
    const keys = flat(en).sort();
    for (const locale of [pl, de, it_]) expect(flat(locale).sort()).toEqual(keys);
    for (const key of MAP_KEYS) expect(keys).toContain(`map.${key}`);
  });
});

afterEach(() => {
  vi.useRealTimers();
});
