import normalize from './normalize';

// How well an item matches, best first. Every word of the query must match
// somewhere (title or keywords); the score is the best of how it matched.
const EXACT = 100;
const PREFIX = 80;
const WORD = 60;
const SUBSTRING = 40;
const KEYWORD = 20;

/**
 * An item prepared for ranking: its normalized title and keywords, computed
 * once (a 10 000-station list is prepared when it arrives, not per keystroke).
 */
export function prepare(item) {
  const title = normalize(item.title);
  return {
    item,
    title,
    titleWords: title.split(' '),
    keywords: normalize([item.subtitle, ...(item.keywords ?? [])].filter(Boolean).join(' ')),
  };
}

function scoreWord(prepared, word) {
  const { title, titleWords, keywords } = prepared;
  if (title.startsWith(word)) return PREFIX;
  if (titleWords.some(w => w.startsWith(word))) return WORD;
  if (title.includes(word)) return SUBSTRING;
  if (keywords.includes(word)) return KEYWORD;
  return 0;
}

/** 0 when the item does not match; higher is better. */
export function score(prepared, query) {
  const q = normalize(query);
  if (!q) return 0;
  if (prepared.title === q) return EXACT;
  const words = q.split(' ');
  let total = 0;
  for (const word of words) {
    const s = scoreWord(prepared, word);
    if (!s) return 0;
    total += s;
  }
  // A whole-phrase prefix outranks the same words matched apart.
  if (words.length > 1 && prepared.title.startsWith(q)) total += PREFIX;
  return total / words.length + (words.length > 1 && prepared.title.includes(q) ? SUBSTRING : 0);
}

/**
 * The `limit` best matches of `query` among prepared items, best first; ties
 * keep the source order (which carries each source's own sense of priority).
 */
export function rank(preparedItems, query, limit = Infinity) {
  const hits = [];
  for (let i = 0; i < preparedItems.length; i++) {
    const s = score(preparedItems[i], query);
    if (s > 0) hits.push({ s, i });
  }
  hits.sort((a, b) => b.s - a.s || a.i - b.i);
  return hits.slice(0, limit).map(hit => preparedItems[hit.i].item);
}
