/**
 * Mencocokkan setiap baris penjualan di sheet (offline bulanan, PO, BARANG DZAKI) ke nomor barang di tab Stok.
 * Hasil: daftar {sale, stokNo, how}. Koreksi manual (OVERRIDES) dipakai bila data sheet tidak cukup jelas.
 */
const MODEL_ALIAS = {
  'spiderman bnd': 'spiderman brand new day', 'crush clog': 'crush', 'geometri': 'geo',
  'mcqueen dinoco': 'mcqueen dinoco'
};
function canonModel(n) { const k = String(n || '').trim().toLowerCase().replace(/\s+/g, ' '); return MODEL_ALIAS[k] || k; }
function sizeTokens(stokSize) { // "M8/W10 (41-42)" -> ['M8','W10']; "C13 (30-31)" -> ['C13']
  return String(stokSize || '').split('(')[0].split('/').map(s => s.trim().toUpperCase()).filter(Boolean);
}

// Koreksi manual: kunci = "<sumber>:<bulan>:<baris>", nilai = {no, alasan}
const OVERRIDES = {
  'offline:11:18': { no: 5, why: 'Loopy 1/11 tercatat W6, di Stok yang keluar 1/11 adalah #5 ukuran M5/W7' },
  'po:10:33': { no: 7, why: 'PO 28/10 Classic Hitam tercatat M8, di Stok yang keluar 28/10 adalah #7 ukuran M7/W9' },
  'po:11:18': { no: 13, why: 'PO 1/11 (Bape) Bape Hitam tercatat M8, di Stok yang keluar 1/11 (tgl pesan) adalah #13 ukuran M7/W9' },
  'po:11:28': { no: 61, why: 'PO 15/11 (Mcqueen ×2) Mcqueen tercatat M3 (tidak ada ukuran M3 di Stok) → #61 M4/W6 status preorder' },
  'offline:12:22': { no: 56, why: '2 baris "Bape Biru M4" 6/12: satu adalah #56 (ITC, M4)…' },
  'offline:12:25': { no: 32, why: '…dan satu lagi #32 (titipan Jaki, Bape Biru M7) yang keluar 6/12' },
  'offline:12:24': { no: 51, why: 'Bape Pink tercatat W9 = M7/W9 #51' },
  'offline:12:31': { no: 55, why: 'Batman tercatat M5, di Stok yang keluar 20/12 adalah #55 ukuran M6/W8' },
  'offline:12:33': { no: 16, why: 'Spiderman Neo Hitam M10 20/12 = #16' },
  'offline:12:32': { no: 79, why: 'Spiderman Neo Hitam M7 20/12 = #79 (titipan Jaki)' },
  'po:12:19': { no: 78, why: 'PO 29/11 (Spiderman Neo C13) Spiderman Neo Merah C13 = #78 (di sheet Pemasukan salah tulis "Bape")' },
  'po:12:22': { no: 84, why: 'PO 8/12 (Mcqueen) Mcqueen Merah (tercatat M7): Mcqueen preorder #61/#62 sudah dipakai PO 15/11 (Mcqueen ×2); satu-satunya Mcqueen yang tersedia saat lunas 15/12 adalah #84 (M4/W6, masuk 13/12, di Stok masih "In Stock")' },
  'po:12:23': { no: 85, why: 'PO 11/12 (Classic Pink) Classic Pink W7 = #85 (preorder, modal kosong di Stok)' },
  'po:12:24': { no: 4, why: 'PO owner NBA M9 = #4 (keluar 20/12, Pre Order)' },
  'po:12:26': { no: 41, why: 'PO adik Harits: tab Des tertulis Classic Biru, barangnya Classic Navy M7 #41 (paket Facebook, keluar 6/12)' },
  'po:11:20': { no: 19, why: 'PO 6/11 (Bape M10) Bape Hitam M10 = #19 (keluar 08/11 = tanggal lunas)' },
  'po:11:23': { no: 64, why: 'PO 10/11 (Platform) Platform tercatat W8; HPP 180rb = Platform Bone ITC #63/#64 (M5/W7). #64 → bu ii, #63 → PO 15/11 (Platform W7)' },
  'po:11:26': { no: 63, why: 'PO 15/11 (Platform W7) Platform Bone W7 = #63' },
  'po:11:27': { no: 62, why: 'PO 15/11 (Mcqueen ×2) Mcqueen M7 = #62 (preorder, modal 190rb)' },
  'po:12:21': { no: 74, why: 'PO 29/11 (Spiderman C12) Spiderman Neo Merah C12 = #74 (di Stok tertulis "Spiderman")' },
  'offline:12:19': { no: 83, why: 'Bape Hitam 6/12 (HPP 220rb) = #83 (IDN, keluar 6/12) — padahal tanggal masuk #83 tertulis 13/12; diterima lebih awal 6/12' },
  'offline:11:46': { no: 8, why: 'Classic Pink 29/11 tanpa ukuran = #8 (M6/W8, keluar 29/11)' },
  'offline:11:47': { no: 48, why: 'Classic Hitam 29/11 tanpa ukuran = #48 (M7/W9, keluar 29/11)' },
  'offline:11:48': { no: 2, why: 'Geo Hitam 29/11 = #2' },
  'offline:11:49': { no: 24, why: 'Mcqueen 29/11 tanpa ukuran = #24 (M4/W6, keluar 29/11)' },
  'offline:11:50': { no: 57, why: 'Mcqueen 29/11 tanpa ukuran = #57 (M4/W6, keluar 29/11)' },
  'offline:11:51': { no: 53, why: 'Classic Hitam 29/11 tanpa ukuran = #53 (M7/W9 ITC, keluar 29/11)' },
  'offline:11:33': { no: 9, why: 'Classic Light Grey M8 15/11 = #9 (Abu Terang, milik sendiri); #30 yang serupa dijual Jaki sendiri' },
  'dzaki:0:5': { no: 30, why: 'BARANG DZAKI Light Grey M8 = #30 (titipan Jaki)' },
  'dzaki:0:6': { no: 29, why: 'BARANG DZAKI batman M9 = #29' },
  'dzaki:0:7': { no: 36, why: 'BARANG DZAKI Bape Hitam M8 = #36' },
  'dzaki:0:8': { no: 37, why: 'BARANG DZAKI Classic Pink M5 = #37' }
};

