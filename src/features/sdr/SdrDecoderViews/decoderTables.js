// App code (not a port).
// The TETRA cell table in the table view's shape. The decoder's
// snapshot keeps its pinned shape (string columns, flat rows); the table
// view takes { key, labelKey, kind } columns and { key, cells } rows, as
// every other decoder ships them. tableViewOf maps the one to the other;
// any other decoder passes through untouched.
const tcol = (key, kind, extra) => Object.freeze({ key, labelKey: `SdrDecoderTetra.columns.${key}`, kind, ...extra });

/**
 * The pinned cell-table columns with their copy keys and cell kinds.
 * The raw carrier elements gave way to the downlink and uplink
 * main-carrier frequencies (TS 100 392-15 tables); a null (reserved
 * band or duplex value) shows as the table's empty cell.
 */
export const TETRA_TABLE_COLUMNS = Object.freeze([
  tcol('mcc', 'int'),
  tcol('mnc', 'int'),
  tcol('la', 'int'),
  tcol('downlink', 'hz'),
  tcol('uplink', 'hz'),
  tcol('encClass', 'text', { valuesKey: 'SdrDecoderTetra.encClasses' }),
  tcol('lastAtMs', 'time'),
  tcol('count', 'int'),
]);

const CELL_KEYS = Object.freeze(['mcc', 'mnc', 'la', 'downlink', 'uplink', 'encClass', 'lastAtMs', 'count']);

/**
 * A decoder table snapshot in the table view's shape ({ columns, rows }).
 * Passes anything that is not the TETRA string-column shape straight
 * through, never throws on array-likes, and freezes what it builds.
 */
export function tableViewOf(decoderId, table) {
  if (!table || !Array.isArray(table.columns) || !Array.isArray(table.rows)) return table;
  if (decoderId !== 'tetra') return table;
  if (table.columns.length === 0 || typeof table.columns[0] === 'object') return table;
  return Object.freeze({
    columns: TETRA_TABLE_COLUMNS,
    rows: Object.freeze(table.rows.map(row => {
      const cells = {};
      for (const key of CELL_KEYS) cells[key] = row?.[key] ?? null;
      return Object.freeze({ key: row?.key ?? '', cells: Object.freeze(cells) });
    })),
  });
}
