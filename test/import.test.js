import { test } from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { detectMapping } from '../src/import/columns.js';
import { parseSpreadsheet } from '../src/import/parse.js';
import { companyNameKey, domainFromUrl, splitName } from '../src/util.js';

test('detects common export headers', () => {
  const m = detectMapping(['First Name', 'Last Name', 'Title', 'Company Name for Emails', 'Email', 'Person Linkedin Url',
    'Corporate Phone', 'Mobile Phone', '# Employees', 'Website', 'Email Status', 'Secondary Email', 'Some Custom Field']);
  assert.equal(m['First Name'], 'contact.first_name');
  assert.equal(m['Company Name for Emails'], 'company.name');
  assert.equal(m['Email'], 'contact.email');
  assert.equal(m['Person Linkedin Url'], 'contact.linkedin');
  assert.equal(m['Corporate Phone'], 'company.phone');
  assert.equal(m['Mobile Phone'], 'contact.mobile');
  assert.equal(m['# Employees'], 'company.size');
  assert.equal(m['Email Status'], 'extra.Email Status');        // not an address
  assert.equal(m['Secondary Email'], 'extra.Secondary Email');  // second email column kept as extra
  assert.equal(m['Some Custom Field'], 'extra.Some Custom Field');
});

test('parses xlsx, picking the sheet with data and the real header row', async () => {
  const wb = new ExcelJS.Workbook();
  wb.addWorksheet('Readme').addRow(['notes']);
  const ws = wb.addWorksheet('Leads');
  ws.addRow(['Leads exported 2026']);
  ws.addRow(['Name', 'Email', 'Company']);
  ws.addRow(['Ann Lee', { text: 'ann@x.com', hyperlink: 'mailto:ann@x.com' }, 'X Corp']);
  ws.addRow(['Bo Kim', 'bo@y.com', 'Y Ltd']);
  const buf = Buffer.from(await wb.xlsx.writeBuffer());
  const { headers, rows } = await parseSpreadsheet(buf, 'leads.xlsx');
  assert.deepEqual(headers, ['Name', 'Email', 'Company']);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].Email, 'ann@x.com');
});

test('parses semicolon CSV with BOM', async () => {
  const { headers, rows } = await parseSpreadsheet(Buffer.from('﻿name;email\n"Doe, Jane";jane@z.com\n'), 'a.csv');
  assert.deepEqual(headers, ['name', 'email']);
  assert.equal(rows[0].name, 'Doe, Jane');
});

test('helpers', () => {
  assert.equal(companyNameKey('ACME, Inc.'), companyNameKey('Acme Inc'));
  assert.equal(domainFromUrl('https://www.Acme.com/about'), 'acme.com');
  assert.equal(domainFromUrl('linkedin.com/company/acme'), null);
  assert.deepEqual(splitName('Smith, John'), { first: 'John', last: 'Smith' });
  assert.deepEqual(splitName('Dr. Maria de la Cruz'), { first: 'Maria', last: 'de la Cruz' });
});

test('a 5,000-row Excel file is read in seconds, not minutes', async () => {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Leads');
  ws.addRow(['First Name', 'Email', 'Company', 'Title', 'City', 'Phone']);
  for (let i = 0; i < 5000; i++) ws.addRow([`P${i}`, `p${i}@co${i % 300}.com`, `Co ${i % 300}`, 'Manager', 'Pune', '+91 98765 43210']);
  const buf = Buffer.from(await wb.xlsx.writeBuffer());
  const t = performance.now();
  const { rows } = await parseSpreadsheet(buf, 'leads.xlsx');
  assert.equal(rows.length, 5000);
  assert.equal(rows[4999].Email, 'p4999@co199.com');
  assert.ok(performance.now() - t < 4000, `took ${Math.round(performance.now() - t)} ms`);
});
