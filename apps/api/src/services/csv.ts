type Cell = string | number | boolean | Date | null | undefined;

/**
 * RFC 4180 CSV. Cells starting with = + - @ (or tab/CR) are prefixed with a
 * quote so spreadsheet apps don't evaluate them as formulas (CSV injection).
 */
export function csvCell(v: Cell): string {
  if (v == null) return "";
  let s = v instanceof Date ? v.toISOString() : String(v);
  if (/^[=+\-@\t\r]/.test(s) && typeof v === "string") s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(header: string[], rows: Cell[][]): string {
  return [header, ...rows].map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}
