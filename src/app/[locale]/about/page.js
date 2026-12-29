import { getTranslations, setRequestLocale } from 'next-intl/server';
import AboutView from '@/features/content/views/AboutView';
import { SITE_NAME } from '@/const/site';
import { FAQ_IDS } from '@/content/about';
import { breadcrumbLd, faqPageLd } from '@/functions/jsonLd';
import { localeAlternates, pageSocialMetadata } from '@/functions/pageMetadata';

/** @type {(props: { params: Promise<{ locale: string }> }) => Promise<import("next").Metadata>} */
export async function generateMetadata({ params }) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'AboutPage' });
  const title = t('meta.title');
  const description = t('meta.description');
  return {
    title,
    description,
    alternates: localeAlternates(locale, '/about'),
    ...pageSocialMetadata({
      type: 'website',
      url: `/${locale}/about`,
      title: `${title} | ${SITE_NAME}`,
      description,
      locale,
    }),
  };
}

// Static, server-rendered description of the product. The home page is a
// control surface with little crawlable text; this page is the citable,
// machine-readable reference for search engines and AI assistants.
export default async function AboutPage({ params }) {
  const { locale } = await params;
  setRequestLocale(locale);
  const t = await getTranslations('AboutPage');
  const tMeta = await getTranslations('metadata');
  const faqs = FAQ_IDS.map((id) => ({ id, q: t(`faq.${id}.q`), a: t(`faq.${id}.a`) }));
  return (
    <AboutView
      faqs={faqs}
      structuredData={[
        faqPageLd(faqs),
        breadcrumbLd([
          { name: tMeta('breadcrumbs.home'), path: `/${locale}` },
          { name: tMeta('breadcrumbs.about'), path: `/${locale}/about` },
        ]),
      ]}
    />
  );
}
