import { describe, expect, it } from 'vitest';
import * as guideEn from './en/guide.js';
import * as guidePl from './pl/guide.js';
import * as gearEn from './en/gear.js';
import * as gearPl from './pl/gear.js';
import { GEAR_SLUGS, GUIDE_SLUGS } from './slugs.js';
import { GUIDE_UPDATED } from './guideUpdated.js';
import sitemap from '@/app/sitemap';

// src/content/slugs.js is the sitemap's copy of the page slugs (it keeps the
// content out of the route handler's chunks); it must list exactly the pages
// both content modules have, in their order.
describe('the slug lists', () => {
  it.each([['en', guideEn], ['pl', guidePl]])('guides: %s', (_, mod) => {
    expect(GUIDE_SLUGS).toEqual(mod.GUIDE_ARTICLES.map(a => a.slug));
  });

  it.each([['en', gearEn], ['pl', gearPl]])('gear: %s', (_, mod) => {
    expect(GEAR_SLUGS).toEqual(mod.GEAR_ITEMS.map(e => e.slug));
  });

  it('every guide has a real last-updated date', () => {
    expect(Object.keys(GUIDE_UPDATED).sort()).toEqual([...GUIDE_SLUGS].sort());
    for (const date of Object.values(GUIDE_UPDATED)) {
      expect(date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(new Date(`${date}T00:00:00Z`).getTime()).toBeLessThanOrEqual(Date.now());
    }
    const entry = sitemap().find(e => e.url === 'https://atsminiradio.com/en/guides/rds');
    expect(entry.lastModified).toBe(GUIDE_UPDATED.rds);
  });

  it('the sitemap lists every guide and gear page in every locale', () => {
    const urls = new Set(sitemap().map(entry => entry.url));
    for (const slug of GUIDE_SLUGS) for (const locale of ['en', 'pl', 'de', 'it']) expect(urls.has(`https://atsminiradio.com/${locale}/guides/${slug}`), slug).toBe(true);
    for (const slug of GEAR_SLUGS) expect(urls.has(`https://atsminiradio.com/en/gear/${slug}`), slug).toBe(true);
  });
});
