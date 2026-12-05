import { unzipSync, strFromU8 } from "fflate";
import { normalizeSaudiPhone } from "@/lib/phone";

/**
 * Reading a lead list out of a spreadsheet, in the browser.
 *
 * Runs client side so a multi-megabyte export never has to fit through the
 * server's upload limit: only the cleaned numbers are sent on. It reads .xlsx
 * itself rather than through a spreadsheet library because exports from club
 * systems often declare thousands of empty formatted columns, and the usual
 * libraries build the full grid from that declaration and freeze the tab. This
 * walks only the cells that exist.
 */

export type Cell = string | number | boolean | null;
export type Sheet = { name: string; rows: Cell[][] };

/** Far-right columns in these exports are formatting debris, never data. */
const MAX_COLUMNS = 200;
/** A header row is expected near the top; titles and filters come before it. */
const HEADER_SEARCH_ROWS = 40;

export type ImportCandidate = {
  phone: string;
  name: string | null;
  /** The most recent date on any of this number's rows, as yyyy-mm-dd. */
  lastSeen: string | null;
};

export type ImportScan = {
  sheet: string;
  /** The date columns read, most telling first; a row's date is the latest of them. */
  columns: { phone: string; name: string | null; dates: string[] };
  rowsRead: number;
  invalid: number;
  duplicatesMerged: number;
  /** One per distinct number, most recent first. */
  candidates: ImportCandidate[];
  earliest: string | null;
  latest: string | null;
};

export type ScanError = "unreadable" | "no-phone-column" | "no-numbers";

export function readSpreadsheet(bytes: Uint8Array, fileName: string): Sheet[] {
  if (/\.csv$/i.test(fileName)) {
    return [{ name: fileName, rows: parseCsv(new TextDecoder("utf-8").decode(bytes)) }];
  }
  return readXlsx(bytes);
}

export function scanForLeads(sheets: Sheet[]): ImportScan | ScanError {
  if (sheets.length === 0) return "unreadable";
  for (const sheet of sheets) {
    const found = findHeader(sheet.rows);
    if (!found) continue;
    return collect(sheet, found);
  }
  return "no-phone-column";
}

// ---------------------------------------------------------------------------
// Column detection

const norm = (v: Cell) => String(v ?? "").replace(/\s+/g, " ").trim().toLowerCase();

function isPhoneHeader(h: string) {
  return /جوال|هاتف|phone|mobile|contact number|whatsapp|واتس/.test(h);
}

function isNameHeader(h: string) {
  // "أسم المستخدم" / "user name" is the clerk who keyed the record in, not the member.
  if (/مستخدم|user|file|ملف/.test(h)) return false;
  return /(^|\s)(ا|أ)سم|الاسم|name/.test(h);
}

/** Lower is better: the date that best says how recently this person was around. */
function dateHeaderRank(h: string): number | null {
  if (/ميلاد|birth/.test(h)) return null;
  if (/إغلاق|اغلاق|closed|closing/.test(h)) return 0;
  if (/انتهاء|إنتهاء|end|expir/.test(h)) return 1;
  if (/تاريخ|date/.test(h)) return 2;
  return null;
}

type Header = { row: number; phone: number; name: number | null; dates: number[]; labels: string[] };

