// Digitory's "Discount Report" CSV -> the orders the reconcile checks (lib/reconcile.ts). The same rules as the admin
// page's readDiscountReport (public/admin/app.js), which reads an uploaded file in the browser; the nightly fetch
// (lib/reconRuns.ts) reads the file here instead. One difference: a day with no orders is a normal day here.
//
// The file: a title line ("Discount Report,Toit,,From : 28-Dec-2026  To : 28-Dec-2026,,Generated On : ..."), the
// header row (Order Number, Date, Time, Employee Name, ..., Discount Amount, Discount Reason, Discount Comment, ...),
// an "Open Discount" summary line, then one line per order (Order Number filled in) with its item lines and a
// "Total Tax" line under it (Order Number empty), and a closing "Total" line. Only the order lines count.
import type { ReportInput, ReportOrder } from "./reconcile";

/** CSV text -> rows of cells (quoted cells may hold commas, quotes ("") and line breaks). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  const src = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"' && cell === "") quoted = true; // RFC 4180, like the admin page's CSV reader
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      row.push(cell); rows.push(row); row = []; cell = "";
    } else cell += c;
  }
  if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

const reportNumber = (v: unknown) => {
  const s = String(v ?? "").replace(/,/g, "").trim();
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
};

/** The report's period, outlet and order lines. Throws (plain words) when the file isn't Digitory's Discount Report. */
export function parseDiscountReportCsv(csv: string): ReportInput {
  const rows = parseCsv(csv);
  const text = (v: unknown) => String(v ?? "").trim();
  const headerAt = rows.findIndex((r) => text(r[0]).toLowerCase() === "order number");
  if (headerAt < 0) throw new Error('This isn\'t Digitory\'s Discount Report: no row starts with "Order Number".');
  const header = rows[headerAt].map((h) => text(h).toLowerCase());
  const col = (name: string) => header.indexOf(name);
  const missingColumns = ["order number", "date", "discount amount", "discount comment"].filter((n) => col(n) < 0);
  if (missingColumns.length) throw new Error(`The report is missing these columns: ${missingColumns.join(", ")}.`);
  const cell = (r: string[], name: string) => (col(name) >= 0 ? text(r[col(name)]) : "");

  const titleCells = rows.slice(0, headerAt).flat().map(text).filter(Boolean);
  const period = titleCells.join(" ").match(/From\s*:\s*(\d{1,2}-[A-Za-z]{3}-\d{4})\s*To\s*:\s*(\d{1,2}-[A-Za-z]{3}-\d{4})/i);
  const outlet = titleCells.find((c) => !/discount report|from\s*:|generated on/i.test(c)) || null;

  const orders: ReportOrder[] = [];
  for (const r of rows.slice(headerAt + 1)) {
    const orderNo = cell(r, "order number");
    if (!/^\d+$/.test(orderNo)) continue; // item lines, "Total Tax", the "Open Discount" summary and the "Total" line
    orders.push({
      orderNo,
      date: cell(r, "date") || undefined,
      time: cell(r, "time") || undefined,
      cashier: cell(r, "employee name") || undefined,
      discountName: cell(r, "discount name") || undefined,
      discountAmount: reportNumber(r[col("discount amount")]),
      totalSales: col("total sales") >= 0 ? reportNumber(r[col("total sales")]) : null,
      discountReason: cell(r, "discount reason") || undefined,
      comment: cell(r, "discount comment") || undefined,
    });
  }
  return { from: period?.[1], to: period?.[2], outlet: outlet || undefined, orders };
}
