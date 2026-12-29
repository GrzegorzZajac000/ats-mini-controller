// Clean-room implementation of ADS-B / Mode S decoding, written
// from a specification built on ICAO Annex 10 Vol. IV and Doc 9871
// and textbooks. No GPL/LGPL decoder source was consulted.
// The country of an address: Annex 10 Vol. III Table 9-1 as
// public/data/icao/v1/blocks.json (sorted, disjoint [start, end, ISO2]). Fetched once, lazily (on
// the first table row, never precached), and kept in module scope; a
// failed fetch is forgotten so a later call tries again.

export const BLOCKS_URL = '/data/icao/v1/blocks.json';

let pending = null;

async function fetchBlocks() {
  const response = await fetch(BLOCKS_URL, { credentials: 'same-origin' });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

/** True for a sorted, pairwise disjoint list of [start, end, 'XX'] rows. */
export function validBlocks(rows) {
  if (!Array.isArray(rows)) return false;
  let last = -1;
  for (const r of rows) {
    if (!Array.isArray(r) || !(r[0] > last) || !(r[1] >= r[0]) || !/^[A-Z]{2}$/.test(r[2])) return false;
    last = r[1];
  }
  return true;
}

/** The block table, fetched once (`fetchJson` for tests). Resolves null when it cannot be had. */
export function loadBlocks(fetchJson = fetchBlocks) {
  if (!pending) {
    pending = Promise.resolve()
      .then(() => fetchJson(BLOCKS_URL))
      .then(rows => (validBlocks(rows) ? rows : null))
      .catch(() => null)
      .then(rows => {
        if (!rows) pending = null;
        return rows;
      });
  }
  return pending;
}

/** Tests only. */
export function resetBlocks() {
  pending = null;
}

/** The ISO 3166-1 alpha-2 code of the block holding `icao`, or null (binary search on start). */
export function countryOf(rows, icao) {
  if (!rows) return null;
  let lo = 0;
  let hi = rows.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (rows[mid][0] > icao) hi = mid - 1;
    else lo = mid + 1;
  }
  return hi >= 0 && icao <= rows[hi][1] ? rows[hi][2] : null;
}
