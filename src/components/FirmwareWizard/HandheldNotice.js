'use client';

import { useState, useSyncExternalStore } from 'react';
import { useTranslations } from 'next-intl';
import { Check, FlaskConical, Monitor, Share2 } from 'lucide-react';
import { isHandheld } from '@/functions/handheld';
import { Link } from '@/i18n/navigation';
import HelpMessages from '@/shell/HelpMessages/HelpMessages';
import Button from '@/ui/Button/Button';
import S from './FirmwareWizard.module.scss';

const never = () => () => {};

/** True on a phone or tablet; false on the server and until hydration. */
export const useHandheld = () => useSyncExternalStore(never, isHandheld, () => false);

/**
 * Instead of the installer on a phone or tablet: flashing needs a computer
 * and a cable, so say so and help the page get there. The radio demo is what
 * a phone can do meanwhile.
 */
export default function HandheldNotice() {
  const handheld = useHandheld();
  const t = useTranslations('FirmwarePage.handheld');
  if (!handheld) return null;
  return (
    <section className={S.handheld} aria-labelledby="fw-handheld" data-track-area="firmware-handheld">
      <Monitor className={S.handheldIcon} aria-hidden="true" />
      <h2 id="fw-handheld" className={S.handheldTitle}>{t('title')}</h2>
      <HelpMessages><Body /></HelpMessages>
    </section>
  );
}

function Body() {
  const t = useTranslations('HelpFirmware.handheld');
  const [copied, setCopied] = useState(null); // null | 'done' | 'failed'
  const url = () => `${window.location.origin}${window.location.pathname}`;
  const send = async () => {
    try {
      if (navigator.share) {
        await navigator.share({ title: document.title, url: url() });
        return;
      }
      await navigator.clipboard.writeText(url());
      setCopied('done');
    } catch (err) {
      // The share sheet closed without a choice is not a failure.
      if (err?.name !== 'AbortError') setCopied('failed');
    }
  };
  return (
    <>
      <p className={S.stepIntro}>{t('body')}</p>
      <div className={S.handheldActions}>
        <Button variant="primary" icon={copied === 'done' ? Check : Share2} onClick={send}>{t('send')}</Button>
        <Button as={Link} href="/#demo" icon={FlaskConical}>{t('demo')}</Button>
      </div>
      <p className={S.note} role="status">
        {copied === 'done' ? t('copied') : copied === 'failed' ? t('copyFailed', { url: url() }) : ''}
      </p>
    </>
  );
}
