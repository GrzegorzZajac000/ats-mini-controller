import { describe, expect, it } from 'vitest';
import { currentWindow, hhmm, minutesUntilStart, windowEnd } from './eibiSchedule';

const MON = 1;
const w = (start, end, days = '') => ({ startMin: start, endMin: end, days });

describe('eibiSchedule', () => {
  it('formats minutes of the day, 2400 included', () => {
    expect(hhmm(0)).toBe('00:00');
    expect(hhmm(960)).toBe('16:00');
    expect(hhmm(1440)).toBe('24:00');
  });

  it('finds the window on the air, including one that wraps midnight', () => {
    expect(currentWindow([w(480, 960)], 750, MON)).toEqual(w(480, 960));
    expect(currentWindow([w(1320, 120)], 30, MON)).toEqual(w(1320, 120));
    expect(currentWindow([w(480, 960)], 1000, MON)).toBeNull();
    expect(windowEnd(w(480, 960))).toEqual({ until: '16:00' });
    expect(windowEnd(w(-1, -1))).toBe('allDay');
  });

  it('minutes to the next start: later today, tomorrow, or a day that matches', () => {
    expect(minutesUntilStart([w(780, 840)], 763, MON)).toBe(17);
    expect(minutesUntilStart([w(60, 120)], 1400, MON)).toBe(100);
    // Mo-Fr only: Friday evening waits until Monday, beyond 24 h.
    expect(minutesUntilStart([w(60, 120, 'Mo-Fr')], 1400, 5)).toBeNull();
    // Two windows: the nearer start wins.
    expect(minutesUntilStart([w(1200, 1260), w(800, 900)], 780, MON)).toBe(20);
  });
});
