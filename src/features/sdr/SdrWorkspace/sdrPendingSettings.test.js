/* Contract: the dock's overload link ("Open the receiver
 * settings") lands on the Source section. The dock leaves a one-shot
 * request in lazy SDR memory; the workspace takes it once, when its grid
 * is there, and asks for the settings at Source (sdrOpenSettings). A stale
 * request (older than its window) or a second mount does nothing. */
import { act, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import sdrService, { SDR_STATUS } from '@/sdr/SdrService';
import { renderWithDevice } from '../../../../tests/utils/contexts';
import { SdrProvider } from '../SdrProvider/SdrProvider';
import { PENDING_SETTINGS_MS, requestSettingsOnArrival, takePendingSettings } from '../pendingSettings';
import SdrWorkspace from './SdrWorkspace';

describe('the settings asked for from a content page', () => {
  const saved = { status: sdrService.status, error: sdrService.error };
  afterEach(() => {
    Object.assign(sdrService, saved);
    takePendingSettings();
    vi.restoreAllMocks();
  });

  it('opens Source once on the workspace mount, and never on the next mount', async () => {
    Object.assign(sdrService, { status: SDR_STATUS.RUNNING, error: null });
    const asked = vi.fn();
    eventBus.on('sdrOpenSettings', asked);
    try {
      requestSettingsOnArrival('source');
      const first = renderWithDevice(<SdrWorkspace />, { wrapper: SdrProvider });
      await screen.findByTestId('sdr-settings-rail');
      expect(asked).toHaveBeenCalledTimes(1);
      expect(asked).toHaveBeenCalledWith({ section: 'source' });
      expect(document.querySelector('[data-sdr-rail-trigger="source"]')).toHaveAttribute('aria-expanded', 'true');
      first.unmount();
      renderWithDevice(<SdrWorkspace />, { wrapper: SdrProvider });
      await screen.findByTestId('sdr-settings-rail');
      expect(asked).toHaveBeenCalledTimes(1);
    } finally {
      eventBus.off('sdrOpenSettings', asked);
    }
  });

  it('a request older than its window is dropped', () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
    requestSettingsOnArrival('source');
    now.mockReturnValue(1_000_000 + PENDING_SETTINGS_MS + 1);
    expect(takePendingSettings()).toBeNull();
  });

  it('waits for the grid: without a stream nothing is taken', async () => {
    Object.assign(sdrService, { status: SDR_STATUS.IDLE, error: null });
    requestSettingsOnArrival('source');
    renderWithDevice(<SdrWorkspace />, { wrapper: SdrProvider });
    await act(async () => {});
    expect(takePendingSettings()).toBe('source');
  });
});
