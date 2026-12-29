/* Contract: no SDR toggle hands React a `pressed` prop it
 * spreads onto a DOM element ("Received `false` for a non-boolean attribute
 * `pressed`"). A toggle's state reaches assistive technology as aria-pressed;
 * the Button primitive takes `pressed` like IconButton does. */
import { screen } from '@testing-library/react';
import { MapPin } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import sdrService, { SDR_STATUS } from '@/sdr/SdrService';
import Button from '@/ui/Button/Button';
import { renderWithIntl } from '../utils/render';
import { renderWithDevice } from '../utils/contexts';
import { SdrProvider } from '@/features/sdr/SdrProvider/SdrProvider';
import DisplayBody from '@/features/sdr/SdrSettingsRail/DisplayBody';

const RADIO = { getSampleRate: () => 2400000, isBiasTeeEnabled: () => false, getDevice: () => null };
const saved = { status: sdrService.status, radio: sdrService.radio, error: sdrService.error };
let spy;
const attrWarnings = () => spy.mock.calls.map(c => c.map(String).join(' ')).filter(m => /non-boolean attribute|`pressed`/.test(m));

beforeEach(() => { spy = vi.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(() => { spy.mockRestore(); Object.assign(sdrService, saved); });

describe('pressed toggles', () => {
  it.each([true, false])('should render Button pressed=%s as aria-pressed with no DOM `pressed` attribute', pressed => {
    renderWithIntl(<Button icon={MapPin} pressed={pressed}>Add marker</Button>);
    const button = screen.getByRole('button', { name: 'Add marker' });
    expect(button).toHaveAttribute('aria-pressed', String(pressed));
    expect(button).not.toHaveAttribute('pressed');
    expect(attrWarnings()).toEqual([]);
  });

  it('should leave a plain Button without aria-pressed', () => {
    renderWithIntl(<Button>Save</Button>);
    expect(screen.getByRole('button', { name: 'Save' })).not.toHaveAttribute('aria-pressed');
  });

  it('should render the Display body toggles without the `pressed` attribute warning', () => {
    Object.assign(sdrService, { status: SDR_STATUS.RUNNING, error: null, radio: RADIO });
    renderWithDevice(<DisplayBody />, { wrapper: SdrProvider });
    const toggles = document.querySelectorAll('[aria-pressed]');
    expect(toggles.length).toBeGreaterThan(0);
    expect(document.querySelector('[pressed]')).toBeNull();
    expect(attrWarnings()).toEqual([]);
  });
});
