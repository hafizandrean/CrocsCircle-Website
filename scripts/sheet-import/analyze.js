#!/usr/bin/env node
/** Audit sheet CROCSCIRCLE.ID: cek rumus, konsistensi antar-sheet, dan anomali data.  node scripts/sheet-import/analyze.js [rawDir] */
const path = require('path');
const { load } = require('./parse.js');
const d = load(process.argv[2] || path.join(__dirname, '..', '..', 'data', 'import', 'raw'));
const rp = n => (n === null || n === undefined) ? '(kosong)' : (n < 0 ? '-' : '') + 'Rp' + Math.abs(n).toLocaleString('id-ID');
const sum = (a, f) => a.reduce((s, x) => s + (f(x) || 0), 0);
const out = []; const say = (sec, msg) => out.push([sec, msg]);

// ===== 1. Rumus bulanan =====
for (const mo of [10, 11, 12]) {
  const b = d.bulan[mo], s = b.summary, M = { 10: 'Okt', 11: 'Nov', 12: 'Des' }[mo];
  const off = sum(b.offline, x => x.total), offHpp = sum(b.offline, x => x.hpp_total);
  const lunas = b.po.filter(p => /LUNAS/i.test(p.status_bayar));
  const po = sum(lunas, x => x.total), poHpp = sum(lunas, x => x.hpp_total);
  const ops = sum(b.ops, x => x.nominal);
  const chk = (name, sheet, calc) => { if ((sheet || 0) !== calc) say('RUMUS ' + M, name + ': sheet ' + rp(sheet) + ' vs hitung ulang ' + rp(calc)); };
  chk('Omzet offline', s.omzet_offline, off); chk('Omzet PO lunas', s.omzet_po, po); chk('HPP', s.hpp, offHpp + poHpp); chk('Pengeluaran ops', s.ops, ops);
  chk('Laba bersih', s.laba_bersih, (s.omzet || 0) - (s.hpp || 0) - (s.ops || 0));
  const g = Math.round((s.laba_bersih || 0) * 0.2); if (s.gaji_hafiz !== g) say('RUMUS ' + M, 'Gaji 20% ' + rp(s.gaji_hafiz) + ' vs ' + rp(g));
  const dd = Math.round((s.sisa || 0) * 0.1); if (s.dana_darurat !== dd) say('RUMUS ' + M, 'Dana darurat 10% sisa ' + rp(s.dana_darurat) + ' vs ' + rp(dd));
  b.offline.forEach(x => {
    if (x.qty * x.harga !== x.total) say('BARIS ' + M, 'Offline baris ' + x.row + ' ' + x.nama + ': qty×harga ' + rp(x.qty * x.harga) + ' ≠ total ' + rp(x.total));
    if (x.qty * x.hpp_unit !== x.hpp_total) say('BARIS ' + M, 'Offline baris ' + x.row + ' ' + x.nama + ': qty×HPP ' + rp(x.qty * x.hpp_unit) + ' ≠ total HPP ' + rp(x.hpp_total));
    if (!x.size || x.size === '') if (x.jenis === 'Crocs') say('DATA ' + M, 'Offline baris ' + x.row + ' ' + x.nama + ' ' + x.warna + ': size kosong (stok tidak bisa dicocokkan)');
    if (x.jenis === 'Crocs' && /^collab$/i.test(x.warna)) say('DATA ' + M, 'Offline baris ' + x.row + ' ' + x.nama + ': kolom warna diisi "Collab"');
    if (x.satuan === 'Pasang' && x.jenis === 'Gbits') say('DATA ' + M, 'Offline baris ' + x.row + ': Gbits bersatuan "Pasang"');
    if (x.tanggal.iso && +x.tanggal.iso.slice(5, 7) !== mo) say('PERIODE ' + M, 'Offline baris ' + x.row + ' tanggal ' + x.tanggal.raw + ' di luar bulan sheet');
  });
  b.ops.forEach(x => { if (x.tanggal.iso && +x.tanggal.iso.slice(5, 7) !== mo) say('PERIODE ' + M, 'Pengeluaran "' + x.nama + '" tanggal ' + x.tanggal.raw + ' di luar bulan sheet'); if (x.nominal === null) say('DATA ' + M, 'Pengeluaran "' + x.nama + '" nominal kosong'); });
  b.po.forEach(x => {
    if (!x.pelanggan) return;
    if (!x.harga) { say('DATA ' + M, 'PO ' + x.pelanggan + ' ' + x.nama + ': harga/qty kosong'); return; }
    const paid = (x.dp || 0) + (x.pelunasan || 0);
    if (/LUNAS/i.test(x.status_bayar) && paid !== x.total) say('PO ' + M, 'PO ' + x.pelanggan + ' ' + x.nama + ' ' + x.size + ': LUNAS tapi DP+pelunasan ' + rp(paid) + ' ≠ total ' + rp(x.total));
    if (/LUNAS/i.test(x.status_bayar) && x.tgl_lunas.iso && +x.tgl_lunas.iso.slice(5, 7) !== mo) say('PERIODE ' + M, 'PO ' + x.pelanggan + ' lunas ' + x.tgl_lunas.raw + ' tapi diakui di sheet ' + M);
    if (/LUNAS/i.test(x.status_bayar) && !/Diterima/i.test(x.status_barang)) say('PO ' + M, 'PO ' + x.pelanggan + ' ' + x.nama + ': omzet & HPP diakui padahal barang "' + x.status_barang + '"');
    if (x.hpp_unit === x.harga) say('PO ' + M, 'PO ' + x.pelanggan + ' ' + x.nama + ': harga jual = HPP (' + rp(x.harga) + ') → laba 0');
  });
}