function findHeader(rows: Cell[][]): Header | null {
  for (let r = 0; r < Math.min(rows.length, HEADER_SEARCH_ROWS); r++) {
    const labels = rows[r].map(norm);
    const phone = labels.findIndex(isPhoneHeader);
    if (phone === -1) continue;
    const name = labels.findIndex(isNameHeader);
    // Every dated column counts, not just the best-named one: club exports often
    // leave the "closed" date empty for most rows while a creation date is
    // always filled. A row's date is the latest of them.
    const dates = labels
      .map((h, i) => ({ i, rank: dateHeaderRank(h) }))
      .filter((d): d is { i: number; rank: number } => d.rank !== null)
      .sort((a, b) => a.rank - b.rank)
      .map((d) => d.i);
    return { row: r, phone, name: name === -1 ? null : name, dates, labels: rows[r].map((v) => String(v ?? "").trim()) };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Collecting numbers

function collect(sheet: Sheet, h: Header): ImportScan | ScanError {
  const byPhone = new Map<string, ImportCandidate & { order: number }>();
  let rowsRead = 0;
  let invalid = 0;
  let duplicatesMerged = 0;
  const today = new Date().toISOString().slice(0, 10);

  for (let r = h.row + 1; r < sheet.rows.length; r++) {
    const row = sheet.rows[r];
    const raw = row[h.phone];
    if (raw === null || raw === undefined || raw === "") continue;
    // Some exports repeat the header row; it is not a person.
    if (norm(raw) === norm(h.labels[h.phone])) continue;
    rowsRead++;

    const phone = normalizeSaudiPhone(String(raw));
    if (!phone || isPlaceholder(phone)) {
      invalid++;
      continue;
    }

    const name = h.name !== null ? cleanName(row[h.name]) : null;
    const lastSeen = h.dates.reduce<string | null>((latest, i) => {
      const d = toDay(row[i]);
      // A date after today is a typo in the source system, not a recent visit.
      return d && d <= today && (!latest || d > latest) ? d : latest;
    }, null);
    const existing = byPhone.get(phone);
    if (existing) {
      duplicatesMerged++;
      if (lastSeen && (!existing.lastSeen || lastSeen > existing.lastSeen)) existing.lastSeen = lastSeen;
      if (!existing.name && name) existing.name = name;
    } else {
      byPhone.set(phone, { phone, name, lastSeen, order: byPhone.size });
    }
  }

  if (byPhone.size === 0) return "no-numbers";

  // Most recent first: those numbers are likeliest to still work, and the
  // people behind them trained most recently. Undated rows keep file order.
  const candidates = [...byPhone.values()]
    .sort((a, b) => {
      if (a.lastSeen && b.lastSeen && a.lastSeen !== b.lastSeen) return a.lastSeen < b.lastSeen ? 1 : -1;
      if (a.lastSeen && !b.lastSeen) return -1;
      if (!a.lastSeen && b.lastSeen) return 1;
      return a.order - b.order;
    })
    .map(({ phone, name, lastSeen }) => ({ phone, name, lastSeen }));

  const dates = candidates.map((c) => c.lastSeen).filter((d): d is string => d !== null).sort();
  return {
    sheet: sheet.name,
    columns: {
      phone: h.labels[h.phone],
      name: h.name !== null ? h.labels[h.name] : null,
      dates: h.dates.map((i) => h.labels[i]),
    },
    rowsRead,
    invalid,
    duplicatesMerged,
    candidates,
    earliest: dates[0] ?? null,
    latest: dates[dates.length - 1] ?? null,
  };
}

/**
 * Numbers typed in to get past a required field: 0500000123, 0555555555,
 * 0512345678. Real Saudi mobiles don't run five zeros or six of a digit.
 */
function isPlaceholder(phone: string): boolean {
  const d = phone.slice(-9);
  return /0{5}/.test(d) || /(\d)\1{5}/.test(d) || d.includes("12345678");
}

function cleanName(v: Cell): string | null {
  const s = String(v ?? "").replace(/\s+/g, " ").trim();
  return s && !/^\d+$/.test(s) ? s.slice(0, 120) : null;
}

/** Excel stores dates as days since 1899-12-30; text dates are parsed as given. */
function toDay(v: Cell): string | null {
  if (typeof v === "number" && v > 1 && v < 100000) {
    return new Date(Math.round((v - 25569) * 86_400_000)).toISOString().slice(0, 10);
  }
  if (typeof v === "string" && v.trim()) {
    const t = Date.parse(v.trim());
    return Number.isNaN(t) ? null : new Date(t).toISOString().slice(0, 10);
  }
  return null;
}

// ---------------------------------------------------------------------------
// .xlsx

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
function decodeXml(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, e: string) => {
    if (e[0] !== "#") return ENTITIES[e.toLowerCase()];
    return String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
  });
}

function textOf(xml: string): string {
  let out = "";
  for (const m of xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)) out += m[1];
  return decodeXml(out);
}

