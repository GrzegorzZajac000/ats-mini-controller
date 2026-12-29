import { CANVAS_COLOR } from '@/styles/tokens.meta';
import { SPONSOR_CARD_ATTRIBUTE, SPONSOR_CARD_KEY } from '../sponsorCardStore';
import { APPEARANCE_KEY } from './appearanceStore';

// Runs inline, before first paint, so a visitor who chose Light never sees a
// dark frame (and vice versa), a sponsor card
// the visitor hid never paints (sponsorCardStore.js), and the search field's
// key cap reads Ctrl K rather than ⌘K from the first frame on Windows, Linux
// and ChromeOS (<html data-platform>, same test as usePlatformModifier). Mirrors
// applyAppearance() in appearanceStore.js; tests/unit/appearance.test.js runs
// this exact source. Self-contained: it is serialised with Function#toString.
function prePaint(key, colors, sponsorKey, sponsorAttribute) {
  var agent = navigator.userAgentData;
  var platform = (agent && agent.platform) || navigator.platform || '';
  document.documentElement.setAttribute('data-platform', /mac|iphone|ipad|ipod/i.test(platform) ? 'apple' : 'other');
  try {
    if (window.localStorage.getItem(sponsorKey) === '1') document.documentElement.setAttribute(sponsorAttribute, 'dismissed');
  } catch (e) {
    // Storage blocked: nothing was ever hidden.
  }
  try {
    var preference = window.localStorage.getItem(key);
    if (preference !== 'light' && preference !== 'dark') return;
    document.documentElement.setAttribute('data-theme', preference);
    var metas = document.querySelectorAll('meta[name="theme-color"]');
    for (var i = 0; i < metas.length; i++) metas[i].setAttribute('content', colors[preference]);
  } catch (e) {
    // Storage blocked: fall back to prefers-color-scheme, which CSS handles.
  }
}

const ARGS = [APPEARANCE_KEY, CANVAS_COLOR, SPONSOR_CARD_KEY, SPONSOR_CARD_ATTRIBUTE];

export const APPEARANCE_SCRIPT = `(${prePaint.toString()})(${ARGS.map(v => JSON.stringify(v)).join(',')});`;

// The same work from React, for a client-side mount (see PrePaintScript).
export function runPrePaint() {
  prePaint(...ARGS);
}
