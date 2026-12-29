// App code (not a port).
// The pulses view. The strip is
// aria-hidden; the same values are a text summary; no live region; never bits.
import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { renderWithIntl } from '../../../../tests/utils/render';

const { default: PulseView } = await import('./PulseView');

const PULSES = Object.freeze({
  atMs: Date.UTC(2026, 9, 29, 12, 0, 0), modulation: 'ook', coding: 'pwm', shortUs: 500, longUs: 1000, gapUs: 5000,
  marks: [500, 1000, 500, 1000], spaces: [1000, 500, 1000],
});

describe('PulseView', () => {
  it('a text summary of the measured widths and the guess; the strip is hidden from assistive tech', () => {
    const { container } = renderWithIntl(<PulseView pulses={PULSES} labelledBy="t" />);
    const summary = screen.getByTestId('sdr-pulse-summary');
    expect(summary).toHaveTextContent('OOK · PWM · short 500 µs, long 1000 µs, gap 5000 µs · 4 pulses');
    expect(summary).toHaveTextContent('12:00:00 UTC');
    const svg = container.querySelector('svg');
    expect(svg).toHaveAttribute('aria-hidden', 'true');
    // One mark per pulse, its width the pulse's share of the train.
    expect(svg.querySelectorAll('rect[data-mark]')).toHaveLength(4);
    expect(container.querySelector('[aria-live], [role="status"], [role="log"]')).toBeNull();
  });

  it('marks are placed by their durations (a positive control: a longer mark is drawn wider)', () => {
    const { container } = renderWithIntl(<PulseView pulses={PULSES} labelledBy="t" />);
    const widths = [...container.querySelectorAll('rect[data-mark]')].map(r => Number(r.getAttribute('width')));
    expect(widths[1]).toBeCloseTo(widths[0] * 2, 6);
    const xs = [...container.querySelectorAll('rect[data-mark]')].map(r => Number(r.getAttribute('x')));
    expect(xs[1]).toBeCloseTo(500 + 1000, 6);
  });

  it('FSK, Manchester, an unknown coding and a missing width read as words; no train yet says so', () => {
    const { rerender } = renderWithIntl(<PulseView pulses={{ ...PULSES, modulation: 'fsk', coding: 'manchester', gapUs: null }} labelledBy="t" />);
    expect(screen.getByTestId('sdr-pulse-summary')).toHaveTextContent('FSK · Manchester · short 500 µs, long 1000 µs, gap — · 4 pulses');
    rerender(<PulseView pulses={{ ...PULSES, coding: 'unknown' }} labelledBy="t" />);
    expect(screen.getByTestId('sdr-pulse-summary')).toHaveTextContent('OOK · coding unknown');
    rerender(<PulseView pulses={null} labelledBy="t" />);
    expect(screen.getByText('No pulse train yet.')).toBeTruthy();
  });

  it('never shows bits even when handed some', () => {
    const { container } = renderWithIntl(<PulseView pulses={{ ...PULSES, bits: '1011' }} labelledBy="t" />);
    expect(container.textContent).not.toContain('1011');
  });
});
