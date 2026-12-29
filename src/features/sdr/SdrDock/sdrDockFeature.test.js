/* Analytics: the dock on screen with a receiver (or an IQ file) running is
 * the feature `sdr_dock`, once; a lost receiver, no session and no consent
 * say nothing. The real dock renders; the dataLayer is read. */
import { act } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetSdrFeaturesForTests } from '@/analytics/sdrFeatures';
import { startAnalytics } from '@/analytics/track';
import { resetConsentForTests, saveChoice } from '@/consent/consentStore';
import sdrService from '@/sdr/SdrService';
import { SDR_STATUS } from '@/sdr/status';
import { resetMedia } from '../../../../tests/setup/browserStubs';
import { makeDockHost } from '../../../../tests/unit/helpers/sdrDockHost';
import { renderWithDevice } from '../../../../tests/utils/contexts';
import { SdrProvider } from '../SdrProvider/SdrProvider';
import { resetLostStore } from '../useReconnectLost';
import { resetDockState } from './dockState';
import { resetMasterVolumeMemory } from '../masterVolumeMemory';
import SdrDock from './SdrDock';

const STICK = { label: 'Blog V4', tuner: 'R828D', serialNumber: '00000001', vendorId: 0x0bda, productId: 0x2838 };
const features = () => (window.dataLayer ?? []).map(a => [...a])
  .filter(a => a[0] === 'event' && a[1] === 'feature_use').map(a => a[2].feature);
const consent = () => { saveChoice({ analytics: true }); startAnalytics(); };

describe('the dock reports its use', () => {
  const saved = { status: sdrService.status, error: sdrService.error, deviceInfo: sdrService.deviceInfo };
  beforeEach(() => {
    vi.stubEnv('NEXT_PUBLIC_GA_ID', 'G-TEST000000');
    window.localStorage.clear(); resetConsentForTests(); resetSdrFeaturesForTests();
    document.head.innerHTML = ''; window.dataLayer = undefined; window.gtag = undefined;
    Object.assign(sdrService, { status: SDR_STATUS.RUNNING, error: null, deviceInfo: STICK });
    window.history.replaceState(null, '');
  });
  afterEach(() => {
    Object.assign(sdrService, saved);
    resetMedia(); resetLostStore(); resetDockState(); resetMasterVolumeMemory();
    vi.restoreAllMocks(); vi.unstubAllEnvs();
  });

  const renderDock = state => renderWithDevice(<SdrDock host={makeDockHost().host} state={state} />, { wrapper: SdrProvider });

  it('a running session with the dock live says sdr_dock once, however often it re-renders', () => {
    consent();
    const view = renderDock('live');
    expect(features()).toEqual(['sdr_dock']);
    view.rerender(<SdrDock host={makeDockHost().host} state="live" />);
    act(() => sdrService.setStatus(SDR_STATUS.RUNNING, null));
    expect(features()).toEqual(['sdr_dock']);
  });

  it('a lost receiver, or no running session, says nothing', () => {
    consent();
    // The dock state says lost while the status still reads RUNNING (the loss
    // is published a beat later): the state alone keeps it quiet.
    const lost = renderDock('lost');
    expect(features()).toEqual([]);
    lost.unmount();
    Object.assign(sdrService, { status: SDR_STATUS.IDLE, error: null });
    renderDock('live');
    expect(features()).toEqual([]);
  });

  it('without consent nothing is sent', () => {
    renderDock('live');
    expect(window.dataLayer).toBeUndefined();
  });
});
