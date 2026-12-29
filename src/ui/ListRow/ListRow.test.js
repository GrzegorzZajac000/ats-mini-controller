import { render, screen } from '@testing-library/react';
import { BookOpen, Gauge } from 'lucide-react';
import { ChevronRight } from 'lucide-react';
import { describe, expect, it } from 'vitest';
import { renderWithIntl } from '../../../tests/utils/render';
import cx from '../cx';
import ListRow from './ListRow';
import ListRowButton from './ListRowButton';
import S from './ListRow.module.scss';

// ListRow's button form before it moved to ListRowButton (2026-10-15), kept
// verbatim as the reference: the split must not change a byte of markup.
function OldButtonRow({ icon: Icon, label, description, trailing, current = false, className, ...rest }) {
  const content = (
    <>
      {Icon && <Icon className={S.icon} aria-hidden="true" />}
      <span className={S.text}>
        <span className={S.label}>{label}</span>
        {description && <span className={S.description}>{description}</span>}
      </span>
      {trailing ?? <ChevronRight className={S.chevron} aria-hidden="true" />}
    </>
  );
  return <button type="button" className={cx(S.row, current && S.current, className)} {...rest}>{content}</button>;
}

const CASES = [
  { label: 'Propagation' },
  { icon: Gauge, label: 'Propagation', description: 'Solar data' },
  { icon: Gauge, label: 'Count', trailing: <span>3</span>, current: true, className: 'extra' },
  { label: 'Disabled', disabled: true, 'aria-describedby': 'why', 'data-x': '1' },
];
const html = element => render(element).container.innerHTML;

describe('ListRow / ListRowButton', () => {
  it.each(CASES.map((props, i) => [i, props]))('without href renders the same markup as before (case %i)', (i, props) => {
    const before = html(<OldButtonRow {...props} />);
    expect(html(<ListRow {...props} />)).toBe(before);
    expect(html(<ListRowButton {...props} />)).toBe(before);
  });

  it('with href it is still a link: the locale href, aria-current, the same content', () => {
    renderWithIntl(<ListRow href="/guides" icon={BookOpen} label="Guides" description="All guides" current className="extra" />);
    const link = screen.getByRole('link', { name: /Guides/ });
    expect(link).toHaveAttribute('href', '/en/guides');
    expect(link).toHaveAttribute('aria-current', 'page');
    expect(link).toHaveClass(S.row, S.current, 'extra');
    expect(link.querySelector(`.${S.description}`)).toHaveTextContent('All guides');
    expect(link.querySelector(`.${S.chevron}`)).not.toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });
});
