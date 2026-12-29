'use client';

// App code (not a port).

import { Info } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useRef } from 'react';
import Button from '@/ui/Button/Button';
import Dialog from '@/ui/Dialog/Dialog';
import S from './LegalNoticeDialog.module.scss';

/**
 * The responsibility notice
 * (2026-11-03): before the first decoder start of all, once. A modal (the
 * Dialog primitive: focus trapped, Escape and the X cancel, focus back on
 * the opener, the "Add decoder" button), hosted by SdrCenterColumn's Output
 * bar (not in the tab's chunk). "I understand" stores the
 * acknowledgement (NOTICE_VERSION) and the caller retries the start;
 * Cancel starts nothing. It names no law: the user decides what is lawful
 * where they are.
 */
export default function LegalNoticeDialog({ open, onCancel, onAccept }) {
  const t = useTranslations('SdrDecoders');
  const acceptRef = useRef(null);
  return (
    <Dialog
      open={open}
      onClose={onCancel}
      title={t('notice.title')}
      titleIcon={Info}
      size="sm"
      initialFocusRef={acceptRef}
      footer={(
        <>
          <Button variant="secondary" onClick={onCancel}>{t('notice.cancel')}</Button>
          <Button ref={acceptRef} variant="primary" onClick={onAccept}>{t('notice.accept')}</Button>
        </>
      )}
    >
      <div className={S.notice}>
        <p>{t('notice.tool')}</p>
        <p>{t('notice.law')}</p>
        <p>{t('notice.you')}</p>
      </div>
    </Dialog>
  );
}
