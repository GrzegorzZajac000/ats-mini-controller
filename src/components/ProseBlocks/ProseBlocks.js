import { Link } from '@/i18n/navigation';
import S from './ProseBlocks.module.scss';

// Minimal inline formatter for trusted (authored) content. Supports **bold**,
// `code`, and [label](url). Internal links (starting with "/") use next/link;
// everything else is an external anchor. Content is authored in src/content/*
// — not user input — so a small regex tokenizer is enough.
const INLINE = /\[([^\]]+)\]\(([^)]+)\)|\*\*([^*]+)\*\*|`([^`]+)`/g;

// `External` (optional) renders an off-site link instead of the plain
// target="_blank" anchor: the redesign passes its ExternalLink primitive, which
// also says "opens in a new tab" to screen readers.
export function renderInline(text, keyPrefix, { External } = {}) {
  const nodes = [];
  let last = 0;
  let i = 0;
  let m;
  INLINE.lastIndex = 0;
  while ((m = INLINE.exec(text)) !== null) {
    if (m.index > last) nodes.push(text.slice(last, m.index));
    const key = `${keyPrefix}-${i}`;
    if (m[1] !== undefined) {
      const label = m[1];
      const href = m[2];
      if (href.startsWith('/')) {
        nodes.push(
          <Link key={key} href={href}>
            {label}
          </Link>
        );
      } else if (href.startsWith('mailto:')) {
        // A mail link opens the mail client; target="_blank" would only leave
        // an empty tab behind.
        nodes.push(
          <a key={key} href={href}>
            {label}
          </a>
        );
      } else if (External) {
        nodes.push(<External key={key} href={href}>{label}</External>);
      } else {
        nodes.push(
          <a key={key} href={href} target="_blank" rel="noopener noreferrer">
            {label}
          </a>
        );
      }
    } else if (m[3] !== undefined) {
      nodes.push(<strong key={key}>{m[3]}</strong>);
    } else if (m[4] !== undefined) {
      nodes.push(<code key={key}>{m[4]}</code>);
    }
    last = m.index + m[0].length;
    i += 1;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

export function renderBlock(block, idx) {
  const key = `b${idx}`;
  switch (block.type) {
    case 'h2':
      // Optional `id` makes the heading an anchor target (e.g. a deep link
      // from elsewhere in the app scrolling straight to this section).
      return <h2 key={key} id={block.id}>{renderInline(block.text, key)}</h2>;
    case 'h3':
      return <h3 key={key} id={block.id}>{renderInline(block.text, key)}</h3>;
    case 'p':
      return <p key={key}>{renderInline(block.text, key)}</p>;
    case 'note':
      return (
        <p key={key} className={S.note}>
          {renderInline(block.text, key)}
        </p>
      );
    case 'ul':
      return (
        <ul key={key}>
          {block.items.map((item, j) => (
            <li key={`${key}-${j}`}>{renderInline(item, `${key}-${j}`)}</li>
          ))}
        </ul>
      );
    case 'ol':
      return (
        <ol key={key}>
          {block.items.map((item, j) => (
            <li key={`${key}-${j}`}>{renderInline(item, `${key}-${j}`)}</li>
          ))}
        </ol>
      );
    case 'dl':
      return (
        <dl key={key}>
          {block.items.map((item, j) => (
            <div key={`${key}-${j}`} className={S.dlRow}>
              <dt>{renderInline(item.term, `${key}-${j}-t`)}</dt>
              <dd>{renderInline(item.desc, `${key}-${j}-d`)}</dd>
            </div>
          ))}
        </dl>
      );
    case 'table':
      return (
        // The wrapper scrolls horizontally on narrow screens, so it needs to be
        // focusable or a keyboard user cannot reach the off-screen columns
        // (WCAG 2.2 SC 2.1.1). The global :focus-visible ring makes the stop
        // visible; no role/name is added, since these tables have no caption.
        <div key={key} className={S.tableWrap} tabIndex={0}>
          <table>
            <thead>
              <tr>
                {block.columns.map((c, j) => (
                  <th key={`${key}-h${j}`}>{renderInline(c, `${key}-h${j}`)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, r) => (
                <tr key={`${key}-r${r}`}>
                  {row.map((cell, c) => (
                    <td key={`${key}-r${r}-c${c}`}>{renderInline(cell, `${key}-r${r}-c${c}`)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    default:
      return null;
  }
}

export const proseClassName = S.body;
