import isOnAirNow, { utcMinuteOfDay, utcWeekday } from './isOnAirNow';
import { hhmm, minutesUntilStart } from './eibiSchedule';

// The /on-air list: which EiBi records are on at `date`, in words, filtered.
// Pure; `codes` is public/data/eibi/v1/<locale>.json (or null until it loads,
// or if it cannot: the schedule's own codes then show as they are).

const SOON_MIN = 60;

const word = (table, code) => table?.[code] ?? code;

/** "E,F" → "English, French"; a code nobody explains stays as it is. */
export function languageName(code, codes) {
  if (!code) return '';
  if (codes?.languages[code]) return codes.languages[code];
  return code.split(',').map(part => word(codes?.languages, part.trim())).join(', ');
}

export function areaName(code, codes) {
  return code ? codes?.areas[code] ?? word(codes?.countries, code) : '';
}

const localTime = (date, utcMin, minute, format) => format.format(new Date(date.getTime() + (((minute - utcMin) % 1440 + 1440) % 1440) * 60000));

/**
 * @returns rows sorted by frequency: { key, freqKHz, freqHz, mode, modeLabel,
 *   station, language, languageCode, area, areaCode, startsIn, until, untilLocal }.
 *   `until` is null for an all-day broadcast, `startsIn` null for one on the air.
 */
export function onAirRows(records, { date, codes, locale, listFrom = 0, listTo = Infinity, soon = false }) {
  const min = utcMinuteOfDay(date);
  const day = utcWeekday(date);
  const format = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' });
  const rows = [];
  for (const r of records) {
    if (r.freqKHz < listFrom || r.freqKHz > listTo) continue;
    const on = isOnAirNow(r, min, day, date);
    const startsIn = on || !soon ? null : minutesUntilStart([r], min, day, date);
    if (!on && (startsIn === null || startsIn > SOON_MIN)) continue;
    const allDay = r.startMin === -1 && r.endMin === -1;
    rows.push({
      key: r.id ?? `${r.freqKHz}-${r.startMin}-${r.station}-${r.language}-${r.target}`,
      freqKHz: r.freqKHz, freqHz: r.freqHz, mode: r.mode, modeLabel: r.modeLabel, station: r.station,
      language: languageName(r.language, codes), languageCode: r.language,
      area: areaName(r.target, codes), areaCode: r.target,
      startsIn,
      until: allDay ? null : hhmm(r.endMin),
      untilLocal: allDay ? null : localTime(date, min, r.endMin, format),
    });
  }
  return rows.sort((a, b) => a.freqKHz - b.freqKHz || a.station.localeCompare(b.station));
}

const fold = s => s.normalize('NFD').replace(/\p{M}/gu, '').replace(/ł/g, 'l').replace(/Ł/g, 'L').toLowerCase();

export function filterRows(rows, { query = '', language = '', area = '' }) {
  const words = fold(query).split(/\s+/).filter(Boolean);
  return rows.filter(row => {
    if (language && !row.languageCode.split(',').includes(language)) return false;
    if (area && row.areaCode !== area) return false;
    if (!words.length) return true;
    const text = fold(`${row.freqKHz} ${row.station} ${row.language} ${row.area}`);
    return words.every(w => text.includes(w));
  });
}

/** [{ value, label }] of what the rows hold, by name. */
export function filterOptions(rows, codes, locale) {
  const collate = (a, b) => a.label.localeCompare(b.label, locale);
  const languages = new Set(rows.flatMap(r => r.languageCode.split(',')).filter(Boolean));
  const areas = new Set(rows.map(r => r.areaCode).filter(Boolean));
  return {
    languages: [...languages].map(value => ({ value, label: languageName(value, codes) })).sort(collate),
    areas: [...areas].map(value => ({ value, label: areaName(value, codes) })).sort(collate),
  };
}
