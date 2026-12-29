'use client';

import { Clock } from 'lucide-react';
import dynamic from 'next/dynamic';
import { useTranslations } from 'next-intl';
import { useDeviceControlContext } from '@/context/DeviceControlContext';
import { useDeviceStatusContext } from '@/context/DeviceStatusContext';
import { DEVICE_IDS } from '@/devices/registry';
import SharingChip from '@/features/bridge/SharingChip/SharingChip';
import Badge from '@/ui/Badge/Badge';
import Readout, { ReadoutList } from '@/ui/Readout/Readout';
import SignalMeter, { rssiToLevel } from '@/ui/SignalMeter/SignalMeter';
import cx from '@/ui/cx';
import { formatFrequency, formatRssi, formatSnr, formatVoltage } from '../format';
import PanelToggles from '../PanelToggles/PanelToggles';
import ConnectionMenu from './ConnectionMenu';
import RadioToolsMenu from './RadioToolsMenu';
import UtcTime from './UtcTime';
import S from './StatusBar.module.scss';

// The empty strip frame, holding the bar's height while the SDR chunk loads
// (the page below must not jump up and back).
function StripFrame() {
  return <div className={S.bar} aria-hidden="true"><div className={S.inner} /></div>;
}

// SDR mode's strip lives in the SDR chunk, with the engine it reads: ONE
// inline ssr:false dynamic(), no named loader, no prefetch, no second site
// loading the entry (a static import here put the whole DSP chain into the
// controller page; the other forms emit client-only code into a Worker SSR
// chunk). Pinned in tests/unit/sdrLazyService.test.js.
const SdrStatusBarEntry = dynamic(() => import('@/features/sdr/SdrStatusBar/SdrStatusBarEntry'), { ssr: false, loading: StripFrame });

/**
 * The controller's live strip under the site header:
 * connection, frequency,
 * mode and band, signal, battery, the side-panel toggles, the radio tools
 * and UTC. Narrow desktops (1280–1599) leave out the RSSI/SNR/BAT readouts,
 * which the radio display card shows anyway, and below 1360 the clock.
 * Tablets leave out the clock and, below 740, the band badge and the Radio
 * tools label. While the radio is shared the bar condenses further (see the
 * sharing rules in StatusBar.module.scss).
 *
 * Re-renders with every status frame (~2 Hz) and deliberately announces
 * nothing: the values are not a live region and never animate (the design's
 * rule for live readouts); the screenshot area owns the one polite status.
 */
export default function StatusBar() {
  const t = useTranslations('Controller.status');
  const { device, deviceStatus } = useDeviceStatusContext();
  const { serial } = useDeviceControlContext();
  // SDR mode owns its own strip (VFO, rate, gain, PPM, stream health) —
  // none of the ATS readouts apply to a sample stream. After the hooks:
  // an early return above them breaks the rules of hooks.
  if (device.id === DEVICE_IDS.RTL_SDR) return <SdrStatusBarEntry />;
  const status = serial.connected ? deviceStatus : null;
  const { value, unit } = formatFrequency(status?.frequencyHz, status?.mode);
  const connection = !serial.connected
    ? t('notConnected')
    : serial.transport === 'demo' ? t('demo') : serial.transport === 'ble' ? t('bluetooth') : t('usbBaud', { baud: serial.baudRate });

  return (
    <section className={S.bar} aria-label={t('label')} data-track-area="status-bar">
      <div className={S.inner}>
        <ConnectionMenu
          className={S.chip}
          label={connection}
          shortLabel={serial.connected ? (serial.transport === 'demo' ? t('demo') : serial.transport === 'ble' ? t('bluetooth') : t('usb')) : t('notConnected')}
        />
        <span className={S.divider} aria-hidden="true" />
        <p className={S.frequency}>
          <span className={S.srOnly}>{t('frequency')} </span>
          <span className={S.freqValue}>{value}</span>
          {unit && <span className={S.unit}> {unit}</span>}
          {status?.mode && <> <Badge tone="accent">{status.mode}</Badge></>}
          {status?.bandName && <> <Badge className={S.band}>{status.bandName}</Badge></>}
        </p>
        <SignalMeter level={rssiToLevel(status?.rssi)} className={S.signal} />
        <ReadoutList className={S.meters}>
          <Readout label={t('rssi')} value={formatRssi(status?.rssi)} />
          <Readout label={t('snr')} value={formatSnr(status?.snr)} />
          <Readout label={t('battery')} value={formatVoltage(status?.voltage)} />
        </ReadoutList>
        {/* While the radio is shared; nothing otherwise. */}
        <SharingChip className={S.sharing} />
        <span className={S.spacer} />
        <PanelToggles className={S.panelsWide} />
        <PanelToggles compact className={S.panelsCompact} />
        <RadioToolsMenu className={S.tools} labelClassName={S.toolsLabel} />
        <span className={cx(S.divider, S.utcDivider)} aria-hidden="true" />
        <p className={S.utc}>
          <Clock className={S.clockIcon} aria-hidden="true" />
          <UtcTime className={S.time} suffixClassName={S.utcSuffix} />
        </p>
        <p className={S.utcShort}>
          <UtcTime seconds={false} className={S.timeShort} suffixClassName={S.utcSuffix} />
        </p>
      </div>
    </section>
  );
}
