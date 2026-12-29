import { defineConfig, globalIgnores } from 'eslint/config';
import nextVitals from 'eslint-config-next/core-web-vitals';

const eslintConfig = defineConfig([
  ...nextVitals,
  {
    // eslint-config-next leaves no-undef off. A name dropped with its import
    // (`config`, `commitVolume` after the ControlButtons hook extraction)
    // then lints clean and only fails at render: prerender for the first,
    // the first keyboard volume change for the second. JS only: in
    // TypeScript the compiler owns this check.
    files: ['**/*.{js,jsx,mjs,cjs}'],
    rules: { 'no-undef': 'error' },
  },
  {
    // A second method of the same name silently replaces the first: the
    // SDR service had two setFftSize, and only the dead one reached the
    // radio. Off in eslint-config-next.
    files: ['src/**/*.js'],
    rules: { 'no-dupe-class-members': 'error' },
  },
  globalIgnores([
    '.next/**',
    // Playwright: its own Next build (`yarn e2e:build`) and run output.
    '.next-e2e/**',
    // Parallel per-lane builds (E2E_DIST_DIR=.next-e2e-*, dev .next-dev-*).
    '.next-e2e-*/**',
    '.next-dev-*/**',
    'test-results/**',
    'playwright-report/**',
    'blob-report/**',
    // Output of scripts/gate.sh.
    '.gate/**',
    'out/**',
    'build/**',
    // Cloudflare/OpenNext build output — generated, not source.
    '.open-next/**',
    '.wrangler/**',
    'next-env.d.ts',
    'cloudflare-env.d.ts',
    // Generated service worker (scripts/generate-sw.mjs) — not source.
    'public/sw.js',
  ]),
]);

export default eslintConfig;
