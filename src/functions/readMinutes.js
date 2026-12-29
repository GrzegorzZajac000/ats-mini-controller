// Reading time of an article made of content blocks, at ~200 words a minute
// (the usual figure for technical text), never less than one minute.
const WORDS_PER_MINUTE = 200;

function textOf(block) {
  switch (block.type) {
    case 'ul':
    case 'ol':
      return block.items.join(' ');
    case 'dl':
      return block.items.map(item => `${item.term} ${item.desc}`).join(' ');
    case 'table':
      return [...block.columns, ...block.rows.flat()].join(' ');
    default:
      return block.text ?? '';
  }
}

export default function readMinutes(blocks = []) {
  const words = blocks.map(textOf).join(' ').split(/\s+/).filter(Boolean).length;
  return Math.max(1, Math.round(words / WORDS_PER_MINUTE));
}
