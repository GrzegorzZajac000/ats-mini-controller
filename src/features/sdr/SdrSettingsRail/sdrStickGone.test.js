/* Contract: controls that need a live stick (Test USB; Device info left the
 * rail) stay
 * focusable when it drops or is not there: aria-disabled, the reason in view
 * and read as their description, a press doing nothing. A native `disabled`
 * under the user's focus would drop it on <body>. (Squelch Auto left the
 * rail for the VFO bar's squelch field: its refusals are
 * pinned with that field.) */
import { act, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import sdrService, { SDR_STATUS } from '@/sdr/SdrService';
import { SdrProvider } from '../SdrProvider/SdrProvider';
import { renderWithDevice } from '../../../../tests/utils/contexts';
import SourceBody from './SourceBody';

const STICK = { label: 'Blog V4', manufacturer: 'RTLSDRBlog', tuner: 'R828D', serialNumber: '00000001', vendorId: 0x0bda, productId: 0x2838 };
const LOST = { code: 'lost', at: '2026-10-14T12:44:10.000Z', recordingSaved: false };
const RADIO = { getSampleRate: () => 2400000, isBiasTeeEnabled: () => false, getDevice: () => null };

describe('stick-only controls when the stick is gone', () => {
  const saved = {
    status: sdrService.status,
    error: sdrService.error,
    deviceInfo: sdrService.deviceInfo,
    radio: sdrService.radio,
    vfos: JSON.parse(JSON.stringify(sdrService.vfos)),
  };
  afterEach(() => {
    act(() => eventBus.emit('sdrLevels', {}));
    Object.assign(sdrService, saved, { vfos: JSON.parse(JSON.stringify(saved.vfos)) });
    vi.restoreAllMocks();
  });

  function running() {
    Object.assign(sdrService, { status: SDR_STATUS.RUNNING, error: null, deviceInfo: STICK, radio: RADIO });
  }
  // What a loss does to the session (handleStreamLoss): the radio goes, the status says lost.
  function dropStick() {
    act(() => {
      sdrService.radio = null;
      sdrService.setStatus(SDR_STATUS.ERROR, LOST);
    });
  }

  describe('Device info and Test USB', () => {
    const testUsb = () => screen.getByRole('button', { name: 'Test USB' });

    it('open the dialog while the stick streams', () => {
      running();
      renderWithDevice(<SourceBody />, { wrapper: SdrProvider });
      // Device info opens from Radio tools and the chip menu.
      expect(screen.queryByRole('button', { name: 'Device info and USB test' })).toBeNull();
      expect(testUsb()).not.toHaveAttribute('aria-disabled');
      expect(screen.queryByText(/^Connect the stick to/)).not.toBeInTheDocument();
    });

    it('keep focus when the stick drops, show the reason and open nothing', () => {
      running();
      renderWithDevice(<SourceBody />, { wrapper: SdrProvider });
      testUsb().focus();
      dropStick();
      expect(testUsb()).toHaveFocus();
      // One shared line says why, at the top of the section.
      const why = 'Connect the stick to read its details, test the USB link or measure its filter.';
      for (const button of [testUsb()]) {
        expect(button).not.toBeDisabled();
        expect(button).toHaveAttribute('aria-disabled', 'true');
        expect(button).toHaveAccessibleDescription(why);
        expect(screen.getByText(why)).toBeVisible();
        fireEvent.click(button);
      }
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
  });
});
