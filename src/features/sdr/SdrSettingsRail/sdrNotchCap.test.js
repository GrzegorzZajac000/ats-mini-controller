/* Contract: "Add" under Manual notches disables itself under the user's press
 * when the eighth notch lands. It stays focusable (a native disabled would
 * drop that focus on <body>): aria-disabled, the cap shown next to it and
 * read as its description, a press adding nothing (the Add VFO rule). */
import { fireEvent, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import sdrService from '@/sdr/SdrService';
import { renderWithDevice } from '../../../../tests/utils/contexts';
import { SdrProvider } from '../SdrProvider/SdrProvider';
import RadioBody from './RadioBody';

describe('manual notches at the cap', () => {
  const saved = JSON.parse(JSON.stringify(sdrService.vfos));
  afterEach(() => {
    sdrService.vfos = JSON.parse(JSON.stringify(saved));
    vi.restoreAllMocks();
  });

  it('keeps Add focused and explained once the eighth notch is in, and adds no ninth', () => {
    sdrService.getActiveVfo().manualNotches = [];
    renderWithDevice(<RadioBody />, { wrapper: SdrProvider });
    // The list and its Add live in the "Manual notches" dialog.
    fireEvent.click(screen.getByRole('button', { name: 'Manual notches…' }));
    const add = screen.getByRole('button', { name: 'Add' });
    add.focus();
    for (let i = 0; i < 8; i++) fireEvent.click(add);
    expect(sdrService.getActiveVfo().manualNotches).toHaveLength(8);
    expect(add).toHaveFocus();
    expect(add).not.toBeDisabled();
    expect(add).not.toHaveAttribute('title');
    expect(add).toHaveAttribute('aria-disabled', 'true');
    // The dialog's title names the list; the description is the reason.
    expect(add).toHaveAccessibleDescription('Eight notches at most');
    expect(within(screen.getByRole('dialog', { name: 'Manual notches' })).getByText('8 notches')).toBeVisible();
    expect(screen.getByText('Eight notches at most')).toBeVisible();
    const addNotch = vi.spyOn(sdrService, 'addManualNotch');
    fireEvent.click(add);
    expect(addNotch).not.toHaveBeenCalled();
    expect(sdrService.getActiveVfo().manualNotches).toHaveLength(8);
    // One removed: Add works again, the reason goes.
    fireEvent.click(screen.getAllByRole('button', { name: /^Remove notch/ })[0]);
    expect(add).not.toHaveAttribute('aria-disabled');
    expect(screen.queryByText('Eight notches at most')).not.toBeInTheDocument();
  });
});
