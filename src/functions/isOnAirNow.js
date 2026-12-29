/**
 * Days field handling — EiBi uses several conventions:
 *   ""            → every day
 *   "1234567"     → every day (Mon..Sun)
 *   "12345"       → Mon..Fri
 *   "67"          → Sat..Sun
 *   "1-5"         → Mon..Fri (numeric range)
 *   "Mo", "Tu", … → single letter-code day
 *   "Mo-Fr"       → range of letter codes
 *   "Th-Tu"       → wrap-around range
 *   "24Dec"       → that date only
 *   "1.Sa"        → first Saturday of the month; "Last7" → its last Sunday
 *   "irr", "alt"  → no known day: never "on air"
 */
const DAY_LETTERS = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAY_MS = 86400000;
const dayNumber = token => (/^[1-7]$/.test(token) ? Number(token) : DAY_LETTERS.indexOf(token) + 1);

/** `date`: the UTC day `weekday1to7` falls on, for the entries tied to a date. */
export function dayMatches(daysStr, weekday1to7, date = new Date()) {
  if (!daysStr) return true;

  // Before the digit rule below: "24Dec" is not "Tuesday and Thursday".
  const onDate = /^(\d{1,2})([A-Z][a-z]{2})$/.exec(daysStr);
  if (onDate && MONTHS.includes(onDate[2])) {
    return date.getUTCDate() === Number(onDate[1]) && date.getUTCMonth() === MONTHS.indexOf(onDate[2]);
  }
  const nth = /^(?:(\d)\.|(Last))([A-Z][a-z]|[1-7])$/.exec(daysStr);
  if (nth) {
    if (dayNumber(nth[3]) !== weekday1to7) return false;
    if (nth[2]) return new Date(date.getTime() + 7 * DAY_MS).getUTCMonth() !== date.getUTCMonth();
    return Math.ceil(date.getUTCDate() / 7) === Number(nth[1]);
  }

  if (daysStr.indexOf(String(weekday1to7)) !== -1) return true;

  const letter = DAY_LETTERS[weekday1to7 - 1];
  if (daysStr.indexOf(letter) !== -1) return true;

  const lr = /([A-Z][a-z])-([A-Z][a-z])/.exec(daysStr);
  if (lr) {
    const a = DAY_LETTERS.indexOf(lr[1]);
    const b = DAY_LETTERS.indexOf(lr[2]);
    if (a >= 0 && b >= 0) {
      const idx = weekday1to7 - 1;
      return a <= b ? idx >= a && idx <= b : idx >= a || idx <= b;
    }
  }

  const nr = /(\d)-(\d)/.exec(daysStr);
  if (nr) {
    const a = +nr[1];
    const b = +nr[2];
    return a <= b ? weekday1to7 >= a && weekday1to7 <= b : weekday1to7 >= a || weekday1to7 <= b;
  }

  return false;
}

export default function isOnAirNow(record, nowUtcMin, nowUtcDay, date = new Date()) {
  const today = () => dayMatches(record.days, nowUtcDay, date);
  if (record.startMin === -1 && record.endMin === -1) return today();
  if (record.startMin <= record.endMin) {
    return nowUtcMin >= record.startMin && nowUtcMin < record.endMin && today();
  }
  // Over midnight: the days are those it STARTS on, so after midnight it is
  // yesterday's broadcast that is still on.
  if (nowUtcMin >= record.startMin) return today();
  return nowUtcMin < record.endMin && dayMatches(record.days, nowUtcDay === 1 ? 7 : nowUtcDay - 1, new Date(date.getTime() - DAY_MS));
}

export function utcMinuteOfDay(date = new Date()) {
  return date.getUTCHours() * 60 + date.getUTCMinutes();
}

export function utcWeekday(date = new Date()) {
  const js = date.getUTCDay();
  return js === 0 ? 7 : js;
}
