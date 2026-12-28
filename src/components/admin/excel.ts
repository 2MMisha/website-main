// Excel files. Every text cell is typed as a string, never as a formula.
import writeXlsxFile from 'write-excel-file/browser';

export type Cell = string | number | null | undefined;
export interface SheetSpec { name: string; head: [string, number][]; rows: Cell[][] }

/** A leading apostrophe keeps "=…" from turning into a formula if the text is copied or saved as CSV. */
export const safe = (s: string) => (/^[=+\-@\t\r]/.test(s) && !/^\+\d+$/.test(s) ? `'${s}` : s);

export function excel(file: string, sheets: SheetSpec[]) {
  return writeXlsxFile(sheets.map((s) => ({
    sheet: s.name,
    stickyRowsCount: 1,
    columns: s.head.map(([, width]) => ({ width })),
    data: [
      s.head.map(([value]) => ({ value, type: String, fontWeight: 'bold' as const, backgroundColor: '#ffe500' })),
      ...s.rows.map((r) => r.map((v) => (v == null || v === '' ? null : typeof v === 'number' ? { value: v, type: Number } : { value: safe(v), type: String }))),
    ],
  }))).toFile(file);
}
