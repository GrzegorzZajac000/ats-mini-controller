'use client';

import { useTranslations } from 'next-intl';
import Button from '@/ui/Button/Button';
import cx from '@/ui/cx';
import S from './SdrLoadError.module.scss';

/**
 * What an SDR root shows when its messages chunk failed to load: almost
 * always a tab left open across a deploy, whose old chunks now answer 404,
 * so the one way forward is a reload (the wording follows the bridge's
 * "The app was updated" toast). The text is in the page's own Controller
 * namespace, which never depends on the chunk that failed.
 *
 * An alert, read once when it appears, and a real Reload button. `compact`
 * fits the status strip's 56 / 52 / 44 px frame (two lines at most, a
 * 40 px button).
 */
export default function SdrLoadError({ compact = false }) {
  const t = useTranslations('Controller');
  return (
    <div className={cx(S.error, compact && S.compact)}>
      <p role="alert" className={S.text}>{t('sdrLoadFailed')}</p>
      {/* Workspace: the default size (40 px, 48 on touch). Strip: small
          with a 40 px floor, since the 44 px phone strip cannot hold 48. */}
      <Button size={compact ? 'sm' : 'md'} onClick={() => window.location.reload()} className={S.reload}>
        {t('sdrReload')}
      </Button>
    </div>
  );
}
