// App code (not a port).
// The CTCSS /
// DCS badge on the VFO a `tones` run reads, "Use as squelch tone", one
// announcement per change, and a republish of the same tone renders
// nothing (counted through a pass-through mock, with a positive control).
import { act, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const counts = vi.hoisted(() => ({ hook: 0 }));
vi.mock('../useDecoderTone', async () => {
  const actual = await vi.importActual('../useDecoderTone');
  return { ...actual, useDecoderTone: id => { counts.hook += 1; return actual.useDecoderTone(id); } };
});

const { default: sdrService } = await import('@/sdr/SdrService');
const { default: eventBus } = await import('@/class/EventBus');
const { renderWithDevice } = await import('../../../../tests/utils/contexts');
const { SdrProvider } = await import('../SdrProvider/SdrProvider');
const { SurfaceShownProvider } = await import('../surfaceShown');
const { default: ToneLine } = await import('./ToneLine');

let runs = [];
let output = null;
beforeEach(() => {
  runs = [];
  output = null;
  vi.spyOn(sdrService, 'getDecoderRuns').mockImplementation(() => runs);
  vi.spyOn(sdrService, 'getDecoderOutput').mockImplementation(id => (id === 'tones' ? output : null));
  counts.hook = 0;
});
afterEach(() => vi.restoreAllMocks());

const startRun = vfoId => act(() => {
  runs = Object.freeze([Object.freeze({ id: 'tones', target: { kind: 'vfo', vfoId }, status: 'listening' })]);
  eventBus.emit('sdrDecoders', runs);
});
const publish = tone => act(() => {
  output = Object.freeze({ id: 'tones', legalClass: 'L0', status: 'decoding', view: { table: { columns: [], rows: [] }, tone } });
  eventBus.emit('sdrDecoder:tones', output);
});

const render = ui => renderWithDevice(ui, { wrapper: SdrProvider });
const status = () => document.querySelector('[role="status"]');

describe('the VFO tone badge', () => {
  it('shows only while a tones run reads this VFO and has heard a tone; not a live region', () => {
    render(<ToneLine vfoId="A" ctcssHz={0} />);
    expect(screen.queryByText(/CTCSS/)).toBeNull();
    // No status region of its own without a run on this VFO (the bar has one already).
    expect(status()).toBeNull();
    startRun('B');
    expect(status()).toBeNull();
    publish({ kind: 'ctcss', value: 88.5, sinceMs: 1 });
    expect(screen.queryByText(/CTCSS/)).toBeNull(); // another VFO's run
    startRun('A');
    const badge = document.querySelector('[data-sdr-tone]');
    expect(badge).toHaveTextContent('CTCSS 88.5');
    expect(badge.closest('[aria-live], [role="status"], [role="alert"]')).toBeNull();
    publish(null);
    expect(document.querySelector('[data-sdr-tone]')).toBeNull();
  });

  it('DCS reads "DCS 023N" / "023I" and offers no squelch button', () => {
    render(<ToneLine vfoId="A" ctcssHz={0} />);
    startRun('A');
    publish({ kind: 'dcs', value: '023', sinceMs: 1 });
    expect(screen.getByText('DCS 023N')).toBeInTheDocument();
    publish({ kind: 'dcs', value: 23, inverted: true, sinceMs: 1 });
    expect(screen.getByText('DCS 023I')).toBeInTheDocument();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('"Use as squelch tone" sets the VFO tone; then it stays, focused, aria-disabled', async () => {
    const set = vi.spyOn(sdrService, 'setVfoCtcssHz').mockImplementation(() => {});
    const { rerender, user } = render(<ToneLine vfoId="A" ctcssHz={0} />);
    startRun('A');
    publish({ kind: 'ctcss', value: 88.5, sinceMs: 1 });
    const button = screen.getByRole('button', { name: 'Use as squelch tone' });
    expect(button).toHaveAccessibleDescription('CTCSS 88.5');
    await user.click(button);
    expect(set).toHaveBeenCalledWith('A', 88.5);
    rerender(<ToneLine vfoId="A" ctcssHz={88.5} />);
    const after = screen.getByRole('button', { name: 'Squelch tone set' });
    expect(after).toBe(button);
    expect(after).toHaveAttribute('aria-disabled', 'true');
    expect(after).not.toBeDisabled();
    expect(document.activeElement).toBe(after);
    await user.click(after);
    expect(set).toHaveBeenCalledTimes(1);
    expect(status()).toHaveTextContent('VFO A squelch tone set to 88.5 Hz.');
  });

  it('a change is said once; a tone already heard at mount is not news', () => {
    startRun('A');
    publish({ kind: 'ctcss', value: 88.5, sinceMs: 1 });
    render(<ToneLine vfoId="A" ctcssHz={0} />);
    expect(screen.getByText('CTCSS 88.5')).toBeInTheDocument();
    expect(status()).toHaveTextContent('');
    publish({ kind: 'ctcss', value: 88.5, sinceMs: 2 });
    expect(status()).toHaveTextContent('');
    publish({ kind: 'ctcss', value: 100, sinceMs: 3 });
    expect(status()).toHaveTextContent('VFO A: CTCSS 100.0');
  });

  it('a tone that goes clears the status region, so the same tone heard again is said again', () => {
    // The old text stayed in the region after the tone went, and
    // writing the same words again is no change a screen reader announces.
    render(<ToneLine vfoId="A" ctcssHz={0} />);
    startRun('A');
    publish({ kind: 'ctcss', value: 88.5, sinceMs: 1 });
    expect(status()).toHaveTextContent('VFO A: CTCSS 88.5');
    publish(null);
    expect(status()).toHaveTextContent(/^$/);
    publish({ kind: 'ctcss', value: 88.5, sinceMs: 5 });
    expect(status()).toHaveTextContent('VFO A: CTCSS 88.5');
  });

  it('a republish of the same tone renders nothing; a new tone does (positive control); hidden, nothing', () => {
    function Host({ shown }) {
      return <SurfaceShownProvider value={shown}><ToneLine vfoId="A" ctcssHz={0} /></SurfaceShownProvider>;
    }
    const { rerender } = render(<Host shown />);
    startRun('A');
    publish({ kind: 'ctcss', value: 88.5, sinceMs: 1 });
    counts.hook = 0;
    for (let n = 2; n < 8; n += 1) publish({ kind: 'ctcss', value: 88.5, sinceMs: n });
    expect(counts.hook).toBe(0);
    publish({ kind: 'ctcss', value: 94.8, sinceMs: 9 });
    expect(counts.hook).toBeGreaterThan(0);
    rerender(<Host shown={false} />);
    counts.hook = 0;
    publish({ kind: 'ctcss', value: 103.5, sinceMs: 10 });
    expect(counts.hook).toBe(0);
  });
});
