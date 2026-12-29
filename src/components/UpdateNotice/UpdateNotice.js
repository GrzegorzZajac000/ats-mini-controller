'use client';

import { useRef } from 'react';
import { useTranslations } from 'next-intl';
import { RefreshCw, X } from 'lucide-react';
import S from './UpdateNotice.module.scss';

/**
 * Tells a tab that has been open across a deploy that it runs the previous
 * build (see ServiceWorkerRegister). Reloading is never automatic: it would
 * drop the USB/Bluetooth connection to the radio mid-session.
 *
 * Accessibility (WCAG 2.2 AA): in the page flow under the header rather than
 * fixed, so it can never cover the focused element (SC 2.4.11). `role="status"`
 * announces it without moving focus — it appears on a background event, not
 * on anything the user did (SC 3.2.2). Escape and the dismiss button close it;
 * focus that was inside goes to the main landmark instead of dropping to
 * <body>.
 */
export default function UpdateNotice({ onDismiss }) {
  const t = useTranslations('UpdateNotice');
  const bannerRef = useRef(null);

  const dismiss = () => {
    const hadFocus = bannerRef.current?.contains(document.activeElement);
    onDismiss();
    if (!hadFocus) return;
    const main = document.querySelector('main');
    if (!main) return;
    // A landmark is not focusable on its own; -1 lets focus rest there
    // without adding it to the tab order.
    main.tabIndex = -1;
    main.focus();
  };

  const handleKeyDown = (event) => {
    if (event.key !== 'Escape') return;
    event.stopPropagation();
    dismiss();
  };

  return (
    <div className={S.wrapper}>
      <div ref={bannerRef} className={S.banner} role="status" onKeyDown={handleKeyDown}>
        <RefreshCw size={18} className={S.icon} aria-hidden="true" />
        <div className={S.body}>
          <span className={S.title}>{t('title')}</span>
          <span className={S.description}>{t('description')}</span>
        </div>
        <div className={S.actions}>
          <button type="button" className={S.reload} onClick={() => window.location.reload()}>
            {t('reload')}
          </button>
          <button type="button" className={S.dismiss} onClick={dismiss} aria-label={t('dismiss')} title={t('dismiss')}>
            <X size={16} aria-hidden="true" />
          </button>
        </div>
      </div>
    </div>
  );
}