/** Penjualan yang barangnya tidak pernah tercatat di Stok -> dibuat stok tambahan dengan modal dari HPP sheet. */
const NOT_IN_STOK = {
  'po:11:21': { vendor: 'DZAKI', why: 'PO 6/11 (Classic Taupe) Classic Taupe M8 (diganti Light Grey/Abu Terang M8, chat 13/11): tidak ada di tab Stok = \"Classic M8 yang menyusul\" di daftar P4 chat Dzaki. Dicatat sebagai stok tambahan Dzaki modal 120.000 (HPP di sheet)' },
  'po:11:22': { vendor: 'DZAKI', why: 'PO 10/11 (Classic Hitam) Classic Hitam M8: tidak ada di tab Stok = \"Classic Hitam M8 yang menyusul\" di daftar P4 chat Dzaki (insentif Dzaki 260.000 yang dibayar 23/11 hanya pas bila barang ini barang Dzaki). Modal 120.000' },
  'dzaki:0:1': { vendor: 'JAKI', why: 'BARANG DZAKI 9/11 Snoopy Putih M5: barang titipan Jaki yang tidak masuk tab Stok' },
  'dzaki:0:2': { vendor: 'JAKI', why: 'BARANG DZAKI 9/11 Bape Biru M7: barang titipan Jaki yang tidak masuk tab Stok' },
  'dzaki:0:3': { vendor: 'JAKI', why: 'BARANG DZAKI 9/11 Classic Putih M6: barang titipan Jaki yang tidak masuk tab Stok' },
  'dzaki:0:4': { vendor: 'JAKI', why: 'BARANG DZAKI 9/11 Classic Biru Muda M5: barang titipan Jaki yang tidak masuk tab Stok' }
};

function keyOf(s) { return s.src + ':' + s.month + ':' + s.row; }