// ===== 2. Stok =====
const today = '2026-12-27';
d.stok.forEach(s => {
  const tag = '#' + s.no + ' ' + s.nama + ' ' + s.warna + ' ' + s.size;
  if (s.tgl_masuk.issue) say('STOK', tag + ': tanggal masuk "' + s.tgl_masuk.raw + '" (' + s.tgl_masuk.issue + ')');
  if (s.tgl_masuk.iso && (s.tgl_masuk.iso < '2026-10-01' || s.tgl_masuk.iso > today)) say('STOK', tag + ': tanggal masuk ' + s.tgl_masuk.raw + ' tidak masuk akal (usaha mulai Okt 2026)');
  if (s.modal === null) say('STOK', tag + ': modal/HPP kosong');
  if (s.status === 'Sold Out' && !s.tgl_keluar.iso) say('STOK', tag + ': Sold Out tanpa tanggal keluar ("' + s.tgl_keluar_raw + '")');
  if (s.status === 'In Stock' && s.tgl_keluar_raw) say('STOK', tag + ': In Stock tapi ada tanggal keluar');
  if (s.tgl_keluar.iso && s.tgl_masuk.iso && s.tgl_keluar.iso < s.tgl_masuk.iso) say('STOK', tag + ': keluar ' + s.tgl_keluar.raw + ' SEBELUM masuk ' + s.tgl_masuk.raw);
  if (s.nama !== s.nama.trim() || /^[a-z]/.test(s.nama)) say('STOK', tag + ': penulisan nama tidak konsisten ("' + s.nama + '")');
  if (s.punya !== 'CrocsCircle' && s.insentif >= 0) say('STOK', tag + ': milik ' + s.punya + ' tapi insentif ' + rp(s.insentif));
});
const inStock = d.stok.filter(s => s.status === 'In Stock');
say('STOK', 'Ringkasan: ' + d.stok.length + ' baris, In Stock ' + inStock.length + ' (milik CrocsCircle ' + inStock.filter(s => s.punya === 'CrocsCircle').length + ', titipan Jaki ' + inStock.filter(s => s.punya !== 'CrocsCircle').length + '), nilai modal stok milik sendiri ' + rp(sum(inStock.filter(s => s.punya === 'CrocsCircle'), s => s.modal)));
say('STOK', 'Kolom "Total Insentif" = Σ semua insentif (termasuk barang belum terjual & nilai negatif) = ' + rp(sum(d.stok, s => s.insentif)) + '; insentif barang milik CrocsCircle yang SUDAH terjual = ' + rp(sum(d.stok.filter(s => s.punya === 'CrocsCircle' && s.status === 'Sold Out'), s => s.insentif)));

