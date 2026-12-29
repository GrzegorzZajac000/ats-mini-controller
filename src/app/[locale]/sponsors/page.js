import { getTranslations, setRequestLocale } from 'next-intl/server';
import SponsorsView from '@/features/content/views/SponsorsView';
import { breadcrumbLd } from '@/functions/jsonLd';
import { localeAlternates, pageSocialMetadata } from '@/functions/pageMetadata';
import { SITE_NAME } from '@/const/site';

const PATH = '/sponsors';

/** @type {(props: { params: Promise<{ locale: string }> }) => Promise<import("next").Metadata>} */
export async function generateMetadata({ params }) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'SponsorsPage' });
  const title = t('title');
  const description = t('description');
  return {
    title,
    description,
    alternates: localeAlternates(locale, PATH),
    ...pageSocialMetadata({
      type: 'website',
      url: `/${locale}${PATH}`,
      title: `${title} | ${SITE_NAME}`,
      description,
      locale,
    }),
  };
}

// Static shell; the anonymous summary is fetched client-side from
// /api/sponsors so the page can stay prerendered. Both the page and that API
// are blocked for some countries by a Cloudflare WAF rule (set in the
// dashboard), and the header link only appears where the rule lets it through
// (src/hooks/useSponsorsAccess.js).
export default async function SponsorsPage({ params }) {
  const { locale } = await params;
  setRequestLocale(locale);
  const tMeta = await getTranslations('metadata');

  return (
    <SponsorsView
      structuredData={breadcrumbLd([
        { name: tMeta('breadcrumbs.home'), path: `/${locale}` },
        { name: tMeta('breadcrumbs.sponsors'), path: `/${locale}${PATH}` },
      ])}
    />
  );
}
