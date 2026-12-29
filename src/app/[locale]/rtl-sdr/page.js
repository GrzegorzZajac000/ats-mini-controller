import { getTranslations, setRequestLocale } from 'next-intl/server';
import { getRtlSdrPage } from '@/content/rtlSdrPage';
import RtlSdrView from '@/features/content/views/RtlSdrView';
import { breadcrumbLd, faqPageLd } from '@/functions/jsonLd';
import { localeAlternates, pageSocialMetadata } from '@/functions/pageMetadata';

/** @type {(props: { params: Promise<{ locale: string }> }) => Promise<import("next").Metadata>} */
export async function generateMetadata({ params }) {
  const { locale } = await params;
  const { metaTitle: title, metaDescription: description } = getRtlSdrPage(locale);
  return {
    title: { absolute: title },
    description,
    alternates: localeAlternates(locale, '/rtl-sdr'),
    ...pageSocialMetadata({ type: 'website', url: `/${locale}/rtl-sdr`, title, description, locale }),
  };
}

// Only `locale` varies and the [locale] layout enumerates all four: an unknown
// locale is a 404 without rendering on the Worker.
export const dynamicParams = false;

export default async function RtlSdrPage({ params }) {
  const { locale } = await params;
  setRequestLocale(locale);
  const content = getRtlSdrPage(locale);
  const tMeta = await getTranslations('metadata');
  const { faqs } = content;
  return (
    <RtlSdrView
      content={content}
      structuredData={[
        faqPageLd(faqs),
        breadcrumbLd([
          { name: tMeta('breadcrumbs.home'), path: `/${locale}` },
          { name: content.heading, path: `/${locale}/rtl-sdr` },
        ]),
      ]}
    />
  );
}
