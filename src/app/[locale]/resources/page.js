import { getTranslations, setRequestLocale } from 'next-intl/server';
import ResourcesView from '@/features/content/views/ResourcesView';
import { getResourceContent } from '@/content/resources';
import { contentLang } from '@/content/contentLocale';
import { breadcrumbLd, resourcesCollectionLd } from '@/functions/jsonLd';
import { localeAlternates, pageSocialMetadata } from '@/functions/pageMetadata';
import { SITE_NAME } from '@/const/site';

/** @type {(props: { params: Promise<{ locale: string }> }) => Promise<import("next").Metadata>} */
export async function generateMetadata({ params }) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'ResourcesPage' });
  const description = t('description');
  return {
    title: t('title'),
    description,
    alternates: localeAlternates(locale, '/resources'),
    ...pageSocialMetadata({
      type: 'website',
      url: `/${locale}/resources`,
      title: t('ogTitle', { siteName: SITE_NAME }),
      description,
      locale,
    }),
  };
}

// Static, server-rendered link directory: a citable companion to the live
// controller and a crawlable surface for search engines and AI assistants.
export default async function ResourcesPage({ params }) {
  const { locale } = await params;
  setRequestLocale(locale);
  const { RESOURCE_SECTIONS } = getResourceContent(locale);
  const tMeta = await getTranslations('metadata');
  // Section titles, link titles and blurbs come from src/content (EN + PL
  // only); on /it and /de they are English inside an it/de document (SC 3.1.2).
  const lang = contentLang(locale);
  return (
    <ResourcesView
      locale={locale}
      lang={lang}
      structuredData={[
        resourcesCollectionLd(RESOURCE_SECTIONS, { locale, t: tMeta }),
        breadcrumbLd([
          { name: tMeta('breadcrumbs.home'), path: `/${locale}` },
          { name: tMeta('breadcrumbs.resources'), path: `/${locale}/resources` },
        ]),
      ]}
    />
  );
}
