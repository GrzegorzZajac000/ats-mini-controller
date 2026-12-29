// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { GUIDE_TRANSLATIONS } from '../../src/content/de/guide.js';
import { withHeadingIds } from '../../src/functions/headingId.js';

const ROOT = path.resolve(__dirname, '../..');
const read = locale => JSON.parse(readFileSync(path.join(ROOT, 'src/search', `index.${locale}.json`), 'utf8'));

describe('search index', () => {
  it('is up to date with the pages, guides, gear and resources it was built from', () => {
    expect(() => execFileSync('node', ['scripts/generate-search-index.mjs', '--check'], { cwd: ROOT, stdio: 'pipe' })).not.toThrow();
  });

  it('has the same pages, guides and links in every locale, content-derived ones marked with their language', () => {
    // Guide sections are anchored by their own heading text, so their ids are
    // per language; everything else is the same set everywhere.
    const ids = locale => read(locale).items.map(item => item.id).filter(id => !id.includes('#'));
    for (const locale of ['pl', 'de', 'it']) expect(ids(locale)).toEqual(ids('en'));
    expect(read('de').items.find(item => item.id === 'guide:rds').lang).toBe('en');
    expect(read('pl').items.find(item => item.kind === 'guide').lang).toBeUndefined();
  });

  it('lists a guide with German text in German, sections anchored as on the German page', () => {
    const { items } = read('de');
    for (const [slug, translation] of Object.entries(GUIDE_TRANSLATIONS)) {
      const own = items.filter(item => item.id === `guide:${slug}` || item.id.startsWith(`guide:${slug}#`));
      const anchors = withHeadingIds(translation.body).toc.map(({ id }) => `/guides/${slug}#${id}`);
      expect(own.map(item => item.href)).toEqual([`/guides/${slug}`, ...anchors]);
      expect(own[0].title).toBe(translation.title);
      expect(own.every(item => item.lang === undefined)).toBe(true);
    }
  });

  it('never lists the geo-gated sponsors page or links to the app’s own repository', () => {
    for (const locale of ['en', 'pl', 'de', 'it']) {
      const text = JSON.stringify(read(locale));
      expect(text).not.toMatch(/\/sponsors/);
      expect(text).not.toMatch(/ats-mini-controller/i);
    }
  });
});
