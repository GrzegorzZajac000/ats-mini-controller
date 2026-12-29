'use client';

import { Headphones } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Link } from '@/i18n/navigation';
import Button from '@/ui/Button/Button';
import Dialog from '@/ui/Dialog/Dialog';
import VisuallyHidden from '@/ui/VisuallyHidden/VisuallyHidden';
import S from './SoundDialog.module.scss';

/**
 * Before the microphone prompt: how to cable the radio's audio into the
 * computer. "Continue" asks the browser for the input; a refusal comes back
 * as `micError` in an alert. Copy from the SoundPopup messages. Links open in
 * a new tab (this tab holds the radio connection).
 */
export default function SoundDialog({ open, micError, onContinue, onClose }) {
  const t = useTranslations('SoundPopup');
  const to = useTranslations('Controller.overlays.sound');
  const tu = useTranslations('UI');
  const newTab = <VisuallyHidden> {tu('opensInNewTab')}</VisuallyHidden>;

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={to('title')}
      titleIcon={Headphones}
      size="md"
      footer={(
        <>
          <Button variant="ghost" onClick={onClose}>{to('cancel')}</Button>
          <Button variant="primary" onClick={onContinue}>{to('continue')}</Button>
        </>
      )}
    >
      <p className={S.intro}>{t('instructions')}</p>
      <dl className={S.notes}>
        <div><dt>{t('desktopLabel')}</dt><dd>{t('desktopNote')}</dd></div>
        <div><dt>{t('comboLabel')}</dt><dd>{t('comboNote')}</dd></div>
      </dl>
      <p className={S.links}>
        <Link href="/gear/accessories#audio-capture" target="_blank" rel="noopener" className={S.link}>{t('gearLink')}{newTab}</Link>
        <Link href="/guides/audio-streaming" target="_blank" rel="noopener" className={S.link}>{t('soundCardLink')}{newTab}</Link>
      </p>
      <p className={S.hint}>{t.rich('continueInstructions', { b: chunks => <strong>{chunks}</strong> })}</p>
      {/* Mounted empty so the error is announced when it arrives. */}
      <p role="alert" className={S.error}>{micError}</p>
    </Dialog>
  );
}
