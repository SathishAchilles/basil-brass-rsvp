import ExcelJS from "exceljs";
import type { CellValue, RawCell, RawWorkbook, ValidationResult } from "./types";
import { validateWorkbook, type ValidateContext } from "./validation";

function toCell(v: unknown): RawCell {
  if (v === null || v === undefined) return { value: null };
  if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") return { value: v };
  if (v instanceof Date) return { value: v.toISOString() };
  if (typeof v === "object") {
    const o = v as Record<string, unknown>;
    if (typeof o.error === "string") return { value: null, error: o.error };
    if ("formula" in o || "sharedFormula" in o) {
      const r = o.result;
      if (r && typeof r === "object" && typeof (r as Record<string, unknown>).error === "string") {
        return { value: null, error: (r as Record<string, string>).error };
      }
      return toCell(r);
    }
    if (typeof o.text === "string") return { value: o.text }; // hyperlink
    if (Array.isArray(o.richText)) {
      return { value: (o.richText as { text: string }[]).map((t) => t.text).join("") };
    }
  }
  return { value: String(v) as CellValue };
}

export class FileProblem extends Error {}

/** Read an .xlsx buffer into a plain structure. Throws FileProblem for unreadable files. */
export async function readWorkbook(buf: Buffer | ArrayBuffer | Uint8Array): Promise<RawWorkbook> {
  const buffer = Buffer.isBuffer(buf) ? buf : Buffer.from(buf as ArrayBuffer);
  if (buffer.length === 0) throw new FileProblem("Invalid file: the file is empty");
  // .xlsx is a zip archive: it must start with "PK".
  if (buffer[0] !== 0x50 || buffer[1] !== 0x4b) {
    throw new FileProblem("Invalid file: this is not an .xlsx workbook (please upload an Excel .xlsx file)");
  }
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(buffer as unknown as ArrayBuffer);
  } catch {
    throw new FileProblem("Invalid file: the workbook is corrupt or could not be read as .xlsx");
  }
  const sheets = wb.worksheets.map((ws) => {
    const rows: RawCell[][] = [];
    const rowCount = ws.rowCount;
    const colCount = Math.max(ws.columnCount, 1);
    for (let r = 1; r <= rowCount; r++) {
      const row = ws.getRow(r);
      const cells: RawCell[] = [];
      for (let c = 1; c <= colCount; c++) cells.push(toCell(row.getCell(c).value));
      rows.push(cells);
    }
    return { name: ws.name, rows };
  });
  if (sheets.length === 0) throw new FileProblem("Invalid file: the workbook has no sheets");
  return { sheets };
}

/** Read + validate. Never throws: all problems come back as errors. */
export async function parseAndValidate(
  buf: Buffer | ArrayBuffer | Uint8Array,
  ctx: ValidateContext = {},
): Promise<ValidationResult> {
  try {
    const raw = await readWorkbook(buf);
    return validateWorkbook(raw, ctx);
  } catch (e) {
    const msg =
      e instanceof FileProblem
        ? e.message
        : "Invalid file: the workbook could not be read (" + (e instanceof Error ? e.message : "unknown error") + ")";
    return { ok: false, errors: [msg], warnings: [] };
  }
}
