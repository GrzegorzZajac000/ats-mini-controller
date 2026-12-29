// App code (not a port). FT8 spot → Logbook "Add": the button on the FT8 table's
// spot rows only, the entry it adds (never published), the toasts, the
// "In the log" state, and no static edge from the decoder UI to the Logbook.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithIntl } from '../utils/render.js';

const add = vi.fn();
vi.mock('@/services/LogbookService', () => ({ default: { add: (...args) => add(...args) } }));
const output = { current: null };
vi.mock('@/features/sdr/SdrDecoders/useDecoders', async () => ({
  ...(await vi.importActual('@/features/sdr/SdrDecoders/useDecoders')),
  useDecoderOutput: () => output.current,
}));

const { default: DecoderCard } = await import('@/features/sdr/SdrDecoders/DecoderCard');
const { resetLoggedSpots, spotEntry } = await import('@/features/sdr/SdrDecoderViews/LogSpotButton');
const { publishBlockReason } = await import('@/functions/heardPublish');
const { mapLogbookModeToVfo } = await import('@/sdr/tuning');

const SPOT = Object.freeze({ call: 'SP5ABC', freqHz: 14_075_500, mode: 'FT8', atMs: Date.UTC(2026, 9, 28, 12, 0, 15), grid: 'KO02' });
const COLUMNS = Object.freeze([
  { key: 'time', labelKey: 'time', kind: 'time' },
  { key: 'score', labelKey: 'SdrDecoderFt8.columns.score', kind: 'num' },
  { key: 'message', labelKey: 'text', kind: 'text' },
]);
const OUTPUT = Object.freeze({
  view: {
    table: {
      columns: COLUMNS,
      rows: [
        { key: 'ft1-1', cells: { time: SPOT.atMs, score: 12.5, message: 'CQ SP5ABC KO02' }, spotIndex: 0 },
        { key: 'ft1-2', cells: { time: SPOT.atMs, score: 3, message: 'SP5ABC DL1XYZ -12' } },
      ],
    },
    spots: [SPOT],
  },
});
const INFO = Object.freeze({ id: 'ft8', family: 'amateur', tap: 'audio', views: ['table', 'list'], exports: ['csv'], needs: { tap: 'audio', rateHz: 48_000 }, settings: [] });
const RUN = Object.freeze({ id: 'ft8', legalClass: 'L0', status: 'decoding', rateHz: 48_000, msgsPerSec: 0, drops: 0, cpuShare: 0, runsIn: 'worker' });

function renderCard({ info = INFO, showToast = vi.fn() } = {}) {
  output.current = OUTPUT;
  renderWithIntl(
    <DecoderCard run={RUN} info={info} name="FT8" target="VFO A · 14.074 MHz" receiverGrid="KO02md" onSetReceiver={() => {}} onStop={() => {}} onSettings={() => {}} showToast={showToast} />,
  );
  return showToast;
}

beforeEach(() => {
  add.mockReset();
  resetLoggedSpots();
});
afterEach(() => {
  output.current = null;
});

