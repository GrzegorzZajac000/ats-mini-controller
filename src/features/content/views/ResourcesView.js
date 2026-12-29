import { ExternalLink as ExternalIcon, Info } from 'lucide-react';
import { useTranslations } from 'next-intl';
import JsonLd from '@/components/JsonLd/JsonLd';
import { CONTACT_EMAIL } from '@/const/site';
import { getResourceContent } from '@/content/resources';
import Callout from '@/features/content/Callout/Callout';
import ContentPage from '@/features/content/ContentPage/ContentPage';
import GearTeaserCard from '@/features/content/GearTeaserCard/GearTeaserCard';
import PageHeader from '@/features/content/PageHeader/PageHeader';
import ShowMore from '@/features/content/ShowMore/ShowMore';
import Badge from '@/ui/Badge/Badge';
import VisuallyHidden from '@/ui/VisuallyHidden/VisuallyHidden';
import S from './ResourcesView.module.scss';

// Sources the app itself reads (EiBi schedules, solar data, weather, spots):
// their cards say so.
const BUILT_IN_HOSTS = ['eibispace.de', 'hamqsl.com', 'met.no', 'pskreporter.info', 'pota.app'];
const hostOf = url => {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
};
const builtIn = host => BUILT_IN_HOSTS.some(h => host === h || host.endsWith(`.${h}`));

/**
 * Resources in the redesign: "Jump to"
 * chips, then per section a heading with its link count, an intro and link
 * cards (three shown, "Show all N" for the rest), the gear guides, and the
 * disclaimer. Every card is one external link that says it opens a new tab.
 */
export default function ResourcesView({ locale, lang, structuredData }) {
  const t = useTranslations('ResourcesPage');
  const tc = useTranslations('Content');
  const tb = useTranslations('metadata.breadcrumbs');
  const tn = useTranslations('AppShell.nav');
  const tu = useTranslations('UI');
  const { RESOURCE_SECTIONS } = getResourceContent(locale);

  return (
    <ContentPage>
      <JsonLd data={structuredData} />
      <PageHeader
        breadcrumb={[{ label: tb('home'), href: '/' }, { label: tn('learn') }, { label: tb('resources') }]}
        eyebrow={tn('learn')}
        title={t('heading')}
        lead={t('intro')}
      />

      <nav aria-labelledby="jump-to" className={S.jump}>
        <h2 id="jump-to" className={S.overline}>{tc('resources.jumpTo')}</h2>
        <ul className={S.chips} lang={lang}>
          {RESOURCE_SECTIONS.map(section => (
            <li key={section.id}>
              <a href={`#${section.id}`} className={S.chip}>{section.title} · {section.links.length}</a>
            </li>
          ))}
        </ul>
      </nav>

      {RESOURCE_SECTIONS.map(section => (
        <section key={section.id} className={S.section} aria-labelledby={section.id}>
          <div className={S.sectionHeader}>
            <h2 id={section.id} className={S.sectionTitle} lang={lang}>{section.title}</h2>
            <Badge>{tc('resources.linkCount', { count: section.links.length })}</Badge>
          </div>
          {section.intro && <p className={S.sectionIntro} lang={lang}>{section.intro}</p>}
          <ShowMore
            initial={3}
            listClassName={S.grid}
            showAllLabel={tc('resources.showAll', { count: section.links.length })}
            showFewerLabel={tc('resources.showFewer')}
          >
            {section.links.map(link => {
              const host = hostOf(link.url);
              return (
                <li key={link.url} className={S.card} lang={lang}>
                  <div className={S.cardTop}>
                    <a href={link.url} target="_blank" rel="noopener noreferrer" className={S.link}>
                      {link.title}
                      <VisuallyHidden> ({tu('opensInNewTab')})</VisuallyHidden>
                    </a>
                    <ExternalIcon className={S.external} aria-hidden="true" />
                  </div>
                  <p className={S.meta}>
                    <span className={S.host}>{host}</span>
                    {builtIn(host) && <Badge tone="accent">{tc('resources.builtIn')}</Badge>}
                  </p>
                  <p className={S.blurb}>{link.blurb}</p>
                </li>
              );
            })}
          </ShowMore>
        </section>
      ))}

      <GearTeaserCard />

      <Callout icon={Info} role="note">
        <p>{t.rich('disclaimer', { contactLink: chunks => <a href={`mailto:${CONTACT_EMAIL}`}>{chunks}</a> })}</p>
      </Callout>
    </ContentPage>
  );
}
