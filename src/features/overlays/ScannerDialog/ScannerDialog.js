'use client';

import { Activity } from 'lucide-react';
import { useId, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useDeviceStatusContext } from '@/context/DeviceStatusContext';
import Dialog from '@/ui/Dialog/Dialog';
import Tabs, { TabPanel } from '@/ui/Tabs/Tabs';
import SpectrumTab from './SpectrumTab';
import StationsTab from './StationsTab';
import S from './ScannerDialog.module.scss';

/**
 * Scanner (880 px): Spectrum (an
 * RSSI sweep of a band drawn as bars, with station labels and their list as
 * the keyboard alternative) and Stations (step through a list of candidates:
 * memory, EiBi, POTA, DX cluster, PSK Reporter). Each tab owns its actions
 * and portals them into the dialog footer; a tab's scan stops when the tab
 * or the dialog closes. A firmware without the spectrum capability gets no
 * Spectrum tab at all.
 */
export default function ScannerDialog({
  open, onClose, initialTab = 'spectrum', initialSource = 'memory',
  connected, memorySlots, tuneToFreqHz, showToast,
}) {
  const t = useTranslations('ScannerModal');
  const ids = useId();
  const { deviceStatus, capabilities, device: profile, firmwareType } = useDeviceStatusContext();
  const hasSpectrum = Boolean(capabilities.spectrumScan);
  const landing = tab => (tab === 'spectrum' && !hasSpectrum ? 'stations' : tab);
  const [tab, setTab] = useState(() => landing(initialTab));
  const [source, setSource] = useState(initialSource);
  const [wasOpen, setWasOpen] = useState(open);
  const [footerEl, setFooterEl] = useState(null);

  // Each opening lands on the tab and source its opener asked for; synced
  // during render so the previous tab never flashes.
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setTab(landing(initialTab));
      setSource(initialSource);
    }
  }
  // A profile switch mid-session can take the Spectrum tab away.
  if (tab === 'spectrum' && !hasSpectrum) setTab('stations');

  const tabs = [
    ...(hasSpectrum ? [{ value: 'spectrum', label: t('tabs.spectrum') }] : []),
    { value: 'stations', label: t('tabs.stations') },
  ];

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t('title')}
      titleIcon={Activity}
      size="lg"
      bodyClassName={S.body}
      footer={<div ref={setFooterEl} className={S.footer} />}
    >
      <Tabs label={t('title')} tabs={tabs} value={tab} onChange={setTab} idBase={ids} />
      {!connected && <p className={S.notice}>{t('connectDeviceFirst')}</p>}
      {hasSpectrum && (
        <TabPanel idBase={ids} value="spectrum" active={tab === 'spectrum'} className={S.panel} data-track-area="scanner">
          {open && tab === 'spectrum' && (
            <SpectrumTab
              connected={connected}
              deviceStatus={deviceStatus}
              firmwareType={firmwareType}
              profile={profile}
              showToast={showToast}
              tuneToFreqHz={tuneToFreqHz}
              footerEl={footerEl}
            />
          )}
        </TabPanel>
      )}
      <TabPanel idBase={ids} value="stations" active={tab === 'stations'} className={S.panel} data-track-area="scanner">
        {open && tab === 'stations' && (
          <StationsTab
            source={source}
            onSourceChange={setSource}
            connected={connected}
            memorySlots={memorySlots}
            tuneToFreqHz={tuneToFreqHz}
            showToast={showToast}
            footerEl={footerEl}
          />
        )}
      </TabPanel>
    </Dialog>
  );
}
