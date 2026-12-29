// Pure builders for the page-level JSON-LD structured data. They return plain
// schema.org objects; the <JsonLd> component serialises them. These complement
// (do not replace) the site-wide WebApplication graph injected in the [locale]
// layout.
//
// Locale-dependent builders take `{ locale, t }` — the active locale plus the
// page's 'metadata'-namespace translator (getTranslations('metadata')). They
// deliberately do NOT use the imperative t from '@/i18n/t': on the server that
// translator is pinned to English (LocaleSync only runs client-side).
//
// No datePublished: the project avoids stamping freshness it can't substantiate
// (see sitemap.js). Guides carry dateModified from their hand-kept real dates.
import { AUTHOR, FIRMWARE_URL, SITE_NAME, SITE_URL } from '@/const/site';
import { gearItemDevices } from '@/content/devices';
import { GUIDE_UPDATED } from '@/content/guideUpdated';

const AUTHOR_LD = { '@type': 'Person', name: AUTHOR.name, url: AUTHOR.url };

const PUBLISHER_LD = {
  '@type': 'Organization',
  name: SITE_NAME,
  url: SITE_URL,
  logo: { '@type': 'ImageObject', url: `${SITE_URL}/icon-512.png` },
};

const WEBSITE_LD = { '@type': 'WebSite', name: SITE_NAME, url: SITE_URL };

function aboutRadioLd(t) {
  return {
    '@type': 'Thing',
    name: t('jsonLd.aboutRadioName'),
    url: FIRMWARE_URL,
  };
}

const RTL_SDR_ABOUT_URL = 'https://www.rtl-sdr.com/about-rtl-sdr/';

// What a guide or gear page is about: one Thing per device tag
// (src/content/devices.js). A page without tags keeps the ATS Mini.
function aboutDevicesLd(devices, t) {
  const things = (devices?.length ? devices : ['ats-mini']).map(id => (id === 'rtl-sdr'
    ? { '@type': 'Thing', name: t('jsonLd.aboutRtlSdrName'), url: RTL_SDR_ABOUT_URL }
    : aboutRadioLd(t)));
  return things.length === 1 ? things[0] : things;
}

// Site-wide OG image (public/opengraph-image.png). Article types want an `image`
// to qualify for rich results; the asset already exists, so the cost is zero.
const ARTICLE_IMAGE = `${SITE_URL}/opengraph-image.png`;

/**
 * @param {{ name: string, path: string }[]} crumbs absolute-path crumbs
 *        (locale prefix included by the caller), in order
 */
export function breadcrumbLd(crumbs) {
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: crumbs.map((crumb, i) => ({
      '@type': 'ListItem',
      position: i + 1,
      name: crumb.name,
      item: `${SITE_URL}${crumb.path}`,
    })),
  };
}

export function guideArticleLd(article, { locale, t }) {
  const url = `${SITE_URL}/${locale}/guides/${article.slug}`;
  return {
    '@context': 'https://schema.org',
    '@type': 'TechArticle',
    headline: article.title,
    description: article.description,
    image: ARTICLE_IMAGE,
    url,
    mainEntityOfPage: url,
    inLanguage: locale,
    dateModified: GUIDE_UPDATED[article.slug],
    isPartOf: {
      '@type': 'CollectionPage',
      name: t('jsonLd.guidesPartOfName'),
      url: `${SITE_URL}/${locale}/guides`,
    },
    author: AUTHOR_LD,
    publisher: PUBLISHER_LD,
    about: aboutDevicesLd(article.devices, t),
  };
}

export function guideCollectionLd(articles, { locale, t }) {
  return {
    '@context': 'https://schema.org',
    '@type': 'CollectionPage',
    name: t('jsonLd.guidesCollectionName', { siteName: SITE_NAME }),
    description: t('jsonLd.guidesDescription'),
    url: `${SITE_URL}/${locale}/guides`,
    inLanguage: locale,
    isPartOf: WEBSITE_LD,
    mainEntity: {
      '@type': 'ItemList',
      itemListElement: articles.map((article, i) => ({
        '@type': 'ListItem',
        position: i + 1,
        name: article.title,
        url: `${SITE_URL}/${locale}/guides/${article.slug}`,
      })),
    },
  };
}

export function resourcesCollectionLd(sections, { locale, t }) {
  const links = sections.flatMap((section) => section.links);
  return {
    '@context': 'https://schema.org',
    '@type': 'CollectionPage',
    name: t('jsonLd.resourcesCollectionName', { siteName: SITE_NAME }),
    description: t('jsonLd.resourcesDescription'),
    url: `${SITE_URL}/${locale}/resources`,
    inLanguage: locale,
    isPartOf: WEBSITE_LD,
    mainEntity: {
      '@type': 'ItemList',
      itemListElement: links.map((link, i) => ({
        '@type': 'ListItem',
        position: i + 1,
        name: link.title,
        url: link.url,
      })),
    },
  };
}

