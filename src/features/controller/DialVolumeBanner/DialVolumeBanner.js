'use client';

import { useRef } from 'react';
import { useTranslations } from 'next-intl';
import { Volume2 } from 'lucide-react';
import useDialVolume from '@/hooks/controls/useDialVolume';
import serialService from '@/services/SerialService';
import HelpMessages from '@/shell/HelpMessages/HelpMessages';
import Button from '@/ui/Button/Button';
// The firmware update notice's styles, not a module of its own: a new CSS
// module on the controller grows every page's initial CSS.
import S from '../FirmwareUpdateBanner/FirmwareUpdateBanner.module.scss';

/**
 * "The radio's dial controls the volume": official 2.49+ with the dial set to
 * volume (src/services/dialGuard.js). ConnectionService already refuses the
 * app's dial turns and has put the volume back; this says why and how to
 * switch the radio back, and lets turns through again once the person has.
 *
 * Accessibility (WCAG 2.2 AA), as FirmwareUpdateBanner: `role="status"`
 * announces it where it stands and it never takes focus on appearing. Its
 * one button removes it, so focus then goes to the main landmark instead of
 * <body>.
 *
 * The explanation is in the lazy HelpDialVolume namespace (most sessions
 * never see it); the title and the button are global, so the banner still
 * says what happened and still lets turns through if those words cannot load.
 */
export default function DialVolumeBanner() {
  const t = useTranslations('DialVolumeBanner');
  const { tripped } = useDialVolume();
  const ref = useRef(null);

  if (!tripped) return null;

  const resume = () => {
    const hadFocus = ref.current?.contains(document.activeElement);
    serialService.resetDialGuard();
    if (hadFocus) document.getElementById('main-content')?.focus();
  };

  return (
    <div ref={ref} className={S.banner} role="status" data-dial-volume-banner="">
      <Volume2 className={S.icon} aria-hidden="true" />
      <div className={S.body}>
        <p className={S.title}>{t('title')}</p>
        <HelpMessages>
          <DialVolumeDescription />
        </HelpMessages>
        <div className={S.actions}>
          <Button variant="primary" size="sm" onClick={resume}>{t('resume')}</Button>
        </div>
      </div>
    </div>
  );
}

function DialVolumeDescription() {
  const t = useTranslations('HelpDialVolume');
  return <p className={S.description}>{t('description')}</p>;
}
