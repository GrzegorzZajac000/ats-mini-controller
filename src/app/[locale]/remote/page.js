import { getTranslations, setRequestLocale } from 'next-intl/server';
import RemoteGuestView from '@/features/remote/RemoteGuestView';
import { localeAlternates, pageSocialMetadata } from '@/functions/pageMetadata';

// The remote bridge's guest page. Reached only through a
// share link (/<locale>/remote#<roomId>): never indexed, never in the
// sitemap, no site chrome and no radio session (src/shell/bareRoute.js).
// The room id is the fragment, so the server never sees it; the page itself
// is a static shell like every other route here.
export async function generateMetadata({ params }) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'RemoteGuest.meta' });
  return {
    title: t('title'),
    description: t('description'),
    alternates: localeAlternates(locale, '/remote'),
    robots: { index: false, follow: false },
    // A chat app's link preview fetches this page (without the fragment).
    ...pageSocialMetadata({ url: `/${locale}/remote`, title: t('ogTitle'), description: t('description'), locale }),
  };
}

// [locale] is the only dynamic segment and the layout enumerates it; see
// recently-heard/page.js for why this is pinned per page.
export const dynamicParams = false;

export default async function RemotePage({ params }) {
  const { locale } = await params;
  setRequestLocale(locale);
  return <RemoteGuestView />;
}
