import { getTranslations, setRequestLocale } from 'next-intl/server';
import { getOnAirContent } from '@/content/onAir';
import OnAirView from '@/features/content/views/OnAirView';
import { breadcrumbLd } from '@/functions/jsonLd';
import { localeAlternates, pageSocialMetadata } from '@/functions/pageMetadata';

/** @type {(props: { params: Promise<{ locale: string }> }) => Promise<import("next").Metadata>} */
export async function generateMetadata({ params }) {
  const { locale } = await params;
  const { metaTitle: title, metaDescription: description } = getOnAirContent(locale);
  return {
    title: { absolute: title },
    description,
    alternates: localeAlternates(locale, '/on-air'),
    ...pageSocialMetadata({ type: 'website', url: `/${locale}/on-air`, title, description, locale }),
  };
}

// Only `locale` varies and the [locale] layout enumerates all four.
export const dynamicParams = false;

export default async function OnAirPage({ params }) {
  const { locale } = await params;
  setRequestLocale(locale);
  const content = getOnAirContent(locale);
  const tMeta = await getTranslations('metadata');
  return (
    <OnAirView
      content={content}
      title={content.title}
      lead={content.lead}
      locale={locale}
      structuredData={[breadcrumbLd([
        { name: tMeta('breadcrumbs.home'), path: `/${locale}` },
        { name: content.title, path: `/${locale}/on-air` },
      ])]}
    />
  );
}
