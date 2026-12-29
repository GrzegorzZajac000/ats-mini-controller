// App code (not a port).
// The CelesTrak GP query by catalogue number in TLE format (CelesTrak "GP
// data formats" and usage policy).
// Loaded only by SdrService.fetchDecoderTle, on a
// press. The request carries the catalogue numbers and nothing else: no
// credentials, no referrer, no custom header (a simple CORS GET), and a
// redirect is an error (CelesTrak counts a 301 against the caller).

export const CELESTRAK_GP = 'https://celestrak.org/NORAD/elements/gp.php';
/** The most text taken from all the answers together. */
const TLE_FETCH_MAX_BYTES = 16 * 1024;
/** CelesTrak updates GP data once every 2 hours: ask a set no more often. */
const TLE_FETCH_INTERVAL_MS = 2 * 3_600_000;
/** The default set when no TLE is stored: METEOR-M2 3 (NORAD 57166). */
// Only catalogue numbers confirmed from public sources; METEOR-M2 4 joins once a public source names its number.
export const METEOR_CATALOGUE = Object.freeze([57166]);
/** The TLE format holds 5-digit catalogue numbers only; at most 8 sets (tleText.js). */
const MAX_NUMBERS = 8;

const INIT = { method: 'GET', credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error' };

/** The catalogue numbers as a sorted list, or null when any is not a 1 … 99999 integer (or there are none, or too many). */
function catalogueSet(numbers) {
  if (!Array.isArray(numbers) || numbers.length === 0 || numbers.length > MAX_NUMBERS) return null;
  if (!numbers.every(n => Number.isInteger(n) && n > 0 && n < 100_000)) return null;
  return [...new Set(numbers)].sort((a, b) => a - b);
}

/** Read a body up to `room` characters (the TLE format is ASCII); null past it. */
async function readCapped(res, room) {
  const reader = res.body?.getReader?.();
  if (!reader) {
    const text = await res.text();
    return text.length > room ? null : text;
  }
  const dec = new TextDecoder();
  let text = '';
  for (let r; !(r = await reader.read()).done;) {
    text += dec.decode(r.value, { stream: true });
    if (text.length > room) {
      reader.cancel().catch(() => {});
      return null;
    }
  }
  return text + dec.decode();
}

/**
 * One GET per catalogue number of `list` (catalogueSet's), in order; the
 * first answer other than 200 ends it (no retry, the rest are not asked).
 * @returns {Promise<{ ok: true, text: string } | { ok: false, reason: 'network'|'status'|'tooLong', status?: number }>}
 */
export async function fetchTleText(list) {
  const texts = [];
  let room = TLE_FETCH_MAX_BYTES;
  for (const n of list) {
    let text;
    try {
      const res = await fetch(`${CELESTRAK_GP}?CATNR=${n}&FORMAT=TLE`, { ...INIT });
      if (res.status !== 200) return { ok: false, reason: 'status', status: res.status };
      text = await readCapped(res, room);
    } catch {
      return { ok: false, reason: 'network' };
    }
    if (text === null) return { ok: false, reason: 'tooLong' };
    room -= text.length;
    texts.push(text.trim());
  }
  return { ok: true, text: texts.join('\n') };
}

/**
 * SdrService.fetchDecoderTle's body (here, so it rides this lazy chunk):
 * the set is `catalogue`, else the catalogue numbers of the stored TLE,
 * else METEOR_CATALOGUE; a set asked within TLE_FETCH_INTERVAL_MS (an HTTP
 * answer of any status counts, a network failure does not) is `recent`
 * with `nextAtMs`; a good text is stored through setDecoderTle with
 * `fetched: { set, at }`.
 */
export async function fetchForService(service, { catalogue } = {}) {
  const stored = service.decoderPrefs.tle;
  const fromText = stored ? [...stored.text.matchAll(/^1 (\d{5})/gm)].map(m => Number(m[1])) : [];
  const list = catalogueSet(catalogue ?? (fromText.length ? fromText : METEOR_CATALOGUE));
  if (!list) return { ok: false, reason: 'catalogue' };
  const set = list.join(',');
  const times = (service.tleFetchLast ||= new Map());
  const lastAt = Math.max(times.get(set) ?? -Infinity, stored?.fetched?.set === set ? Date.parse(stored.fetched.at) : -Infinity);
  const now = Date.now();
  const nextAtMs = lastAt + TLE_FETCH_INTERVAL_MS;
  if (now < nextAtMs) return { ok: false, reason: 'recent', nextAtMs };
  const res = await fetchTleText(list);
  if (res.reason !== 'network') times.set(set, now);
  return res.ok ? service.setDecoderTle(res.text, { set, at: new Date(now).toISOString() }) : res;
}
