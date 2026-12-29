import { ExternalLink as ExternalIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import cx from '../cx';
import VisuallyHidden from '../VisuallyHidden/VisuallyHidden';
import S from './ExternalLink.module.scss';

/**
 * A link that opens in a new tab and says so: a visible icon plus the words
 * "(opens in a new tab)" for screen readers (WCAG 3.2.5 advisory, G201).
 * `bare` drops the default link styling for use inside buttons and cards.
 */
export default function ExternalLink({ href, bare = false, showIcon = true, className, children, ...rest }) {
  const t = useTranslations('UI');
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className={cx(!bare && S.link, className)} {...rest}>
      {children}
      {showIcon && <ExternalIcon className={S.icon} aria-hidden="true" />}
      <VisuallyHidden> {t('opensInNewTab')}</VisuallyHidden>
    </a>
  );
}
