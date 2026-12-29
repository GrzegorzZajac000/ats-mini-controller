import { describe, expect, it } from 'vitest';
import { headingId, withHeadingIds } from './headingId';

describe('headingId', () => {
  it('slugs text, drops markup and diacritics', () => {
    expect(headingId('OSPI or QSPI: telling them apart')).toBe('ospi-or-qspi-telling-them-apart');
    expect(headingId('Łączenie przez **USB** i `BLE`')).toBe('laczenie-przez-usb-i-ble');
    expect(headingId('!!!')).toBe('section');
  });

  it('numbers repeats, keeps authored ids, and returns the contents', () => {
    const { blocks, toc } = withHeadingIds([
      { type: 'h2', text: 'Setup' },
      { type: 'p', text: 'x' },
      { type: 'h2', text: 'Setup' },
      { type: 'h2', text: 'Own', id: 'mine' },
    ]);
    expect(blocks.filter(b => b.type === 'h2').map(b => b.id)).toEqual(['setup', 'setup-2', 'mine']);
    expect(toc).toEqual([{ id: 'setup', text: 'Setup' }, { id: 'setup-2', text: 'Setup' }, { id: 'mine', text: 'Own' }]);
  });
});
