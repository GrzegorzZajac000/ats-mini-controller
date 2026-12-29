import { Link } from '@/i18n/navigation';
import ListRowButton, { rowClasses, rowContent } from './ListRowButton';

/**
 * One navigable row (48 px, icon, Body/Default label,
 * trailing chevron). A link when given `href`, otherwise a button. `trailing`
 * replaces the chevron (a badge, a count); `current` marks the page you are on.
 * The button form lives in ListRowButton (no Link), for lazy code.
 */
export default function ListRow({ href, icon, label, description, trailing, current = false, className, ...rest }) {
  if (href) {
    return (
      <Link href={href} className={rowClasses(current, className)} aria-current={current ? 'page' : undefined} {...rest}>
        {rowContent({ icon, label, description, trailing })}
      </Link>
    );
  }
  return <ListRowButton icon={icon} label={label} description={description} trailing={trailing} current={current} className={className} {...rest} />;
}
