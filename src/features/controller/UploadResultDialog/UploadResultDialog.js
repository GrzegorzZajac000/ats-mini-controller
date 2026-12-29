'use client';

import { CircleCheck, TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import Button from '@/ui/Button/Button';
import Dialog from '@/ui/Dialog/Dialog';
import S from './UploadResultDialog.module.scss';

/**
 * The outcome of "Upload": what was written, cleared and read back from the
 * radio, and which slots failed. Opens when useMemorySlots reports a result;
 * focus comes back to the Upload button (it stays focusable while busy).
 */
export default function UploadResultDialog({ result, onClose }) {
  const t = useTranslations('Controller.memory');
  const tr = useTranslations('MemorySidebar.uploadResult');
  const open = Boolean(result);
  // Kept while the dialog animates out, when the result is already null.
  const [shown, setShown] = useState(null);
  if (result && shown !== result) setShown(result);
  const r = shown ?? {};

  return (
    <Dialog
      open={open}
      onClose={onClose}
      size="sm"
      title={r.success ? t('uploadDone') : t('uploadPartial')}
      titleIcon={r.success ? CircleCheck : TriangleAlert}
      titleIconTone={r.success ? 'accent' : 'warning'}
      footer={<Button variant="primary" onClick={onClose}>{tr('ok')}</Button>}
    >
      <dl className={S.stats}>
        <div>
          <dt>{t('uploadWritten')}</dt>
          <dd>{tr('updatedCount', { count: r.uploadedCount ?? 0 })}</dd>
        </div>
        {r.clearedCount > 0 && (
          <div>
            <dt>{t('uploadCleared')}</dt>
            <dd>{tr('clearedCount', { count: r.clearedCount })}</dd>
          </div>
        )}
        {r.verifiedCount !== undefined && (
          <div>
            <dt>{t('uploadVerified')}</dt>
            <dd>{tr('verifiedText', { verified: r.verifiedCount, total: r.totalExpected })}</dd>
          </div>
        )}
        {r.errorCount > 0 && (
          <div className={S.failed}>
            <dt>{t('uploadFailed')}</dt>
            <dd>{tr('errorsCount', { count: r.errorCount })}</dd>
          </div>
        )}
      </dl>
      <p className={S.note}>{r.success ? tr('successText') : tr('warningText')}</p>
      {!r.success && r.errorMessages?.length > 0 && (
        <ul className={S.errors}>
          {r.errorMessages.map((message, index) => <li key={index}>{message}</li>)}
        </ul>
      )}
    </Dialog>
  );
}