function match(stok, sales) {
  const used = {};
  const out = [];
  const byNo = {}; stok.forEach(s => { byNo[s.no] = s; });
  // 1) override
  sales.forEach(s => {
    const k = keyOf(s);
    if (OVERRIDES[k]) { used[OVERRIDES[k].no] = k; out.push({ sale: s, no: OVERRIDES[k].no, how: 'manual', why: OVERRIDES[k].why }); }
    else if (NOT_IN_STOK[k]) out.push({ sale: s, no: null, how: 'not_in_stok', why: NOT_IN_STOK[k].why, vendor: NOT_IN_STOK[k].vendor });
  });
  const done = new Set(out.map(o => keyOf(o.sale)));
  // 2) otomatis: model + tanggal keluar (atau "preorder") + ukuran
  sales.filter(s => !done.has(keyOf(s)) && s.model !== 'gbits').forEach(s => {
    const cands = stok.filter(x => !used[x.no] && canonModel(x.nama) === s.model && x.status === 'Sold Out');
    const sz = String(s.size || '').toUpperCase().trim();
    const score = x => {
      let sc = 0;
      const exitIso = x.tgl_keluar.iso;
      if (s.src === 'po') { if (x.tgl_keluar_raw === 'preorder' || /pre order/i.test(x.jenis_penjualan)) sc += 4; if (exitIso === s.date) sc += 3; }
      else if (exitIso === s.date) sc += 6;
      if (sz && sizeTokens(x.size).includes(sz)) sc += 5;
      if (s.color && x.warna.toLowerCase() === s.color.toLowerCase()) sc += 1;
      return sc;
    };
    const ranked = cands.map(x => ({ x, sc: score(x) })).sort((a, b) => b.sc - a.sc || a.x.no - b.x.no);
    const best = ranked[0];
    const need = s.src === 'po' ? 9 : 11; // ukuran + tanggal/preorder wajib cocok
    if (best && best.sc >= need && !(ranked[1] && ranked[1].sc === best.sc && sz === '')) {
      used[best.x.no] = keyOf(s);
      out.push({ sale: s, no: best.x.no, how: 'auto', why: 'model+ukuran+tanggal', ambiguous: ranked[1] && ranked[1].sc === best.sc ? ranked[1].x.no : null });
    } else out.push({ sale: s, no: null, how: 'UNMATCHED', why: 'kandidat: ' + ranked.slice(0, 3).map(r => '#' + r.x.no + '(' + r.sc + ')').join(' ') });
  });
  return { matches: out, used, byNo };
}

/** Semua baris penjualan sheet -> bentuk seragam. */
function collectSales(d) {
  const sales = [];
  [10, 11, 12].forEach(m => {
    d.bulan[m].offline.forEach(r => sales.push({ src: 'offline', month: m, row: r.row, date: r.tanggal.iso, model: canonModel(r.nama), color: r.warna, size: r.size,
      qty: r.qty, price: r.harga, total: r.total, hpp_unit: r.hpp_unit, method: r.metode, raw: r }));
    d.bulan[m].po.forEach(r => { if (r.qty > 0) sales.push({ src: 'po', month: m, row: r.row, date: r.tgl_pesan.iso, model: canonModel(r.nama), color: r.warna, size: r.size,
      qty: r.qty, price: r.harga, total: r.total, hpp_unit: r.hpp_unit, raw: r }); });
  });
  d.dzaki.forEach(r => sales.push({ src: 'dzaki', month: 0, row: r.no, date: r.tanggal.iso, model: canonModel(r.nama), color: r.warna, size: r.size,
    qty: r.qty, price: r.harga, total: r.total, raw: r }));
  return sales;
}

module.exports = { match, collectSales, canonModel, sizeTokens, OVERRIDES, NOT_IN_STOK, keyOf };

if (require.main === module) {
  const d = require('./parse.js').load(require('path').join(__dirname, '..', '..', 'data', 'import', 'raw'));
  // koreksi tanggal Stok sebelum pencocokan (sama dengan normalize.js)
  d.stok.forEach(s => { if (s.tgl_masuk.iso && s.tgl_masuk.iso < '2026-01-01') s.tgl_masuk.iso = '2026' + s.tgl_masuk.iso.slice(4); });
  const sales = collectSales(d);
  const r = match(d.stok, sales);
  r.matches.forEach(m => console.log([m.how, keyOf(m.sale), m.sale.date, m.sale.model, m.sale.size, m.sale.price, '→', m.no ? '#' + m.no + ' ' + r.byNo[m.no].nama + ' ' + r.byNo[m.no].warna + ' ' + r.byNo[m.no].size + ' keluar ' + r.byNo[m.no].tgl_keluar_raw : '-', m.ambiguous ? 'AMBIG#' + m.ambiguous : '', m.how !== 'auto' ? m.why : ''].join(' | ')));
  const soldOut = d.stok.filter(s => s.status === 'Sold Out' && !r.used[s.no]);
  console.log('\nStok "Sold Out" tanpa penjualan:', soldOut.map(s => '#' + s.no + ' ' + s.nama + ' ' + s.size + ' ' + s.tgl_keluar_raw).join('; ') || '-');
  const inStockSold = r.matches.filter(m => m.no && r.byNo[m.no].status !== 'Sold Out');
  console.log('Penjualan ke barang "In Stock":', inStockSold.map(m => keyOf(m.sale) + '→#' + m.no).join(', ') || '-');
}
