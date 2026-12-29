'use client';

import { useTranslations } from 'next-intl';
import StatusChip from '@/ui/StatusChip/StatusChip';
import { useSdrChrome } from '../sdrChrome';
import useDeviceIdentity from '../useDeviceIdentity';

/**
 * The mobile top bar's connection chip ("USB",
 * "Offline"), on every page; the connection outlives a client-side
 * navigation. Shape of the dot plus the word, never colour alone. In RTL-SDR
 * mode it follows the stick, not the ATS port: "USB" while the stick
 * streams ("File" while an IQ file plays), "Offline" otherwise (opening,
 * lost, none).
 */
export default function ConnectionChip({ className }) {
  const t = useTranslations('Controller.status');
  const tc = useTranslations('Connect');
  const { connected, transport } = useDeviceIdentity();
  const { sdr, streaming, file } = useSdrChrome();
  const online = sdr ? streaming : connected;
  if (!online) return <StatusChip state="disconnected" className={className}>{tc('offline')}</StatusChip>;
  return (
    <StatusChip state="connected" className={className}>
      {sdr ? (file ? t('file') : t('usb')) : transport === 'demo' ? t('demo') : transport === 'ble' ? t('bluetooth') : t('usb')}
    </StatusChip>
  );
}
