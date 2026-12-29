import S from './VisuallyHidden.module.scss';

/** Text for assistive technology only: read aloud, never shown. */
export default function VisuallyHidden({ as: Tag = 'span', children, ...rest }) {
  return <Tag className={S.hidden} {...rest}>{children}</Tag>;
}
