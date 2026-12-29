'use client';

import { RotateCcw, RefreshCw, Send, TriangleAlert } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import eventBus from '@/class/EventBus';
import ContentPage from '@/features/content/ContentPage/ContentPage';
import { reportClientError } from '@/reporting/clientErrors';
import Button from '@/ui/Button/Button';
import S from '@/features/content/StatusPage/StatusPage.module.scss';

/**
 * The error boundary in the redesign. Same behaviour as the current UI's:
 * "Try again" (reset) first; once that has not helped, a reload becomes the
 * primary action and a status line says why (see src/app/[locale]/error.js).
 */
export default function ErrorView({ error, reset }) {
  const t = useTranslations('ErrorPage');
  const tr = useTranslations('Report');
  const [resetTried, setResetTried] = useState(false);
  // Automatic reports only: a no-op without analytics consent. "Send a report" below is the person's own choice and needs none.
  useEffect(() => { reportClientError(error, { kind: 'render' }); }, [error]);
  return (
    <ContentPage width="reading" className={S.page}>
      <span className={S.iconTile} aria-hidden="true"><TriangleAlert /></span>
      <h1 className={S.title}>{t('heading')}</h1>
      <p className={S.text}>{error?.message || t('defaultMessage')}</p>
      <p role="status" className={S.text}>{resetTried ? t('resetDidNotHelp') : ''}</p>
      <div className={S.actions}>
        <Button
          variant={resetTried ? 'secondary' : 'primary'}
          icon={RotateCcw}
          onClick={() => {
            setResetTried(true);
            reset();
          }}
        >
          {t('tryAgain')}
        </Button>
        <Button variant={resetTried ? 'primary' : 'secondary'} icon={RefreshCw} onClick={() => window.location.reload()}>{t('reload')}</Button>
        <Button variant="secondary" icon={Send} aria-haspopup="dialog" onClick={() => eventBus.emit('report:open', { source: 'error_view', error })}>{tr('action')}</Button>
      </div>
    </ContentPage>
  );
}
