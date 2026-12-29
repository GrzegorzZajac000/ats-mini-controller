import { describe, expect, it } from 'vitest';
import { buildConfigQuery } from '@/functions/shareConfig';
import { modeRoute } from './modes';

const RINGS = {
  official: ['LSB', 'USB', 'AM'],
  resonik: ['LSB', 'USB', 'AM', 'CW'],
};

describe('modeRoute', () => {
  for (const [name, ring] of Object.entries(RINGS)) {
    it(`lands on the asked mode on ${name}`, () => {
      for (const from of ring) {
        for (const to of ring) {
          const { dir, count } = modeRoute(from, to);
          const step = dir === 'next' ? count : ring.length * count - count;
          expect(ring[(ring.indexOf(from) + step) % ring.length]).toBe(to);
        }
      }
    });
  }

  it('presses nothing for FM or an unknown mode', () => {
    expect(modeRoute('FM', 'AM').count).toBe(0);
    expect(modeRoute('AM', 'FM').count).toBe(0);
    expect(modeRoute(null, 'AM').count).toBe(0);
  });
});

describe('a CW reception in a share link', () => {
  it('goes out as USB, lower by the tone, so any radio hears the same', () => {
    expect(buildConfigQuery({ frequencyHz: 7_030_000, mode: 'CW', bandwidthIdx: '0.5k' })).toContain('f=7029.5&mode=USB');
  });
});
