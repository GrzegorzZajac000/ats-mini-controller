import { Info } from 'lucide-react';
import cx from '@/ui/cx';
import S from './Callout.module.scss';

/**
 * A highlighted note (privacy notes, the resources disclaimer):
 * accent-tinted box, an icon, an optional title. `tone`: 'accent' | 'warning'.
 */
export default function Callout({ icon: Icon = Info, title, titleAs: Title = 'h2', tone = 'accent', className, children, ...rest }) {
  return (
    <div className={cx(S.callout, S[tone], className)} {...rest}>
      <Icon className={S.icon} aria-hidden="true" />
      <div className={S.body}>
        {title && <Title className={S.title}>{title}</Title>}
        {children}
      </div>
    </div>
  );
}
