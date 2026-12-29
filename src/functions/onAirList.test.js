// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ON_AIR_BANDS } from '@/content/onAir/bands';
import { getOnAirBand, getOnAirContent } from '@/content/onAir';
import { routing } from '@/i18n/routing';
import parseEibiLine from './parseEibiLine';
import { areaName, filterOptions, filterRows, languageName, onAirRows } from './onAirList';

const codesOf = locale => JSON.parse(readFileSync(`public/data/eibi/v1/${locale}.json`, 'utf8'));
const pl = codesOf('pl');
const line = (khz, time, days, itu, station, lang, target) => parseEibiLine(
  `${String(khz).padEnd(14)}${time.padEnd(9)}${days.padEnd(7)}${itu.padEnd(4)}${station.padEnd(25)}${lang.padEnd(4)}${target.padEnd(12)}`);
const RECORDS = [
  line(9420, '1300-1600', '', 'GRC', 'Voice of Greece', 'GR', 'Eu'),
  line(9650, '1430-1500', '', 'KRE', 'Voice of Korea', 'E,F', 'NAm'),
  line(9700, '1445-1500', '', 'ROU', 'Radio Romania', 'RO', 'WEu'),
  line(5000, '0000-2400', '', 'USA', 'WWV', '-TS', 'NAm'),
  line(6070, '2300-0100', 'Mo', 'D', 'Channel 292', 'D', 'XYZ'),
];
const date = new Date('2026-12-22T14:32:00Z');
const rows = opts => onAirRows(RECORDS, { date, codes: pl, locale: 'pl', ...opts });

describe('onAirRows', () => {
  it('lists what is on, by frequency, in words', () => {
    expect(rows().map(r => r.station)).toEqual(['WWV', 'Voice of Greece', 'Voice of Korea']);
    expect(rows()[1]).toMatchObject({ language: 'grecki', area: 'Europa', until: '16:00', startsIn: null, mode: 'AM' });
    expect(rows()[2].language).toBe('angielski, francuski');
    expect(rows()[0]).toMatchObject({ until: null, untilLocal: null, modeLabel: 'Time' });
  });
  it('adds those within the hour on request, with the wait', () => {
    expect(rows({ soon: true }).find(r => r.station === 'Radio Romania').startsIn).toBe(13);
  });
  it('keeps to the band', () => {
    expect(rows({ listFrom: 9300, listTo: 9995 }).map(r => r.freqKHz)).toEqual([9420, 9650]);
  });
  it('the local end is the same moment as the UTC one, over midnight too', () => {
    const at = new Date('2026-12-21T23:30:00Z');
    const row = onAirRows(RECORDS, { date: at, codes: null, locale: 'en' }).find(r => r.freqKHz === 6070);
    const same = new Intl.DateTimeFormat('en', { hour: '2-digit', minute: '2-digit' }).format(new Date('2026-12-22T01:00:00Z'));
    expect(row).toMatchObject({ until: '01:00', untilLocal: same });
  });
  it('codes nobody explains, and a dictionary that did not load, show the code', () => {
    expect(areaName('XYZ', pl)).toBe('XYZ');
    expect(languageName('E,F', null)).toBe('E, F');
    expect(rows({ codes: null })[1]).toMatchObject({ language: 'GR', area: 'Eu' });
  });
});

describe('filters', () => {
  it('search ignores case and accents and takes several words', () => {
    expect(filterRows(rows(), { query: 'GREECE europa' })).toHaveLength(1);
    expect(filterRows([{ ...rows()[1], language: 'łacina' }], { query: 'lacina' })).toHaveLength(1);
    expect(filterRows(rows(), { query: '9650' }).map(r => r.station)).toEqual(['Voice of Korea']);
  });
  it('a mixed-language broadcast is found under each of its languages', () => {
    for (const language of ['E', 'F']) expect(filterRows(rows(), { language })).toHaveLength(1);
    expect(filterOptions(rows(), pl, 'pl').languages.map(o => o.label)).toEqual(['angielski', 'francuski', 'grecki']);
  });
});

describe('content', () => {
  it('every locale has the same keys, and a text for every band', () => {
    const keys = o => Object.entries(o).flatMap(([k, v]) => (v && typeof v === 'object' && !Array.isArray(v) ? keys(v).map(x => `${k}.${x}`) : [k])).filter(k => !/Mw$/.test(k)).sort();
    const en = keys(getOnAirContent('en'));
    for (const locale of routing.locales) {
      expect(keys(getOnAirContent(locale)), locale).toEqual(en);
      for (const { slug } of ON_AIR_BANDS) expect(getOnAirBand(locale, slug).about, `${locale} ${slug}`).toHaveLength(2);
    }
    expect(getOnAirBand('en', 'toString')).toBeNull();
  });
  it('the placeholders are the same in every locale', () => {
    const holes = s => (s.match(/\{\w+\}/g) ?? []).sort();
    for (const locale of routing.locales) {
      for (const [k, v] of Object.entries(getOnAirContent('en').ui)) expect(holes(getOnAirContent(locale).ui[k]), `${locale} ${k}`).toEqual(holes(v));
    }
  });
  it('a band lists at least its own range, and bands do not overlap', () => {
    ON_AIR_BANDS.forEach((b, i) => {
      expect(b.listFrom).toBeLessThanOrEqual(b.from);
      expect(b.listTo).toBeGreaterThanOrEqual(b.to);
      if (i) expect(b.listFrom).toBeGreaterThan(ON_AIR_BANDS[i - 1].listTo);
    });
  });
  it('the dictionaries cover the same codes in every language', () => {
    const shape = c => [c.languages, c.countries, c.areas].map(o => Object.keys(o));
    for (const locale of routing.locales) expect(shape(codesOf(locale)), locale).toEqual(shape(codesOf('en')));
  });
});
