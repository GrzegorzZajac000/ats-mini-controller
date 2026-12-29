import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

// iOS and many crawlers ask for /apple-touch-icon.png (and the -precomposed
// variant) at the site root whatever the page links: 257 404s a week in
// November 2026. Next serves src/app/apple-icon.png only as /apple-icon.png,
// so public/ carries byte-identical copies, served as static assets without
// running the Worker.
describe('root apple-touch-icon files', () => {
  const source = readFileSync('src/app/apple-icon.png');
  for (const name of ['apple-touch-icon.png', 'apple-touch-icon-precomposed.png']) {
    it(`public/${name} is the same image as src/app/apple-icon.png`, () => {
      expect(readFileSync(`public/${name}`).equals(source)).toBe(true);
    });
  }
});
