// @vitest-environment node
import { describe, expect, it } from 'vitest';
import isOnAirNow, { dayMatches, utcMinuteOfDay, utcWeekday } from './isOnAirNow';
import { minutesUntilStart } from './eibiSchedule';

const at = (iso, record) => {
  const date = new Date(iso);
  return isOnAirNow(record, utcMinuteOfDay(date), utcWeekday(date), date);
};
// 2026-12-21 is a Monday.
const overnight = { startMin: 23 * 60, endMin: 60, days: 'Mo' };

describe('isOnAirNow', () => {
  it('a broadcast over midnight stays on after it, and belongs to the day it starts', () => {
    expect(at('2026-12-21T23:30Z', overnight)).toBe(true);
    expect(at('2026-12-22T00:30Z', overnight)).toBe(true);
    expect(at('2026-12-22T01:00Z', overnight)).toBe(false);
    expect(at('2026-12-21T00:30Z', overnight)).toBe(false);
    expect(at('2026-12-22T23:30Z', overnight)).toBe(false);
    // Sunday into Monday.
    expect(at('2026-12-21T00:30Z', { ...overnight, days: 'Su' })).toBe(true);
  });

  it('start is on, end is off; no times means all day', () => {
    const r = { startMin: 600, endMin: 660, days: '' };
    expect([at('2026-12-21T09:59Z', r), at('2026-12-21T10:00Z', r), at('2026-12-21T11:00Z', r)]).toEqual([false, true, false]);
    expect(at('2026-12-21T04:00Z', { startMin: -1, endMin: -1, days: '' })).toBe(true);
  });

  it('a date is that date, not the weekdays its digits spell', () => {
    const r = { startMin: 0, endMin: 1440, days: '24Dec' };
    expect(at('2026-12-24T10:00Z', r)).toBe(true);
    expect(at('2026-12-22T10:00Z', r)).toBe(false); // a Tuesday
    expect(at('2026-11-24T10:00Z', r)).toBe(false);
  });

  it('first Saturday, last Sunday', () => {
    const day = (days, iso) => dayMatches(days, utcWeekday(new Date(iso)), new Date(iso));
    expect([day('1.Sa', '2026-12-05'), day('1.Sa', '2026-12-12'), day('1.Sa', '2026-12-07')]).toEqual([true, false, false]);
    expect([day('Last7', '2026-12-27'), day('Last7', '2026-12-20')]).toEqual([true, false]);
  });

  it('irregular and alternate entries are never claimed to be on', () => {
    for (let d = 1; d <= 7; d++) for (const days of ['irr', 'alt']) expect(dayMatches(days, d)).toBe(false);
  });

  it('weekday lists and ranges, wrapped ones included', () => {
    const on = days => [1, 2, 3, 4, 5, 6, 7].filter(d => dayMatches(days, d));
    expect(on('Mo-Fr')).toEqual([1, 2, 3, 4, 5]);
    expect(on('Th-Tu')).toEqual([1, 2, 4, 5, 6, 7]);
    expect(on('Tu,Th')).toEqual([2, 4]);
    expect(on('1245')).toEqual([1, 2, 4, 5]);
  });

  it('minutesUntilStart counts a dated broadcast only toward its date', () => {
    const w = [{ startMin: 30, endMin: 90, days: '24Dec' }];
    const min = iso => { const d = new Date(iso); return minutesUntilStart(w, utcMinuteOfDay(d), utcWeekday(d), d); };
    expect(min('2026-12-23T23:45Z')).toBe(45);
    expect(min('2026-12-22T23:45Z')).toBeNull();
  });
});
