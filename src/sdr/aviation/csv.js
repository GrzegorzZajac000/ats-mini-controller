// App code (not a port).
//
// An RFC 4180 CSV reader for the OurAirports files: quoted fields with
// commas, doubled quotes and line breaks, CRLF or LF, empty fields, a
// leading byte-order mark. Blank lines are skipped. Plain Node, no imports.

/**
 * @param {string} text
 * @returns {string[][]} rows of fields
 */
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  let fieldStarted = false;
  // A quote opens a quoted field only as the field's first character;
  // anywhere else (5'6", a"b) it is a literal character.
  let atFieldStart = true;
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  const n = text.length;
  const endRow = () => {
    if (fieldStarted || row.length > 0) {
      row.push(field);
      rows.push(row);
    }
    row = [];
    field = '';
    fieldStarted = false;
    atFieldStart = true;
  };
  while (i < n) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i += 2; continue; }
        quoted = false;
        i += 1;
        continue;
      }
      field += c;
      i += 1;
      continue;
    }
    if (c === '"' && atFieldStart) { quoted = true; fieldStarted = true; atFieldStart = false; i += 1; continue; }
    if (c === ',') { row.push(field); field = ''; fieldStarted = true; atFieldStart = true; i += 1; continue; }
    if (c === '\r' || c === '\n') {
      endRow();
      i += c === '\r' && text[i + 1] === '\n' ? 2 : 1;
      continue;
    }
    field += c;
    fieldStarted = true;
    atFieldStart = false;
    i += 1;
  }
  if (quoted) throw new Error('CSV: a quoted field is not closed by a quote');
  endRow();
  return rows;
}

/**
 * Rows as objects keyed by the first row; missing trailing fields read ''.
 * @param {string} text
 * @returns {Record<string, string>[]}
 */
export function parseCsvObjects(text) {
  const [header, ...rows] = parseCsv(text);
  if (!header) return [];
  return rows.map(fields => {
    const out = {};
    for (let k = 0; k < header.length; k += 1) out[header[k]] = fields[k] ?? '';
    return out;
  });
}
