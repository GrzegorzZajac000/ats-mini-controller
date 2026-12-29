// Where focus goes when what had it is gone (the Radio tools item that opened
// the dialog, the panel's Stop button). Only a VISIBLE candidate counts: the
// Radio tools root is display:none at phone width (reachable at 400% zoom).

/** True when the element is rendered (not display:none, not in a hidden subtree). */
export function isVisible(el) {
  if (typeof el.checkVisibility === 'function') return el.checkVisibility();
  return el.getClientRects().length > 0;
}

/** The first visible element matching any selector, in selector order. */
export function firstVisible(selectors) {
  for (const selector of selectors) {
    const hit = [...document.querySelectorAll(selector)].find(isVisible);
    if (hit) return hit;
  }
  return null;
}

// The controller: Radio tools. Content pages: the search button (keeps a
// keyboard user's place in the header), then the brand link.
export const STABLE_TARGETS = ['[data-bridge-return="menu"] button', '[data-bridge-return="search"]', '[data-bridge-return="header"]'];
