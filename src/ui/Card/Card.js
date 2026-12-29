import { useId } from 'react';
import cx from '../cx';
import S from './Card.module.scss';

/**
 * Panel card: surface, hairline,
 * radius lg, 20 px padding, H3-styled title with optional actions on the
 * right. With a title it is a labelled region; `titleAs` keeps the heading
 * outline right for where the card sits. `meta` is a short muted note after
 * the title (outside the heading, so outside the region's name).
 * `density="compact"`: 16 px padding and 12 px gaps (the controller cards,
 * which must fit a laptop screen).
 */
export default function Card({
  title,
  titleAs: Heading = 'h2',
  meta,
  actions,
  density,
  as: Tag = 'section',
  className,
  bodyClassName,
  children,
  ...rest
}) {
  const titleId = useId();
  return (
    <Tag className={cx(S.card, density === 'compact' && S.compact, className)} aria-labelledby={title ? titleId : undefined} {...rest}>
      {(title || actions) && (
        <div className={S.header}>
          {title && <Heading id={titleId} className={S.title}>{title}</Heading>}
          {meta && <p className={S.meta}>{meta}</p>}
          {actions && <div className={S.actions}>{actions}</div>}
        </div>
      )}
      <div className={cx(S.body, bodyClassName)}>{children}</div>
    </Tag>
  );
}
