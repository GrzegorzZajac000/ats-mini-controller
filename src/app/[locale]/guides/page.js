import { getTranslations, setRequestLocale } from 'next-intl/server';
import GuidesHubView from '@/features/content/views/GuidesHubView';
import { getLocalizedArticles } from '@/content/guide';
import { contentLang } from '@/content/contentLocale';
import { breadcrumbLd, guideCollectionLd } from '@/functions/jsonLd';
import { localeAlternates, pageSocialMetadata } from '@/functions/pageMetadata';
import { SITE_NAME } from '@/const/site';

/** @type {(props: { params: Promise<{ locale: string }> }) => Promise<import("next").Metadata>} */
export async function generateMetadata({ params }) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'GuidesPage' });
  const description = t('description');
  return {
    title: t('title'),
    description,
    alternates: localeAlternates(locale, '/guides'),
    ...pageSocialMetadata({
      type: 'website',
      url: `/${locale}/guides`,
      title: t('ogTitle', { siteName: SITE_NAME }),
      description,
      locale,
    }),
  };
}

// The only param this page takes is `locale`, and the parent [locale] layout's
// generateStaticParams enumerates all four. Without this line a request for
// /xx/guides renders the App Router on the Worker instead of 404ing at the
// edge — the same CPU vector /guides/[slug] closes one segment down, which had
// this and the hub did not. See src/app/[locale]/guides/[slug]/page.js:21.
export const dynamicParams = false;

// Static hub. Sections with no published article are skipped, so the page grows
// as articles are added to src/content/<locale>/guide.js.
export default async function GuidePage({ params }) {
  const { locale } = await params;
  setRequestLocale(locale);
  const tMeta = await getTranslations('metadata');
  // Section titles and most card text come from src/content (EN + PL only); on
  // /it and /de they are English inside an it/de document (SC 3.1.2).
  const lang = contentLang(locale);
  return (
    <GuidesHubView
      locale={locale}
      lang={lang}
      structuredData={[
        guideCollectionLd(getLocalizedArticles(locale), { locale, t: tMeta }),
        breadcrumbLd([
          { name: tMeta('breadcrumbs.home'), path: `/${locale}` },
          { name: tMeta('breadcrumbs.guides'), path: `/${locale}/guides` },
        ]),
      ]}
    />
  );
}
