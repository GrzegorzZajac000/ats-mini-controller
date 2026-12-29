import { ChevronRight } from 'lucide-react';
import { useId } from 'react';
import TrackedLink from '@/analytics/TrackedLink';
import { Link } from '@/i18n/navigation';
import cx from '../cx';
import S from './ToolCard.module.scss';

/**
 * Card that opens one tool or page. Exactly one link or
 * button, the title, stretched over the whole card with ::after; the
 * description is attached with aria-describedby, so the accessible name stays
 * short. `disabled` (button form only) greys the card and disables the button.
 */
export default function ToolCard({ href, onClick, icon: Icon, title, description, disabled = false, className, trackEvent, trackParams, ...rest }) {
  const descriptionId = useId();
  const Action = href ? (trackEvent ? TrackedLink : Link) : 'button';
  const tracked = href && trackEvent ? { internal: true, event: trackEvent, params: trackParams } : null;
  return (
    <div className={cx(S.card, disabled && S.disabled, className)}>
      {Icon && (
        <span className={S.iconTile} aria-hidden="true">
          <Icon className={S.icon} />
        </span>
      )}
      <span className={S.text}>
        <Action
          {...(href ? { href } : { type: 'button', onClick, disabled: disabled || undefined })}
          {...tracked}
          className={S.action}
          aria-describedby={description ? descriptionId : undefined}
          {...rest}
        >
          {title}
        </Action>
        {description && <span id={descriptionId} className={S.description}>{description}</span>}
      </span>
      <ChevronRight className={S.chevron} aria-hidden="true" />
    </div>
  );
}