function columnIndex(ref: string): number {
  let n = 0;
  for (const ch of ref) {
    const code = ch.charCodeAt(0);
    if (code < 65 || code > 90) break;
    n = n * 26 + (code - 64);
  }
  return n - 1;
}

function readXlsx(bytes: Uint8Array): Sheet[] {
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes, {
      filter: (f) =>
        f.name === "xl/sharedStrings.xml" ||
        f.name === "xl/workbook.xml" ||
        f.name === "xl/_rels/workbook.xml.rels" ||
        /^xl\/worksheets\/[^/]+\.xml$/.test(f.name),
    });
  } catch {
    return [];
  }

  const shared: string[] = [];
  const sst = files["xl/sharedStrings.xml"];
  if (sst) {
    for (const m of strFromU8(sst).matchAll(/<si(?:\s[^>]*)?>([\s\S]*?)<\/si>|<si\s*\/>/g)) shared.push(m[1] ? textOf(m[1]) : "");
  }

  // Sheet names, in workbook order, mapped to their files through the rels.
  const targets = new Map<string, string>();
  const rels = files["xl/_rels/workbook.xml.rels"];
  if (rels) {
    for (const m of strFromU8(rels).matchAll(/<Relationship\b[^>]*>/g)) {
      const id = /\bId="([^"]+)"/.exec(m[0])?.[1];
      const target = /\bTarget="([^"]+)"/.exec(m[0])?.[1];
      if (id && target) targets.set(id, "xl/" + target.replace(/^\/?xl\//, "").replace(/^\//, ""));
    }
  }
  const order: { name: string; file: string }[] = [];
  const wb = files["xl/workbook.xml"];
  if (wb) {
    for (const m of strFromU8(wb).matchAll(/<sheet\b[^>]*>/g)) {
      const name = decodeXml(/\bname="([^"]*)"/.exec(m[0])?.[1] ?? "");
      const rid = /\br:id="([^"]+)"/.exec(m[0])?.[1];
      const file = rid ? targets.get(rid) : undefined;
      if (file && files[file]) order.push({ name, file });
    }
  }
  if (order.length === 0) {
    for (const file of Object.keys(files).filter((f) => f.startsWith("xl/worksheets/")).sort()) order.push({ name: file, file });
  }

  return order.map(({ name, file }) => ({ name, rows: parseSheet(strFromU8(files[file]), shared) }));
}

function parseSheet(xml: string, shared: string[]): Cell[][] {
  const rows: Cell[][] = [];
  for (const rm of xml.matchAll(/<row\b[^>]*?(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    const row: Cell[] = [];
    let next = 0;
    for (const cm of (rm[1] ?? "").matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = cm[1];
      const ref = /\br="([A-Z]+)\d*"/.exec(attrs)?.[1];
      const col = ref ? columnIndex(ref) : next;
      next = col + 1;
      if (col >= MAX_COLUMNS) continue;
      const body = cm[2] ?? "";
      const type = /\bt="([^"]+)"/.exec(attrs)?.[1] ?? "n";
      const v = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1];
      let value: Cell = null;
      if (type === "s") value = v !== undefined ? (shared[Number(v)] ?? null) : null;
      else if (type === "inlineStr") value = textOf(body);
      else if (type === "str" || type === "d") value = v !== undefined ? decodeXml(v) : null;
      else if (type === "b") value = v === "1";
      else if (type === "n") value = v !== undefined && v !== "" ? Number(v) : null;
      while (row.length < col) row.push(null);
      row[col] = value;
    }
    rows.push(row);
  }
  return rows;
}

// ---------------------------------------------------------------------------
// .csv

function parseCsv(text: string): Cell[][] {
  const rows: Cell[][] = [];
  let row: Cell[] = [];
  let value = "";
  let quoted = false;
  const src = text.replace(/^﻿/, "");
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') {
        value += '"';
        i++;
      } else if (c === '"') quoted = false;
      else value += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      row.push(value);
      value = "";
    } else if (c === "\n") {
      row.push(value);
      rows.push(row);
      row = [];
      value = "";
    } else if (c !== "\r") value += c;
  }
  if (value || row.length) {
    row.push(value);
    rows.push(row);
  }
  return rows;
}
