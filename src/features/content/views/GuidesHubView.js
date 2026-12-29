import { useTranslations } from 'next-intl';
import JsonLd from '@/components/JsonLd/JsonLd';
import { getGuideContent, getLocalizedArticles } from '@/content/guide';
import ContentPage from '@/features/content/ContentPage/ContentPage';
import GuidesBrowser from '@/features/content/GuidesBrowser/GuidesBrowser';
import PageHeader from '@/features/content/PageHeader/PageHeader';
import readMinutes from '@/functions/readMinutes';

/**
 * The guides hub in the redesign.
 * The article bodies stay on the server: the browser gets titles,
 * summaries, sections and reading times only.
 */
export default function GuidesHubView({ locale, lang, structuredData }) {
  const t = useTranslations('Content');
  const tb = useTranslations('metadata.breadcrumbs');
  const tn = useTranslations('AppShell.nav');
  const { GUIDE_SECTIONS } = getGuideContent(locale);
  const sectionTitle = Object.fromEntries(GUIDE_SECTIONS.map(s => [s.id, s.title]));
  const articles = getLocalizedArticles(locale).map(a => ({
    slug: a.slug,
    title: a.title,
    summary: a.summary,
    section: a.section,
    devices: a.devices,
    topicLabel: a.sectionTitle ?? sectionTitle[a.section],
    // A translated guide is in the page's language, the rest is not (SC 3.1.2).
    lang: a.contentLocale === locale ? undefined : lang,
    minutes: readMinutes(a.body),
  }));

  return (
    <ContentPage>
      <JsonLd data={structuredData} />
      <PageHeader
        breadcrumb={[{ label: tb('home'), href: '/' }, { label: tn('learn') }, { label: tb('guides') }]}
        eyebrow={tn('learn')}
        title={tb('guides')}
        lead={t('guides.lead', { count: articles.length })}
      />
      <GuidesBrowser sections={GUIDE_SECTIONS.map(({ id, title }) => ({ id, title }))} articles={articles} lang={lang} />
    </ContentPage>
  );
}
