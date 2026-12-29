// Arrow-key movement inside a composite widget (radiogroup, tablist): the
// WAI-ARIA pattern where only the current item is in the tab order and the
// arrows move between items, wrapping, with Home/End to the ends.

const KEYS = {
  horizontal: { next: ['ArrowRight'], prev: ['ArrowLeft'] },
  vertical: { next: ['ArrowDown'], prev: ['ArrowUp'] },
  both: { next: ['ArrowRight', 'ArrowDown'], prev: ['ArrowLeft', 'ArrowUp'] },
};

/**
 * Index to move to for a keydown, or null if the key is not a movement key.
 * `enabled` is a boolean per item; disabled items are skipped.
 */
export function nextIndex(key, current, enabled, orientation = 'both') {
  const { next, prev } = KEYS[orientation];
  const n = enabled.length;
  const step = next.includes(key) ? 1 : prev.includes(key) ? -1 : 0;
  if (key === 'Home' || key === 'End') {
    const order = [...enabled.keys()];
    if (key === 'End') order.reverse();
    const found = order.find(i => enabled[i]);
    return found ?? null;
  }
  if (!step) return null;
  for (let i = 1; i <= n; i++) {
    const candidate = (((current + step * i) % n) + n) % n;
    if (enabled[candidate]) return candidate;
  }
  return null;
}
