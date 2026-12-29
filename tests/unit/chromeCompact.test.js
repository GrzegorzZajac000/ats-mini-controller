/* Contract: the header's nav items and the SDR strip's
 * Logbook and Radio tools buttons are compact on a fine pointer (32 px tall,
 * smaller padding) and keep a touch target of at least 44 px on a coarse one
 * (WCAG 2.5.8 is met either way; 2.5.5's 44 px on touch). The desktop
 * header's search, language and help sit closer together than the bar's
 * other items. Read from the stylesheets: jsdom lays nothing out; the e2e
 * fit specs measure the result. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = file => readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
const block = (css, selector) => {
  const start = css.indexOf(`${selector} {`);
  expect(start, `${selector} rule exists`).toBeGreaterThan(-1);
  return css.slice(start, css.indexOf('\n}\n', start));
};
const fineCompact = rule => {
  expect(rule).toMatch(/@media \(pointer: fine\) \{[^}]*height: var\(--size-control-sm\)/);
  expect(rule).toMatch(/@media \(pointer: coarse\) \{[^}]*height: 44px/);
};

describe('compact chrome buttons', () => {
  it('should make the header nav items 32 px on a fine pointer and 44 px on touch', () => {
    fineCompact(block(read('src/shell/MegaMenu/MegaMenu.module.scss'), '.navItem'));
  });

  it('should make the SDR strip Logbook and Radio tools buttons 32 px on a fine pointer and 44 px on touch', () => {
    const css = read('src/features/sdr/SdrStatusBar/SdrStatusBar.module.scss');
    // One mixin carries the sizes; both buttons include it.
    fineCompact(block(css, '@mixin compact-button'));
    expect(block(css, '.inner .logbook')).toContain('@include compact-button');
    expect(block(css, '.inner .tools > button')).toContain('@include compact-button');
  });

  it('should pull the desktop language and help menus closer to the search field than the bar gap', () => {
    const css = read('src/shell/AppHeader/AppHeader.module.scss');
    expect(block(css, '  .tight')).toMatch(/@include desktop \{[^}]*margin-inline-start: calc\(var\(--space-1\) - var\(--space-3\)\)/);
    const header = readFileSync('src/shell/AppHeader/AppHeader.js', 'utf8');
    expect(header).toMatch(/<LanguageMenu className=\{cx\(S\.desktopOnly, S\.tight\)\}/);
    expect(header).toMatch(/<HelpMenu className=\{cx\(S\.desktopOnly, S\.tight\)\}/);
  });
});

/* On a tablet strip the German drop warning ("Samples
 * gehen verloren") was squeezed 2 px under load (160 < 162). From 834 to
 * 1279 px the dropping state word may wrap onto two smaller lines, as it
 * already does below 834, so it is never cut. */
describe('the tablet strip state word while dropping', () => {
  it('should let the dropping state word wrap at 834–1279 px', () => {
    const css = read('src/features/sdr/SdrStatusBar/SdrStatusBar.module.scss');
    const rule = block(css, '.streamState');
    expect(rule).toMatch(/@media \(min-width: 834px\) and \(max-width: 1279\.98px\) \{\s*\.stream\[data-dropping\] & \{[^}]*white-space: normal;/);
  });
});
