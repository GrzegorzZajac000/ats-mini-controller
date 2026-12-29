/* Contract (the spectrum side): the display settings live
 * next to the spectrum. A "Display settings" button in the spectrum toolbar
 * (desktop: in the row; tablet and phone: "Display settings…" in
 * "More spectrum tools") opens a
 * modal dialog of that name holding the Display body (FFT size, window,
 * averaging, the level range…), which the rail no longer carries. Closing
 * it returns focus to the button (never <body>). */
import { screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { MOBILE_QUERY, TABLET_QUERY } from '@/hooks/useMediaQuery';
import { SdrProvider } from '../SdrProvider/SdrProvider';
import { resetMedia, setMedia } from '../../../../tests/setup/browserStubs';
import { renderWithDevice } from '../../../../tests/utils/contexts';
import SdrSpectrum from './SdrSpectrum';

const renderSpectrum = () => renderWithDevice(<SdrSpectrum />, { wrapper: SdrProvider });

afterEach(() => resetMedia());

describe('Display settings from the spectrum toolbar', () => {
  it('desktop: the toolbar button opens a dialog with the display settings; closing returns focus', async () => {
    const { user } = renderSpectrum();
    const toolbar = screen.getByRole('toolbar', { name: 'Spectrum tools' });
    // Closed: none of the body is in the page.
    expect(screen.queryByRole('combobox', { name: 'FFT size' })).toBeNull();
    const button = within(toolbar).getByRole('button', { name: 'Display settings' });
    expect(button).toHaveAttribute('aria-haspopup', 'dialog');
    await user.click(button);
    const dialog = screen.getByRole('dialog', { name: 'Display settings' });
    expect(dialog).toHaveAttribute('open');
    expect(within(dialog).getByRole('combobox', { name: 'FFT size' })).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Close' }));
    expect(dialog).not.toHaveAttribute('open');
    expect(button).toHaveFocus();
  });

  it('tablet: "Display settings…" in More spectrum tools (the row would wrap at 834 px)', async () => {
    setMedia({ [TABLET_QUERY]: true });
    const { user } = renderSpectrum();
    await user.click(screen.getByRole('button', { name: 'More spectrum tools' }));
    await user.click(screen.getByRole('button', { name: 'Display settings…' }));
    expect(within(screen.getByRole('dialog', { name: 'Display settings' })).getByRole('combobox', { name: 'FFT size' })).toBeInTheDocument();
  });

  it('phone: "Display settings…" in More spectrum tools opens it as a sheet', async () => {
    setMedia({ [MOBILE_QUERY]: true });
    const { user } = renderSpectrum();
    await user.click(screen.getByRole('button', { name: 'More spectrum tools' }));
    await user.click(screen.getByRole('button', { name: 'Display settings…' }));
    const dialog = screen.getByRole('dialog', { name: 'Display settings' });
    expect(within(dialog).getByRole('combobox', { name: 'FFT size' })).toBeInTheDocument();
  });
});
