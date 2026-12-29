import { getTranslations, setRequestLocale } from 'next-intl/server';
import GearHubView from '@/features/content/views/GearHubView';
import { getGearContent } from '@/content/gear';
import { contentLang } from '@/content/contentLocale';
import { breadcrumbLd, gearCollectionLd } from '@/functions/jsonLd';
import { localeAlternates, pageSocialMetadata } from '@/functions/pageMetadata';
import { SITE_NAME } from '@/const/site';

/** @type {(props: { params: Promise<{ locale: string }> }) => Promise<import("next").Metadata>} */
export async function generateMetadata({ params }) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'GearPage' });
  const description = t('description');
  return {
    title: t('title'),
    description,
    alternates: localeAlternates(locale, '/gear'),
    ...pageSocialMetadata({
      type: 'website',
      url: `/${locale}/gear`,
      title: t('ogTitle', { site: SITE_NAME }),
      description,
      locale,
    }),
  };
}

export default async function GearPage({ params }) {
  const { locale } = await params;
  setRequestLocale(locale);
  const { GEAR_ITEMS } = getGearContent(locale);
  const tMeta = await getTranslations('metadata');
  // Card titles/summaries come from src/content (EN + PL only); on /it and /de
  // they are English inside an it/de document (SC 3.1.2).
  const lang = contentLang(locale);
  return (
    <GearHubView
      locale={locale}
      lang={lang}
      structuredData={[
        gearCollectionLd(GEAR_ITEMS, { locale, t: tMeta }),
        breadcrumbLd([
          { name: tMeta('breadcrumbs.home'), path: `/${locale}` },
          { name: tMeta('breadcrumbs.gear'), path: `/${locale}/gear` },
        ]),
      ]}
    />
  );
}
