'use client';

import S from './ShareConfigBanner.module.scss';
import { Link2, X } from 'lucide-react';
import { useTranslations } from 'next-intl';

// Shown when the page is opened with a shared-config URL. Pre-connect it's an
// informational prompt; once connected it offers an explicit "Apply" (the radio
// audibly retunes, so applying is never automatic).
export default function ShareConfigBanner({
  summary,
  connected,
  applying,
  applyStatus,
  onApply,
  onCancel,
  onDismiss,
}) {
  const t = useTranslations('ShareConfigBanner');
  return (
    <div className={S.banner} role="region" aria-label={t('ariaLabel')}>
      <Link2 size={18} className={S.icon} />
      <div className={S.body}>
        <span className={S.title}>{t('title')}</span>
        <span className={S.summary}>{summary}</span>
        {applying && applyStatus && <span className={S.progress}>{applyStatus}</span>}
        {!connected && !applying && (
          <span className={S.hint}>{t('hint')}</span>
        )}
      </div>
      <div className={S.actions}>
        {applying ? (
          <button type="button" className={S.cancel} onClick={onCancel}>
            {t('cancel')}
          </button>
        ) : (
          <button
            type="button"
            className={S.apply}
            onClick={onApply}
            disabled={!connected}
            title={connected ? t('applyTitleConnected') : t('applyTitleDisconnected')}
          >
            {t('apply')}
          </button>
        )}
        {!applying && (
          <button type="button" className={S.dismiss} onClick={onDismiss} title={t('dismiss')} aria-label={t('dismiss')}>
            <X size={16} />
          </button>
        )}
      </div>
    </div>
  );
}
