// Which product suits which part of the spectrum, for the affiliate card the
// /recently-heard feed places every FEED_GEAR_INTERVAL rows.
//
// HAND-CURATED BY EXACT productId, exactly like src/content/gear.js and for the
// same reason: AliExpress keyword search has poor
// relevance for niche terms, so nothing here is ever populated from a query.
// Every id below must be RENDERED AS A CARD on some gear page — that is, named
// in a `{ type:'products', ids:[…] }` block of that entry's body, which is what
// puts the `#product-<id>` anchor the feed card links to on the page. Merely
// appearing in GEAR_ITEMS[].products is not enough. Pinned by assertions in
// scripts/test-logbook.mjs against BOTH catalogues, en and pl (`src/content`
// ships two, and the bare `GEAR_ITEMS` export is the English one — checking
// only that would leave a Polish-only rename shipping a dead card to Polish
// readers). Without those, a product renamed out of a body block would silently
// stop rendering a card and nothing would say so.
//
// Selection is CONTEXTUAL, not a rotation: a reader looking at a screen of 49 m
// loggings is a reader thinking about a shortwave antenna, and one looking at a
// screen of FM is not — a counterpoise is a low-band trick and would be the
// wrong recommendation there.
//
// NO IMPORTS, deliberately. This module is loaded three ways — by a server
// component (`@/content/feedGear`), by a client component, and by plain node
// (scripts/test-logbook.mjs, which needs relative specifiers with explicit
// extensions) — so it stays a leaf with nothing to resolve.

// MUST STAY SORTED ASCENDING BY maxHz. pickFeedProduct takes the FIRST bucket
// whose ceiling the frequency is under (`<=`, so a frequency exactly ON a
// ceiling belongs to that bucket — pinned by an assertion), so an out-of-order
// table would silently shadow every later bucket. Also pinned rather than
// trusted.
//
// THE TWO CEILINGS ARE A THIRD COPY of numbers that already exist in
// src/const/bands.js (VHF 64–108 MHz, ALL 150 kHz–30 MHz) and in
// src/functions/heardValidation.js's accept range. They are NOT shared, and the
// reason is the test this branch already applies to RETENTION_MS and
// SEEK_THRESHOLDS — share when drift is silent AND harmful. Here drift is
// neither: these are the boundaries of an EDITORIAL recommendation ("which
// antenna suits this band"), not of what the radio tunes or the API accepts, so
// a widened VHF range upstream should not automatically re-aim a product
// recommendation. What drift costs is a window above 108 MHz getting no card,
// which is the deliberate no-recommendation outcome, not a wrong one. Written
// down so the next reader does not have to re-derive it.
export const FEED_GEAR_BY_BAND = [
  // LW / MW / SW. Both ids live on the `antennas` page: the 9:1 unun + longwire
  // is the classic cheap outdoor HF upgrade, and the counterpoise is the
  // cheapest real one on that page. Both answer the question a weak shortwave
  // row raises.
  { maxHz: 30_000_000, productIds: ['1005006546131583', '1005012053026120'] },
  // FM / VHF, where a longer resonant whip is the upgrade that actually helps.
  // One id, not two: the catalogue has no second VHF-specific antenna, and the
  // plan's instruction was to drop a bucket rather than invent an id — the same
  // rule applies to padding a bucket with a product that does not belong in it.
  { maxHz: 108_000_000, productIds: ['1005012017197051'] },
];

// One card per this many rows. Ten keeps the placement clearly editorial rather
// than an ad break; the project's own research is unambiguous that in-feed
// native placements work and repeated banners do not.
export const FEED_GEAR_INTERVAL = 10;

/**
 * Choose the product for the card that sits at `startIndex` in the feed.
 *
 * The band comes from the MEDIAN frequency of the FEED_GEAR_INTERVAL rows
 * immediately BEFORE the card — the rows the reader has just scrolled past.
 * Median rather than mean or first: one FM logging in a screen of shortwave
 * must not move the recommendation, and an average of 6 MHz and 100 MHz lands
 * on a band nobody was reading.
 *
 * FOR AN EVEN-LENGTH WINDOW THIS IS THE UPPER OF THE TWO MIDDLE VALUES, so an
 * exact 5-shortwave / 5-FM screen ties toward the HIGHER band and shows the FM
 * whip. That is a real, reachable case — the 30 MHz boundary sits precisely
 * between those two middle ranks — and it is stated here rather than waved
 * away because an earlier draft of this comment claimed "no bucket boundary
 * sits between realistic neighbours", which is false exactly where it was
 * reassuring. The tie has no objectively right answer (a 50/50 screen has no
 * band); what matters is that the convention is written down and pinned by an
 * assertion, so changing it is a decision rather than an accident.
 *
 * DEVIATION FROM THE PLAN'S SNIPPET, and it fixes a real defect: the plan
 * indexes the bucket with `startIndex % productIds.length`. Cards only ever sit
 * at multiples of FEED_GEAR_INTERVAL, so with an interval of 10 and a two-id
 * bucket that expression is 10%2, 20%2, 30%2 … = 0 every time, and the second
 * product could never appear. The ordinal (which card this is, not which row)
 * alternates as intended and is equally deterministic: the same feed position
 * always shows the same product, so scrolling back does not shuffle the page.
 *
 * @param {Array<{freqHz: number}>} entries the rows the card is placed among
 * @param {number} startIndex how many rows precede the card
 * @returns {string|null} a productId, or null when no bucket applies
 */
export function pickFeedProduct(entries, startIndex) {
  if (!Array.isArray(entries)) return null;
  if (!Number.isFinite(startIndex) || startIndex <= 0) return null;

  // The feed is external data, so a non-finite freqHz is possible. Dropping it
  // before the sort matters: NaN makes a numeric comparator inconsistent, which
  // leaves the "median" at an arbitrary rank rather than merely a wrong one.
  const window = entries
    .slice(Math.max(0, startIndex - FEED_GEAR_INTERVAL), startIndex)
    .map(entry => entry?.freqHz)
    .filter(hz => Number.isFinite(hz))
    .sort((a, b) => a - b);
  if (!window.length) return null;

  const median = window[Math.floor(window.length / 2)];
  const bucket = FEED_GEAR_BY_BAND.find(b => median <= b.maxHz);
  // No card above the top bucket rather than a fallback one: there is no
  // product in this catalogue for a band nobody is listening to on this radio,
  // and a wrong recommendation is worse than none.
  if (!bucket) return null;

  const ordinal = Math.floor(startIndex / FEED_GEAR_INTERVAL);
  return bucket.productIds[ordinal % bucket.productIds.length];
}
