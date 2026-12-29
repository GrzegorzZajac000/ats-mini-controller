'use client';

// App code (not a port).

import { ArrowDown, ArrowUp, ArrowUpDown } from 'lucide-react';
import { memo, useId, useMemo, useRef, useState } from 'react';
import Button from '@/ui/Button/Button';
import VisuallyHidden from '@/ui/VisuallyHidden/VisuallyHidden';
import { useLocale, useTranslations } from 'next-intl';
import cx from '@/ui/cx';
import { useSdrFormat } from '../useSdrFormat';
import { PauseNote, PauseToggle, usePausedWhileFocused } from './usePausedWhileFocused';
import { cellText, compareCells, labelOf } from './viewFormat';
import S from './DecoderTable.module.scss';

const NUMERIC = new Set(['hz', 'audioHz', 'int', 'num', 'time', 'km', 'deg']);
const NEXT_SORT = Object.freeze({ none: 'ascending', ascending: 'descending', descending: 'none' });
const NONE = Object.freeze([]);
const SORT_ICON = Object.freeze({ none: ArrowUpDown, ascending: ArrowUp, descending: ArrowDown });
// More columns than this cannot wrap inside a 320 px phone: in a narrow
// container such a table stacks each row as a labelled card (1.4.10).
const WIDE_COLUMNS = 8;
// From this many columns (ADS-B: fifteen) the table cannot fit a tablet's
// Output card either, so it stacks below 60rem too.
const VERY_WIDE_COLUMNS = 12;
/** A column with `ch` is as wide as that many digits whatever its rows hold. */
const heldWidth = col => (col.ch > 0 ? { '--cell-ch': col.ch } : undefined);

// The rows: the only part that formats, so a hidden surface (frozen rows)
// renders none of it.
const TableBody = memo(function TableBody({ columns, rows, emptyText, rowAction, onAction, actionPressed, actionColumn }) {
  const fmt = useSdrFormat();
  const t = useTranslations('SdrDecoderViews');
  const tRoot = useTranslations();
  const labels = useMemo(() => columns.map(col => labelOf(col.labelKey, tRoot, t, 'columns.')), [columns, tRoot, t]);
  if (rows.length === 0) {
    return (
      <tbody role="rowgroup">
        <tr role="row"><td role="cell" colSpan={Math.max(1, columns.length + (actionColumn ? 1 : 0))} className={S.empty}>{emptyText}</td></tr>
      </tbody>
    );
  }
  // A row's own action (a hidden setting it sets), named by the
  // action and the row's first cell ("Listen: Radio Jeden").
  const ownAction = row => {
    const a = row.action;
    if (!onAction || !a || !tRoot.has(a.labelKey)) return null;
    const action = tRoot(a.labelKey);
    const first = columns[0] ? cellText(columns[0], row.cells?.[columns[0].key], fmt, t, tRoot) : '';
    return (
      <Button
        variant="secondary"
        size="sm"
        pressed={actionPressed ? actionPressed(row) : undefined}
        aria-label={t('table.rowAction', { action, row: first })}
        onClick={() => onAction(row)}
      >
        {action}
      </Button>
    );
  };
  return (
    <tbody role="rowgroup">
      {rows.map(row => (
        <tr key={row.key} data-key={row.key} role="row" className={S.row}>
          {columns.map((col, i) => (
            <td key={col.key} role="cell" data-label={labels[i]} className={cx(S.cell, NUMERIC.has(col.kind) && S.number)} style={heldWidth(col)}>
              {cellText(col, row.cells?.[col.key], fmt, t, tRoot)}
            </td>
          ))}
          {actionColumn && (
            <td role="cell" data-label={t('table.action')} className={cx(S.cell, S.action)}>{rowAction?.(row) ?? ownAction(row)}</td>
          )}
        </tr>
      ))}
    </tbody>
  );
});