export function gearCollectionLd(items, { locale, t }) {
  return {
    '@context': 'https://schema.org',
    '@type': 'CollectionPage',
    name: t('jsonLd.gearCollectionName', { siteName: SITE_NAME }),
    description: t('jsonLd.gearDescription'),
    url: `${SITE_URL}/${locale}/gear`,
    inLanguage: locale,
    isPartOf: WEBSITE_LD,
    mainEntity: {
      '@type': 'ItemList',
      itemListElement: items.map((item, i) => ({
        '@type': 'ListItem',
        position: i + 1,
        name: item.title,
        url: `${SITE_URL}/${locale}/gear/${item.slug}`,
      })),
    },
  };
}

/**
 * Product node for one gear card, built from the SAME data the visible
 * ProductCard renders (Google requires structured data to match on-page
 * content). Mirrors ProductCard.js exactly:
 * - image: snapshot main image (or first small image), only when present;
 * - offers: ONLY while the card shows a price — fresh, non-stale snapshot with
 *   a non-empty price. Ineligible/missing/stale snapshots ("Check price on
 *   AliExpress" cards) get a Product WITHOUT offers, never a stale price;
 * - Offer.url: the exact link the card's CTA uses (affiliate promotion link
 *   when the snapshot has one, else the plain item URL).
 * No availability (snapshots carry no stock data and it is only recommended,
 * not required, for product snippets), no brand (not in the catalogue — don't
 * invent), and never aggregateRating/review (no real reviews).
 *
 * Note: these pages list several products, so per Google's product-snippet
 * doc ("product rich results only support pages that focus on a single
 * product") a rich result is unlikely; the markup is still valid schema.org
 * and gives crawlers/AI surfaces the entity data. Merchant listings are out
 * regardless — affiliate link-out pages are ineligible by definition.
 *
 * @param {{ productId:string, sourceUrl:string, label:string, description:string }} product
 * @param {object|null} snapshot KV snapshot with page-stamped `priceStale`, or null
 * @param {string} pageUrl absolute URL of the gear article page
 */
export function gearProductLd(product, snapshot, pageUrl) {
  const node = {
    '@type': 'Product',
    name: product.label,
    description: product.description,
    sku: product.productId,
    // The card's <article> carries this anchor id, so the URL resolves to the
    // exact product on the page.
    url: `${pageUrl}#product-${product.productId}`,
  };

  const image = snapshot?.image || snapshot?.images?.[0] || null;
  if (image) node.image = image;

  const price = snapshot?.priceStale ? null : snapshot?.price;
  if (price != null && price !== '') {
    node.offers = {
      '@type': 'Offer',
      url: snapshot.affiliateLink || product.sourceUrl,
      price,
      // The sync always requests target_currency=USD (project rule); the
      // fallback only covers a snapshot written before `currency` existed.
      priceCurrency: snapshot.currency || 'USD',
    };
  }

  return node;
}

export function gearArticleLd(item, { locale, t, snapshotById }) {
  const url = `${SITE_URL}/${locale}/gear/${item.slug}`;
  return {
    '@context': 'https://schema.org',
    '@type': 'Article',
    headline: item.title,
    description: item.description,
    image: ARTICLE_IMAGE,
    url,
    mainEntityOfPage: url,
    inLanguage: locale,
    isPartOf: {
      '@type': 'CollectionPage',
      name: t('jsonLd.gearPartOfName'),
      url: `${SITE_URL}/${locale}/gear`,
    },
    author: AUTHOR_LD,
    publisher: PUBLISHER_LD,
    about: aboutDevicesLd(gearItemDevices(item), t),
    // Full Product nodes built from the same KV snapshot the visible cards
    // render (see gearProductLd) — prices appear in the LD exactly when they
    // appear on the card, never otherwise.
    mainEntity: {
      '@type': 'ItemList',
      itemListElement: item.products.map((product, i) => ({
        '@type': 'ListItem',
        position: i + 1,
        item: gearProductLd(product, snapshotById?.get(product.productId) || null, url),
      })),
    },
  };
}

/**
 * @param {{ q: string, a: string }[]} faqs
 */
export function faqPageLd(faqs) {
  return {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: faqs.map((faq) => ({
      '@type': 'Question',
      name: faq.q,
      acceptedAnswer: { '@type': 'Answer', text: faq.a },
    })),
  };
}
