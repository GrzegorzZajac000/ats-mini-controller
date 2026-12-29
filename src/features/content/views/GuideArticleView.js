import { useFormatter, useTranslations } from 'next-intl';
import JsonLd from '@/components/JsonLd/JsonLd';
import { DEVICE_LABELS } from '@/content/devices';
import { getGuideContent, getLocalizedArticles } from '@/content/guide';
import { GUIDE_UPDATED } from '@/content/guideUpdated';
import ContentPage from '@/features/content/ContentPage/ContentPage';
import Faq from '@/features/content/Faq/Faq';
import GearRecommendations from '@/features/content/GearRecommendations/GearRecommendations';
import PageHeader from '@/features/content/PageHeader/PageHeader';
import PrevNext from '@/features/content/PrevNext/PrevNext';
import Prose, { renderProseInline } from '@/features/content/Prose/Prose';
import TableOfContents from '@/features/content/TableOfContents/TableOfContents';
import ToolAside from '@/features/content/ToolAside/ToolAside';
import { headingId, withHeadingIds } from '@/functions/headingId';
import readMinutes from '@/functions/readMinutes';
import SponsorCard from '@/shell/SponsorCard/SponsorCard';
import Badge from '@/ui/Badge/Badge';
import Breadcrumb from '@/ui/Breadcrumb/Breadcrumb';
import S from './GuideArticleView.module.scss';

// Reading order: the hub's, section by section.
function neighbours(locale, article) {
  const { GUIDE_SECTIONS } = getGuideContent(locale);
  const articles = getLocalizedArticles(locale);
  const ordered = GUIDE_SECTIONS.flatMap(section => articles.filter(a => a.section === section.id));
  const i = ordered.findIndex(a => a.slug === article.slug);
  const sectionTitle = id => GUIDE_SECTIONS.find(s => s.id === id)?.title;
  return { previous: ordered[i - 1], next: ordered[i + 1], sectionTitle };
}

/**
 * A guide in the redesign:
 * breadcrumb, source and section badges, H1 and lead, the article with
 * anchored headings, recommended gear, the FAQ, the support card, previous /
 * next; beside it a sticky "On this page" and the guide's tool. On tablets
 * and phones the contents become a disclosure above the text.
 */
export default function GuideArticleView({ locale, article, sourceLabel, lang, linkedLang, faqs, structuredData, faqHeading }) {
  const t = useTranslations('Content');
  const tb = useTranslations('metadata.breadcrumbs');
  const format = useFormatter();
  const updated = GUIDE_UPDATED[article.slug];
  const { blocks, toc } = withHeadingIds(article.body);
  const { previous, next, sectionTitle } = neighbours(locale, article);
  const section = article.sectionTitle ?? sectionTitle(article.section);
  const gearHeading = useTranslations('GuidesPage')('recommendedGear');
  const hasGear = Boolean(article.gear?.length);
  const pagerLang = a => (a.contentLocale === locale ? undefined : linkedLang);
  const contents = [
    ...toc,
    ...(hasGear ? [{ id: 'gear-heading', text: gearHeading }] : []),
    ...(faqs.length ? [{ id: headingId(faqHeading), text: faqHeading }] : []),
  ];

  return (
    <ContentPage>
      <JsonLd data={structuredData} />
      <Breadcrumb items={[{ label: tb('home'), href: '/' }, { label: tb('guides'), href: '/guides' }, { label: article.title }]} />
      <div className={S.layout}>
        <article className={S.article}>
          <PageHeader
            badges={(
              <>
                {article.devices.map(id => <Badge key={id} tone="accent">{DEVICE_LABELS[id]}</Badge>)}
                <Badge tone="info" lang={lang}>{sourceLabel}</Badge>
                {section && <Badge lang={lang}>{section}</Badge>}
                <Badge>{t('readTime', { minutes: readMinutes(article.body) })}</Badge>
                <Badge><time dateTime={updated}>{t('updated', { date: format.dateTime(new Date(`${updated}T00:00:00Z`), { dateStyle: 'medium', timeZone: 'UTC' }) })}</time></Badge>
              </>
            )}
            title={article.title}
            lead={article.description}
            lang={lang}
          />
          <TableOfContents variant="inline" items={contents} title={t('onThisPage')} mobileLabel={t('onThisPageCount', { count: contents.length })} />
          <hr className={S.divider} />
          <Prose blocks={blocks} lang={lang} />
          <GearRecommendations items={article.gear} locale={locale} lang={linkedLang} heading={gearHeading} />
          {faqs.length > 0 && (
            <section className={S.faq} aria-labelledby={headingId(faqHeading)}>
              <h2 id={headingId(faqHeading)} className={S.faqHeading}>{faqHeading}</h2>
              <Faq items={faqs} lang={lang} renderAnswer={(answer, i) => renderProseInline(answer, `faq-${i}`)} />
            </section>
          )}
          <SponsorCard titleAs="h2" />
          <PrevNext
            label={t('pager.label')}
            previous={previous && { href: `/guides/${previous.slug}`, title: previous.title, lang: pagerLang(previous), kicker: t('pager.previous') }}
            next={next && {
              href: `/guides/${next.slug}`,
              title: next.title,
              lang: pagerLang(next),
              kicker: next.section === article.section ? t('pager.nextInSection', { section }) : t('pager.next'),
            }}
          />
        </article>
        <div className={S.aside}>
          <TableOfContents items={contents} title={t('onThisPage')}>
            <ToolAside tool={article.section === 'firmware' ? 'firmware' : 'controller'} />
          </TableOfContents>
        </div>
      </div>
    </ContentPage>
  );
}