// ===== 3. Cocokkan penjualan bulanan dengan stok (per nama+size) =====
const norm = s => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
const sizeKey = s => { const m = String(s || '').toUpperCase().match(/^([MWCJ])(\d+)/); return m ? m[1] + m[2] : norm(s); };
const stockSize = s => { const m = String(s.size).toUpperCase().match(/M(\d+)\/W(\d+)/); if (m) return ['M' + m[1], 'W' + m[2]]; const c = String(s.size).toUpperCase().match(/^([CJ])(\d+)/); return c ? [c[1] + c[2]] : []; };
const soldByMonth = {};
d.stok.filter(s => s.status === 'Sold Out').forEach(s => { const k = s.tgl_keluar.iso ? s.tgl_keluar.iso.slice(0, 7) : 'preorder'; (soldByMonth[k] = soldByMonth[k] || []).push(s); });
const crocsSold = { 10: 0, 11: 0, 12: 0 };
for (const mo of [10, 11, 12]) {
  const b = d.bulan[mo];
  crocsSold[mo] = b.offline.filter(x => x.jenis === 'Crocs').reduce((a, x) => a + x.qty, 0) + b.po.filter(x => x.jenis === 'Crocs' && /LUNAS/i.test(x.status_bayar)).reduce((a, x) => a + x.qty, 0);
}
say('SILANG', 'Pasang crocs terjual per sheet bulanan (offline + PO lunas): Okt ' + crocsSold[10] + ', Nov ' + crocsSold[11] + ', Des ' + crocsSold[12] + ' | per kolom "Tanggal Keluar" Stok: Okt ' + (soldByMonth['2026-10'] || []).length + ', Nov ' + (soldByMonth['2026-11'] || []).length + ', Des ' + (soldByMonth['2026-12'] || []).length + ', "preorder" ' + (soldByMonth['preorder'] || []).length);
// HPP per baris vs modal stok
for (const mo of [11, 12]) {
  d.bulan[mo].offline.filter(x => x.jenis === 'Crocs').forEach(x => {
    const cand = d.stok.filter(s => norm(s.nama).includes(norm(x.nama).split(' ')[0]) && stockSize(s).includes(sizeKey(x.size)) && s.status === 'Sold Out' && s.tgl_keluar.iso === x.tanggal.iso);
    if (x.size && cand.length === 0) say('SILANG', 'Penjualan ' + x.tanggal.raw + ' ' + x.nama + ' ' + x.warna + ' ' + x.size + ' tidak ditemukan di Stok dengan tanggal keluar yang sama');
    else if (cand.length && !cand.some(s => s.modal === x.hpp_unit)) say('SILANG', 'Penjualan ' + x.tanggal.raw + ' ' + x.nama + ' ' + x.size + ': HPP ' + rp(x.hpp_unit) + ' ≠ modal Stok ' + cand.map(s => '#' + s.no + '=' + rp(s.modal)).join('/'));
  });
}

// ===== 4. Pemasukan vs bulanan =====
const pm = d.pemasukan;
const modal = pm.filter(x => /modal/i.test(x.sumber || '') || /modal/i.test(x.nama));
const bunga = pm.filter(x => /bunga/i.test(x.nama));
say('PEMASUKAN', '"Total Pemasukan"/"TOTAL OMSET" ' + rp(sum(pm, x => x.nominal)) + ' memasukkan setoran modal ' + rp(sum(modal, x => x.nominal)) + ' dan bunga bank ' + rp(sum(bunga, x => x.nominal)) + ' → bukan omzet. Omzet penjualan murni = ' + rp(sum(pm, x => x.nominal) - sum(modal, x => x.nominal) - sum(bunga, x => x.nominal)) + ' vs Σ omzet bulanan ' + rp([10, 11, 12].reduce((a, m) => a + (d.bulan[m].summary.omzet || 0), 0)));
pm.filter(x => x.nominal === null).forEach(x => say('PEMASUKAN', 'Baris ' + x.row + ' "' + x.nama + '" (' + x.jenis + ', ' + x.tanggal.raw + ') nominal kosong'));
pm.filter(x => !x.tf).forEach(x => {}); say('PEMASUKAN', 'Belum ditandai TF ke rekening: ' + pm.filter(x => !x.tf && x.nominal).length + ' baris senilai ' + rp(sum(pm.filter(x => !x.tf), x => x.nominal)));
for (const mo of [10, 11, 12]) {
  const inc = sum(pm.filter(x => x.tanggal.iso && +x.tanggal.iso.slice(5, 7) === mo && !/modal|bunga/i.test(x.nama)), x => x.nominal);
  say('PEMASUKAN', 'Bulan ' + mo + ': uang masuk penjualan (sheet Pemasukan) ' + rp(inc) + ' vs omzet sheet bulanan ' + rp(d.bulan[mo].summary.omzet) + ' → selisih ' + rp(inc - (d.bulan[mo].summary.omzet || 0)));
}

