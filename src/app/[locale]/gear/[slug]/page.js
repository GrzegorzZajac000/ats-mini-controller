import { notFound } from 'next/navigation';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import GearArticleView from '@/features/content/views/GearArticleView';
import { getGearContent, getLocalizedGearItem } from '@/content/gear';
import { contentLang } from '@/content/contentLocale';
import { getGearKv } from '@/functions/gearKv';
import { readAllGearSnapshots } from '@/functions/aliexpressSync';
import { breadcrumbLd, gearArticleLd } from '@/functions/jsonLd';
import { localeAlternates, pageSocialMetadata } from '@/functions/pageMetadata';
import { SITE_NAME } from '@/const/site';

// Reads the KV snapshot at request time, so it cannot be statically rendered.
export const dynamic = 'force-dynamic';

// A price is only shown while it is reasonably fresh. The cron refreshes every
// 6 h; if it dies (rotated secret, regression) the snapshot would otherwise show
// a frozen price forever, which conflicts with the affiliate program's freshness
// terms. Past this age the card falls back to "Check price on AliExpress".
const PRICE_MAX_AGE_MS = 48 * 60 * 60 * 1000;

/** @type {(props: { params: Promise<{ locale: string, slug: string }> }) => Promise<import("next").Metadata>} */
export async function generateMetadata({ params }) {
  const { locale, slug } = await params;
  const item = getLocalizedGearItem(locale, slug);
  if (!item) return {};
  const path = `/gear/${item.slug}`;
  return {
    title: item.title,
    description: item.description,
    alternates: localeAlternates(locale, path),
    ...pageSocialMetadata({
      type: 'article',
      url: `/${locale}${path}`,
      title: `${item.title} | ${SITE_NAME}`,
      description: item.description,
      locale,
    }),
  };
}

// Build a productId -> snapshot map from KV. Empty map when KV is unavailable
// (next dev / build / not yet synced); cards then fall back to sourceUrl.
async function loadSnapshotMap() {
  const kv = getGearKv();
  if (!kv) return new Map();
  try {
    const { products } = await readAllGearSnapshots(kv);
    // Stamp freshness here (a plain request-time function) rather than in the
    // ProductCard render, where Date.now() is disallowed as impure.
    const now = Date.now();
    return new Map(
      products.map((p) => [
        p.productId,
        { ...p, priceStale: p.fetchedAt != null && now - p.fetchedAt > PRICE_MAX_AGE_MS },
      ])
    );
  } catch {
    return new Map();
  }
}

export default async function GearArticlePage({ params }) {
  const { locale, slug } = await params;
  setRequestLocale(locale);
  const { GEAR_CATEGORIES } = getGearContent(locale);
  const item = getLocalizedGearItem(locale, slug);
  if (!item) notFound();

  const snapshotById = await loadSnapshotMap();
  const tMeta = await getTranslations('metadata');
  // src/content/ ships EN + PL only, so on /it and /de the editorial text below
  // is English inside an it/de document (SC 3.1.2). The back links, the
  // affiliate disclosure and the product CTAs stay in the page's own locale.
  const lang = item.contentLocale === locale ? undefined : contentLang(locale);

  const structuredData = [
    // Same snapshot map the cards render from — the Product/Offer LD stays
    // consistent with the visible prices by construction.
    gearArticleLd(item, { locale, t: tMeta, snapshotById }),
    breadcrumbLd([
      { name: tMeta('breadcrumbs.home'), path: `/${locale}` },
      { name: tMeta('breadcrumbs.gear'), path: `/${locale}/gear` },
      { name: item.title, path: `/${locale}/gear/${item.slug}` },
    ]),
  ];

  return (
    <GearArticleView
      item={item}
      categoryLabel={item.categoryLabel ?? GEAR_CATEGORIES[item.category]}
      snapshotById={snapshotById}
      lang={lang}
      structuredData={structuredData}
    />
  );
}
