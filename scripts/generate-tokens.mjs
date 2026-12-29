#!/usr/bin/env node
// Generates the design-token layer from the committed design snapshots:
//
//   design/tokens/figma-export.json  Palette + Theme Dark + Theme Light + Scale variables
//   design/tokens/figma-styles.json  text styles + light elevation (effect styles)
//   design/tokens/motion.json        durations and curves from the Motion page
//
// into
//
//   src/styles/tokens.css            CSS custom properties — the only token source
//   src/styles/_type.scss            `@include type('heading-h1')` over those properties
//   src/styles/tokens.meta.js        values JS needs (viewport themeColor)
//
// Each collection has one mode, so dark and light are
// two collections with identical token names; this script merges them by name.
// Stale collections (Colors, Spacing / Space, Icons) are not in the snapshot.
//
// Edit the snapshots when the design changes,
// then run `node scripts/generate-tokens.mjs`. `--check` fails if the committed
// output is stale (used by the unit tests).

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = rel => JSON.parse(readFileSync(join(ROOT, rel), 'utf8'));

const figma = read('design/tokens/figma-export.json');
const styles = read('design/tokens/figma-styles.json');
const motion = read('design/tokens/motion.json');

const byId = new Map();
for (const collection of Object.values(figma.collections)) {
  for (const v of collection.variables) byId.set(v.id, v);
}

const round = n => Math.round(n * 10000) / 10000;
const hex2 = n => Math.round(Math.min(1, Math.max(0, n)) * 255).toString(16).padStart(2, '0').toUpperCase();

export function colorToCss({ r, g, b, a = 1 }) {
  const base = `#${hex2(r)}${hex2(g)}${hex2(b)}`;
  return a >= 0.999 ? base : `${base}${hex2(a)}`;
}

function resolve(variable, seen = new Set()) {
  if (seen.has(variable.id)) throw new Error(`Alias cycle at ${variable.name}`);
  seen.add(variable.id);
  const value = variable.valuesByMode[0].value;
  if (value && typeof value === 'object' && value.type === 'VARIABLE_ALIAS') {
    const target = byId.get(value.id);
    if (!target) throw new Error(`${variable.name} aliases a variable missing from the snapshot (${value.id})`);
    const resolved = resolve(target, seen);
    return { ...resolved, via: resolved.via ?? target.name };
  }
  return { value, via: null };
}

const cssName = v => {
  const web = v.codeSyntax?.WEB;
  const m = web && /^var\((--[a-z0-9-]+)\)$/.exec(web);
  if (!m) throw new Error(`${v.name} has no usable codeSyntax.WEB (${web})`);
  return m[1];
};

