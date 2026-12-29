// App code (not a port).
// The settings form,
// the audioHz column kind and the column / setting label rule.
// Render counts go through pass-through mocks with a positive control (a
// testing lesson: a <Profiler> misses updates through a context above).
import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderWithIntl } from '../../../../tests/utils/render';

const counts = vi.hoisted(() => ({ settings: 0 }));
vi.mock('./DecoderSettings', async () => {
  const actual = await vi.importActual('./DecoderSettings');
  const Real = actual.default;
  const { memo } = await vi.importActual('react');
  // memo'd like the real one: the count says whether the card hands it the same props.
  return { ...actual, default: memo(function Counted(props) { counts.settings += 1; return <Real {...props} />; }) };
});

const { default: DecoderCard } = await import('./DecoderCard');
const { default: DecoderTable } = await import('../SdrDecoderViews/DecoderTable');
const { formatCell, labelOf, isRootLabel } = await import('../SdrDecoderViews/viewFormat');
const { default: eventBus } = await import('@/class/EventBus');
const { default: sdrService } = await import('@/sdr/SdrService');
const { sdrFormatter } = await import('@/functions/sdrFormat');

// The production RTTY and SSTV rows, as the registry declares them.
const RTTY = Object.freeze([
  Object.freeze({ key: 'baud', kind: 'enum', labelKey: 'SdrDecoderRtty.settings.baud', default: 45.45, values: Object.freeze([45.45, 50, 75]) }),
  Object.freeze({ key: 'shiftHz', kind: 'enum', labelKey: 'SdrDecoderRtty.settings.shiftHz', default: 170, values: Object.freeze([170, 425, 850]) }),
  Object.freeze({ key: 'centreHz', kind: 'number', labelKey: 'SdrDecoderRtty.settings.centreHz', default: 1000, min: 500, max: 2500, step: 10 }),
  Object.freeze({ key: 'reverse', kind: 'bool', labelKey: 'SdrDecoderRtty.settings.reverse', default: false }),
]);
const SSTV = Object.freeze([
  Object.freeze({ key: 'mode', kind: 'enum', labelKey: 'SdrDecoderSstv.settings.mode', default: 'auto', values: Object.freeze(['auto', 'MARTIN_M1', 'SCOTTIE_S1']) }),
]);

const run = (extra = {}) => Object.freeze({
  id: 'rtty', titleKey: 'rtty', legalClass: 'L0', tap: 'audio', target: { kind: 'vfo', vfoId: 'A' },
  status: 'listening', rateHz: 48_000, runsIn: 'main', msgsPerSec: 0, drops: 0, cpuShare: 0, ...extra,
});
const info = rows => Object.freeze({ id: 'rtty', views: ['list'], exports: ['csv'], settings: rows });

const card = (props = {}) => (
  <DecoderCard run={run()} info={info(RTTY)} name="RTTY" target="VFO A · 14.083 MHz" onStop={() => {}} {...props} />
);

afterEach(() => {
  vi.restoreAllMocks();
  counts.settings = 0;
});

