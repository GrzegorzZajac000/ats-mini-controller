import { Geist, Geist_Mono } from 'next/font/google';
import { notFound } from 'next/navigation';
import { hasLocale, NextIntlClientProvider } from 'next-intl';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import SiteHeader from '@/shell/AppHeader/AppHeader';
import SiteFooter from '@/shell/SiteFooter/SiteFooter';
import DeviceSession from '@/features/controller/DeviceSession/DeviceSession';
import AnalyticsRoot from '@/analytics/AnalyticsRoot';
import ClientErrorListener from '@/reporting/ClientErrorListener';
import ConsentRoot from '@/consent/ui/ConsentRoot';
import ReportRoot from '@/reporting/ui/ReportRoot';
import ServiceWorkerRegister from '@/components/ServiceWorkerRegister/ServiceWorkerRegister';
import LocaleSync from '@/components/LocaleSync/LocaleSync';
import { routing } from '@/i18n/routing';
import { localeAlternates, OG_IMAGE, OG_LOCALES } from '@/functions/pageMetadata';
import { AUTHOR, CONTACT_EMAIL, FIRMWARE_URL, REPO_URL, SITE_NAME, SITE_URL } from '@/const/site';
import PrePaintScript from '@/shell/appearance/PrePaintScript';
import TranslateGuard from '@/shell/TranslateGuard/TranslateGuard';
import ShellChrome from '@/shell/ShellChrome/ShellChrome';
import IslandBoundary from '@/shell/IslandBoundary/IslandBoundary';
import { CANVAS_COLOR } from '@/styles/tokens.meta';
// Global stylesheets: the design tokens, then the base layer built on them.
import '@/styles/tokens.css';
import '@/styles/base.css';

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

// Pre-render every locale at build time.
export function generateStaticParams() {
  return routing.locales.map((locale) => ({ locale }));
}

// Pinned HERE rather than per page, because the child that most needs it —
// page.js — cannot set it at all: it is a 'use client' module, where Next
// SILENTLY ignores the export. Build exits 0, no warning is printed, and the
// prerender manifest's fallback stays `null`, so the line reads as done and
// does nothing. Unpinned, /v1.0 answered 500 rather than 404: the middleware
// matcher skips any path containing a dot (`.*\..*`), so the request reached
// the App Router, this layout re-rendered on the Worker, and next-intl's
// requestLocale read headers — which Next rejects as "page changed from static
// to dynamic at runtime".
//
// This pins the `locale` param, which generateStaticParams above enumerates
// completely. It is NOT a claim about children that add a param of their own:
// guides/[slug] enumerates its own and pins it one segment down, gear/[slug]
// is force-dynamic, and the [...rest] catch-all has no generateStaticParams
// at all. All three were measured after this line went in — /en/guides/rds
// 200, /en/gear/antennas 200, both bad slugs 404, and /en/xyz still renders
// the LOCALIZED not-found.js, in every locale.
export const dynamicParams = false;

export async function generateMetadata({ params }) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'metadata' });

  return {
    metadataBase: new URL(SITE_URL),
    title: {
      default: t('siteTitle'),
      template: `%s | ${SITE_NAME}`,
    },
    description: t('siteDescription'),
    applicationName: SITE_NAME,
    keywords: t.raw('siteKeywords'),
    authors: [AUTHOR],
    creator: AUTHOR.name,
    category: 'technology',
    // Self-referencing canonical per locale (the Worker is also reachable at
    // its *.workers.dev hostname; the canonical consolidates those onto the
    // production domain) + hreflang alternates for the other locale.
    alternates: localeAlternates(locale),
    robots: {
      index: true,
      follow: true,
      googleBot: {
        index: true,
        follow: true,
        'max-image-preview': 'large',
        'max-snippet': -1,
      },
    },
    openGraph: {
      type: 'website',
      url: `${SITE_URL}/${locale}`,
      siteName: SITE_NAME,
      locale: OG_LOCALES[locale],
      title: t('siteTitle'),
      description: t('siteDescription'),
      // Explicit, not the app/ file convention — see OG_IMAGE. Resolved to an
      // absolute URL against metadataBase above.
      images: [OG_IMAGE],
    },
    twitter: {
      card: 'summary_large_image',
      title: t('siteTitle'),
      description: t('siteDescription'),
      images: [OG_IMAGE],
    },
    appleWebApp: {
      title: 'ATS Mini',
      statusBarStyle: 'black-translucent',
    },
    // Frequencies like "145 500 000" would otherwise get auto-linked as phone
    // numbers on iOS.
    formatDetection: {
      telephone: false,
      address: false,
      email: false,
    },
  };
}

