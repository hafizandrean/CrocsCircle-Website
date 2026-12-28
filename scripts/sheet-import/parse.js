/**
 * Parser sheet "CROCSCIRCLE.ID" (export CSV per tab) -> struktur data mentah yang sudah dinormalisasi ringan.
 * Tidak mengubah arti data; koreksi bisnis dilakukan di normalize.js agar setiap koreksi tercatat.
 */
const fs = require('fs');
const path = require('path');

function parseCSV(text) {
  const rows = []; let row = []; let cur = ''; let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; }
      else cur += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cur); cur = ''; }
    else if (c === '\n') { row.push(cur); rows.push(row); row = []; cur = ''; }
    else if (c !== '\r') cur += c;
  }
  if (cur !== '' || row.length) { row.push(cur); rows.push(row); }
  return rows.map(r => r.map(v => v.replace(/[\u202A-\u202E\u200B]/g, '').trim()));
}

/** "Rp1,234" | "-Rp10,000" | "" | "-" -> number | null */
function rupiah(v) {
  if (v === undefined || v === null) return null;
  const s = String(v).trim();
  if (s === '' || s === '-') return null;
  const neg = /^-/.test(s);
  const digits = s.replace(/[^0-9]/g, '');
  if (!digits) return null;
  return (neg ? -1 : 1) * Number(digits);
}

const MONTHS = { januari: 1, jan: 1, februari: 2, feb: 2, maret: 3, mar: 3, april: 4, apr: 4, mei: 5, may: 5, juni: 6, jun: 6,
  juli: 7, jul: 7, agustus: 8, agu: 8, aug: 8, september: 9, sep: 9, oktober: 10, okt: 10, oct: 10, november: 11, nov: 11, desember: 12, des: 12, dec: 12 };

/** Berbagai format tanggal di sheet -> {iso, raw, issue} */
function parseDate(v) {
  const raw = String(v || '').trim();
  if (!raw || raw === '-') return { iso: null, raw, issue: raw ? null : 'kosong' };
  let m = raw.match(/^(\d{1,2})\/+(\d{1,2})\/(\d{4})$/);
  if (m) {
    const issue = /\/\//.test(raw) ? 'format "//" ganda' : null;
    return { iso: iso(+m[3], +m[2], +m[1]), raw, issue };
  }
  m = raw.match(/^(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})$/);
  if (m && MONTHS[m[2].toLowerCase()]) return { iso: iso(+m[3], MONTHS[m[2].toLowerCase()], +m[1]), raw, issue: null };
  return { iso: null, raw, issue: 'bukan tanggal' };
}
function iso(y, mo, d) { return y + '-' + String(mo).padStart(2, '0') + '-' + String(d).padStart(2, '0'); }

function bool(v) { return String(v).trim().toUpperCase() === 'TRUE'; }

