// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { nextIndex } from './rovingFocus';

describe('nextIndex', () => {
  const all = [true, true, true];
  it('moves and wraps with the arrows', () => {
    expect(nextIndex('ArrowRight', 0, all)).toBe(1);
    expect(nextIndex('ArrowDown', 2, all)).toBe(0);
    expect(nextIndex('ArrowLeft', 0, all)).toBe(2);
    expect(nextIndex('ArrowUp', 1, all)).toBe(0);
  });
  it('jumps with Home/End', () => {
    expect(nextIndex('Home', 2, all)).toBe(0);
    expect(nextIndex('End', 0, all)).toBe(2);
  });
  it('skips disabled items, including at the ends', () => {
    expect(nextIndex('ArrowRight', 0, [true, false, true])).toBe(2);
    expect(nextIndex('Home', 2, [false, true, true])).toBe(1);
    expect(nextIndex('End', 0, [true, true, false])).toBe(1);
  });
  it('respects orientation and ignores other keys', () => {
    expect(nextIndex('ArrowDown', 0, all, 'horizontal')).toBeNull();
    expect(nextIndex('ArrowRight', 0, all, 'vertical')).toBeNull();
    expect(nextIndex('a', 0, all)).toBeNull();
  });
});
