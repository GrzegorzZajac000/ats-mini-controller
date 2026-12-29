// The in-app help links to fixed anchors of the guides (the Connect card's
// "More USB checks" / "More Bluetooth checks", the installer's "Forcing
// recovery mode by hand"). The link is the same in every
// locale, while the Polish guide's headings are Polish, so the anchor must
// exist in each content locale, as an authored id or one derived from text.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { getLocalizedArticle } from './guide.js';
import { withHeadingIds } from '../functions/headingId.js';

const SOURCES = [
  'src/features/controller/ConnectCard/ConnectHelp.js',
  'src/components/FirmwareWizard/FirmwareWizard.js',
];
const source = SOURCES.map(file => readFileSync(join(process.cwd(), file), 'utf8')).join('\n');
const LINKS = [...source.matchAll(/'\/guides\/([a-z0-9-]+)#([a-z0-9-]+)'/g)].map(m => ({ slug: m[1], anchor: m[2] }));

const anchorsOf = article => {
  const { blocks } = withHeadingIds(article.body);
  return new Set(blocks.filter(b => (b.type === 'h2' || b.type === 'h3') && b.id).map(b => b.id));
};

describe('guide anchors the in-app help links to', () => {
  it('the in-app help links to at least one guide anchor', () => {
    expect(LINKS.length).toBeGreaterThan(0);
  });

  it.each(['en', 'pl', 'de'].flatMap(locale => LINKS.map(link => [locale, link.slug, link.anchor])))(
    '%s /guides/%s has #%s',
    (locale, slug, anchor) => {
      const article = getLocalizedArticle(locale, slug);
      expect(article).toBeTruthy();
      expect(anchorsOf(article).has(anchor)).toBe(true);
    }
  );
});
