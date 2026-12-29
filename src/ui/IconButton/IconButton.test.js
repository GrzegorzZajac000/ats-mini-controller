import { screen } from '@testing-library/react';
import { Sun } from 'lucide-react';
import { describe, expect, it, vi } from 'vitest';
import { renderWithIntl } from '../../../tests/utils/render';
import IconButton from './IconButton';

describe('IconButton', () => {
  it('takes its accessible name from `label`', () => {
    renderWithIntl(<IconButton icon={Sun} label="Switch to light theme" />);
    expect(screen.getByRole('button', { name: 'Switch to light theme' })).toBeInTheDocument();
  });

  it('refuses to render without a label', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => renderWithIntl(<IconButton icon={Sun} />)).toThrow(/needs a label/);
  });

  it('is a toggle only when `pressed` is given', () => {
    const { rerender } = renderWithIntl(<IconButton icon={Sun} label="Terminal" />);
    expect(screen.getByRole('button')).not.toHaveAttribute('aria-pressed');
    rerender(<IconButton icon={Sun} label="Terminal" pressed={false} />);
    expect(screen.getByRole('button', { name: 'Terminal', pressed: false })).toBeInTheDocument();
    rerender(<IconButton icon={Sun} label="Terminal" pressed />);
    expect(screen.getByRole('button', { name: 'Terminal', pressed: true })).toBeInTheDocument();
  });
});
