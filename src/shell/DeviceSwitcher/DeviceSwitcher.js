'use client';

import { ChevronDown, Radio } from 'lucide-react';
import { useTranslations } from 'next-intl';
import useDisclosure from '@/ui/Disclosure/useDisclosure';
import cx from '@/ui/cx';
import { familyById } from '@/devices/families';
import { DEVICE_FAMILY_RTL_SDR, useDeviceFamily } from '../deviceFamilyStore';
import useDeviceSummary from '../useDeviceSummary';
import DeviceOptions from './DeviceOptions';
import S from './DeviceSwitcher.module.scss';

/**
 * Which radio the app drives. The
 * trigger names the active family — ATS Mini with its detected firmware, or
 * RTL-SDR with its stick — and the options are a radiogroup that switches
 * between them. The trigger shows the firmware only once detection has
 * established it (identityConfirmed); before that a default profile is not
 * a finding.
 *
 * RTL-SDR: the trigger SHOWS the family only. The stick
 * ("RTL2838UHIDIR · R820T") is in its accessible name, and the strip's chip
 * menu, Source and Device info show it; drawn here too it was the third copy
 * on one screen.
 */
export default function DeviceSwitcher({ compact = false, className }) {
  const t = useTranslations('AppShell.device');
  const family = useDeviceFamily();
  const { short, subtitle, sdrSubtitle } = useDeviceSummary();
  const { close, rootRef, triggerProps, panelProps } = useDisclosure({ dismissOnOutside: true });
  // The store holds only the table's ids (deviceFamilyStore validates).
  const deviceName = t(familyById(family).titleKey);
  const shownFirmware = family === DEVICE_FAMILY_RTL_SDR ? null : short;

  return (
    <div ref={rootRef} className={cx(S.root, className)}>
      <button
        type="button"
        className={cx(S.trigger, compact && S.compact)}
        aria-label={t('switcher', { device: deviceName, firmware: short ?? 'none' })}
        {...triggerProps}
      >
        {!compact && <Radio className={S.deviceIcon} aria-hidden="true" />}
        <span className={S.device}>{deviceName}</span>
        {!compact && shownFirmware && <span className={S.firmware} data-device-firmware="">{shownFirmware}</span>}
        <ChevronDown className={S.chevron} aria-hidden="true" />
      </button>
      <div {...panelProps} className={S.panel} data-motion="">
        <p className={S.heading} id={`${panelProps.id}-title`}>{t('menuTitle')}</p>
        <DeviceOptions labelledBy={`${panelProps.id}-title`} idBase={panelProps.id} subtitle={subtitle} sdrSubtitle={sdrSubtitle} onChoose={() => close({ restoreFocus: true })} />
        <p className={S.note}>{t('note')}</p>
      </div>
    </div>
  );
}
