/** Blob downloads (iframe sandbox allows `allow-downloads`) and RFC 4180 CSV with injection protection. */

export type CsvCell = string | number | boolean | null | undefined;

/** OWASP CSV-injection: a cell that a spreadsheet could read as a formula is prefixed with `'`. */
const FORMULA_PREFIX = /^[=+\-@\t\r]/;

function csvCell(cell: CsvCell): string {
  let text: string;
  if (cell === null || cell === undefined) text = '';
  else if (typeof cell === 'number') text = Number.isFinite(cell) ? String(cell) : '';
  else if (typeof cell === 'boolean') text = cell ? 'true' : 'false';
  else text = FORMULA_PREFIX.test(cell) ? `'${cell}` : cell;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/**
 * Serialises rows to CSV (CRLF line ends, no trailing newline). Numbers/booleans are written verbatim (they
 * cannot carry formulas); strings starting with `= + - @ TAB CR` get a leading `'`, so a round trip is exact
 * except for those neutralised cells.
 */
export function toCsv(rows: readonly (readonly CsvCell[])[]): string {
  return rows.map((row) => row.map(csvCell).join(',')).join('\r\n');
}

/** Safe file name: letters, digits, dot, dash, underscore. */
export function safeFileName(name: string): string {
  const cleaned = name
    .trim()
    .replace(/[^\w.-]+/g, '_')
    .replace(/^\.+/, '');
  return cleaned.length > 0 ? cleaned.slice(0, 120) : 'download';
}

export function downloadBlob(fileName: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = safeFileName(fileName);
  a.rel = 'noopener';
  a.className = 'hs-offscreen';
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Give the browser time to start the download before releasing the blob.
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 10_000);
}

/** UTF-8 BOM so Excel opens non-ASCII text correctly. */
export function downloadCsv(fileName: string, rows: readonly (readonly CsvCell[])[]): void {
  downloadBlob(fileName, new Blob(['\uFEFF', toCsv(rows)], { type: 'text/csv;charset=utf-8' }));
}

export function downloadJson(fileName: string, value: unknown): void {
  downloadBlob(fileName, new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' }));
}
