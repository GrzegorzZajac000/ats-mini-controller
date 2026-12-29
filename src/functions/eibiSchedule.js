import isOnAirNow, { dayMatches } from '@/functions/isOnAirNow';

// Schedule facts for one EiBi station's broadcast windows ({ startMin,
// endMin, days }, minutes of the UTC day; -1/-1 = all day), for the station
// list's "until 16:00" and "in 17 min". A flat EiBi record is its own single
// window.

const DAY = 1440;
const nextDay = day => (day % 7) + 1;
const pad = n => String(n).padStart(2, '0');

/** "16:00" for minute 960; minute 1440 (a 2400 end) reads "24:00". */
export const hhmm = min => `${pad(Math.floor(min / 60))}:${pad(min % 60)}`;

/** The window on the air now, or null. */
export function currentWindow(windows, utcMin, utcDay, date = new Date()) {
  return windows.find(w => isOnAirNow(w, utcMin, utcDay, date)) ?? null;
}

/** Minutes until the next window starts, within the next 24 h, or null. */
export function minutesUntilStart(windows, utcMin, utcDay, date = new Date()) {
  const tomorrow = new Date(date.getTime() + DAY * 60000);
  let best = null;
  const consider = minutes => { if (minutes > 0 && minutes <= DAY && (best === null || minutes < best)) best = minutes; };
  for (const w of windows) {
    const start = w.startMin === -1 && w.endMin === -1 ? 0 : w.startMin;
    if (dayMatches(w.days, utcDay, date) && start > utcMin) consider(start - utcMin);
    if (dayMatches(w.days, nextDay(utcDay), tomorrow)) consider(start + DAY - utcMin);
  }
  return best;
}

/** 'allDay' | { until: 'HH:MM' } for a window on the air. */
export function windowEnd(window) {
  if (window.startMin === -1 && window.endMin === -1) return 'allDay';
  return { until: hhmm(window.endMin) };
}