function colorBlock(collectionName) {
  const collection = figma.collections[collectionName];
  return collection.variables
    .filter(v => v.resolvedType === 'COLOR')
    .map(v => {
      const { value, via } = resolve(v);
      return { name: cssName(v), token: v.name, css: colorToCss(value), via };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

const dark = colorBlock('Theme Dark');
const light = colorBlock('Theme Light');
const darkNames = dark.map(d => d.name).join();
const lightNames = light.map(d => d.name).join();
if (darkNames !== lightNames) throw new Error('Theme Dark and Theme Light do not define the same token names');

const scale = figma.collections.Scale.variables.map(v => {
  const { value } = resolve(v);
  const px = v.name === 'radius/full' || value >= 999 ? '9999px' : `${round(value)}px`;
  return { name: cssName(v), token: v.name, css: px };
});

const slug = name => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const typeTokens = Object.entries(styles.text).map(([name, t]) => {
  const family = t.family === 'Geist Mono' ? 'var(--font-mono)' : 'var(--font-sans)';
  return {
    slug: slug(name),
    name,
    font: `${t.weight} ${t.size}px/${t.lineHeight}px ${family}`,
    tracking: `${round(t.letterSpacingPercent / 100)}em`,
    upper: t.textCase === 'UPPER',
  };
});

const shadowCss = layers => layers
  .map(l => `${l.x}px ${l.y}px ${l.blur}px ${l.spread}px ${colorToCss(l.color)}`)
  .join(', ');
const elevationLight = Object.entries(styles.elevationLight).map(([name, layers]) => ({
  name: `--elevation-${name.split(' ')[0]}`,
  label: name,
  css: shadowCss(layers),
}));
// Dark: cards and chrome (levels 1-2) get depth from surface steps, no shadow;
// floating layers (3 menus/toasts, 4 dialogs) keep their shadow, bound to
// the --color-effect-shadow token rather than a literal.
const darkLayers = styles.elevationDark ?? {};
const elevationDark = elevationLight.map(({ name, label }) => {
  const layers = darkLayers[label];
  return {
    name,
    label,
    css: layers
      ? layers.map(l => `${l.x}px ${l.y}px ${l.blur}px ${l.spread}px var(${l.colorToken})`).join(', ')
      : 'none',
  };
});

const line = (name, value, comment) => `  ${name}: ${value};${comment ? ` /* ${comment} */` : ''}`;
const colorLines = block => block.map(c => line(c.name, c.css, c.via ?? c.token));

const header = `/*
 * GENERATED by scripts/generate-tokens.mjs — do not edit by hand.
 * Source: design/tokens/{figma-export,figma-styles,motion}.json.
 *
 * The only place colours, spacing, radii, type and motion are defined. Themes:
 * dark is the default; [data-theme="light"|"dark"] on <html> forces one (set by
 * the pre-paint appearance script); with no attribute, prefers-color-scheme
 * decides. Light adds elevation shadows to every level; dark has none for
 * cards and chrome (depth from surface steps) and a shadow only for floating
 * layers (--elevation-3 menus/toasts, --elevation-4 dialogs).
 */`;

const css = [
  header,
  '',
  ':root {',
  '  /* Scale */',
  ...scale.map(s => line(s.name, s.css, s.token)),
  '',
  '  /* Type */',
  line('--font-sans', 'var(--font-geist-sans), ui-sans-serif, system-ui, sans-serif'),
  line('--font-mono', 'var(--font-geist-mono), ui-monospace, SFMono-Regular, Menlo, monospace'),
  ...typeTokens.flatMap(t => [line(`--text-${t.slug}`, t.font, t.name), line(`--tracking-${t.slug}`, t.tracking)]),
  '',
  '  /* Motion */',
  ...Object.entries(motion.duration).map(([k, v]) => line(`--dur-${k}`, v)),
  ...Object.entries(motion.easing).map(([k, v]) => line(`--ease-${k}`, v)),
  '',
  '  /* Focus */',
  line('--focus-ring-width', '2px'),
  line('--focus-ring-gap', '2px'),
  '}',
  '',
  ":root,\n[data-theme='dark'] {",
  '  color-scheme: dark;',
  ...colorLines(dark),
  ...elevationDark.map(e => line(e.name, e.css, e.css === 'none' ? null : e.label)),
  '}',
  '',
  "[data-theme='light'] {",
  '  color-scheme: light;',
  ...colorLines(light),
  ...elevationLight.map(e => line(e.name, e.css, e.label)),
  '}',
  '',
  '@media (prefers-color-scheme: light) {',
  "  :root:not([data-theme]) {",
  '    color-scheme: light;',
  ...colorLines(light).map(l => `  ${l}`),
  ...elevationLight.map(e => `  ${line(e.name, e.css, e.label)}`),
  '  }',
  '}',
  '',
].join('\n');

const scss = [
  '// GENERATED by scripts/generate-tokens.mjs — do not edit by hand.',
  '// Text styles as a mixin over the --text-* / --tracking-* custom properties:',
  "//   @use 'type' as *;  .title { @include type('heading-h1'); }",
  '',
  "@use 'sass:map';",
  '',
  '$type-styles: (',
  ...typeTokens.map(t => `  '${t.slug}': ${t.upper ? 'true' : 'false'},`),
  ');',
  '',
  '@mixin type($name) {',
  '  @if not map.has-key($type-styles, $name) {',
  '    @error "Unknown text style `#{$name}`.";',
  '  }',
  '  font: var(--text-#{$name});',
  '  letter-spacing: var(--tracking-#{$name});',
  '  @if map.get($type-styles, $name) {',
  '    text-transform: uppercase;',
  '  }',
  '}',
  '',
].join('\n');

const canvas = block => block.find(c => c.name === '--color-bg-canvas').css;
const meta = [
  '// GENERATED by scripts/generate-tokens.mjs — do not edit by hand.',
  '// Token values JavaScript needs (the viewport theme-color meta tags).',
  `export const CANVAS_COLOR = Object.freeze({ dark: '${canvas(dark)}', light: '${canvas(light)}' });`,
  '',
].join('\n');

const outputs = [
  ['src/styles/tokens.css', css],
  ['src/styles/_type.scss', scss],
  ['src/styles/tokens.meta.js', meta],
];

if (process.argv.includes('--check')) {
  const stale = outputs.filter(([rel, content]) => {
    try { return readFileSync(join(ROOT, rel), 'utf8') !== content; } catch { return true; }
  });
  if (stale.length) {
    console.error(`Stale generated token files: ${stale.map(([r]) => r).join(', ')} — run node scripts/generate-tokens.mjs`);
    process.exit(1);
  }
  console.log('tokens up to date');
} else {
  for (const [rel, content] of outputs) writeFileSync(join(ROOT, rel), content);
  console.log(`tokens generated: ${dark.length} colour tokens × 2 themes, ${scale.length} scale, ${typeTokens.length} text styles, ${elevationLight.length} elevation levels`);
}
