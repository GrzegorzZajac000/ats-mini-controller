import { describe, expect, it } from 'vitest';
import normalize from './normalize';
import parseFrequencyQuery from './parseFrequencyQuery';
import { prepare, rank } from './rank';

describe('normalize', () => {
  it('drops case, diacritics and odd spaces', () => {
    expect(normalize('Rádio  Nacional Amazônia')).toBe('radio nacional amazonia');
    expect(normalize('Łódź')).toBe('lodz');
    expect(normalize('9 580 kHz')).toBe('9 580 khz');
  });
});

describe('rank', () => {
  const items = ['Radio Romania International', 'Radio Australia', 'Voice of Turkey', 'Guides', 'Tuning a station', 'Rádio Nacional Amazônia']
    .map(title => prepare({ title }));
  const titles = q => rank(items, q).map(i => i.title);

  it('exact before prefix before word before substring', () => {
    const list = ['Tunes', 'Fortune teller', 'Tune', 'A tune up'].map(title => prepare({ title }));
    expect(rank(list, 'tune').map(i => i.title)).toEqual(['Tune', 'Tunes', 'A tune up', 'Fortune teller']);
  });

  it('every word must match; diacritics do not matter', () => {
    expect(titles('radio aus')).toEqual(['Radio Australia']);
    expect(titles('amazonia')).toEqual(['Rádio Nacional Amazônia']);
    expect(titles('radio xyz')).toEqual([]);
  });

  it('keywords match too, below the title', () => {
    const list = [prepare({ title: 'Screenshot gallery', keywords: ['capture'] }), prepare({ title: 'Capture' })];
    expect(rank(list, 'capture').map(i => i.title)).toEqual(['Capture', 'Screenshot gallery']);
  });

  // A speed of this machine, not of the code alone: CI (CPU_BUDGETS=skip) leaves it out.
  it.skipIf(process.env.CPU_BUDGETS === 'skip')('ranks 10 000 stations in well under 50 ms', () => {
    const stations = Array.from({ length: 10_000 }, (_, i) => prepare({ title: `Station ${i} Radio`, subtitle: `${1000 + i} kHz English` }));
    // One warm-up pass (JIT), then the best of three: a single cold run timed under a
    // parallel full-suite load failed now and then without the ranking being slow.
    rank(stations, 'radio 99', 8);
    let best = Infinity;
    for (let run = 0; run < 3; run += 1) {
      const start = performance.now();
      rank(stations, 'radio 99', 8);
      rank(stations, 'english', 8);
      best = Math.min(best, performance.now() - start);
    }
    expect(best).toBeLessThan(50);
  });
});

describe('parseFrequencyQuery', () => {
  it.each([
    ['9580', 9580000, null],
    ['9580 kHz', 9580000, null],
    ['9.58 MHz', 9580000, null],
    ['9,58 mhz', 9580000, null],
    ['103.9', 103900000, 'FM'],
    ['88', 88000000, 'FM'],
    ['14.074 usb', 14074000, 'USB'],
    ['7074 LSB', 7074000, 'LSB'],
    ['999', 999000, null],
  ])('%s', (query, hz, mode) => {
    expect(parseFrequencyQuery(query)).toEqual({ hz, mode });
  });

  it.each(['', 'bbc', '50', '40000', '120 MHz', '9580 xyz'])('not a frequency: %s', query => {
    expect(parseFrequencyQuery(query)).toBeNull();
  });
});
