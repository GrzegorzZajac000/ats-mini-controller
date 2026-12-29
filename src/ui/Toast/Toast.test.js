import { screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { renderWithIntl } from '../../../tests/utils/render';
import Toast from './Toast';

describe('Toast', () => {
  it('shows the message, a decorative tone icon and a named dismiss button', async () => {
    const onDismiss = vi.fn();
    const { user, container } = renderWithIntl(<Toast tone="error" message="Could not save this reception." onDismiss={onDismiss} />);
    expect(screen.getByText('Could not save this reception.')).toBeInTheDocument();
    expect(container.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
    await user.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('exposes its closing state for the exit animation', () => {
    const { container } = renderWithIntl(<Toast message="Copied." closing />);
    expect(container.firstChild).toHaveAttribute('data-state', 'closing');
  });
});