export const viewport = {
  width: 'device-width',
  initialScale: 1,
  // One browser-chrome colour per scheme, matching --color-bg-canvas. A
  // forced Light/Dark choice rewrites both (appearanceStore.js).
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: CANVAS_COLOR.light },
    { media: '(prefers-color-scheme: dark)', color: CANVAS_COLOR.dark },
  ],
  colorScheme: 'light dark',
};

export default async function RootLayout({ children, params }) {
  const { locale } = await params;
  if (!hasLocale(routing.locales, locale)) notFound();
  // Enables static rendering of this locale subtree.
  setRequestLocale(locale);

  const t = await getTranslations('metadata');

  // Machine-readable entity description for search engines and AI crawlers.
  // No aggregateRating/review on purpose: the app has no collected ratings and
  // fabricating them violates Google's structured-data policies.
  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': ['WebApplication', 'SoftwareApplication'],
    name: SITE_NAME,
    url: SITE_URL,
    inLanguage: locale,
    description: t('siteDescription'),
    applicationCategory: 'UtilitiesApplication',
    operatingSystem: 'Any',
    browserRequirements: t('jsonLd.browserRequirements'),
    offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
    isAccessibleForFree: true,
    featureList: t.raw('jsonLd.featureList'),
    author: { '@type': 'Person', name: AUTHOR.name, url: AUTHOR.url },
    sameAs: [REPO_URL],
    license: 'https://www.gnu.org/licenses/agpl-3.0.html',
    contactPoint: {
      '@type': 'ContactPoint',
      contactType: 'customer support',
      email: CONTACT_EMAIL,
    },
    // 'Thing', not 'Product': a Product without offers/review/rating fails
    // Google's product-snippet validation; Thing keeps the entity link clean.
    about: {
      '@type': 'Thing',
      name: t('jsonLd.aboutRadioName'),
      url: FIRMWARE_URL,
    },
  };

  return (
    // suppressHydrationWarning: the redesign's pre-paint script sets
    // data-theme on <html> before React hydrates it (one level deep only).
    // The next/font variables sit on <html>, not <body>: tokens.css defines
    // --font-sans/--font-mono on :root from them, and a custom property that
    // refers to one defined lower in the tree is invalid there.
    <html lang={locale} className={`${geistSans.variable} ${geistMono.variable}`} suppressHydrationWarning>
      <body>
        <PrePaintScript />
        <TranslateGuard />
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{
            __html: JSON.stringify(jsonLd).replace(/</g, '\\u003c'),
          }}
        />
        <noscript>{t('noscript')}</noscript>
        <NextIntlClientProvider>
          <LocaleSync />
          {/* The cookie banner and settings, on every route including the bare
              guest page, hence outside ShellChrome. First in the page, so
              keyboard and screen-reader users reach the choice early; it is
              a labelled region, not a modal, and traps nothing. */}
          <ConsentRoot />
          {/* Starts GA4 only after consent; outside ShellChrome so it also runs on bare routes. */}
          <AnalyticsRoot />
          {/* Technical error reports, only while analytics consent is on. */}
          <ClientErrorListener />
          {/* "Send report": a dialog on every route, bare ones too, with or without consent or a measurement ID. */}
          <ReportRoot />
          {/* Not on a bare route (src/shell/bareRoute.js): the guest page has its own bar.
              IslandBoundary: an error in the header degrades the header only (error.js
              does not wrap this layout); the same for the footer below. */}
          <IslandBoundary zone="header"><ShellChrome><SiteHeader /></ShellChrome></IslandBoundary>
          {/* Below the header: it renders the in-flow "new version" notice. Not on a
              bare route: a guest's phone must not precache the app while joining. */}
          <ShellChrome><ServiceWorkerRegister /></ShellChrome>
          {/* The radio session outlives the page: see DeviceSession. */}
          <DeviceSession>{children}</DeviceSession>
          <IslandBoundary zone="footer"><ShellChrome><SiteFooter /></ShellChrome></IslandBoundary>
        </NextIntlClientProvider>
      </body>
    </html>
  );
}
