import { useSyncExternalStore } from 'react';

// Whether to show the Sponsors link in the site header.
//
// The /sponsors page is blocked for some countries by a Cloudflare WAF custom
// rule (dashboard only). That rule also covers this probe file,
// so a HEAD request answers "would /sponsors load for this visitor?" with the
// rule itself as the single source of truth: 200 shows the link, a 403 or any
// failure keeps it hidden.
//
// Chosen over reading the country on the server, which would make every
// prerendered page dynamic, and over a country cookie, which the visitor can
// edit and which would need its own disclosure. Nothing is stored. The file is
// a Workers static asset (no Worker invocation, no quota), sent with
// Cache-Control: no-store (public/_headers), and the service worker never
// handles HEAD requests.
//
// The header renders without the link first and adds it once the probe
// answers; the link sits last in the nav so nothing else moves.
export const SPONSORS_PROBE_PATH = '/sponsors-access.txt';

// One probe per page load, shared by every sponsor surface (header link,
// footer banner, sidebar card, menus): the first subscriber starts it, the
// rest read the same answer. Unknown and failed both read as "not allowed".
let allowed = false;
let answered = false;
let probing = false;
const listeners = new Set();

function probe() {
  if (probing) return;
  probing = true;
  fetch(SPONSORS_PROBE_PATH, { method: 'HEAD', cache: 'no-store' })
    .then((res) => res.ok, () => false)
    .then((ok) => {
      allowed = ok;
      answered = true;
      for (const listener of listeners) listener();
    });
}

function subscribe(listener) {
  listeners.add(listener);
  probe();
  return () => listeners.delete(listener);
}

export default function useSponsorsAccess() {
  return useSyncExternalStore(subscribe, () => allowed, () => false);
}

const accessState = () => (answered ? (allowed ? 'allowed' : 'denied') : 'unknown');

/**
 * The same answer with "not known yet" kept apart: 'unknown' | 'allowed' |
 * 'denied'. For a surface that sits above other content (the controller
 * sidebar's card), which reserves its space while 'unknown' instead of
 * pushing that content down when the answer arrives.
 */
export function useSponsorsAccessState() {
  return useSyncExternalStore(subscribe, accessState, () => 'unknown');
}

/** Unit tests only: forget the answer so the next subscriber probes again. */
export function resetSponsorsAccess() {
  allowed = false;
  answered = false;
  probing = false;
  listeners.clear();
}
