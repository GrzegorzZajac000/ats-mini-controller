import { createTranslator } from 'next-intl';
import { SITE_NAME } from '@/const/site';
import metadata from '@/i18n/messages/en/metadata.json';

// Metadata route outside the [locale] segment: pin English explicitly (the PWA
// manifest is a single global file). start_url targets /en directly so an
// installed app launches without going through the locale redirect; id stays
// '/' to preserve the identity of existing installs.
//
// The one English namespace, NOT getTranslations: a route handler is built in
// a chunking context of its own, and getTranslations loads src/i18n/request.js,
// whose `./messages/${locale}/index.js` import emitted a second copy of every
// locale's messages into the Worker (175 KiB gzip, 2026-10-05). Pinned by
// tests/unit/routeHandlerMessages.test.js.
export default function manifest() {
  const t = createTranslator({ locale: 'en', messages: { metadata }, namespace: 'metadata' });

  return {
    id: '/',
    name: SITE_NAME,
    short_name: 'ATS Mini',
    description: t('siteDescription'),
    start_url: '/en',
    display: 'standalone',
    background_color: '#121212',
    theme_color: '#121212',
    categories: ['utilities'],
    icons: [
      { src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  };
}
