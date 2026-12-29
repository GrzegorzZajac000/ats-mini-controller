// @vitest-environment node
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// The redesign has one colour source, src/styles/tokens.css. A literal colour
// in a redesign stylesheet breaks the light theme (it does not switch) and
// dodges the contrast checks in tokens.test.js. The current UI's Sass
// variables are a bridge for the old component bodies only.

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const DIRS = ['src/ui', 'src/shell', 'src/features'];
const EXTRA = ['src/styles/base.css', 'src/styles/_mixins.scss', 'src/styles/_breakpoints.scss', 'src/styles/_popover.scss'];

function walk(dir) {
  const abs = path.join(ROOT, dir);
  if (!existsSync(abs)) return [];
  return readdirSync(abs).flatMap(name => {
    const rel = path.join(dir, name);
    return statSync(path.join(ROOT, rel)).isDirectory() ? walk(rel) : [rel];
  });
}

const files = [...DIRS.flatMap(walk).filter(f => /\.(s?css)$/.test(f)), ...EXTRA];
const strip = css => css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');

describe('redesign stylesheets', () => {
  it('exist (the scan is not vacuous)', () => {
    expect(files.length).toBeGreaterThan(20);
  });

  it.each(files)('%s uses tokens, not colour literals', file => {
    const css = strip(readFileSync(path.join(ROOT, file), 'utf8'));
    const literals = css.match(/#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?|oklch|oklab|lab|lch|color-mix)\(/g) ?? [];
    expect(literals, `${file} has colour literals`).toEqual([]);
  });

  it.each(files)('%s does not use the current UI\'s Sass variables', file => {
    const css = strip(readFileSync(path.join(ROOT, file), 'utf8'));
    expect(css).not.toMatch(/@(use|import)\s+['"][^'"]*variables['"]/);
  });
});
