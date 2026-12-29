import { useTranslations } from 'next-intl';
import JsonLd from '@/components/JsonLd/JsonLd';
import { ON_AIR_BANDS } from '@/content/onAir/bands';
import ContentPage from '@/features/content/ContentPage/ContentPage';
import OnAirList from '@/features/content/OnAirList/OnAirList';
import PageHeader from '@/features/content/PageHeader/PageHeader';
import Prose from '@/features/content/Prose/Prose';
import { Link } from '@/i18n/navigation';
import cx from '@/ui/cx';
import S from './OnAirView.module.scss';

/**
 * /on-air and /on-air/<band>. The heading, the band's text and the links are
 * in the HTML; the list is the browser's (OnAirList), so the page is static
 * and the Worker never reads the schedule.
 */
export default function OnAirView({ content, band = null, title, lead, locale, structuredData }) {
  const tb = useTranslations('metadata.breadcrumbs');
  const tn = useTranslations('AppShell.nav');
  const { ui } = content;
  const chip = (href, label, current) => (
    <li key={href}>
      <Link href={href} className={cx(S.chip, current && S.current)} aria-current={current ? 'page' : undefined}>{label}</Link>
    </li>
  );
  return (
    <ContentPage>
      <JsonLd data={structuredData} />
      <PageHeader
        breadcrumb={band
          ? [{ label: tb('home'), href: '/' }, { label: content.title, href: '/on-air' }, { label: band.name }]
          : [{ label: tb('home'), href: '/' }, { label: tn('tools') }, { label: content.title }]}
        eyebrow={band ? `${band.from}–${band.to} kHz` : tn('tools')}
        title={title}
        lead={lead}
      />
      <nav aria-label={content.bandsLabel}>
        <ul className={S.chips}>
          {chip('/on-air', content.allBands, !band)}
          {ON_AIR_BANDS.map(({ slug }) => chip(`/on-air/${slug}`, content.bands[slug].chip, band?.slug === slug))}
        </ul>
      </nav>
      <OnAirList key={band?.slug ?? 'all'} ui={ui} locale={locale} listFrom={band?.listFrom} listTo={band?.listTo} />
      {band && <Prose blocks={[{ type: 'h2', id: 'when', text: content.aboutHeading }, { type: 'p', text: band.about[1] }]} />}
      <Prose blocks={[{ type: 'h2', id: 'about-list', text: content.noteHeading }, ...content.note.map(text => ({ type: 'p', text }))]} />
    </ContentPage>
  );
}
