// A heading's anchor id, from its text: lower case, no diacritics, words
// joined by hyphens ("OSPI or QSPI: telling them apart" →
// "ospi-or-qspi-telling-them-apart"). One function for the article's
// headings, its table of contents and the search index, so the three always
// agree. Relative import only: the search-index generator runs under Node.

const INLINE_MARKUP = /\[([^\]]+)\]\([^)]+\)|\*\*([^*]+)\*\*|`([^`]+)`/g;

export function headingId(text) {
  const plain = String(text ?? '').replace(INLINE_MARKUP, (_, a, b, c) => a ?? b ?? c);
  const slug = plain
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/ł/g, 'l')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || 'section';
}

/**
 * Gives every h2 block without an id one derived from its text (unique within
 * the list), and returns the blocks plus the table of contents they make:
 * [{ id, text }]. Authored ids are kept as they are.
 */
export function withHeadingIds(blocks) {
  const used = new Map();
  const toc = [];
  const out = (blocks ?? []).map(block => {
    if (block.type !== 'h2') return block;
    let id = block.id ?? headingId(block.text);
    const n = used.get(id) ?? 0;
    used.set(id, n + 1);
    if (n > 0 && !block.id) id = `${id}-${n + 1}`;
    toc.push({ id, text: block.text.replace(INLINE_MARKUP, (_, a, b, c) => a ?? b ?? c) });
    return block.id === id ? block : { ...block, id };
  });
  return { blocks: out, toc };
}
