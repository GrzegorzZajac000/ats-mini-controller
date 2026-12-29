// Which RTL-SDR features get used: `feature_use` with `sdr_<name>`, once per
// page load per feature (the set lasts until the page is reloaded). The name is a fixed word from the call site or a
// decoder's registry id, and it must still look like a slug: anything else
// (text, a path, a frequency) is dropped, never sent. Light on purpose: it
// imports only track.js, so the SDR engine may call it and analytics never
// reaches the engine.
import { analyticsActive, track } from './track';

const SLUG = /^[a-z][a-zA-Z0-9_]{0,39}$/;

let used = new Set();

export function trackSdrFeature(name) {
  if (typeof name !== 'string' || !SLUG.test(name) || used.has(name)) return;
  // Without consent nothing is sent and nothing is remembered, so the first
  // use after consent still counts.
  if (!analyticsActive()) return;
  used.add(name);
  track('feature_use', { feature: `sdr_${name}` });
}

/** Unit tests only. */
export function resetSdrFeaturesForTests() {
  used = new Set();
}
