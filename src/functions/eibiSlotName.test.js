import { describe, expect, it } from 'vitest';
import { eibiNameForSlot, indexEibiByKHz } from './eibiSlotName';

const rec = (freqKHz, station, start, end) => ({ freqKHz, freqHz: freqKHz * 1000, station, startMin: start, endMin: end, days: '' });
const NOON = Date.parse('2026-09-28T12:30:00Z');
const index = indexEibiByKHz([
  rec(9580, 'Radio Australia', 480, 960),
  rec(9580, 'Radio Australia', 1200, 1320),
  rec(11650, 'Radio Österreich Int.', 720, 780),
  rec(11650, 'China Radio Int.', 900, 960),
  rec(6070, 'CFRX Toronto', -1, -1),
]);

describe('eibiNameForSlot', () => {
  it('names a slot on a scheduled frequency inside its band', () => {
    expect(eibiNameForSlot(index, { band: '31M', frequency: 9580000, mode: 'AM' }, NOON)).toBe('Radio Australia');
    expect(eibiNameForSlot(index, { band: '31M', frequency: 9581000, mode: 'AM' }, NOON)).toBe('Radio Australia');
  });

  it('several stations on one frequency: the one on the air, or nothing', () => {
    expect(eibiNameForSlot(index, { band: '25M', frequency: 11650000, mode: 'AM' }, NOON)).toBe('Radio Österreich Int.');
    expect(eibiNameForSlot(index, { band: '25M', frequency: 11650000, mode: 'AM' }, Date.parse('2026-09-28T03:00:00Z'))).toBe('');
  });

  it('one station off the air still names the slot', () => {
    expect(eibiNameForSlot(index, { band: '31M', frequency: 9580000, mode: 'AM' }, Date.parse('2026-09-28T03:00:00Z'))).toBe('Radio Australia');
  });

  it('no name outside the slot band, for FM, or without a schedule', () => {
    expect(eibiNameForSlot(index, { band: '41M', frequency: 9580000, mode: 'AM' }, NOON)).toBe('');
    expect(eibiNameForSlot(index, { band: 'VHF', frequency: 103900000, mode: 'FM' }, NOON)).toBe('');
    expect(eibiNameForSlot(new Map(), { band: '31M', frequency: 9580000, mode: 'AM' }, NOON)).toBe('');
  });
});
