import { screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { MOBILE_QUERY } from '@/hooks/useMediaQuery';
import { setMedia } from '../../../../tests/setup/browserStubs';
import { makeDeviceControl, renderWithDevice } from '../../../../tests/utils/contexts';
import PhoneTuningStatus from './PhoneTuningStatus';

// On a phone the Tune sheet closes as soon as a tune starts, taking the Tune
// card's progress line and Cancel with it: the Radio view shows them instead.
const tuning = extra => makeDeviceControl({ serial: { connected: true }, tuning: { cancelTuning: vi.fn(), ...extra } });

describe('PhoneTuningStatus', () => {
  it('phone, while a tune runs: its progress, announced, and a Cancel', async () => {
    setMedia({ [MOBILE_QUERY]: true });
    const control = tuning({ tuningInProgress: true, tuningStatus: 'Switching band: VHF → 40M (8 steps)...' });
    const { user } = renderWithDevice(<PhoneTuningStatus />, { control });
    expect(screen.getByRole('status')).toHaveTextContent('Switching band: VHF → 40M (8 steps)...');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(control.tuning.cancelTuning).toHaveBeenCalledTimes(1);
  });

  it('phone, no tune: the live region waits, empty, with no Cancel', () => {
    setMedia({ [MOBILE_QUERY]: true });
    renderWithDevice(<PhoneTuningStatus />, { control: tuning({ tuningInProgress: false, tuningStatus: '' }) });
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
  });

  it('tablet and desktop: nothing (the Tune card is on screen with its own)', () => {
    const { container } = renderWithDevice(<PhoneTuningStatus />, { control: tuning({ tuningInProgress: true, tuningStatus: 'Tuning…' }) });
    expect(container).toBeEmptyDOMElement();
  });
});
