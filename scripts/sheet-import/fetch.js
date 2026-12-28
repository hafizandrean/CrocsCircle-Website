#!/usr/bin/env node
/**
 * Unduh tab-tab sheet perusahaan sebagai CSV ke data/import/raw (folder data/ tidak ikut git: berisi data pelanggan).
 * ID sheet TIDAK disimpan di kode — berikan lewat argumen atau env SHEET_ID. Sheet harus bisa dibuka "siapa saja yang punya link".
 *
 *   node scripts/sheet-import/fetch.js <SHEET_ID>
 */
'use strict';
const fs = require('fs');
const path = require('path');
const https = require('https');

const id = process.argv[2] || process.env.SHEET_ID;
if (!id) { console.error('Pakai: node scripts/sheet-import/fetch.js <SHEET_ID>  (bagian URL di antara /d/ dan /edit)'); process.exit(1); }
const TABS = { Stok: 2127883775, CRM_PO: 264914430, Pemasukan: 990700376, Pengeluaran: 1151714506, Balancing: 595235724,
  Barang_Dzaki: 1476526385, Okt: 980867843, Nov: 2025440885, Des: 1767164381, Dashboard: 0 };
const out = path.join(__dirname, '..', '..', 'data', 'import', 'raw');
fs.mkdirSync(out, { recursive: true });

function get(url, depth) {
  return new Promise((resolve, reject) => {
    https.get(url, res => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && (depth || 0) < 5) { res.resume(); return resolve(get(res.headers.location, (depth || 0) + 1)); }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error('HTTP ' + res.statusCode)); }
      const chunks = []; res.on('data', c => chunks.push(c)); res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    }).on('error', reject);
  });
}

(async () => {
  for (const [name, gid] of Object.entries(TABS)) {
    const csv = await get('https://docs.google.com/spreadsheets/d/' + encodeURIComponent(id) + '/export?format=csv&gid=' + gid);
    if (/^\s*<!DOCTYPE html/i.test(csv)) throw new Error('Tab ' + name + ': sheet tidak bisa diakses publik (dapat halaman login).');
    fs.writeFileSync(path.join(out, name + '.csv'), csv);
    console.log('✓', name, csv.split('\n').length, 'baris');
  }
  console.log('Tersimpan di', out);
})().catch(e => { console.error('Gagal:', e.message); process.exit(1); });
