import { execFileSync } from 'node:child_process';
import { initOpenNextCloudflareForDev } from '@opennextjs/cloudflare';
import createNextIntlPlugin from 'next-intl/plugin';
import { SITE_URL } from './src/const/site.js';
import { SECURITY_HEADERS } from './src/const/securityHeaders.js';

// The commit this build comes from, for the consent log: it ties a logged
// choice to the banner text that shipped (src/consent/consentLog.js). A short
// SHA matches the log's `build` rule; "dev" when git is not there.
function buildId() {
  if (process.env.NEXT_PUBLIC_BUILD_ID) return process.env.NEXT_PUBLIC_BUILD_ID;
  try {
    return execFileSync('git', ['rev-parse', '--short=7', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || 'dev';
  } catch {
    return 'dev';
  }
}

/** @type {import('next').NextConfig} */
const nextConfig = {
  // The Playwright suite builds into its own directory (`yarn e2e:build`) so a
  // test build never overwrites the .next that
  // `yarn build` / the OpenNext adapter use. Unset everywhere else.
  distDir: process.env.NEXT_DIST_DIR || '.next',
  // Always defined, so Turbopack inlines it and folds the probe decoder's
  // ternary in src/sdr/decoders/registry.js away in production. Left unset,
  // the probe data rode in the SDR engine chunk.
  env: {
    NEXT_PUBLIC_BUILD_ID: buildId(),
    NEXT_PUBLIC_SDR_DECODER_PROBE: process.env.NEXT_PUBLIC_SDR_DECODER_PROBE === '1' ? '1' : '',
    // The same for the UI gallery's lazy sections.
    NEXT_PUBLIC_UI_GALLERY: process.env.NEXT_PUBLIC_UI_GALLERY === '1' ? '1' : '',
  },
  // `@use 'variables' as *;` from any module, without ../../ chains.
  sassOptions: {
    loadPaths: ['src/styles'],
  },
  // Tells nobody what serves the pages.
  poweredByHeader: false,
  async headers() {
    // On every answer the app gives (src/const/securityHeaders.js).
    const securityHeaders = SECURITY_HEADERS.map(({ key, value }) => ({ key, value }));
    // RFC 8288 discovery hints for agents/crawlers that read headers before
    // (or instead of) parsing HTML. '/' still gets them (it 307s to a locale,
    // but header-reading agents may stop there), plus each locale home.
    const discoveryHeaders = [
      {
        key: 'Link',
        value: [
          `<${SITE_URL}/sitemap.xml>; rel="sitemap"; type="application/xml"`,
          `<${SITE_URL}/llms.txt>; rel="describedby"; type="text/plain"`,
          `<${SITE_URL}/index.md>; rel="alternate"; type="text/markdown"`,
          `<${SITE_URL}/openapi.json>; rel="service-desc"; type="application/json"`,
        ].join(', '),
      },
    ];
    return [
      { source: '/:path*', headers: securityHeaders },
      ...['/', '/en', '/pl'].map((source) => ({ source, headers: discoveryHeaders })),
    ];
  },
};

// Resolves the i18n request config (src/i18n/request.js) at build time.
const withNextIntl = createNextIntlPlugin();

export default withNextIntl(nextConfig);

// Bridges Cloudflare bindings into `next dev` (getCloudflareContext()). Gated on
// NODE_ENV because the call is NOT a no-op elsewhere: it also runs in `next build`
// and `next start` and starts wrangler's getPlatformProxy there, a Miniflare with
// an empty script, so workerd warns that BridgeRoom is not exported. Only `next dev`
// needs the bindings; plain `yarn start` has none (production never uses it,
// `yarn preview` runs the real Worker). Module level, not a phase function: Next
// calls that more than once per process.
if (process.env.NODE_ENV === 'development') initOpenNextCloudflareForDev();
