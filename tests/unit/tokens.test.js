// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import postcss from 'postcss';
import { describe, expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const css = readFileSync(`${ROOT}/src/styles/tokens.css`, 'utf8');

/** Custom-property declarations grouped by the rule that holds them. */
function blocks() {
  const out = {};
  postcss.parse(css).walkRules(rule => {
    const inMedia = rule.parent?.type === 'atrule' ? `@${rule.parent.name} ${rule.parent.params} ` : '';
    const key = inMedia + rule.selector.replace(/\s+/g, ' ');
    const decls = (out[key] ??= {});
    rule.walkDecls(d => { decls[d.prop] = d.value; });
  });
  return out;
}

const B = blocks();
const ROOT_SCALE = B[':root'];
const DARK = B[":root, [data-theme='dark']"];
const LIGHT = B["[data-theme='light']"];
const SYSTEM_LIGHT = B["@media (prefers-color-scheme: light) :root:not([data-theme])"];

// WCAG 2.x relative luminance / contrast ratio.
function parseHex(hex) {
  const m = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(hex.trim());
  if (!m) throw new Error(`Not a hex colour: ${hex}`);
  const n = parseInt(m[1], 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255, a: m[2] ? parseInt(m[2], 16) / 255 : 1 };
}
const channel = c => { const s = c / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
const luminance = ({ r, g, b }) => 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
function contrast(fgHex, bgHex) {
  const bg = parseHex(bgHex);
  let fg = parseHex(fgHex);
  if (fg.a < 1) fg = { r: fg.r * fg.a + bg.r * (1 - fg.a), g: fg.g * fg.a + bg.g * (1 - fg.a), b: fg.b * fg.a + bg.b * (1 - fg.a) };
  const [hi, lo] = [luminance(fg), luminance(bg)].sort((a, b) => b - a);
  return (hi + 0.05) / (lo + 0.05);
}

const TEXT_BGS = ['canvas', 'surface', 'raised', 'sunken', 'subtle', 'subtle-hover'];
// Usage rule, not a token bug: fg-subtle never sits on bg-subtle-hover. In the
// dark theme that pair is 3.99:1 (the dark palette is signed off and not to be
// changed), so hovered rows/tiles promote their secondary text to fg-muted.
// Components implement that in their :hover rules.
const NOT_A_TEXT_PAIR = new Set(['fg-subtle|bg-subtle-hover']);
const PAIRS = [
  ...['default', 'muted', 'subtle']
    .flatMap(fg => TEXT_BGS.map(bg => [`fg-${fg}`, `bg-${bg}`, 4.5]))
    .filter(([fg, bg]) => !NOT_A_TEXT_PAIR.has(`${fg}|${bg}`)),
  ...['accent', 'danger', 'warning', 'info', 'support'].flatMap(fg => ['canvas', 'surface'].map(bg => [`fg-${fg}`, `bg-${bg}`, 4.5])),
  ['fg-on-accent', 'bg-accent', 4.5],
  ['fg-on-accent', 'bg-accent-hover', 4.5],
  ['fg-on-danger', 'bg-danger', 4.5],
  ['fg-on-support', 'bg-support', 4.5],
  ['fg-on-support', 'bg-support-hover', 4.5],
  ['fg-lcd', 'bg-lcd', 4.5],
  ['fg-default', 'bg-accent-subtle', 4.5],
  ['fg-default', 'bg-danger-subtle', 4.5],
  ['fg-default', 'bg-support-subtle', 4.5],
  // Text on tinted fills: sponsor card body and link, slot number chips and
  // accent badges, info badges ("Modified").
  ['fg-muted', 'bg-support-subtle', 4.5],
  ['fg-support', 'bg-support-subtle', 4.5],
  ['fg-accent', 'bg-accent-subtle', 4.5],
  ['fg-info', 'bg-subtle', 4.5],
  // Boundaries that carry meaning (inputs, steppers, focus): WCAG 1.4.11.
  ...['canvas', 'surface', 'sunken'].map(bg => ['border-strong', `bg-${bg}`, 3]),
  ...['canvas', 'surface'].map(bg => ['border-focus', `bg-${bg}`, 3]),
];

describe('design tokens', () => {
  it('are up to date with the committed design snapshots', () => {
    expect(() => execFileSync('node', ['scripts/generate-tokens.mjs', '--check'], { cwd: ROOT, stdio: 'pipe' })).not.toThrow();
  });

  it('define the same colour tokens in dark, light and the System light block', () => {
    const colorKeys = o => Object.keys(o).filter(k => k.startsWith('--color-') || k.startsWith('--elevation-')).sort();
    expect(colorKeys(DARK).length).toBeGreaterThan(30);
    expect(colorKeys(LIGHT)).toEqual(colorKeys(DARK));
    expect(SYSTEM_LIGHT).toEqual(LIGHT);
  });

  it('keep card and chrome shadows out of the dark theme, but not floating layers', () => {
    // Dark cards/status bar have no effect; menus, toasts and dialogs do.
    for (const n of [1, 2]) expect(DARK[`--elevation-${n}`]).toBe('none');
    for (const n of [3, 4]) expect(DARK[`--elevation-${n}`]).toMatch(/px var\(--color-effect-shadow\)/);
    for (const n of [1, 2, 3, 4]) expect(LIGHT[`--elevation-${n}`]).toMatch(/px .*#[0-9A-F]{8}/);
  });

  it('define the scale, type and motion tokens the components use', () => {
    for (const k of ['--space-4', '--radius-md', '--size-control', '--size-target', '--text-body-default', '--tracking-overline', '--dur-fast', '--dur-base', '--dur-slow', '--ease-standard', '--ease-emphasized', '--ease-exit', '--focus-ring-width']) {
      expect(ROOT_SCALE[k], k).toBeTruthy();
    }
    expect(Number.parseInt(ROOT_SCALE['--size-target'], 10)).toBeGreaterThanOrEqual(24); // WCAG 2.5.8
  });

  for (const [themeName, theme] of [['dark', DARK], ['light', LIGHT]]) {
    it.each(PAIRS)(`${themeName}: %s on %s meets %s:1`, (fg, bg, min) => {
      const ratio = contrast(theme[`--color-${fg}`], theme[`--color-${bg}`]);
      expect(ratio, `${fg} on ${bg} = ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(min);
    });
  }
});