/**
 * A decoder's table: real <table> semantics, keyed rows,
 * column headers that sort (a button in each header; `aria-sort` on the
 * sorted one, none → ascending → descending → none, one column at a time).
 * It changes by itself, so it holds still while focus is inside and with
 * the Pause toggle (2.2.2), like the message list; no live region.
 *
 * Props: `columns` ({ key, labelKey, kind, valuesKey?, ch? }[]; `ch` holds
 * the column at that many digits, so a table that grows row by row (FT8's)
 * never re-divides its width; `labelKey` under
 * SdrDecoderViews.columns, or a root key such as SdrDecoderAis.columns.mmsi), `rows` ({ key, cells: { [column key]: value } }[]),
 * `labelledBy` (the id of the visible name), `emptyText?`, `rowAction?`
 * ((row) => ReactNode: drawn in a last cell under a visually
 * hidden "Action" header; null for a row without one; the table itself
 * stays generic), `onAction?` ((row) => void: a row carrying
 * `action: { key, value, labelKey }` gets one button there, named
 * "<action>: <first cell>"; rowAction wins for a row it gives a node for),
 * `actionPressed?` ((row) => boolean, that button's aria-pressed).
 *
 * The explicit table roles are on purpose: the narrow layout (more than
 * WIDE_COLUMNS columns in a container under 22rem, VERY_WIDE_COLUMNS or
 * more under 60rem) changes the rows'
 * `display`, which can drop a <table>'s native semantics; each cell's
 * `data-label` is its column's name, drawn before it there.
 */
export default function DecoderTable({ columns, rows, labelledBy, emptyText, rowAction, onAction, actionPressed }) {
  const t = useTranslations('SdrDecoderViews');
  const tRoot = useTranslations();
  const uid = useId();
  const hintId = `${uid}-hint`;
  const rootRef = useRef(null);
  const { held, inside, toggle, frozen } = usePausedWhileFocused(rootRef, rows);
  const shownRows = frozen(rows) ?? NONE;
  const [sort, setSort] = useState({ key: null, dir: 'none' });
  const cols = columns ?? NONE;
  const locale = useLocale();
  // The action column: a caller's rowAction (FT8's "Add to log"), or rows that carry their own action.
  const actionColumn = Boolean(rowAction || (onAction && shownRows.some(r => r.action)));
  const columnCount = cols.length + (actionColumn ? 1 : 0);

  const sorted = useMemo(() => {
    const col = cols.find(c => c.key === sort.key);
    if (!col || sort.dir === 'none') return shownRows;
    const sign = sort.dir === 'ascending' ? 1 : -1;
    return [...shownRows].sort((a, b) => sign * compareCells(a.cells?.[col.key], b.cells?.[col.key], locale));
  }, [shownRows, cols, sort, locale]);

  const press = key => setSort(was => {
    const dir = was.key === key ? NEXT_SORT[was.dir] : 'ascending';
    return { key: dir === 'none' ? null : key, dir };
  });

  return (
    <div className={S.root}>
      <div className={S.top}>
        <p id={hintId} className={S.hint}>{t('table.sortHint')}</p>
        <PauseToggle held={held} onToggle={toggle} />
      </div>
      <div ref={rootRef} className={S.scroll}>
        <table
          role="table"
          className={S.table}
          data-wide={columnCount > WIDE_COLUMNS ? 'true' : undefined}
          data-very-wide={columnCount >= VERY_WIDE_COLUMNS ? 'true' : undefined}
          data-held={cols.some(col => col.ch > 0) ? 'true' : undefined}
          aria-labelledby={labelledBy}
          aria-describedby={hintId}
        >
          <thead role="rowgroup">
            <tr role="row">
              {cols.map(col => {
                const dir = sort.key === col.key ? sort.dir : 'none';
                const Icon = SORT_ICON[dir];
                return (
                  <th
                    key={col.key}
                    scope="col"
                    role="columnheader"
                    className={cx(S.head, NUMERIC.has(col.kind) && S.number)}
                    style={heldWidth(col)}
                    aria-sort={dir === 'none' ? undefined : dir}
                  >
                    <button type="button" className={S.sort} onClick={() => press(col.key)}>
                      <span>{labelOf(col.labelKey, tRoot, t, 'columns.')}</span>
                      <Icon className={S.icon} aria-hidden="true" />
                    </button>
                  </th>
                );
              })}
              {actionColumn && (
                <th scope="col" role="columnheader" className={S.head}><VisuallyHidden>{t('table.action')}</VisuallyHidden></th>
              )}
            </tr>
          </thead>
          <TableBody
            columns={cols}
            rows={sorted}
            emptyText={emptyText ?? t('table.empty')}
            rowAction={rowAction}
            onAction={onAction}
            actionPressed={actionPressed}
            actionColumn={actionColumn}
          />
        </table>
      </div>
      <PauseNote held={held} inside={inside} className={S.note} />
    </div>
  );
}
