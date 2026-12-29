/* Contract: a hidden side panel (collapsed, a closed drawer, a closed phone
 * sheet: its surface not shown, surfaceShown.js) does not render for the
 * scanner's ticks. The holding card's progress (useScan, up to 4 a second)
 * and the Activity list (useActivity, once a second) are read only while
 * the panel shows; shown again, they read the latest. */
import { act, fireEvent, screen } from '@testing-library/react';
import { Profiler } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import sdrService, { SCAN_IDLE, SDR_STATUS } from '@/sdr/SdrService';
import { renderWithDevice } from '../../../../../tests/utils/contexts';
import { SdrProvider } from '../../SdrProvider/SdrProvider';
import SdrSidePanel from '../SdrSidePanel';
import { resetScannerView } from './ScannerTab';

const HOLDING = {
  ...SCAN_IDLE, state: 'holding', channels: 161, windows: 1, sweep: 3, sweepMs: 4200, progress: 0.4, vfoId: 'A',
  fromHz: 144_000_000, toHz: 146_000_000, stepHz: 12_500,
  hold: { key: '145625000', freqHz: 145_625_000, dbfs: -58, resumeInMs: 2000 },
};
const tick = i => ({ ...HOLDING, progress: i / 10, hold: { ...HOLDING.hold, dbfs: -58 - i, resumeInMs: 2000 - i * 100 } });
const publish = snapshot => act(() => {
  sdrService.scan = Object.freeze({ ...sdrService.scan, fromHz: snapshot.fromHz, toHz: snapshot.toHz, stepHz: snapshot.stepHz, thresholdNote: null });
  sdrService.onScanState(Object.freeze(snapshot));
});
const activity = n => ({
  since: '2026-10-15T12:10:00.000Z',
  elapsedMs: n * 1000,
  rows: [{ key: '145625000', freqHz: 145_625_000, label: null, openMs: n * 500, watchedMs: n * 1000, transmissions: n, live: false }],
});

describe('the Scanner tab in a hidden panel', () => {
  const saved = { status: sdrService.status, error: sdrService.error };
  let commits = 0;
  const onRender = () => { commits += 1; };
  const panel = open => (
    <Profiler id="panel" onRender={onRender}>
      <SdrSidePanel tab="scanner" open={open} onTabChange={() => {}} onCollapse={() => {}} />
    </Profiler>
  );
  beforeEach(() => {
    resetScannerView();
    commits = 0;
    Object.assign(sdrService, { status: SDR_STATUS.RUNNING, error: null });
  });
  afterEach(() => {
    Object.assign(sdrService, saved);
    sdrService.scan = SCAN_IDLE;
    sdrService.scanStatus = Object.freeze({ state: 'idle', vfoId: null, holdFreqHz: null, hops: false, fromHz: null, toHz: null, stepHz: null, thresholdNote: null });
    sdrService.activity = Object.freeze({ since: null, elapsedMs: 0, rows: Object.freeze([]) });
    resetScannerView();
  });

  it('shown, ten progress ticks re-render it (the count below means something)', () => {
    renderWithDevice(panel(true), { wrapper: SdrProvider });
    publish(HOLDING);
    commits = 0;
    for (let i = 1; i <= 10; i++) publish(tick(i));
    expect(commits).toBeGreaterThanOrEqual(10);
  });

  it('hidden, ten progress ticks render nothing; shown again, the card reads the latest', () => {
    const { rerender } = renderWithDevice(panel(false), { wrapper: SdrProvider });
    publish(HOLDING);
    commits = 0;
    for (let i = 1; i <= 10; i++) publish(tick(i));
    expect(commits).toBe(0);
    rerender(panel(true));
    expect(screen.getByText('Holding on 145.625.000 · −68 dBFS')).toBeInTheDocument();
    expect(screen.getByText('resumes in 1 s')).toBeInTheDocument();
  });

  it('hidden on Activity, its publishes render nothing; shown again, it lists the latest', () => {
    const { rerender } = renderWithDevice(panel(true), { wrapper: SdrProvider });
    fireEvent.click(screen.getByRole('radio', { name: 'Activity' }));
    act(() => { sdrService.onScanActivity(activity(1)); });
    expect(screen.getByRole('list', { name: /./ })).toHaveTextContent('145.625.000');
    rerender(panel(false));
    commits = 0;
    for (let n = 2; n <= 11; n++) act(() => { sdrService.onScanActivity(activity(n)); });
    expect(commits).toBe(0);
    rerender(panel(true));
    expect(screen.getByText(/11 transmissions/)).toBeInTheDocument();
  });
});
