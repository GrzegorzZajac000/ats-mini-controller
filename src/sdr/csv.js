// App code (not a port).
// The CSV cell rules of the SDR exports (the scan hits, the decoders). The
// logbook's cell rule (src/functions/logbookExport.js: quote a cell holding
// a quote, a comma or a line break), and for TEXT cells a formula guard: a
// value a spreadsheet would run as a formula (=, +, -, @, a tab or a
// carriage return first) gets a leading apostrophe. Never on the numbers: a
// level is negative and stays a number.

export function csvCell(value) {
  const s = String(value ?? '');
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function csvText(value) {
  const s = String(value ?? '');
  return csvCell(/^[=+\-@\t\r]/.test(s) ? `'${s}` : s);
}
