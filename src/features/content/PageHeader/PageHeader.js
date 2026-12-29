import Breadcrumb from '@/ui/Breadcrumb/Breadcrumb';
import cx from '@/ui/cx';
import S from './PageHeader.module.scss';

/**
 * The top of a content page (breadcrumb, an Overline eyebrow in the
 * section's colour, H1, a Body/Large lead, optional actions or badges).
 * `lang` marks the content-derived parts when they are in another language
 * than the page (WCAG 3.1.2).
 */
export default function PageHeader({ breadcrumb, eyebrow, eyebrowTone = 'accent', badges, title, lead, lang, aside, children, className }) {
  return (
    <header className={cx(S.header, className)}>
      {breadcrumb && <Breadcrumb items={breadcrumb} />}
      <div className={S.row}>
        <div className={S.text}>
          {eyebrow && <p className={cx(S.eyebrow, S[eyebrowTone])}>{eyebrow}</p>}
          {badges && <div className={S.badges}>{badges}</div>}
          <h1 className={S.title} lang={lang}>{title}</h1>
          {lead && <div className={S.lead} lang={lang}>{lead}</div>}
        </div>
        {aside && <div className={S.aside}>{aside}</div>}
      </div>
      {children}
    </header>
  );
}
