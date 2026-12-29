import { getTranslations, setRequestLocale } from 'next-intl/server';
import RecentlyHeardView from '@/features/content/views/RecentlyHeardView';
import { breadcrumbLd } from '@/functions/jsonLd';
import { localeAlternates, pageSocialMetadata } from '@/functions/pageMetadata';
import { getGearContent } from '@/content/gear';
import { contentLang } from '@/content/contentLocale';
import { FEED_GEAR_BY_BAND } from '@/content/feedGear';
import { RETENTION_MS } from '@/const/heardRetention';
import { SITE_NAME } from '@/const/site';

const DAY_MS = 24 * 60 * 60 * 1000;

// Resolve every product the feed's cards can place, into the shape
// FeedGearCard renders. Runs on the SERVER, at build time, and reads only
// src/content — no KV, no fetch, nothing request-time, so the page stays
// prerendered. (A build-time KV read is not an option, and not merely a stale
// one: a probe build logged `kv=null` for all four locales, because
// getGearKv() resolves the binding off the Cloudflare request context. That is
// the whole reason /gear/[slug], which does read it, is force-dynamic.)
//
// Doing it here rather than in the client component also keeps the ~40 KB gear
// catalogue out of the browser bundle: only the three products below cross the
// boundary, as plain serialized strings.
//
// A product id in FEED_GEAR_BY_BAND that this function cannot resolve is left
// out of the map, and buildFeedItems then skips that card rather than rendering
// a link to a missing anchor. Assertions in scripts/test-logbook.mjs fail on
// that mismatch — in BOTH catalogues, en and pl — so it cannot ship silently.
//
// THE RESOLUTION RULE IS "RENDERED AS A CARD", NOT "LISTED IN products[]", and
// the two are not the same question. The href points at `#product-<id>`, an
// anchor that only exists because ProductCard was placed there, and ProductCard
// is only placed where the entry's BODY carries a `{ type:'products', ids:[…] }`
// block naming the id. A product listed in `products[]` but never placed in a
// body block has no anchor, so the deep link would silently land on the page
// top — a dead card that still looks like it works.
//
// Today the two rules select the same set in both catalogues (0 products listed
// without being placed, 0 ids appearing in two entries). This uses the stricter
// one anyway, for two reasons: it matches the assertion exactly, so the resolver
// and its test cannot drift into disagreeing about what "in the catalogue"
// means; and if an id ever DID appear in two entries, iterating `products[]`
// would resolve it last-writer-wins, which could pick the entry that does not
// render it.
function feedGearFor(locale) {
  const { GEAR_ITEMS } = getGearContent(locale);
  const lang = contentLang(locale);
  const wanted = new Set(FEED_GEAR_BY_BAND.flatMap(bucket => bucket.productIds));
  const map = {};
  for (const entry of GEAR_ITEMS) {
    const rendered = new Set(
      entry.body.filter(block => block.type === 'products').flatMap(block => block.ids)
    );
    for (const product of entry.products) {
      if (!wanted.has(product.productId)) continue;
      if (!rendered.has(product.productId)) continue;
      map[product.productId] = {
        label: product.label,
        description: product.description,
        // The anchor ProductCard renders on the gear page, so the reader lands
        // on that product's own card — price, image, affiliate link and the
        // disclosure — rather than a page top they still have to scan.
        href: `/gear/${entry.slug}#product-${product.productId}`,
        lang,
      };
    }
  }
  return map;
}

/** @type {(props: { params: Promise<{ locale: string }> }) => Promise<import("next").Metadata>} */
export async function generateMetadata({ params }) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'RecentlyHeardPage' });
  const description = t('description');
  return {
    title: t('title'),
    description,
    alternates: localeAlternates(locale, '/recently-heard'),
    ...pageSocialMetadata({
      type: 'website',
      url: `/${locale}/recently-heard`,
      title: t('ogTitle', { siteName: SITE_NAME }),
      description,
      locale,
    }),
  };
}

// The only dynamic segment here is [locale], and the parent layout's
// generateStaticParams enumerates all four. Without this, a request for
// /xx/recently-heard renders the App Router on the Worker before the layout's
// hasLocale() check can call notFound() — the same per-hit CPU vector the
// incremental cache exists to close, and the reason /guides/[slug] carries the
// same line.
export const dynamicParams = false;

// STATIC. No `export const dynamic` and no `export const revalidate`, both
// deliberately:
//   - `force-dynamic` re-renders this tree on the Worker for every visitor,
//     which is what caused this project's documented exceededCpu incident.
//   - `revalidate` (ISR) freezes at the build-time snapshot, because the
//     incremental cache configured in open-next.config.ts is READ-ONLY.
// Neither would buy anything anyway: every value on this page that changes is
// fetched by the client component below, from /api/heard, which does its own
// caching at the edge. The server's job here is the shell, and the shell is a
// build-time asset.
export default async function RecentlyHeardPage({ params }) {
  const { locale } = await params;
  setRequestLocale(locale);
  const tMeta = await getTranslations('metadata');

  return (
    <RecentlyHeardView
      feedGear={feedGearFor(locale)}
      retentionDays={Math.round(RETENTION_MS / DAY_MS)}
      structuredData={breadcrumbLd([
        { name: tMeta('breadcrumbs.home'), path: `/${locale}` },
        { name: tMeta('breadcrumbs.recentlyHeard'), path: `/${locale}/recently-heard` },
      ])}
    />
  );
}
