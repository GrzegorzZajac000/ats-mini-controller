import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'node:fs';

// public/_redirects is applied by Workers Static Assets, before the Worker.
describe('public/_redirects', () => {
  const rules = readFileSync('public/_redirects', 'utf8').split('\n').filter(line => line.trim() && !line.startsWith('#'));

  it('sends /media/<font> to the built fonts with a permanent redirect', () => {
    expect(rules).toContain('/media/* /_next/static/media/:splat 301');
  });

  it('sends the removed changelog page to About, in the same language', () => {
    expect(rules).toContain('/changelog /about 301');
    expect(rules).toContain('/:locale/changelog /:locale/about 301');
  });

  // Reads the production build, so it runs only after `yarn build` (CI builds first).
  it.skipIf(!existsSync('.next/static/chunks'))('the CSS really names its fonts relative to /_next/static/chunks/ (the cause the rule answers)', () => {
    const css = readdirSync('.next/static/chunks').filter(f => f.endsWith('.css')).map(f => readFileSync(`.next/static/chunks/${f}`, 'utf8')).join('');
    expect(css).toMatch(/url\(\.\.\/media\/[^)]+\.woff2\)/);
  });
});

// Android asks for /.well-known/assetlinks.json (311 times a week in November
// 2026); each 404 ran the Worker to render the not-found page. An empty list
// is the valid "no associated app" answer, served as a static file.
describe('public/.well-known/assetlinks.json', () => {
  it('is an empty JSON list', () => {
    expect(JSON.parse(readFileSync('public/.well-known/assetlinks.json', 'utf8'))).toEqual([]);
  });
});