describe('the decoder UI reaches the Logbook only through a dynamic import()', () => {
  const ROOTS = ['src/features/sdr/SdrDecoders', 'src/features/sdr/SdrDecoderViews'];
  const walk = dir => readdirSync(dir, { withFileTypes: true }).flatMap(d => (d.isDirectory() ? walk(join(dir, d.name)) : [join(dir, d.name)]));
  const files = ROOTS.flatMap(walk).filter(f => /\.js$/.test(f) && !/\.test\.js$/.test(f));
  const FORBIDDEN = /^(@\/services\/LogbookService|@\/hooks\/useLogbook|@\/components\/LogbookPanel(\/.*)?)(\.js)?$/;
  // Static forms: import … from, a bare import, export … from, require().
  const STATIC = /(?:^|[\s;])(?:import\s+(?:[^'"()]*?\s+from\s+)?|export\s+[^'"()]*?\s+from\s+)['"]([^'"]+)['"]|require\(\s*['"]([^'"]+)['"]\s*\)/g;
  const DYNAMIC = /import\(\s*['"]([^'"]+)['"]\s*\)/g;
  const specs = (src, re) => [...src.matchAll(re)].map(m => m[1] ?? m[2]);

  it('no file statically imports @/services/LogbookService, @/hooks/useLogbook or @/components/LogbookPanel/**', () => {
    expect(files.length).toBeGreaterThan(10);
    const edges = files.flatMap(f => specs(readFileSync(f, 'utf8'), STATIC).filter(s => FORBIDDEN.test(s)).map(s => `${f} → ${s}`));
    expect(edges).toEqual([]);
  });

  // Static edges only, followed through every file they reach (`@/` and
  // relative specifiers), so a helper in between cannot carry the Logbook in.
  const resolve = (from, spec) => {
    const base = spec.startsWith('@/') ? join('src', spec.slice(2)) : spec.startsWith('.') ? join(from, '..', spec) : null;
    if (!base) return null;
    for (const c of [base, `${base}.js`, join(base, 'index.js')]) {
      try { if (readFileSync(c)) return c; } catch { /* next */ }
    }
    return null;
  };
  const staticReach = start => {
    const seen = new Set();
    const queue = [start];
    while (queue.length) {
      const f = queue.pop();
      if (seen.has(f) || !/\.js$/.test(f)) continue;
      seen.add(f);
      for (const spec of specs(readFileSync(f, 'utf8'), STATIC)) {
        const r = resolve(f, spec);
        if (r) queue.push(r);
      }
    }
    return seen;
  };

  it('nor reaches them through any chain of static imports', () => {
    const reached = files.flatMap(f => [...staticReach(f)]).filter(f => /src\/(services\/LogbookService|hooks\/useLogbook|components\/LogbookPanel\/)/.test(f));
    expect([...new Set(reached)]).toEqual([]);
  });

  it('positive control: LogSpotButton import()s logSpotEntry, which statically reaches LogbookService; the scan sees a static form', () => {
    const src = readFileSync('src/features/sdr/SdrDecoderViews/LogSpotButton.js', 'utf8');
    expect(specs(src, DYNAMIC)).toEqual(['../logSpotEntry']);
    expect([...staticReach('src/features/sdr/logSpotEntry.js')]).toContain('src/services/LogbookService.js');
    expect(specs("import logbookService from '@/services/LogbookService';\nimport '@/hooks/useLogbook';", STATIC).filter(s => FORBIDDEN.test(s))).toEqual(['@/services/LogbookService', '@/hooks/useLogbook']);
  });
});

describe('the entry', () => {
  it('slot time, dial + audio Hz, FT8, the receiver grid, the score in the notes, never shared', () => {
    expect(spotEntry(SPOT, { score: 12.5, receiverGrid: 'KO02md', bandName: '20M' })).toEqual({
      utc: SPOT.atMs,
      freqHz: 14_075_500,
      mode: 'FT8',
      bandName: '20M',
      bandwidth: '',
      rssi: null,
      snr: null,
      station: 'SP5ABC',
      grid: 'KO02md',
      shared: false,
      skipReason: 'decoder',
      notes: 'FT8 SP5ABC KO02 · score 12.5',
    });
    expect(spotEntry({ ...SPOT, grid: '' }).notes).toBe('FT8 SP5ABC');
  });

  it('its row offers no Publish (heardPublish "decoder"), and an FT8 entry tunes in USB', () => {
    const entry = spotEntry(SPOT, { receiverGrid: 'KO02md' });
    expect(publishBlockReason(entry, SPOT.atMs + 1000)).toBe('decoder');
    expect(publishBlockReason({ ...entry, skipReason: '' }, SPOT.atMs + 1000)).not.toBe('decoder');
    expect(mapLogbookModeToVfo('FT8')).toBe('usb');
    expect(mapLogbookModeToVfo('ft8')).toBe('usb');
  });
});

describe('FT4 spots', () => {
  const FT4 = Object.freeze({ ...SPOT, mode: 'FT4', freqHz: 14_081_200 });

  it('an FT4 spot is logged as FT4 (mode and notes), never shared', () => {
    const entry = spotEntry(FT4, { receiverGrid: 'KO02md', bandName: '20M' });
    expect(entry).toMatchObject({ mode: 'FT4', freqHz: 14_081_200, skipReason: 'decoder', shared: false, notes: 'FT4 SP5ABC KO02' });
    expect(publishBlockReason(entry, FT4.atMs + 1000)).toBe('decoder');
    expect(spotEntry({ ...SPOT, mode: undefined }).mode).toBe('FT8');
  });

  it('an FT4 entry tunes in USB, and ADIF writes MODE MFSK + SUBMODE FT4 (ADIF 3.1 enumeration)', async () => {
    expect(mapLogbookModeToVfo('FT4')).toBe('usb');
    expect(mapLogbookModeToVfo('ft4')).toBe('usb');
    const { toAdif } = await import('@/functions/logbookExport');
    const adif = toAdif([spotEntry(FT4, { receiverGrid: 'KO02md' })], Date.UTC(2026, 9, 29));
    expect(adif).toContain('<MODE:4>MFSK');
    expect(adif).toContain('<SUBMODE:3>FT4');
    const ft8 = toAdif([spotEntry(SPOT, { receiverGrid: 'KO02md' })], Date.UTC(2026, 9, 29));
    expect(ft8).toContain('<MODE:3>FT8');
    expect(ft8).not.toContain('SUBMODE');
  });

  it('the ATS LogbookPanel tunes an FT4 entry in USB (source pin: its tune path names FT4)', () => {
    const src = readFileSync('src/components/LogbookPanel/LogbookPanel.js', 'utf8');
    expect(src).toMatch(/handleLogbookTune = .*FT\[48\]/);
  });
});

describe('"Add to log" on the FT8 card', () => {
  it('only the spot row has the button, in a last cell under a hidden "Action" header', () => {
    renderCard();
    const table = screen.getByRole('table');
    expect(within(table).getAllByRole('columnheader').at(-1)).toHaveTextContent('Action');
    const rows = within(table).getAllByRole('row').slice(1);
    expect(within(rows[0]).getByRole('button', { name: 'Add to log: SP5ABC' })).toBeInTheDocument();
    expect(within(rows[1]).queryByRole('button', { name: /Add to log/ })).toBeNull();
  });

  it('a table held by focus never offers another station: the spot list moved on under the row\'s index', () => {
    const later = Object.freeze({ ...SPOT, call: 'DL1XYZ', atMs: SPOT.atMs + 15_000 });
    // The row was frozen at spotIndex 0; since then its spot left the list's front.
    output.current = { view: { ...OUTPUT.view, spots: [later, SPOT] } };
    renderWithIntl(
      <DecoderCard run={RUN} info={INFO} name="FT8" target="VFO A · 14.074 MHz" receiverGrid="KO02md" onSetReceiver={() => {}} onStop={() => {}} onSettings={() => {}} showToast={() => {}} />,
    );
    expect(screen.getByRole('button', { name: 'Add to log: SP5ABC' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add to log: DL1XYZ' })).toBeNull();
  });

  it('a row whose spot left the list has no button', () => {
    output.current = { view: { ...OUTPUT.view, spots: [Object.freeze({ ...SPOT, call: 'DL1XYZ', atMs: SPOT.atMs + 15_000 })] } };
    renderWithIntl(
      <DecoderCard run={RUN} info={INFO} name="FT8" target="VFO A · 14.074 MHz" receiverGrid="KO02md" onSetReceiver={() => {}} onStop={() => {}} onSettings={() => {}} showToast={() => {}} />,
    );
    expect(screen.queryByRole('button', { name: /Add to log/ })).toBeNull();
  });

  it('the action column is there before the first CQ (no column appears under a running table)', () => {
    output.current = { view: { ...OUTPUT.view, spots: [] } };
    renderWithIntl(
      <DecoderCard run={RUN} info={INFO} name="FT8" target="VFO A · 14.074 MHz" receiverGrid="KO02md" onSetReceiver={() => {}} onStop={() => {}} onSettings={() => {}} showToast={() => {}} />,
    );
    expect(within(screen.getByRole('table')).getAllByRole('columnheader').at(-1)).toHaveTextContent('Action');
  });

  it('a non-amateur entry gets no action column', () => {
    renderCard({ info: { ...INFO, family: 'utility' } });
    expect(screen.queryByRole('button', { name: /Add to log/ })).toBeNull();
    expect(within(screen.getByRole('table')).queryByText('Action')).toBeNull();
  });

  it('added: the entry goes in, one polite toast, then a focusable aria-disabled "In the log" that adds nothing more', async () => {
    add.mockResolvedValue({ added: true, id: 7 });
    const showToast = renderCard();
    const button = screen.getByRole('button', { name: 'Add to log: SP5ABC' });
    button.focus();
    await act(async () => { fireEvent.click(button); });
    await waitFor(() => expect(screen.getByRole('button', { name: 'SP5ABC: in the log' })).toHaveAttribute('aria-disabled', 'true'));
    expect(add).toHaveBeenCalledTimes(1);
    expect(add.mock.calls[0][0]).toMatchObject({ mode: 'FT8', station: 'SP5ABC', grid: 'KO02md', skipReason: 'decoder', shared: false, snr: null, bandName: '20M' });
    expect(showToast).toHaveBeenCalledTimes(1);
    expect(showToast.mock.calls[0]).toEqual(['SP5ABC added to the log.', 'success', 6000, null, { live: 'polite' }]);
    const inLog = screen.getByRole('button', { name: 'SP5ABC: in the log' });
    expect(inLog).not.toBeDisabled();
    expect(inLog).toHaveTextContent('In the log');
    await act(async () => { fireEvent.click(inLog); });
    expect(add).toHaveBeenCalledTimes(1);
  });

  it('while the add runs, the button keeps focus and reads busy AND unavailable (the caller\'s aria-disabled must not drop the loading state)', async () => {
    let finish;
    add.mockReturnValue(new Promise(r => { finish = r; }));
    renderCard();
    const button = screen.getByRole('button', { name: 'Add to log: SP5ABC' });
    button.focus();
    await act(async () => { fireEvent.click(button); });
    await waitFor(() => expect(button).toHaveAttribute('aria-busy', 'true'));
    expect(button).toHaveAttribute('aria-disabled', 'true');
    // The press import()s the Logbook first: cold, that takes a moment.
    await waitFor(() => expect(add).toHaveBeenCalledTimes(1));
    expect(document.activeElement).toBe(button);
    await act(async () => { fireEvent.click(button); });
    expect(add).toHaveBeenCalledTimes(1);
    await act(async () => { finish({ added: true, id: 1 }); });
    await waitFor(() => expect(screen.getByRole('button', { name: 'SP5ABC: in the log' })).toHaveAttribute('aria-disabled', 'true'));
  });

  it('duplicate: "Already in the log", polite, and the button says In the log', async () => {
    add.mockResolvedValue({ added: false, reason: 'duplicate' });
    const showToast = renderCard();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Add to log: SP5ABC' })); });
    await waitFor(() => expect(screen.getByRole('button', { name: 'SP5ABC: in the log' })).toBeInTheDocument());
    expect(showToast.mock.calls[0]).toEqual(['SP5ABC is already in the log.', 'info', 6000, null, { live: 'polite' }]);
  });

  it('an error: an alert toast, and the button can be pressed again', async () => {
    add.mockRejectedValueOnce(new Error('quota'));
    const showToast = renderCard();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Add to log: SP5ABC' })); });
    await waitFor(() => expect(showToast).toHaveBeenCalled());
    expect(showToast.mock.calls[0].slice(0, 2)).toEqual(['SP5ABC could not be added to the log.', 'error']);
    expect(showToast.mock.calls[0][4]).toBeUndefined();
    expect(screen.getByRole('button', { name: 'Add to log: SP5ABC' })).not.toHaveAttribute('aria-disabled');
  });
});

describe('WSPR spots', () => {
  const AT = Date.UTC(2026, 9, 29, 12, 2, 0);
  const WSPR = Object.freeze({ atMs: AT, call: 'K1ABC', grid: 'FN42', dBm: 37, snrDb: -21, dtS: 0.3, freqHz: 14_097_100, driftHz: 0, mode: 'WSPR' });
  const WSPR_INFO = Object.freeze({ id: 'wspr', family: 'amateur', tap: 'audio', views: ['table'], exports: ['csv', 'adif'], needs: { tap: 'audio', rateHz: 48_000 }, settings: [] });
  const WSPR_RUN = Object.freeze({ ...RUN, id: 'wspr' });
  const cells = s => ({ time: s.atMs, snr: s.snrDb, dt: s.dtS, freq: s.freqHz, drift: s.driftHz, call: s.call, grid: s.grid, dBm: s.dBm });
  const WSPR_COLUMNS = Object.freeze([
    { key: 'time', labelKey: 'time', kind: 'time' },
    { key: 'call', labelKey: 'SdrDecoderWspr.columns.call', kind: 'text' },
  ]);
  const render = spots => {
    // WSPR's table rows carry no spotIndex: the card finds the spot by time, frequency and call.
    output.current = { view: { table: { columns: WSPR_COLUMNS, rows: spots.map((s, i) => ({ key: `w${i}`, cells: cells(s) })) }, spots } };
    renderWithIntl(
      <DecoderCard run={WSPR_RUN} info={WSPR_INFO} name="WSPR" target="VFO A · 14.0956 MHz" receiverGrid="KO02md" onSetReceiver={() => {}} onStop={() => {}} onSettings={() => {}} showToast={vi.fn()} />,
    );
  };

  it('a WSPR spot is logged as WSPR with its power and SNR in the notes, never shared', () => {
    const entry = spotEntry(WSPR, { receiverGrid: 'KO02md', bandName: '20M' });
    expect(entry).toMatchObject({ mode: 'WSPR', freqHz: 14_097_100, station: 'K1ABC', skipReason: 'decoder', shared: false, snr: null, notes: 'WSPR K1ABC FN42 37 dBm · SNR -21 dB' });
    expect(publishBlockReason(entry, AT + 1000)).toBe('decoder');
  });

  it('a WSPR entry tunes in USB, and ADIF writes MODE WSPR (ADIF 3.1 enumeration)', async () => {
    expect(mapLogbookModeToVfo('WSPR')).toBe('usb');
    const { toAdif } = await import('@/functions/logbookExport');
    const adif = toAdif([spotEntry(WSPR, { receiverGrid: 'KO02md' })], Date.UTC(2026, 9, 29));
    expect(adif).toContain('<MODE:4>WSPR');
    expect(adif).not.toContain('SUBMODE');
    expect(readFileSync('src/components/LogbookPanel/LogbookPanel.js', 'utf8')).toMatch(/handleLogbookTune = .*WSPR/);
  });

  it('every WSPR row with a spot gets "Add to log", and the press adds it', async () => {
    add.mockResolvedValue({ added: true });
    render([WSPR, { ...WSPR, call: 'DL1XYZ', grid: 'JO62', freqHz: 14_097_050 }]);
    const buttons = screen.getAllByRole('button', { name: /K1ABC|DL1XYZ/ });
    expect(buttons).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: /K1ABC/ }));
    await waitFor(() => expect(add).toHaveBeenCalledTimes(1));
    expect(add.mock.calls[0][0]).toMatchObject({ mode: 'WSPR', station: 'K1ABC', freqHz: 14_097_100, skipReason: 'decoder' });
  });
});
