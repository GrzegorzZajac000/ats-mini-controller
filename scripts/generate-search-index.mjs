// Generates src/search/index.{locale}.json: what the ⌘K search palette can
// find without a network request — the site's pages, every guide, the gear
// guides and their sections, and the external resources, each with a title, a subtitle and extra
// words to match. Titles come from the same sources the pages render from
// (src/i18n/messages, src/content), so a renamed page is found by its new
// name after the next build.
//
// Run by `yarn build` / `yarn e2e:build` before `next build`; the output is
// committed and `--check` (run by tests/unit/searchIndex.test.js) fails when
// it is stale. Stations and memory slots are NOT here: they are the visitor's
// own data and are searched live in the browser.
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOCALES = ['en', 'pl', 'de', 'it'];
const check = process.argv.includes('--check');

const messages = (locale, ns) => JSON.parse(readFileSync(path.join(ROOT, 'src/i18n/messages', locale, `${ns}.json`), 'utf8'));
const contentLocale = locale => (locale === 'pl' ? 'pl' : 'en');

async function buildIndex(locale) {
  const nav = messages(locale, 'AppShell').nav;
  const footer = messages(locale, 'AppShell').footer;
  const about = messages(locale, 'AboutPage');
  const content = contentLocale(locale);
  // Content ships in EN and PL; elsewhere the text is English, so its entries
  // carry lang for the option text (WCAG 3.1.2).
  const lang = content === locale ? undefined : content;
  const { GUIDE_ARTICLES, GUIDE_SECTIONS } = await import(path.join(ROOT, `src/content/${content}/guide.js`));
  const { GEAR_ITEMS, GEAR_CATEGORIES } = await import(path.join(ROOT, `src/content/${content}/gear.js`));
  // The guides and gear pages with German text (src/content/de) are listed by it,
  // and their sections by the anchors the German page really has.
  const translated = locale === 'de'
    ? {
      guides: (await import(path.join(ROOT, 'src/content/de/guide.js'))).GUIDE_TRANSLATIONS,
      gear: (await import(path.join(ROOT, 'src/content/de/gear.js'))).GEAR_TRANSLATIONS,
    }
    : { guides: {}, gear: {} };
  const { RESOURCE_SECTIONS } = await import(path.join(ROOT, `src/content/${content}/resources.js`));

  const { ON_AIR_BANDS } = await import(path.join(ROOT, 'src/content/onAir/bands.js'));
  const onAir = JSON.parse(readFileSync(path.join(ROOT, `src/content/onAir/${locale}.json`), 'utf8'));

  const page = (id, href, title, subtitle, keywords = []) => ({ id: `page:${id}`, kind: 'page', title, subtitle, href, keywords });
  const items = [
    page('controller', '/', nav.controller, messages(locale, 'metadata').siteDescription),
    page('firmware', '/firmware', nav.firmware, nav.firmwareDescription),
    page('on-air', '/on-air', nav.onAir, nav.onAirDescription, ['eibi', 'schedule']),
    page('recently-heard', '/recently-heard', nav.recentlyHeard, nav.recentlyHeardDescription),
    page('guides', '/guides', nav.guides, nav.guidesDescription),
    page('rtl-sdr', '/rtl-sdr', nav.rtlSdr, nav.rtlSdrDescription),
    page('resources', '/resources', nav.resources, nav.resourcesDescription),
    page('gear', '/gear', nav.gear, messages(locale, 'GearPage').title),
    page('about', '/about', nav.about, nav.aboutDescription, Object.values(about.faq).map(entry => entry.q)),
    page('support', '/support', footer.support, undefined),
    page('privacy', '/privacy-policy', footer.privacy, undefined),
    page('terms', '/terms-of-service', footer.terms, undefined),
    // Last: the palette opens on the first pages, and thirteen bands are not those.
    ...ON_AIR_BANDS.map(({ slug, from, to }) => page(`on-air-${slug}`, `/on-air/${slug}`, `${nav.onAir}: ${onAir.bands[slug].name}`, `${from}–${to} kHz`, [slug])),
  ];

  const { withHeadingIds } = await import(path.join(ROOT, 'src/functions/headingId.js'));
  // Device tags (ATS Mini, RTL-SDR) are words people search for, so they match too.
  const { DEVICE_LABELS, gearItemDevices } = await import(path.join(ROOT, 'src/content/devices.js'));
  const deviceWords = ids => (ids ?? []).map(id => DEVICE_LABELS[id]);
  const sectionTitle = Object.fromEntries(GUIDE_SECTIONS.map(s => [s.id, s.title]));
  for (const original of GUIDE_ARTICLES) {
    const article = { ...original, ...translated.guides[original.slug] };
    const articleLang = article.contentLocale === locale ? undefined : lang;
    items.push({
      id: `guide:${article.slug}`,
      kind: 'guide',
      title: article.title,
      subtitle: article.sectionTitle ?? sectionTitle[article.section],
      href: `/guides/${article.slug}`,
      keywords: [article.description, ...deviceWords(article.devices)],
      lang: articleLang,
    });
    // Each section of the guide, anchored the way the article anchors it.
    for (const { id, text } of withHeadingIds(article.body).toc) {
      items.push({
        id: `guide:${article.slug}#${id}`,
        kind: 'guide',
        title: text,
        subtitle: article.title,
        href: `/guides/${article.slug}#${id}`,
        lang: articleLang,
      });
    }
  }
  for (const original of GEAR_ITEMS) {
    const entry = { ...original, ...translated.gear[original.slug] };
    items.push({
      id: `gear:${entry.slug}`,
      kind: 'gear',
      title: entry.title,
      subtitle: entry.categoryLabel ?? GEAR_CATEGORIES[entry.category],
      href: `/gear/${entry.slug}`,
      keywords: [entry.description, ...deviceWords(gearItemDevices(entry))],
      lang: entry.contentLocale === locale ? undefined : lang,
    });
  }
  for (const section of RESOURCE_SECTIONS) {
    for (const link of section.links) {
      items.push({
        id: `resource:${link.url}`,
        kind: 'resource',
        title: link.title,
        subtitle: section.title,
        href: link.url,
        external: true,
        keywords: [link.blurb],
        lang,
      });
    }
  }
  // Keys in a fixed order and undefined dropped, so the file is stable.
  return items.map(({ id, kind, title, subtitle, href, external, lang: l, keywords }) => JSON.parse(JSON.stringify({
    id, kind, title, subtitle, href, external, lang: l, keywords: keywords?.filter(Boolean),
  })));
}

const stale = [];
let written = 0;
for (const locale of LOCALES) {
  const file = path.join(ROOT, 'src/search', `index.${locale}.json`);
  const next = `${JSON.stringify({ version: 1, items: await buildIndex(locale) }, null, 1)}\n`;
  let current = '';
  try { current = readFileSync(file, 'utf8'); } catch { /* first run */ }
  if (current === next) continue;
  if (check) stale.push(path.relative(ROOT, file));
  else {
    writeFileSync(file, next);
    written += 1;
  }
}
if (check && stale.length) {
  console.error(`generate-search-index: stale ${stale.join(', ')} — run node scripts/generate-search-index.mjs`);
  process.exit(1);
}
console.log(`generate-search-index: ${written ? `wrote ${written} file(s)` : 'up to date'} (${LOCALES.join(', ')})`);
