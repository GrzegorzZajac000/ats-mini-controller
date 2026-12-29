// App code (not a port).
// A table row may
// carry `action: { key, value, labelKey }` naming a hidden setting; the
// table draws one button in that row's last cell, the card turns a press
// into setDecoderSettings(id, { [key]: value }) plus Listen on, and the
// card says while its run's Listen is on. A captureIq entry held for its
// rate says the exact rate it needs; one without Workers says so.
import { fireEvent, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderWithIntl } from '../../../../tests/utils/render';

const output = { current: null };
vi.mock('./useDecoders', async () => ({
  ...(await vi.importActual('./useDecoders')),
  useDecoderOutput: () => output.current,
}));

const { default: DecoderCard, statusText } = await import('./DecoderCard');
const { default: DecoderTable } = await import('../SdrDecoderViews/DecoderTable');
const { sdrFormatter } = await import('@/functions/sdrFormat');

const COLUMNS = Object.freeze([
  Object.freeze({ key: 'label', labelKey: 'SdrDecoderDab.columns.label', kind: 'text' }),
  Object.freeze({ key: 'bitrateKbps', labelKey: 'SdrDecoderDab.columns.bitrateKbps', kind: 'int' }),
  Object.freeze({ key: 'status', labelKey: 'SdrDecoderDab.columns.status', kind: 'text', valuesKey: 'SdrDecoderDab.status' }),
]);
const LISTEN = sid => Object.freeze({ key: 'service', value: sid, labelKey: 'SdrDecoderDab.listen' });
const ROWS = Object.freeze([
  Object.freeze({ key: 's3201', serviceId: 0x3201, cells: Object.freeze({ label: 'Radio Jeden', bitrateKbps: 48, status: 'playable', codec: 'aac' }), action: LISTEN(0x3201) }),
  Object.freeze({ key: 's3203', serviceId: 0x3203, cells: Object.freeze({ label: 'Zakodowane', bitrateKbps: 32, status: 'encrypted', codec: 'aac', encrypted: true }) }),
]);

afterEach(() => {
  output.current = null;
});

