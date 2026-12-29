// Where people get stuck: error kinds, rage clicks and flows left half done.
// Everything sent is a fixed word, a slug written in the code or an error
// class, never text from the page.
import { track } from './track';
import { activeConnectStep } from './connectionTracker';
import { activeSdrConnectStep } from './sdrTracker';

// Kept here for the importers that already read them from the friction tracker.
export { classifyError, durationBucket } from './errorClass';

const RAGE_CLICKS = 3;
const RAGE_WINDOW_MS = 1000;
const safe = fn => (...args) => { try { fn(...args); } catch { /* analytics only */ } };
const SLUG = /^[a-z0-9_-]{1,40}$/i;
const TAG = /^[a-z][a-z0-9-]{0,30}$/;
const slug = value => (typeof value === 'string' && SLUG.test(value) ? value : null);

// What a person presses. A click anywhere inside one of these is a press of
// it, so its label, padding and icon make one run and get one name.
const CONTROLS = [
  'a[href]', 'button', 'input', 'select', 'textarea', 'summary', 'label',
  '[role="button"]', '[role="link"]', '[role="tab"]', '[role="menuitem"]', '[role="menuitemradio"]',
  '[role="menuitemcheckbox"]', '[role="option"]', '[role="radio"]', '[role="switch"]', '[role="checkbox"]',
  '[role="slider"]', '[role="spinbutton"]',
].join(', ');
// Looked for only when no control holds the click: an image inside a link is the link.
const MEDIA = 'canvas, img, [role="img"]';
// Where quick repeated presses are how the control works: fields, sliders and
// steppers (marked data-repeatable). Excluded only while they accept the press.
const REPEATS = 'input, textarea, select, [role="slider"], [role="spinbutton"], [data-repeatable]';

// Its tag, or tag/role. Never its text.
function describe(el) {
  const tag = el.tagName.toLowerCase();
  if (!TAG.test(tag)) return 'other';
  const role = slug(el.getAttribute('role'));
  return role ? `${tag}/${role}` : tag;
}

// `data-track` from the clicked element up to and including the control, so
// a surface slug on an ancestor never renames a control inside it. With no
// control, the nearest one.
function trackSlug(el, control) {
  for (let node = el; node; node = node.parentElement) {
    if (node.hasAttribute('data-track')) return slug(node.getAttribute('data-track'));
    if (node === control) return null;
  }
  return null;
}

// 'busy' or 'disabled' when the control refused the press, from the clicked
// element up to the one that owns the press.
function refusal(el, owner) {
  let disabled = owner.matches(':disabled');
  for (let node = el; node; node = node.parentElement) {
    if (node.getAttribute('aria-busy') === 'true') return 'busy';
    if (node.getAttribute('aria-disabled') === 'true') disabled = true;
    if (node === owner) break;
  }
  return disabled ? 'disabled' : null;
}

const selecting = () => {
  const selection = document.getSelection?.();
  return Boolean(selection && !selection.isCollapsed);
};

function rageClicks() {
  // One run per control; a reported run holds that control until it has
  // been idle for a second, so one long mash is one event.
  let run = { key: null, times: [], heldUntil: 0 };

  const press = (el, control, detail) => {
    const media = control ? null : el.closest(MEDIA);
    const owner = control ?? media ?? el;
    const state = refusal(el, owner);
    if (!state && el.closest(REPEATS)) return;
    const now = Date.now();
    if (owner !== run.key) run = { key: owner, times: [], heldUntil: 0 };
    if (now < run.heldUntil) { run.heldUntil = now + RAGE_WINDOW_MS; return; }
    run.times = run.times.filter(t => now - t < RAGE_WINDOW_MS);
    run.times.push(now);
    if (run.times.length < RAGE_CLICKS) return;
    run.times = [];
    // A triple-click on text selects it: that is reading, not rage.
    if (!control && !media && detail >= RAGE_CLICKS && selecting()) return;
    run.heldUntil = now + RAGE_WINDOW_MS;
    const area = slug(el.closest('[data-track-area]')?.getAttribute('data-track-area'));
    track('rage_click', {
      target: trackSlug(el, control) ?? describe(owner),
      ...(state ? { state } : {}),
      ...(area ? { area } : {}),
    });
  };

  const onClick = safe(event => {
    const el = event.target;
    // detail 0: Enter or Space on a focused control, or a script.
    if (!(el instanceof Element) || !event.detail) return;
    press(el, el.closest(CONTROLS), event.detail);
  });
  // A natively disabled control gets pointerup but no click: count it here,
  // so presses it refused are not invisible.
  const onPointerUp = safe(event => {
    const el = event.target;
    if (!(el instanceof Element) || event.isPrimary === false || event.button !== 0) return;
    const control = el.closest(CONTROLS);
    if (control?.matches(':disabled')) press(el, control, 0);
  });
  document.addEventListener('click', onClick, true);
  document.addEventListener('pointerup', onPointerUp, true);
  return () => {
    document.removeEventListener('click', onClick, true);
    document.removeEventListener('pointerup', onPointerUp, true);
  };
}

/**
 * A flow reached a step ('done' when it finished). Fixed words only; a value
 * that is not a slug is dropped. Never throws.
 */
export function trackFlowStep(flow, step) {
  try {
    const f = slug(flow);
    const s = slug(String(step ?? ''));
    if (f && s) track('flow_step', { flow: f, step: s });
  } catch { /* analytics only */ }
}

/**
 * A flow left unfinished inside the app (its view unmounted: a link, a
 * language switch, or an error screen replacing it). Never throws.
 */
export function trackFlowLeave(flow, step) {
  try {
    const f = slug(flow);
    const s = slug(String(step ?? ''));
    if (f && s) track('flow_abandon', { flow: f, step: s, exit: 'leave' });
  } catch { /* analytics only */ }
}

// A flow on the page marks itself with data-flow and, while unfinished,
// data-flow-step; a page that goes away with one unfinished is exit 'close'.
// The connect flow lives in the connection trackers and has no exit: it runs
// in the session, so only a closed page can abandon it.
function flowAbandon() {
  const onPageHide = safe(() => {
    const connect = activeConnectStep() ?? activeSdrConnectStep();
    if (connect) track('flow_abandon', { flow: 'connect', step: connect });
    for (const el of document.querySelectorAll('[data-flow][data-flow-step]')) {
      const flow = slug(el.getAttribute('data-flow'));
      const step = slug(el.getAttribute('data-flow-step'));
      if (flow && step) track('flow_abandon', { flow, step, exit: 'close' });
    }
  });
  window.addEventListener('pagehide', onPageHide);
  return () => window.removeEventListener('pagehide', onPageHide);
}

/** Starts the friction listeners; returns the function that stops them. */
export function startFrictionTracker() {
  const stops = [rageClicks(), flowAbandon()];
  return () => stops.forEach(stop => stop());
}
