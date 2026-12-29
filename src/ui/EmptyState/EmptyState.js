import cx from '../cx';
import S from './EmptyState.module.scss';

/** Nothing-here-yet block: icon, heading, one line of help, optional action. */
export default function EmptyState({ icon: Icon, title, titleAs: Heading = 'h3', description, action, className }) {
  return (
    <div className={cx(S.empty, className)}>
      {Icon && (
        <span className={S.iconTile} aria-hidden="true">
          <Icon className={S.icon} />
        </span>
      )}
      <Heading className={S.title}>{title}</Heading>
      {description && <p className={S.description}>{description}</p>}
      {action && <div className={S.action}>{action}</div>}
    </div>
  );
}