function load(rawDir) {
  const read = n => parseCSV(fs.readFileSync(path.join(rawDir, n + '.csv'), 'utf8'));
  const out = {};

  // ---- Stok ----
  out.stok = read('Stok').slice(1).filter(r => r[3]).map(r => ({
    no: +r[0], tgl_masuk: parseDate(r[1]), jenis: r[2], nama: r[3], warna: r[4], size: r[5],
    modal: rupiah(r[6]), insentif: rupiah(r[7]), status: r[8], tgl_keluar_raw: r[9], tgl_keluar: parseDate(r[9]),
    punya: r[10], vendor: r[11], jenis_penjualan: r[12]
  }));

  // ---- CRM Pre Order ----
  out.crm = []; let batch = '';
  read('CRM_PO').slice(1).forEach(r => {
    if (/^Pre Order Batch/i.test(r[0])) { batch = r[0]; return; }
    if (!r[1]) return;
    out.crm.push({ batch, no: +r[0], nama: r[1], wa: r[2], tgl_chat: parseDate(r[3]), produk: r[4], warna: r[5], size: r[6],
      gbits: r[7], harga: rupiah(r[8]), dibayar: rupiah(r[9]), minat: r[10], status_bayar: r[11], sisa: rupiah(r[12]),
      metode: r[13], tf: bool(r[14]), pj: r[15] });
  });

  // ---- Pemasukan ----
  out.pemasukan = read('Pemasukan').slice(2).filter(r => r[0]).map((r, i) => ({
    row: i + 3, nama: r[0], jenis: r[1], tanggal: parseDate(r[2]), nominal: rupiah(r[3]), pj: r[4], tf: bool(r[5]), sumber: r[6]
  }));

  // ---- Pengeluaran (3 blok: operasional A-F, aset H-M, dana darurat P-T) ----
  const peng = read('Pengeluaran').slice(5);
  out.pengeluaran_ops = []; out.pengeluaran_aset = []; out.pengeluaran_darurat = [];
  const rows4 = read('Pengeluaran');
  const blk = (r, off) => ({ nama: r[off], tanggal: parseDate(r[off + 1]), nominal: rupiah(r[off + 2]), pj: r[off + 3], tf: bool(r[off + 4]) });
  if (rows4[4] && rows4[4][15]) out.pengeluaran_darurat.push(blk(rows4[4], 15));
  peng.forEach((r, i) => {
    if (r[0]) out.pengeluaran_ops.push(Object.assign({ row: i + 6 }, blk(r, 0)));
    if (r[7]) out.pengeluaran_aset.push(Object.assign({ row: i + 6 }, blk(r, 7)));
    if (r[15]) out.pengeluaran_darurat.push(Object.assign({ row: i + 6 }, blk(r, 15)));
  });
  out.pengeluaran_header = { ops_total: rupiah(rows4[0][1]), aset_total: rupiah(rows4[0][8]) };

  // ---- Barang Dzaki (penjualan barang titipan) ----
  out.dzaki = read('Barang_Dzaki').slice(1).filter(r => r[4]).map(r => ({
    no: +r[0], tanggal: parseDate(r[1]), kegiatan: r[2], jenis: r[3], nama: r[4], warna: r[5], size: r[6], qty: +r[7],
    harga: rupiah(r[9]), total: rupiah(r[10]), metode: r[11], insentif_diterima: bool(r[12]), punya: r[13]
  }));

  // ---- Bulanan ----
  out.bulan = {};
  [['Okt', 10], ['Nov', 11], ['Des', 12]].forEach(([n, mo]) => {
    const rows = read(n);
    const label = k => { const r = rows.find(x => x[0] === k); return r ? rupiah(r[1]) : null; };
    const flag = k => { const r = rows.find(x => x[0] === k); return r ? bool(r[2]) : null; };
    const summary = {
      omzet_offline: label('Total Omzet Offline'), omzet_po: label('Total Omzet PO Lunas'), omzet: label('TOTAL OMZET'),
      hpp: label('Total HPP Produk Terjual'), laba_kotor: label('Laba Kotor'), ops: label('Total Pengeluaran Operasional'),
      laba_bersih: label('LABA BERSIH'), gaji_hafiz: label('Gaji Hafiz (20%)'), gaji_harits: label('Gaji Harits (20%)'),
      gaji_hafiz_dibayar: flag('Gaji Hafiz (20%)'), gaji_harits_dibayar: flag('Gaji Harits (20%)'),
      sisa: label('SISA KEUNTUNGAN'), dana_darurat: label('Dana Darurat'), dana_darurat_disetor: flag('Dana Darurat')
    };
    // Layout Oktober: offline/ops di baris 18+, PO di bawah (header "C. PENJUALAN ONLINE" di kolom A). Nov/Des: PO di kolom Z (25).
    const hdrIdx = rows.findIndex(r => r[0] === 'No.' && r[1] === 'Tanggal');
    const offline = [], ops = [], po = [];
    const poHdrBelow = rows.findIndex((r, i) => i > hdrIdx && r[0] === 'No.' && r[1] === 'Tgl Pesan');
    const end = poHdrBelow > 0 ? poHdrBelow - 2 : rows.length;
    for (let i = hdrIdx + 1; i < end; i++) {
      const r = rows[i];
      if (r[4]) offline.push({ row: i + 1, tanggal: parseDate(r[1]), kegiatan: r[2], jenis: r[3], nama: r[4], warna: r[5], size: r[6],
        qty: +r[7] || 0, satuan: r[8], harga: rupiah(r[9]), total: rupiah(r[10]), hpp_unit: rupiah(r[11]), hpp_total: rupiah(r[12]), metode: r[13], tf: bool(r[14]) });
      if (r[20]) ops.push({ row: i + 1, tanggal: parseDate(r[17]), kategori: r[18], kegiatan: r[19], nama: r[20], nominal: rupiah(r[21]), dibayar_oleh: r[22], diganti: bool(r[23]) });
      if (poHdrBelow < 0 && r[28]) po.push(poRow(r, 25, i + 1));
    }
    if (poHdrBelow > 0) for (let i = poHdrBelow + 1; i < rows.length; i++) { const r = rows[i]; if (r[3]) po.push(poRow(r, 0, i + 1)); }
    out.bulan[mo] = { summary, offline, ops, po };
  });
  function poRow(r, o, row) {
    return { row, tgl_pesan: parseDate(r[o + 1]), tgl_lunas: parseDate(r[o + 2]), pelanggan: r[o + 3], jenis: r[o + 4], nama: r[o + 5], warna: r[o + 6],
      size: r[o + 7], qty: +r[o + 8] || 0, satuan: r[o + 9], harga: rupiah(r[o + 10]), total: rupiah(r[o + 11]), hpp_unit: rupiah(r[o + 12]),
      hpp_total: rupiah(r[o + 13]), dp: rupiah(r[o + 14]), pelunasan: rupiah(r[o + 15]), status_bayar: r[o + 16], status_barang: r[o + 17], tf: bool(r[o + 18]) };
  }

  // ---- Balancing ----
  const bal = read('Balancing');
  const find = k => { for (const r of bal) { const i = r.indexOf(k); if (i >= 0) return rupiah(r[i + 1]); } return null; };
  out.balancing = { total_omset: find('TOTAL OMSET'), total_pengeluaran: find('TOTAL PENGELUARAN'), balance: find('BALANCE'),
    rekening: find('UPDATE UANG DI REKENING'), selisih: find('YANG GA MATCH') };
  return out;
}

module.exports = { parseCSV, rupiah, parseDate, load };
