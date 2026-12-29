import { Info } from 'lucide-react';
import { renderInline } from '@/components/ProseBlocks/ProseBlocks';
import ExternalLink from '@/ui/ExternalLink/ExternalLink';
import cx from '@/ui/cx';
import S from './Prose.module.scss';

const inline = (text, key) => renderInline(text, key, { External: ExternalLink });

function renderBlock(block, i) {
  const key = `b${i}`;
  switch (block.type) {
    case 'h2':
      return <h2 key={key} id={block.id} className={S.h2}>{inline(block.text, key)}</h2>;
    case 'h3':
      return <h3 key={key} id={block.id} className={S.h3}>{inline(block.text, key)}</h3>;
    case 'p':
      return <p key={key}>{inline(block.text, key)}</p>;
    case 'note':
      // Note (aside, role=note): an icon, the text, a warning edge.
      return (
        <aside key={key} role="note" className={S.note}>
          <Info className={S.noteIcon} aria-hidden="true" />
          <p>{inline(block.text, key)}</p>
        </aside>
      );
    case 'ul':
    case 'ol': {
      const List = block.type;
      return (
        <List key={key} className={S.list}>
          {block.items.map((item, j) => <li key={j}>{inline(item, `${key}-${j}`)}</li>)}
        </List>
      );
    }
    case 'dl':
      return (
        <dl key={key} className={S.dl}>
          {block.items.map((item, j) => (
            <div key={j} className={S.dlRow}>
              <dt>{inline(item.term, `${key}-${j}-t`)}</dt>
              <dd>{inline(item.desc, `${key}-${j}-d`)}</dd>
            </div>
          ))}
        </dl>
      );
    case 'image':
      // A screenshot of the app (scripts: e2e/specs/content/app-shots.spec.mjs).
      // Plain <img>: a static file, already sized and compressed.
      return (
        <figure key={key} className={S.figure}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={block.src} alt={block.alt} width={block.width} height={block.height} loading="lazy" decoding="async" />
          <figcaption>{inline(block.caption, key)}</figcaption>
        </figure>
      );
    case 'table':
      // Scrolls sideways on narrow screens, so it takes focus: a keyboard
      // user must be able to reach the columns off screen (WCAG 2.1.1).
      return (
        <div key={key} className={S.tableWrap} tabIndex={0}>
          <table className={S.table}>
            <thead>
              <tr>{block.columns.map((c, j) => <th key={j} scope="col">{inline(c, `${key}-h${j}`)}</th>)}</tr>
            </thead>
            <tbody>
              {block.rows.map((row, r) => (
                <tr key={r}>{row.map((cell, c) => <td key={c}>{inline(cell, `${key}-r${r}-c${c}`)}</td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    default:
      return null;
  }
}

/**
 * Article text from src/content blocks (Body/Large,
 * H2 24/32, notes, tables, definition lists). Server component; h2 ids come
 * from withHeadingIds so the table of contents can point at them.
 */
export default function Prose({ blocks, lang, className }) {
  return (
    <div className={cx(S.prose, className)} lang={lang}>
      {blocks.map(renderBlock)}
    </div>
  );
}

export { inline as renderProseInline };
