'use client';

import { useRef } from 'react';
import { useTranslations } from 'next-intl';
import { Download, X } from 'lucide-react';
import { Link } from '@/i18n/navigation';
import useFirmwareUpdate from '@/hooks/useFirmwareUpdate';
import Button from '@/ui/Button/Button';
import ExternalLink from '@/ui/ExternalLink/ExternalLink';
import IconButton from '@/ui/IconButton/IconButton';
import S from './FirmwareUpdateBanner.module.scss';

/**
 * "Firmware X.YY is available": an official radio older than the newest
 * official release is pointed at the installer on /firmware. Which radios
 * qualify, and why only official ones, is in useFirmwareUpdate.
 *
 * Puts nothing on the wire. Accessibility (WCAG 2.2 AA), as FirmwareBanner:
 * `role="status"` announces it where it stands and it never takes focus on
 * appearing (it follows an asynchronous fetch, not anything the user did).
 * Escape inside it hides it like the X does, and when hiding it removes the
 * focused element, focus goes to the main landmark instead of <body>.
 */
export default function FirmwareUpdateBanner() {
  const t = useTranslations('FirmwareUpdateBanner');
  const update = useFirmwareUpdate();
  const ref = useRef(null);

  if (!update) return null;

  const hide = () => {
    const hadFocus = ref.current?.contains(document.activeElement);
    update.dismiss();
    if (hadFocus) document.getElementById('main-content')?.focus();
  };

  const handleKeyDown = e => {
    if (e.key !== 'Escape') return;
    e.stopPropagation();
    hide();
  };

  return (
    <div ref={ref} className={S.banner} role="status" onKeyDown={handleKeyDown}>
      <Download className={S.icon} aria-hidden="true" />
      <div className={S.body}>
        <p className={S.title}>{t('title', { latest: update.latest })}</p>
        <p className={S.description}>{t('description', { current: update.current })}</p>
        <p className={S.description}>{t('forkNote')}</p>
        <div className={S.actions}>
          <Button as={Link} href="/firmware" variant="primary" size="sm">
            {t('openInstaller')}
          </Button>
          <ExternalLink href={update.url}>{t('releaseNotes', { latest: update.latest })}</ExternalLink>
        </div>
      </div>
      <IconButton icon={X} label={t('dismiss')} className={S.dismiss} onClick={hide} />
    </div>
  );
}