describe('row actions in the table', () => {
  it('a row with an action gets one button in its last cell, named by the action and the row', () => {
    const onAction = vi.fn();
    renderWithIntl(<><h3 id="cap">DAB+</h3><DecoderTable columns={COLUMNS} rows={ROWS} labelledBy="cap" onAction={onAction} /></>);
    const rows = screen.getAllByRole('row');
    expect(rows).toHaveLength(3);
    const button = within(rows[1]).getByRole('button', { name: 'Listen: Radio Jeden' });
    expect(button).toHaveTextContent('Listen');
    expect(within(rows[2]).queryByRole('button', { name: /Listen/ })).toBeNull();
    fireEvent.click(button);
    expect(onAction).toHaveBeenCalledWith(ROWS[0]);
    // The status cell shows its value through valuesKey.
    expect(rows[2]).toHaveTextContent('Encrypted');
  });

  it('the pressed state follows actionPressed', () => {
    renderWithIntl(<><h3 id="cap">DAB+</h3><DecoderTable columns={COLUMNS} rows={ROWS} labelledBy="cap" onAction={() => {}} actionPressed={row => row.action?.value === 0x3201} /></>);
    expect(screen.getByRole('button', { name: 'Listen: Radio Jeden' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('no action column without onAction', () => {
    renderWithIntl(<><h3 id="cap">DAB+</h3><DecoderTable columns={COLUMNS} rows={ROWS} labelledBy="cap" /></>);
    expect(screen.queryByRole('button', { name: /Listen/ })).toBeNull();
    expect(screen.getAllByRole('columnheader')).toHaveLength(3);
  });
});

const DAB_INFO = Object.freeze({
  id: 'dab', family: 'broadcast', tap: 'captureIq', views: ['table', 'audio'], exports: ['csv', 'json'],
  needs: Object.freeze({ tap: 'captureIq', rateHz: 2_048_000, bwHz: 1_536_000 }),
  settings: Object.freeze([Object.freeze({ key: 'service', kind: 'number', hidden: true, min: 0, max: 4_294_967_295, step: 1, default: 0 })]),
});
const run = (extra = {}) => Object.freeze({
  id: 'dab', titleKey: 'dab', legalClass: 'L0', tap: 'captureIq', target: { kind: 'freq', freqHz: 211_648_000 },
  status: 'decoding', rateHz: 2_048_000, runsIn: 'worker', msgsPerSec: 2, drops: 0, cpuShare: 0.3, listen: false, settings: Object.freeze({ service: 0 }), ...extra,
});
const OUTPUT = Object.freeze({
  id: 'dab', legalClass: 'L0', status: 'decoding', atMs: 1,
  view: Object.freeze({ table: Object.freeze({ columns: COLUMNS, rows: ROWS }), ensemble: Object.freeze({ ensembleLabel: 'ATS MUX' }), nowPlaying: null }),
});
const card = (props = {}) => (
  <DecoderCard run={run()} info={DAB_INFO} name="DAB+ (digital radio)" target="211.648 MHz" onStop={() => {}} onSettings={() => {}} onListen={() => {}} {...props} />
);

describe('the card with a playing decoder', () => {
  it('a row\'s Listen sets the hidden setting and turns Listen on', () => {
    output.current = OUTPUT;
    const onSettings = vi.fn();
    const onListen = vi.fn();
    renderWithIntl(card({ onSettings, onListen }));
    fireEvent.click(screen.getByRole('button', { name: 'Listen: Radio Jeden' }));
    expect(onSettings).toHaveBeenCalledWith('dab', { service: 0x3201 });
    expect(onListen).toHaveBeenCalledWith('dab', true);
  });

  it('the hidden setting is not drawn in the settings form', () => {
    output.current = OUTPUT;
    renderWithIntl(card());
    expect(screen.queryByText('Settings')).toBeNull();
  });

  it('while Listen is on, the card says the speakers carry it and the row\'s button is pressed', () => {
    output.current = OUTPUT;
    renderWithIntl(card({ run: run({ listen: true, settings: Object.freeze({ service: 0x3201 }) }) }));
    expect(screen.getByText('Playing through the speakers. VFO audio is off until you stop listening.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Listen: Radio Jeden' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('pressing the pressed row button again turns Listen off (aria-pressed is a toggle), the setting kept', () => {
    output.current = OUTPUT;
    const onSettings = vi.fn();
    const onListen = vi.fn();
    renderWithIntl(card({ onSettings, onListen, run: run({ listen: true, settings: Object.freeze({ service: 0x3201 }) }) }));
    fireEvent.click(screen.getByRole('button', { name: 'Listen: Radio Jeden' }));
    expect(onListen).toHaveBeenCalledWith('dab', false);
    expect(onListen).not.toHaveBeenCalledWith('dab', true);
    expect(onSettings).not.toHaveBeenCalled();
  });

  it('the Now playing view (its own lazy chunk) shows the chosen service and its switch calls onListen', async () => {
    output.current = { ...OUTPUT, view: { ...OUTPUT.view, nowPlaying: { serviceId: 0x3201, label: 'Radio Jeden', dls: 'Hello', codec: 'aac', sampleRateHz: 48_000, sbr: true, ps: false, status: 'playing' } } };
    const onListen = vi.fn();
    renderWithIntl(card({ onListen, run: run({ listen: true, settings: Object.freeze({ service: 0x3201 }) }) }));
    fireEvent.click(screen.getByRole('button', { name: 'Now playing' }));
    const sw = await screen.findByRole('switch', { name: 'Listen to Radio Jeden' });
    expect(sw).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(sw);
    expect(onListen).toHaveBeenCalledWith('dab', false);
    expect(screen.getByText('HE-AAC · 48 kHz')).toBeInTheDocument();
  });

  it('status words: an exact-rate entry says the exact rate; no Workers says so', () => {
    const t = (key, values) => `${key}${values ? ` ${JSON.stringify(values)}` : ''}`;
    const fmt = sdrFormatter('en');
    expect(statusText(t, fmt, { status: 'unsupported', reason: 'rate' }, DAB_INFO)).toBe(`reasons.rateExact {"rate":"2.048 MS/s"}`);
    expect(statusText(t, fmt, { status: 'unsupported', reason: 'worker' }, DAB_INFO)).toBe('reasons.worker');
  });
});
