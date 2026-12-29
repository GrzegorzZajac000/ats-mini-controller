'use client';

import { TriangleAlert, Zap } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import Button from '@/ui/Button/Button';
import Dialog from '@/ui/Dialog/Dialog';
import S from './BiasTDialog.module.scss';

/**
 * The bias-T confirmation:
 * what 4.5 V powers, the shorted-antenna warning, "don't
 * ask again for this stick", Cancel / Turn on. Initial focus lands on
 * Cancel: the safe action owns the Enter key in an alertdialog.
 */
export default function BiasTDialog({ open, onClose, onConfirm }) {
  const t = useTranslations('SdrSource');
  const checkboxId = useId();
  const cancelRef = useRef(null);
  const [dontAsk, setDontAsk] = useState(false);

  const close = () => {
    setDontAsk(false);
    onClose();
  };
  const confirm = () => {
    const skip = dontAsk;
    setDontAsk(false);
    onConfirm(skip);
  };

  return (
    <Dialog
      open={open}
      onClose={close}
      title={t('biasT.confirm.title')}
      titleIcon={TriangleAlert}
      titleIconTone="warning"
      description={t('biasT.confirm.body')}
      role="alertdialog"
      size="sm"
      initialFocusRef={cancelRef}
      footer={(
        <>
          <Button ref={cancelRef} variant="secondary" onClick={close}>{t('biasT.confirm.cancel')}</Button>
          <Button variant="primary" icon={Zap} onClick={confirm}>{t('biasT.confirm.confirm')}</Button>
        </>
      )}
    >
      <p className={S.warning}>
        <TriangleAlert className={S.warningIcon} aria-hidden="true" />
        <span>{t('biasT.confirm.warning')}</span>
      </p>
      <p className={S.checkbox}>
        <input
          type="checkbox"
          id={checkboxId}
          checked={dontAsk}
          onChange={event => setDontAsk(event.target.checked)}
        />
        <label htmlFor={checkboxId}>{t('biasT.confirm.dontAsk')}</label>
      </p>
    </Dialog>
  );
}
