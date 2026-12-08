import { parse as parseCsv } from 'csv-parse/sync';
import ExcelJS from 'exceljs';

/** Parse an uploaded CSV / TSV / XLSX buffer into { headers, rows: [{header: value}] }. */
export async function parseSpreadsheet(buffer, filename = '') {
  const ext = filename.toLowerCase().split('.').pop();
  let matrix;
  if (ext === 'xlsx' || ext === 'xlsm' || isZip(buffer)) {
    matrix = await parseXlsx(buffer);
  } else if (ext === 'xls') {
    throw new Error('Legacy .xls files are not supported. Open the file in Excel/Sheets and save it as .xlsx or .csv.');
  } else {
    matrix = parseDelimited(buffer);
  }
  return toObjects(matrix);
}

function isZip(buf) {
  return buf.length > 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04;
}

function parseDelimited(buffer) {
  let text = buffer.toString('utf8');
  if (text.includes('�')) text = buffer.toString('latin1'); // Excel "CSV" exports are often Windows-1252
  text = text.replace(/^﻿/, '');
  const firstLine = text.split(/\r?\n/, 1)[0] || '';
  const counts = { ',': 0, ';': 0, '\t': 0, '|': 0 };
  for (const ch of firstLine) if (ch in counts) counts[ch]++;
  const delimiter = Object.entries(counts).sort((a, b) => b[1] - a[1])[0][0];
  return parseCsv(text, {
    delimiter,
    relax_column_count: true,
    relax_quotes: true,
    skip_empty_lines: true,
    trim: true,
  });
}

async function parseXlsx(buffer) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer);
  // Use the sheet with the most rows (people often have a cover/notes tab first).
  const sheet = wb.worksheets.reduce((a, b) => (b.actualRowCount > (a?.actualRowCount ?? -1) ? b : a), null);
  if (!sheet) return [];
  const out = [];
  // columnCount walks the whole sheet each time it is read: read it once, or big files take minutes.
  const cols = sheet.columnCount;
  sheet.eachRow({ includeEmpty: false }, (row) => {
    const vals = [];
    for (let c = 1; c <= cols; c++) vals.push(cellText(row.getCell(c).value));
    out.push(vals);
  });
  return out;
}

function cellText(v) {
  if (v == null) return '';
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'object') {
    if (v.text != null) return typeof v.text === 'object' ? cellText(v.text) : String(v.text); // hyperlink
    if (v.hyperlink) return String(v.hyperlink).replace(/^mailto:/i, '');
    if (v.richText) return v.richText.map((r) => r.text).join('');
    if (v.result != null) return cellText(v.result); // formula
    if (v.error) return '';
    return '';
  }
  return String(v).trim();
}

/** Find the header row (first row with >=2 non-empty cells), and turn the rest into objects. */
function toObjects(matrix) {
  let hi = matrix.findIndex((r) => r.filter((c) => String(c ?? '').trim()).length >= 2);
  if (hi < 0) hi = 0;
  const rawHeaders = (matrix[hi] || []).map((h, i) => String(h ?? '').trim() || `Column ${i + 1}`);
  // de-duplicate header names
  const seen = {};
  const headers = rawHeaders.map((h) => {
    seen[h] = (seen[h] || 0) + 1;
    return seen[h] > 1 ? `${h} (${seen[h]})` : h;
  });
  const rows = [];
  for (const r of matrix.slice(hi + 1)) {
    if (!r.some((c) => String(c ?? '').trim())) continue;
    const o = {};
    headers.forEach((h, i) => { o[h] = String(r[i] ?? '').trim(); });
    rows.push(o);
  }
  return { headers, rows };
}