// ===== 5. Pengeluaran =====
const ops = d.pengeluaran_ops, aset = d.pengeluaran_aset;
say('PENGELUARAN', 'Total operasional header ' + rp(d.pengeluaran_header.ops_total) + ' vs Σ baris ' + rp(sum(ops, x => x.nominal)) + '; total aset header ' + rp(d.pengeluaran_header.aset_total) + ' vs Σ baris ' + rp(sum(aset, x => x.nominal)) + '; dana darurat ' + rp(sum(d.pengeluaran_darurat, x => x.nominal)));
const cls = n => /gaji|gajian/i.test(n) ? 'BAGI_HASIL' : /dana darurat/i.test(n) ? 'SETOR_DANA_DARURAT' : /pajak/i.test(n) ? 'PAJAK_BUNGA' : /editor|banner/i.test(n) ? 'BEBAN_PEMASARAN' : /meja|payung/i.test(n) ? 'ASET_TETAP' : /insentif|intensif/i.test(n) ? 'INSENTIF_VENDOR' : /^ongkir/i.test(n) ? 'ONGKIR_PEMBELIAN' : /pemesanan|beli|gbits|pidn|pitc|pjs/i.test(n) ? 'PEMBELIAN_STOK' : 'LAIN';
const byCls = {}; aset.forEach(x => { const c = cls(x.nama); byCls[c] = (byCls[c] || 0) + (x.nominal || 0); });
say('PENGELUARAN', '"Pengeluaran Aset" ternyata campuran: ' + Object.entries(byCls).map(([k, v]) => k + ' ' + rp(v)).join(', '));
aset.forEach(x => { if (x.tanggal.iso && x.tanggal.iso < '2026-10-01') say('PENGELUARAN', '"' + x.nama + '" bertanggal ' + x.tanggal.raw + ' (salah tahun?)'); });
ops.filter(x => x.nominal === null).forEach(x => say('PENGELUARAN', 'Operasional "' + x.nama + '" ' + x.tanggal.raw + ' nominal kosong'));
const opsMonthly = [10, 11, 12].reduce((a, m) => a + (d.bulan[m].summary.ops || 0), 0);
say('PENGELUARAN', 'Σ operasional sheet bulanan ' + rp(opsMonthly) + ' vs Σ sheet Pengeluaran Keseluruhan ' + rp(sum(ops, x => x.nominal)) + ' (selisih ' + rp(sum(ops, x => x.nominal) - opsMonthly) + ')');

// ===== 6. Balancing =====
const B = d.balancing;
say('KAS', 'Sheet Balancing: saldo buku ' + rp(B.balance) + ' (= Total Pemasukan ' + rp(B.total_omset) + ' − Total Pengeluaran ' + rp(B.total_pengeluaran) + '), rekening ' + rp(B.rekening) + ', selisih ' + rp(B.selisih));
say('KAS', 'Pengeluaran dana darurat "' + (d.pengeluaran_darurat[0] || {}).nama + '" ' + rp(sum(d.pengeluaran_darurat, x => x.nominal)) + ' TIDAK masuk Total Pengeluaran Balancing');

// ===== 7. CRM vs PO =====
d.crm.forEach(c => {
  if (c.harga && c.dibayar !== null && /BAYAR FULL/i.test(c.status_bayar) && c.dibayar < c.harga) say('CRM', c.batch + ' ' + c.nama + ' ' + c.produk + ': status "BAYAR FULL" tapi dibayar ' + rp(c.dibayar) + ' dari ' + rp(c.harga));
  if (c.harga !== null && c.dibayar !== null && c.sisa !== null && c.harga - c.dibayar !== c.sisa) say('CRM', c.batch + ' ' + c.nama + ' ' + c.produk + ': sisa ' + rp(c.sisa) + ' ≠ harga − dibayar ' + rp(c.harga - c.dibayar));
});

let last = '';
out.forEach(([s, m]) => { if (s !== last) { console.log('\n## ' + s); last = s; } console.log('- ' + m); });
console.log('\nTotal temuan: ' + out.length);
