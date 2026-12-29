// @vitest-environment node
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import manifest from '@/app/manifest';
import metadataEn from '@/i18n/messages/en/metadata.json';

// Route handlers (src/app/**/route.js and the metadata routes: manifest,
// sitemap, robots, icons, OG images) are built by Turbopack in a chunking
// context of their own (.next/server/chunks/), separate from the pages
// (.next/server/chunks/ssr/), and the two share no module. next-intl's server
// API (getTranslations, getMessages, …) loads src/i18n/request.js through the
// plugin's `next-intl/config` alias, and request.js imports
// `./messages/${locale}/index.js`, a template that Turbopack turns into one
// chunk per locale. So one getTranslations call in a route handler emits a
// second copy of EVERY locale's messages; OpenNext requires every emitted
// chunk statically, so all of it ships in the Worker. On 2026-10-05
// manifest.js did exactly that for one English string: 175 KiB gzip.
// A route handler that needs a string imports the one namespace JSON it needs.

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const APP = path.join(ROOT, 'src/app');
const ROUTE_FILE = /^(route|manifest|sitemap|robots|icon|apple-icon|opengraph-image|twitter-image)\.(js|mjs|jsx)$/;
const FORBIDDEN = [/^next-intl\/server$/, /^next-intl\/config$/];

const strip = text => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:\\])\/\/.*$/gm, '$1');
const IMPORT = /(?:import|export)\s[^'";]*?from\s*['"]([^'"]+)['"]|import\s*\(\s*['"`]([^'"`]+)['"`]\s*\)|import\s+['"]([^'"]+)['"]/g;

function routeFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) return routeFiles(abs);
    return ROUTE_FILE.test(entry.name) ? [path.relative(ROOT, abs).split(path.sep).join('/')] : [];
  });
}

function resolve(from, spec) {
  let base;
  if (spec.startsWith('@/')) base = path.posix.join('src', spec.slice(2));
  else if (spec.startsWith('.')) base = path.posix.join(path.posix.dirname(from), spec);
  else return null; // a package
  for (const candidate of [base, `${base}.js`, `${base}/index.js`]) {
    const abs = path.join(ROOT, candidate);
    if (existsSync(abs) && statSync(abs).isFile()) return candidate;
  }
  throw new Error(`cannot resolve ${spec} from ${from}`);
}

// Every source file and package specifier reachable from `entry` through
// static and dynamic imports.
function reach(entry) {
  const files = new Set();
  const packages = [];
  const queue = [entry];
  while (queue.length) {
    const file = queue.shift();
    if (files.has(file)) continue;
    files.add(file);
    if (!file.endsWith('.js') && !file.endsWith('.mjs')) continue;
    const text = strip(readFileSync(path.join(ROOT, file), 'utf8'));
    for (const m of text.matchAll(IMPORT)) {
      const spec = m[1] ?? m[2] ?? m[3];
      const to = resolve(file, spec);
      if (to) queue.push(to);
      else packages.push({ from: file, spec });
    }
  }
  return { files, packages };
}

describe('route handlers and the locale messages', () => {
  const routes = routeFiles(APP);

  it('finds the route handlers it guards', () => {
    expect(routes).toContain('src/app/manifest.js');
    expect(routes).toContain('src/app/sitemap.js');
    expect(routes.filter(file => file.endsWith('/route.js')).length).toBeGreaterThan(5);
  });

  it.each(routes)('%s reaches neither next-intl/server nor the request config', route => {
    const { files, packages } = reach(route);
    expect([...files].filter(file => file === 'src/i18n/request.js' || /^src\/i18n\/messages\/[^/]+\/index\.js$/.test(file))).toEqual([]);
    expect(packages.filter(({ spec }) => FORBIDDEN.some(re => re.test(spec)))).toEqual([]);
  });

  // The same chunking trap for content (2026-11-04): sitemap.js importing
  // @/content/guide and @/content/gear for their slugs put a second copy of
  // every guide and gear text, English and Polish, in the Worker. Route
  // handlers take slugs from src/content/slugs.js and, where they need the
  // catalogue (the AliExpress sync), the English module alone.
  it.each(routes)('%s reaches no guide text and no Polish content', route => {
    const { files } = reach(route);
    const heavy = file => /^src\/content\/(guide|gear)\.js$/.test(file)
      || /^src\/content\/(en|pl)\/(guide|rtlSdrGuides)\.js$/.test(file)
      || file.startsWith('src/content/pl/');
    expect([...files].filter(heavy)).toEqual([]);
  });

  it('the PWA manifest still carries the English site description', async () => {
    const result = await manifest();
    expect(result.description).toBe(metadataEn.siteDescription);
    expect(result.start_url).toBe('/en');
  });
});
