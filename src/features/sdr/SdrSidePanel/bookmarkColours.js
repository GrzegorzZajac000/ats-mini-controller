// App code (not a port).

import { BOOKMARK_COLOURS } from '@/sdr/tuning';

// Bookmark colours beyond the six theme tokens. A token
// name renders var(--color-fg-<name>) and follows the theme; these are
// fixed hex colours, so each was picked to keep 3:1 (WCAG 1.4.11, a
// graphic) against BOTH themes' raised panel, where the list's dot and
// the editor's swatch sit: mid-luminance colours only (sdrBookmarkColours
// .test.js checks every one).
export const EXTRA_BOOKMARK_COLOURS = Object.freeze([
  { name: 'purple', hex: '#9b59d0' },
  { name: 'pink', hex: '#d6408f' },
  { name: 'teal', hex: '#1a9e8f' },
  { name: 'orange', hex: '#d2691e' },
  { name: 'brown', hex: '#a0703c' },
  { name: 'indigo', hex: '#5b6ee1' },
]);

// --color-bg-raised in each theme (src/styles/tokens.css): the panel a
// bookmark's colour is drawn on.
export const THEME_PANELS = Object.freeze({ dark: '#1c211f', light: '#ffffff' });

const HEX = /^#[0-9a-f]{6}$/i;

export const isHexColour = value => typeof value === 'string' && HEX.test(value);

function luminance(hex) {
  const [r, g, b] = [1, 3, 5].map(i => {
    const v = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** The WCAG 2 contrast ratio of two "#rrggbb" colours (1 … 21). */
export function contrastRatio(a, b) {
  const x = luminance(a);
  const y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

/** The themes a colour falls under 3:1 on ('dark', 'light'), for its note. */
export function lowContrastThemes(hex) {
  if (!isHexColour(hex)) return [];
  return Object.entries(THEME_PANELS).filter(([, panel]) => contrastRatio(hex, panel) < 3).map(([theme]) => theme);
}

/** A stored colour as CSS: a token name follows the theme, a hex is itself. */
export function bookmarkColourCss(colour) {
  if (isHexColour(colour)) return colour.toLowerCase();
  return `var(--color-fg-${BOOKMARK_COLOURS.includes(colour) ? colour : 'accent'})`;
}
