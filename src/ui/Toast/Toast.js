'use client';

import { CircleAlert, CircleCheck, Info, TriangleAlert, X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import cx from '../cx';
import IconButton from '../IconButton/IconButton';
import S from './Toast.module.scss';

const ICONS = { success: CircleCheck, info: Info, warning: TriangleAlert, error: CircleAlert };

/**
 * One notification (Success, Info, Warning, Error; raised
 * surface, radius lg, elevation 3). Presentational: the stack that shows it
 * owns the live region and the timing. The tone is carried by the icon
 * shape and the text, not the colour alone.
 */
export default function Toast({ tone = 'info', message, action, onDismiss, dismissLabel, closing = false, className, ...rest }) {
  const t = useTranslations('UI');
  const Icon = ICONS[tone] ?? Info;
  return (
    <div className={cx(S.toast, S[tone], className)} data-state={closing ? 'closing' : 'open'} data-motion="" {...rest}>
      <Icon className={S.icon} aria-hidden="true" />
      <p className={S.message}>{message}</p>
      {action}
      {onDismiss && <IconButton icon={X} size="sm" label={dismissLabel ?? t('dismiss')} className={S.dismiss} onClick={onDismiss} />}
    </div>
  );
}
