/* Contract: on the card the VFO's
 * actions sit in the tuning row (one row at its end edge, beside the
 * frequency and the meter, not wrapped under the mode row), and a
 * "Recording settings" button right after Record opens the recording
 * settings (RecordingBody) in a dialog of their own. */
import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { renderWithDevice } from '../../../../tests/utils/contexts';
import { SdrProvider } from '../SdrProvider/SdrProvider';
import SdrTuning from './SdrTuning';

function renderTuning() {
  return renderWithDevice(<SdrTuning />, { wrapper: SdrProvider });
}

describe('VFO bar actions', () => {
  it('should place the card actions in the tuning row, with the frequency field', () => {
    renderTuning();
    const record = screen.getByRole('button', { name: 'Record' });
    const row = record.closest('[data-sdr-tuning-row]');
    expect(row).not.toBeNull();
    expect(row.querySelector('[data-sdr-freq]')).not.toBeNull();
    // Not in the mode row with the selects.
    expect(within(row).queryByRole('combobox', { name: 'Mode' })).toBeNull();
  });

  it('should offer Recording settings right after Record, opening a dialog with the recording options', async () => {
    const { user } = renderTuning();
    const record = screen.getByRole('button', { name: 'Record' });
    const settings = screen.getByRole('button', { name: 'Recording settings' });
    expect(settings).toHaveAttribute('aria-haspopup', 'dialog');
    // Record, then its settings: nothing else between them in tab order.
    const buttons = within(record.closest('[data-sdr-vfo-actions]')).getAllByRole('button');
    expect(buttons.indexOf(settings)).toBe(buttons.indexOf(record) + 1);
    expect(screen.queryByRole('combobox', { name: 'Audio format' })).toBeNull();

    await user.click(settings);
    const dialog = await screen.findByRole('dialog', { name: 'Recording settings' });
    expect(within(dialog).getByRole('combobox', { name: 'Audio format' })).toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('combobox', { name: 'Audio format' })).toBeNull();
  });
});