describe('the settings form', () => {
  it('a disclosure with a named group, labels from the decoder namespace, the defaults shown', async () => {
    renderWithIntl(card());
    await screen.findByText('Settings');
    const summary = screen.getByText('Settings');
    expect(summary.tagName).toBe('SUMMARY');
    fireEvent.click(summary);
    const group = screen.getByRole('group', { name: 'RTTY settings' });
    expect(within(group).getByLabelText('Speed (baud)')).toHaveValue('45.45');
    expect(within(group).getByRole('option', { name: '45.45' })).toBeInTheDocument();
    expect(within(group).getByLabelText('Shift (Hz)')).toHaveValue('170');
    expect(within(group).getByLabelText('Centre tone (Hz)')).toHaveValue('1000');
    expect(within(group).getByLabelText('Centre tone (Hz)')).toHaveAccessibleDescription('From 500 to 2500');
    expect(within(group).getByLabelText('Reverse mark and space')).not.toBeChecked();
    // No native disabled anywhere in the form.
    expect(group.querySelector(':disabled')).toBeNull();
  });

  it('a string enum labels its values from <labelKey>Values', async () => {
    renderWithIntl(card({ info: info(SSTV) }));
    await screen.findByText('Settings');
    expect(screen.getByRole('option', { name: 'Automatic (from the header)' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Martin M1' })).toBeInTheDocument();
  });

  it('changes go to onSettings as a patch; a number commits on Enter or blur, snapped to the step', async () => {
    const onSettings = vi.fn();
    renderWithIntl(card({ onSettings }));
    await screen.findByText('Settings');
    fireEvent.change(screen.getByLabelText('Speed (baud)'), { target: { value: '75' } });
    expect(onSettings).toHaveBeenLastCalledWith('rtty', { baud: 75 });
    expect(screen.getByLabelText('Speed (baud)')).toHaveValue('75');
    fireEvent.click(screen.getByLabelText('Reverse mark and space'));
    expect(onSettings).toHaveBeenLastCalledWith('rtty', { reverse: true });
    const centre = screen.getByLabelText('Centre tone (Hz)');
    fireEvent.change(centre, { target: { value: '2124' } });
    expect(onSettings).toHaveBeenCalledTimes(2); // not until it commits
    fireEvent.keyDown(centre, { key: 'Enter' });
    expect(onSettings).toHaveBeenLastCalledWith('rtty', { centreHz: 2120 });
    fireEvent.change(centre, { target: { value: '1500,0' } });
    fireEvent.blur(centre);
    expect(onSettings).toHaveBeenLastCalledWith('rtty', { centreHz: 1500 });
  });

  it('the step snap never leaves the range (a max off the step grid)', async () => {
    // 500..2507 step 10: 2506 rounded to 2510, above the max.
    const rows = Object.freeze([Object.freeze({ key: 'centreHz', kind: 'number', labelKey: 'SdrDecoderRtty.settings.centreHz', default: 1000, min: 500, max: 2507, step: 10 })]);
    const onSettings = vi.fn();
    renderWithIntl(card({ onSettings, info: info(rows) }));
    await screen.findByText('Settings');
    const centre = screen.getByLabelText('Centre tone (Hz)');
    fireEvent.change(centre, { target: { value: '2506' } });
    fireEvent.keyDown(centre, { key: 'Enter' });
    expect(onSettings).toHaveBeenLastCalledWith('rtty', { centreHz: 2500 });
  });

  it('an invalid number keeps the value, says why next to the field; Escape puts the value back', async () => {
    const onSettings = vi.fn();
    renderWithIntl(card({ onSettings }));
    await screen.findByText('Settings');
    const centre = screen.getByLabelText('Centre tone (Hz)');
    fireEvent.change(centre, { target: { value: '9000' } });
    fireEvent.keyDown(centre, { key: 'Enter' });
    expect(onSettings).not.toHaveBeenCalled();
    expect(centre).toHaveAttribute('aria-invalid', 'true');
    expect(centre).toHaveAccessibleDescription('Not a number in range. From 500 to 2500.');
    const escape = fireEvent.keyDown(centre, { key: 'Escape' });
    expect(escape).toBe(false); // prevented: an overlay around it stays open
    expect(centre).toHaveValue('1000');
    expect(centre).not.toHaveAttribute('aria-invalid');
  });

  it('the run\'s own values win over the defaults; no rows, no form', async () => {
    const { rerender } = renderWithIntl(card({ run: run({ settings: Object.freeze({ baud: 50, shiftHz: 850, centreHz: 2125, reverse: true }) }) }));
    await screen.findByText('Settings');
    expect(screen.getByLabelText('Speed (baud)')).toHaveValue('50');
    expect(screen.getByLabelText('Centre tone (Hz)')).toHaveValue('2125');
    expect(screen.getByLabelText('Reverse mark and space')).toBeChecked();
    rerender(card({ info: info(undefined) }));
    expect(screen.queryByText('Settings')).toBeNull();
  });

  it('a decoder publish re-renders the card, never the form; a settings change does (positive control)', async () => {
    let current = null;
    vi.spyOn(sdrService, 'getDecoderOutput').mockImplementation(() => current);
    const onSettings = vi.fn();
    renderWithIntl(card({ onSettings }));
    await screen.findByText('Settings');
    const publish = n => act(() => {
      current = Object.freeze({ id: 'rtty', legalClass: 'L0', status: 'decoding', atMs: n, view: { list: { rows: [{ key: `r${n}`, atMs: 1_700_000_000_000 + n, freqHz: 14_083_000, text: `RYRY ${n}` }], dropped: 0 } } });
      eventBus.emit('sdrDecoder:rtty', current);
    });
    publish(0);
    counts.settings = 0;
    for (let n = 1; n <= 5; n += 1) publish(n);
    expect(screen.getByText('RYRY 5')).toBeInTheDocument();
    expect(counts.settings).toBe(0);
    fireEvent.change(screen.getByLabelText('Shift (Hz)'), { target: { value: '425' } });
    expect(counts.settings).toBeGreaterThan(0);
  });
});

describe('the audioHz column kind and the label rule', () => {
  const t = (key, values) => (key === 'units.hz' ? `${values.value} Hz` : key === 'none' ? '—' : key);

  it('formats a whole number + " Hz" in the page language and sorts numerically', () => {
    expect(formatCell('audioHz', 1234.6, sdrFormatter('en'), t)).toBe('1235 Hz');
    expect(formatCell('audioHz', 950.4, sdrFormatter('de'), t)).toBe('950 Hz');
    expect(sdrFormatter('pl').number(45.45, 0, 2)).toBe('45,45'); // what an enum option shows in pl
    expect(formatCell('audioHz', null, sdrFormatter('en'), t)).toBe('—');
    const columns = [{ key: 'audioHz', labelKey: 'SdrDecoderFt8.columns.audioHz', kind: 'audioHz' }, { key: 'text', labelKey: 'text', kind: 'text' }];
    const rows = [1500, 300, 2200].map(hz => ({ key: `k${hz}`, cells: { audioHz: hz, text: 'CQ' } }));
    renderWithIntl(<><h3 id="cap">FT8</h3><DecoderTable columns={columns} rows={rows} labelledBy="cap" /></>);
    // The root key and the SdrDecoderViews one side by side.
    const audio = screen.getByRole('columnheader', { name: /Audio/ });
    expect(screen.getByRole('columnheader', { name: /Message/ })).toBeInTheDocument();
    expect(audio.className).toMatch(/number/);
    fireEvent.click(within(audio).getByRole('button'));
    const cells = screen.getAllByRole('row').slice(1).map(r => within(r).getAllByRole('cell')[0].textContent);
    expect(cells).toEqual(['300 Hz', '1500 Hz', '2200 Hz']);
  });

  it('country: an ISO code as the region name in the page language; valuesKey: a raw key through its root messages', () => {
    expect(formatCell('country', 'PL', sdrFormatter('en'), t)).toBe('Poland');
    expect(formatCell('country', 'pl', sdrFormatter('pl'), t)).toBe('Polska');
    expect(formatCell('country', 'DE', sdrFormatter('de'), t)).toBe('Deutschland');
    expect(formatCell('country', '', sdrFormatter('en'), t)).toBe('—');
    const columns = [
      { key: 'mode', labelKey: 'text', kind: 'text', valuesKey: 'SdrDecoderSstv.settings.modeValues' },
      { key: 'flag', labelKey: 'label', kind: 'country' },
    ];
    const rows = [
      { key: 'a', cells: { mode: 'MARTIN_M1', flag: 'NO' } },
      { key: 'b', cells: { mode: 'unknownKey', flag: 'XX' } },
    ];
    renderWithIntl(<><h3 id="cap">T</h3><DecoderTable columns={columns} rows={rows} labelledBy="cap" /></>);
    const cells = screen.getAllByRole('row').slice(1).map(r => within(r).getAllByRole('cell').map(c => c.textContent));
    expect(cells).toEqual([['Martin M1', 'Norway'], ['unknownKey', 'XX']]);
  });

  it('a root key starts "SdrDecoder" + an upper-case letter; anything else is under SdrDecoderViews', () => {
    expect(isRootLabel('SdrDecoderAis.columns.mmsi')).toBe(true);
    expect(isRootLabel('SdrDecoderViews.columns.time')).toBe(true);
    expect(isRootLabel('SdrDecoders.names.ais')).toBe(false);
    expect(isRootLabel('probe.tone')).toBe(false);
    const root = vi.fn(k => `root:${k}`);
    const views = vi.fn(k => `views:${k}`);
    expect(labelOf('SdrDecoderAis.columns.mmsi', root, views, 'columns.')).toBe('root:SdrDecoderAis.columns.mmsi');
    expect(labelOf('time', root, views, 'columns.')).toBe('views:columns.time');
  });
});

// A hidden setting is never shown (DAB's `service`, set by a row action).
describe('hidden settings', () => {
  const HIDDEN = Object.freeze({ key: 'service', kind: 'number', hidden: true, min: 0, max: 4_294_967_295, step: 1, default: 0 });

  it('only hidden rows: no settings disclosure at all', () => {
    renderWithIntl(card({ info: info(Object.freeze([HIDDEN])) }));
    expect(document.querySelector('details')).toBeNull();
    expect(screen.queryByText('Settings')).toBeNull();
  });

  it('a hidden row next to visible ones: only the visible are rendered (positive control: the visible one is)', async () => {
    renderWithIntl(card({ info: info(Object.freeze([HIDDEN, ...SSTV])) }));
    await screen.findByText('Settings');
    const group = document.querySelector('details [role="group"]');
    expect(group).not.toBeNull();
    expect(group.querySelectorAll('select, input')).toHaveLength(1);
    expect(group.querySelector('input[inputmode="decimal"]')).toBeNull();
  });
});
