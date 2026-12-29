/* Analytics: the Stations tab says which list is in use (`sdr_stations` for
 * EiBi, `sdr_spots` for Spots) when the list is SHOWN, not merely mounted, and
 * only with analytics consent. The real tab renders, the real tracker is on
 * the bus, and what lands in the dataLayer is read. */
import { screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetSdrFeaturesForTests } from '@/analytics/sdrFeatures';
import { startAnalytics } from '@/analytics/track';
import { resetConsentForTests, saveChoice } from '@/consent/consentStore';
import sdrService from '@/sdr/SdrService';
import eibiService from '@/services/EibiService';
import { renderWithDevice } from '../../../../tests/utils/contexts';
import { resetSdrEibi } from '../stations/sdrEibi';
import { SdrProvider } from '../SdrProvider/SdrProvider';
import SdrSidePanel from './SdrSidePanel';
import { resetStationsTab } from './StationsTab/StationsTab';
import { resetStationsView } from './StationsTab/useStationsList';

vi.mock('@/services/pskLiveClient', () => ({ connectPskLive: () => ({ close() {} }) }));

// vi.unstubAllGlobals would also drop the matchMedia the test setup stubs.
const realFetch = globalThis.fetch;
const features = () => (window.dataLayer ?? []).map(a => [...a])
  .filter(a => a[0] === 'event' && a[1] === 'feature_use').map(a => a[2].feature);
const consent = () => { saveChoice({ analytics: true }); startAnalytics(); };

function Panel({ open = true }) {
  const [tab, setTab] = useState('stations');
  return <SdrSidePanel tab={tab} onTabChange={setTab} onCollapse={() => {}} open={open} />;
}
const renderPanel = props => renderWithDevice(<Panel {...props} />, { wrapper: SdrProvider });

describe('the Stations tab reports the list in use', () => {
  const savedVfos = JSON.parse(JSON.stringify(sdrService.vfos));
  const savedActive = sdrService.activeVfoId;
  beforeEach(() => {
    vi.stubEnv('NEXT_PUBLIC_GA_ID', 'G-TEST000000');
    window.localStorage.clear(); resetConsentForTests(); resetSdrFeaturesForTests();
    document.head.innerHTML = ''; window.dataLayer = undefined; window.gtag = undefined;
    resetSdrEibi(); resetStationsView(); resetStationsTab();
    vi.spyOn(eibiService, 'peek').mockResolvedValue([]);
    vi.spyOn(eibiService, 'peekMeta').mockResolvedValue(null);
    vi.spyOn(eibiService, 'init').mockResolvedValue();
    vi.spyOn(eibiService, 'refresh').mockResolvedValue();
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ spots: [] }) })));
  });
  afterEach(() => {
    vi.restoreAllMocks(); globalThis.fetch = realFetch; vi.unstubAllEnvs();
    resetSdrEibi(); resetStationsView(); resetStationsTab();
    sdrService.vfos = JSON.parse(JSON.stringify(savedVfos));
    sdrService.activeVfoId = savedActive;
  });

  it('EiBi shown: sdr_stations once; Spots chosen: sdr_spots once; back to EiBi: nothing again', async () => {
    consent();
    const { user } = renderPanel();
    await screen.findByRole('radiogroup', { name: 'Source' });
    expect(features()).toEqual(['sdr_stations']);
    await user.click(screen.getByRole('radio', { name: 'Spots' }));
    expect(features()).toEqual(['sdr_stations', 'sdr_spots']);
    await user.click(screen.getByRole('radio', { name: 'EiBi' }));
    expect(features()).toEqual(['sdr_stations', 'sdr_spots']);
  });

  it('a hidden panel (mounted, not shown) says nothing; showing it does', async () => {
    consent();
    const view = renderPanel({ open: false });
    await screen.findByRole('radiogroup', { name: 'Source', hidden: true });
    expect(features()).toEqual([]);
    view.rerender(<Panel open />);
    expect(features()).toEqual(['sdr_stations']);
  });

  it('without consent nothing is sent, and the use is not remembered for later', async () => {
    renderPanel();
    await screen.findByRole('radiogroup', { name: 'Source' });
    expect(window.dataLayer).toBeUndefined();
    consent();
    resetStationsTab();
    renderPanel();
    await screen.findAllByRole('radiogroup', { name: 'Source' });
    expect(features()).toEqual(['sdr_stations']);
  });
});
