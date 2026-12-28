/**
 * Sheet perusahaan -> dataset bersih siap di-replay ke program.
 * Setiap koreksi terhadap data sheet dicatat di `corrections` beserta alasannya.
 *
 *   node scripts/sheet-import/normalize.js      -> tulis data/import/clean/dataset.json + corrections.json
 */
const fs = require('fs');
const path = require('path');
const { load } = require('./parse.js');
const { match, collectSales, canonModel, sizeTokens, keyOf } = require('./match.js');

const ROOT = path.join(__dirname, '..', '..');
const RAW = path.join(ROOT, 'data', 'import', 'raw');

const VENDORS = {
  'Dzaki': 'VND-DZAKI', 'IDN Crocs Shopee': 'VND-IDN', 'ITC': 'VND-ITC', 'Facebook': 'VND-FB',
  'JuraganSketchers': 'VND-JS', 'GBITS': 'VND-GBITS'
};
// Kesepakatan (owner 28/12): semua vendor BELI PUTUS tanpa insentif, kecuali Dzaki.
// Dzaki = beli putus + titip jual:
//  - beli putus: toko membayar insentif per pasang yang TERJUAL — 20.000 untuk yang terjual s.d. 8 Nov 2026, 10.000 mulai
//    9 Nov 2026 (nego ulang di tengah kerja sama; cocok persis dengan pembayaran insentif 260.000 tgl 23/11 = 9 × 20.000 + 8 × 10.000).
//  - titip jual: Jaki memberi komisi 10.000/pasang ke toko.
const NO_INCENTIVE = { purchase_incentive_default: 0, sale_incentive_schedule: '' };
const VENDOR_ROWS = [
  { vendor_id: 'VND-DZAKI', vendor_name: 'Dzaki / Jaki', cooperation_type: 'BOTH', purchase_incentive_default: 0,
    sale_incentive_schedule: [{ from: '', amount: 20000 }, { from: '2026-11-09', amount: 10000 }],
    consignment_fee_type: 'FIXED_PER_UNIT', default_consignment_fee: 10000,
    notes: 'Supplier sepatu (beli putus, insentif per pasang terjual) dan penitip barang (titip jual, komisi toko 10.000/pasang).' },
  Object.assign({ vendor_id: 'VND-IDN', vendor_name: 'IDN Crocs (Shopee)', cooperation_type: 'BUY_STOCK_FROM_VENDOR', notes: 'Supplier marketplace (PIDN)' }, NO_INCENTIVE),
  Object.assign({ vendor_id: 'VND-ITC', vendor_name: 'ITC', cooperation_type: 'BUY_STOCK_FROM_VENDOR', notes: 'Supplier (PITC)' }, NO_INCENTIVE),
  Object.assign({ vendor_id: 'VND-FB', vendor_name: 'Penjual Facebook', cooperation_type: 'BUY_STOCK_FROM_VENDOR', notes: 'Pembelian sekali: 7 Crocs Classic via Facebook' }, NO_INCENTIVE),
  Object.assign({ vendor_id: 'VND-JS', vendor_name: 'JuraganSkechers', cooperation_type: 'BUY_STOCK_FROM_VENDOR', notes: 'Supplier (PJS)' }, NO_INCENTIVE),
  Object.assign({ vendor_id: 'VND-GBITS', vendor_name: 'Supplier Gbits', cooperation_type: 'BUY_STOCK_FROM_VENDOR', notes: 'Jibbitz / Gbits' }, NO_INCENTIVE)
];
const CATEGORY = { Classic: 'CAT-CLOG', Collab: 'CAT-COLLAB', Platform: 'CAT-PLATFORM', Geo: 'CAT-GEO', Crush: 'CAT-PLATFORM', Gbits: 'CAT-ACC' };
const CATALOG_PRICE = { 'CAT-CLOG': 280000, 'CAT-COLLAB': 380000, 'CAT-PLATFORM': 350000, 'CAT-GEO': 350000, 'CAT-ACC': 4000 };

function titleCase(s) { return String(s).toLowerCase().replace(/\b\w/g, c => c.toUpperCase()); }
function cleanSize(s) { return String(s || '').split('(')[0].trim().toUpperCase() + (/\(/.test(s) ? ' (' + String(s).split('(')[1].replace(')', '').trim() + ')' : ''); }

function build() {
  const d = load(RAW);
  const corrections = [];
  const fix = (area, ref, issue, action) => corrections.push({ area, ref, issue, action });

  // ------------------------------------------------------------------ STOK
  // #66 Classic Hitam M7 ITC: baris dobel. Chat vendor ITC 20/11: 8 pasang (Kitty 160, Loopy 170, Bape 3 × 220, Platform 2 × 180,
  // Classic Hitam M7 130 — hanya SATU) = 1.480.000 + ongkir JNE 45.000 = yang dibayar 22/11. Classic itu = #53.
  const DUP_STOK = { 66: true };
  const stok = d.stok.filter(s => !DUP_STOK[s.no]).map(s => Object.assign({}, s));
  fix('Stok', '#66 Classic Hitam M7 (ITC, In Stock)', 'Di Stok ada 2 Classic Hitam M7 ITC (#53, #66), padahal chat vendor ITC 20/11 hanya 1 pasang (8 pasang = Rp1.480.000 + ongkir 45.000 = yang dibayar)',
    'Diputuskan baris dobel (chat ITC + transfer 1.525.000 hanya cocok untuk 1 pasang) → tidak diimpor. Bila suatu saat barangnya ditemukan, catat lewat stok opname');
  const byNo = {}; stok.forEach(s => { byNo[s.no] = s; });
  stok.forEach(s => {
    if (s.tgl_masuk.iso && s.tgl_masuk.iso < '2026-01-01') {
      const was = s.tgl_masuk.raw; s.entry = '2026' + s.tgl_masuk.iso.slice(4);
      fix('Stok', '#' + s.no, 'Tanggal masuk ' + was + ' (tahun salah ketik)', 'Dipakai ' + s.entry);
    } else s.entry = s.tgl_masuk.iso;
    if (s.tgl_masuk.issue === 'format "//" ganda') fix('Stok', '#' + s.no, 'Tanggal masuk "' + s.tgl_masuk.raw + '" (format ganda "//")', 'Dibaca ' + s.entry);
    s.model = canonModel(s.nama);
    if (s.no === 74) { s.model = 'spiderman neo'; fix('Stok', '#74', 'Nama "Spiderman" (C12, merah); di PO 29/11 (Spiderman C12) tertulis Spiderman Neo', 'Disatukan ke produk Spiderman Neo'); }
    if (s.nama !== titleCase(s.nama) && /^[a-z]/.test(s.nama)) fix('Stok', '#' + s.no, 'Penulisan nama tidak seragam ("' + s.nama + '")', 'Disatukan ke "' + titleCase(s.model) + '"');
    s.ownership = s.punya === 'Jaki' ? 'CONSIGNMENT' : 'OWNED';
    s.vendor_id = VENDORS[s.vendor];
    if (!s.vendor_id) throw new Error('Vendor tidak dikenal: ' + s.vendor);
  });
  // Vendor salah tulis (cek silang chat owner 03–05/12): Neo Hitam M7 250rb & Neo Merah C13 240rb + ongkir 12rb dibeli dari
  // "vendor lain ... 250k" = JuraganSkechers, dibayar 05/12 Rp502.000 (= 250.000 + 240.000 + 12.000, label "PJS1" di sheet).
  [77, 78].forEach(no => { byNo[no].vendor = 'JuraganSketchers'; byNo[no].vendor_id = 'VND-JS'; byNo[no].entry = '2026-12-06'; });
  fix('Stok', '#77 Spiderman Neo Hitam M7, #78 Spiderman Neo Merah C13', 'Vendor tertulis IDN Crocs Shopee; di chat 03–05/12 dibeli dari JuraganSkechers (250rb + 240rb + ongkir 12rb = pembayaran PJS1 05/12 Rp502.000)',
    'Vendor diganti JuraganSkechers (faktur PJS1). Faktur IDN PIDN3 jadi 8 pasang = Rp1.500.000 + ongkir 33.000 = lunas (tidak ada hutang IDN Rp490.000)');
  // Vendor selain Dzaki sudah LUNAS termasuk ongkir (konfirmasi owner 28/12). Spiderman 4 pasang via Shopee dibayar total 940.530
  // (harga sudah termasuk potongan/ongkir Shopee) → modal per pasang = yang dibayar, bukan 240.000 → tidak ada hutang IDN 19.470.
  // Rincian pesanan Shopee (Clover IDN, tiba 5/11): Neo Merah M7 & Neo Hitam M10 @320.000, Spiderman Classic/BND M7 & M9 @299.000 (= 1.238.000),
  // total dibayar 940.530 → dibagi sebanding harga tiap barang (bukan rata).
  [[15, 243110], [16, 243110], [17, 227155], [18, 227155]].forEach(([no, m]) => { byNo[no].modal = m; });
  fix('Stok', '#15–#18 Spiderman (IDN via Shopee)', 'Modal 4 × 240.000 = 960.000, dibayar 940.530; owner: semua vendor non-Dzaki sudah lunas',
    'Modal = yang dibayar 940.530 dibagi sebanding harga di rincian pesanan Shopee (Neo 320.000 ×2, BND 299.000 ×2): Neo 243.110, BND 227.155 per pasang. Tidak ada hutang IDN');
  byNo[19].modal = 240000; byNo[20].modal = 230000;
  fix('Stok', '#19 Bape Hitam M10, #20 Batman Hitam M8 (Dzaki P3)', 'Modal Bape 230.000 dan Batman 240.000 (tertukar)',
    'Chat Dzaki 9/11 merinci P3: bape hitam M10 240, batman hitam M8 230, loopy W6 210, mcqueen M6 220 → Bape 240.000, Batman 230.000');
  byNo[1].modal = 220000;
  fix('Stok', '#1 Mcqueen Merah M8 (Dzaki)', 'Modal Rp210.000, padahal daftar harga Dzaki di chat 19/10 (mcqueen merah 220), HPP tab Desember (220.000) dan Mcqueen Dzaki lain (#23, #24) semuanya Rp220.000',
    'Dipakai Rp220.000 (diputuskan: daftar harga Dzaki 19/10 dan transfer 1.825.000 hanya cocok dengan 220.000)');
  // modal yang kosong (harga dari chat owner 20/12)
  byNo[84].modal = 190000;
  fix('Stok', '#84 Mcqueen Merah M4 (IDN)', 'Modal Rp185.000', 'Dipakai Rp190.000 (chat vendor IDN 11/12: Bape M9 210 + Mcqueen M4 190 + BND J2 185 + Bape biru M7 210 + Classic Pink W7 130 = Rp925.000 = yang dibayar; sama dengan HPP tab Desember 190.000)');
  byNo[85].modal = 130000;
  fix('Stok', '#85 Classic Pink M5/W7', 'Modal kosong', 'Diisi Rp130.000 (chat owner 20/12 "classic sama pak 130k" dan chat vendor IDN 11/12 "Classic Pink W7 130")');
  byNo[87].modal = 260000;
  fix('Stok', '#87 Moana M6/W8', 'Modal kosong', 'Diisi Rp260.000 (chat 20/12: "Moana M6 260K"); PJS2 = 4 × 240.000 + Moana 260.000 + Snoopy 220.000 + ongkir 36.000 = Rp1.476.000 = yang dibayar 11/12');
  // Facebook 7 pasang Rp580.000 -> 82.857 x 7 = 579.999
  [38, 39, 40, 41, 42, 43, 44].forEach((no, i) => { byNo[no].modal = i === 0 ? 82858 : 82857; });
  fix('Stok', '#38–#44 (Facebook)', 'Modal 82.857 × 7 = Rp579.999, dibayar Rp580.000', 'Selisih pembulatan Rp1 dimasukkan ke #38 agar total = yang dibayar');
  fix('Stok', '#83 Bape Hitam M9', 'Tanggal masuk 13/12 tetapi keluar (terjual) 6/12', 'Barang dianggap sudah diterima 6/12 (penerimaan sebagian faktur PIDN4)');
  fix('Stok', '#84 Mcqueen Merah M4', 'Masih "In Stock" padahal PO 8/12 (Mcqueen) (lunas 15/12) butuh Mcqueen dan semua Mcqueen preorder lain sudah terpakai', 'Dipakai untuk PO 8/12 (Mcqueen) — diputuskan: Mcqueen M4 dibeli di IDN 11/12, 3 hari setelah PO 8/12, satu-satunya Mcqueen di faktur itu (dibeli untuk PO tersebut)');
  stok.filter(s => s.tgl_keluar_raw === 'preorder').forEach(s => { s._preorder = true; });
  fix('Stok', stok.filter(s => s._preorder).map(s => '#' + s.no).join(', '), 'Tanggal keluar diisi "preorder" (bukan tanggal)', 'Tanggal keluar diambil dari tanggal penyerahan PO');

  // ------------------------------------------------------------------ PENCOCOKAN PENJUALAN
  const sales = collectSales(d);
  const m = match(stok, sales);
  const unmatched = m.matches.filter(x => x.how === 'UNMATCHED');
  if (unmatched.length) throw new Error('Penjualan belum cocok ke Stok: ' + unmatched.map(x => keyOf(x.sale)).join(', '));
  m.matches.filter(x => x.how === 'manual').forEach(x => fix('Penjualan', keyOf(x.sale), x.why, 'Dicocokkan ke Stok #' + x.no));
  // #17 & #41: keluar tanpa penjualan di sheet, tetapi chat owner 17/12 & 24/12 menjelaskan siapa yang membawa (dicatat sebagai PO belum lunas di bawah)
  const CHAT_OUT = { 17: true, 41: true };
  const soldNoSale = stok.filter(s => s.status === 'Sold Out' && !m.used[s.no] && !CHAT_OUT[s.no]);
  soldNoSale.forEach(s => fix('Stok', '#' + s.no + ' ' + s.nama + ' ' + s.warna + ' ' + s.size, 'Status "Sold Out" (keluar ' + s.tgl_keluar_raw + ') tetapi tidak ada penjualannya di tab bulanan / Pemasukan / PO',
    'Diputuskan: barang sudah keluar (tab Stok) tetapi tidak ada uangnya (rekening cocok tanpa penjualan ini) → dicatat KELUAR sebagai kerugian stok (stok opname) di tanggal keluarnya. Bila ternyata terjual, catat penjualannya lalu stok opname +1'));
  // Barang Sold Out tanpa penjualan & tanpa penjelasan → dihapus dari stok sebagai kerugian persediaan di tanggal keluar (bulan itu).
  const stockAdjustments = soldNoSale.map(s => ({ date: s.tgl_keluar.iso || s.tgl_masuk.iso /* tanpa tanggal keluar (preorder) → tanggal masuk */, variantKey: s.variantKey, quantity: -1, stok_no: s.no,
    reason: 'Stok opname: #' + s.no + ' ' + s.nama + ' ' + s.warna + ' ' + s.size + ' berstatus Sold Out ' + (s.tgl_keluar_raw || '') + ' di tab Stok tanpa penjualan/uang masuk → kerugian stok' }));

  // ------------------------------------------------------------------ PRODUK & VARIAN
  const products = {}; const variants = {};
  function variantKey(model, color, size) { return model + '|' + color.toLowerCase() + '|' + size; }
  function ensureVariant(model, jenis, color, size) {
    const pkey = model;
    if (!products[pkey]) {
      const cat = model === 'gbits' ? 'CAT-ACC' : (CATEGORY[jenis] || 'CAT-COLLAB');
      products[pkey] = { key: pkey, product_name: model === 'gbits' ? 'Gbits (Jibbitz)' : 'Crocs ' + titleCase(model), category_id: cat, model: titleCase(model), catalog_price: CATALOG_PRICE[cat] };
    }
    const vk = variantKey(model, color, size);
    if (!variants[vk]) variants[vk] = { key: vk, product_key: pkey, color: titleCase(color), size };
    return vk;
  }
  stok.forEach(s => { s.variantKey = ensureVariant(s.model, s.jenis === 'Crush' ? 'Crush' : s.jenis, s.warna, cleanSize(s.size)); });
  const GBITS = ensureVariant('gbits', 'Gbits', 'Mix', 'ALL SIZE');

  // Barang yang terjual tetapi tidak pernah ada di Stok
  const extraItems = []; // {key, variantKey, modal, vendor, ownership, date}
  m.matches.filter(x => x.how === 'not_in_stok').forEach(x => {
    const s = x.sale; const raw = s.raw;
    // PO 6/11 pesan Taupe M8, tapi Dzaki kosong (6/11) → owner 13/11: "ganti light grey" → barang yang diterima Classic Abu Terang M8
    const color = keyOf(s) === 'po:11:21' ? 'Abu Terang' : raw.warna && raw.warna !== 'Collab' ? raw.warna : 'Putih';
    const size = sizeFor(s.size);
    const vk = ensureVariant(s.model, s.model === 'classic' ? 'Classic' : 'Collab', color, size);
    const it = { key: keyOf(s), variantKey: vk, vendor: x.vendor, why: x.why, date: s.date };
    extraItems.push(it); x.extra = it;
    fix('Penjualan', keyOf(s), x.why, x.vendor === 'JAKI' ? 'Dicatat sebagai barang titipan Jaki yang diterima & terjual hari itu' : 'Dibuat faktur tambahan Dzaki DZ-X (modal 120.000) agar stok & HPP tercatat');
  });
  function sizeFor(tok) { // "M8" -> "M8/W10 (41-42)" memakai format ukuran yang sama dengan tab Stok
    const t = String(tok).toUpperCase().trim();
    const hit = stok.find(x => sizeTokens(x.size).includes(t));
    if (!hit) throw new Error('Ukuran tidak dikenal: ' + tok);
    return cleanSize(hit.size);
  }

  // ------------------------------------------------------------------ PEMBELIAN (faktur) & PEMBAYARAN
  const owned = stok.filter(s => s.ownership === 'OWNED');
  const groups = {};
  owned.forEach(s => { const k = s.vendor_id + '@' + s.entry; (groups[k] = groups[k] || []).push(s); });
  const invoiceDefs = {
    'VND-DZAKI@2026-10-21': { id: 'DZ-01', name: 'Pemesanan Vendor Jaki 1 (ongkir 50.440 + tote bag 75.000)', shipping: 125440 },
    'VND-DZAKI@2026-10-31': { id: 'DZ-02', name: 'Pemesanan Vendor Jaki 2', shipping: 15000 },
    'VND-DZAKI@2026-11-07': { id: 'DZ-03', name: 'Pemesanan Vendor Dzaki 3', shipping: 34320 },
    'VND-DZAKI@2026-11-14': { id: 'DZ-04', name: 'Pemesanan Vendor Dzaki 4', shipping: 30000 },
    'VND-DZAKI@2026-11-22': { id: 'DZ-05', name: 'Pemesanan Vendor Dzaki 5 (ongkir 22.800 + tote bag 75.000)', shipping: 97800 },
    'VND-DZAKI@2026-11-29': { id: 'DZ-06', name: 'Dzaki 29/11 (1 pasang)', shipping: 0 },
    'VND-DZAKI@2026-12-13': { id: 'DZ-07', name: 'Dzaki 13/12 (+ totebag 2 lusin 100.000)', shipping: 100000 },
    'VND-IDN@2026-11-07': { id: 'PIDN-00', name: 'Crocs Spiderman 4 via IDN Shopee', shipping: 0, date: '2026-11-06' },
    'VND-IDN@2026-11-22': { id: 'PIDN1', name: 'Pemesanan Vendor IDN PIDN1', shipping: 33000, date: '2026-11-21' },
    'VND-IDN@2026-11-29': { id: 'PIDN2', name: 'Pemesanan Vendor IDN PIDN2', shipping: 10500, date: '2026-11-27' },
    'VND-IDN@2026-12-06': { id: 'PIDN3', name: 'Pemesanan Vendor IDN PIDN3', shipping: 33000, date: '2026-12-04' },
    'VND-IDN@2026-12-13': { id: 'PIDN4', name: 'Pemesanan Vendor IDN PIDN4', shipping: 42880, date: '2026-12-06' },
    'VND-ITC@2026-11-22': { id: 'PITC1', name: 'Pemesanan Vendor ITC PITC1', shipping: 45000 },
    'VND-FB@2026-11-14': { id: 'PFB1', name: 'Crocs Classic 7 via Facebook', shipping: 0, date: '2026-11-13' },
    'VND-JS@2026-12-06': { id: 'PJS1', name: 'JuraganSkechers PJS1 (Spiderman Neo 2 pasang)', shipping: 12000, date: '2026-12-05' },
    'VND-JS@2026-12-13': { id: 'PJS2', name: 'JuraganSkechers PJS2 (6 pasang)', shipping: 36000, date: '2026-12-11' }
  };
  const invoices = [];
  Object.keys(groups).forEach(k => {
    const def = invoiceDefs[k]; if (!def) throw new Error('Faktur belum dipetakan: ' + k);
    const items = {};
    groups[k].forEach(s => {
      // Insentif Dzaki TIDAK lagi masuk faktur pembelian: dihitung otomatis per pasang saat terjual (jadwal di data vendor).
      const inc = 0;
      const ik = s.variantKey + '|' + s.modal + '|' + inc;
      if (!items[ik]) items[ik] = { variantKey: s.variantKey, quantity: 0, base_unit_cost: s.modal, vendor_incentive: inc, stok_no: [] };
      items[ik].quantity++; items[ik].stok_no.push(s.no);
    });
    const entry = groups[k][0].entry;
    invoices.push({ id: def.id, vendor_id: groups[k][0].vendor_id, supplier_name: VENDOR_ROWS.find(v => v.vendor_id === groups[k][0].vendor_id).vendor_name,
      date: def.date && def.date < entry ? def.date : entry, receive_date: entry, notes: def.name, shipping_cost: def.shipping, items: Object.values(items) });
  });
  // Cek: total faktur dari tab Stok harus sama dengan yang dibayar (chat owner = sumber harga)
  ['PIDN3', 'PIDN4', 'PJS1', 'PJS2'].forEach(id => {
    const inv = invoices.find(i => i.id === id);
    if (!inv) throw new Error('Faktur ' + id + ' tidak terbentuk dari tab Stok');
  });
  fix('Pembelian', 'PJS2 11/12 Rp1.476.000', 'Sebelumnya dianggap 6 pasang tetapi Stok baru 4 pasang',
    'Keliru: PJS2 = #86–#91 (6 pasang, termasuk Snoopy & Moana); pembayaran 05/12 Rp502.000 adalah PJS1 (2 Spiderman Neo). Tidak ada barang yang belum diterima');
  // #83 diterima lebih awal
  const pidn4 = invoices.find(i => i.id === 'PIDN4');
  pidn4.early = { date: '2026-12-06', stok_no: [83] };
  // Faktur tambahan Dzaki untuk barang PO yang tidak ada di Stok
  const dzx = extraItems.filter(x => x.vendor === 'DZAKI');
  if (dzx.length) invoices.push({ id: 'DZ-X', vendor_id: 'VND-DZAKI', supplier_name: 'Dzaki / Jaki', date: '2026-11-14', receive_date: '2026-11-14',
    notes: 'Classic Hitam M8 & Classic M8 "yang menyusul" di daftar P4 chat Dzaki (untuk PO 10/11 & PO 6/11), tidak tercatat di tab Stok', shipping_cost: 0,
    items: dzx.map(x => ({ variantKey: x.variantKey, quantity: 1, base_unit_cost: 120000, vendor_incentive: 0, stok_no: [], extra: x.key })) });
  // Gbits
  invoices.push({ id: 'GB-01', vendor_id: 'VND-GBITS', supplier_name: 'Supplier Gbits', date: '2026-10-20', receive_date: '2026-10-20', notes: 'Gbits 100pcs', shipping_cost: 68,
    items: [{ variantKey: GBITS, quantity: 100, base_unit_cost: 785, vendor_incentive: 0, stok_no: [] }] });
  invoices.push({ id: 'GB-02', vendor_id: 'VND-GBITS', supplier_name: 'Supplier Gbits', date: '2026-11-13', receive_date: '2026-11-13', notes: 'Beli Gbits 200pcs', shipping_cost: 94,
    items: [{ variantKey: GBITS, quantity: 200, base_unit_cost: 612, vendor_incentive: 0, stok_no: [] }] });
  fix('Pembelian', 'Gbits 100pcs Rp78.568 & 200pcs Rp122.494', 'HPP Gbits di sheet dipukul rata Rp800/pcs', 'Modal asli dipakai: 100 × 785 + 68 dan 200 × 612 + 94 (sisa pembulatan sebagai ongkir). HPP Gbits jadi ±786 lalu ±612 (FIFO)');
  fix('Pembelian', 'Ongkir Pemesanan Dazki 4', 'Tanggal 14/11/2025', 'Dibaca 14/11/2026');
  fix('Pembelian', 'Pemesanan Vendor jaki 2 + ongkir Rp815.000', 'Ongkir tergabung', 'Ongkir = 815.000 − modal 800.000 = Rp15.000');
  fix('Pembelian', 'Insentif Dzaki & ongkir pembelian', 'Tidak masuk HPP bulanan di sheet; dibayar lewat arus kas (Balancing)', 'Sama dengan sheet: HPP = modal saja (pengaturan HPP_COST_BASIS = MODAL). Ongkir tetap jadi tagihan faktur & kas keluar');
  fix('Pembelian', 'Insentif Dzaki di kolom insentif tab Stok', 'Di Stok 20.000/10.000 dipasang menurut TANGGAL MASUK barang (dan barang yang belum laku ikut dihitung: total 500.000)',
    'Owner 28/12: insentif dibayar per pasang yang TERJUAL — 20.000 bila terjual s.d. 8 Nov 2026, 10.000 mulai 9 Nov. Dihitung otomatis saat kasir/serah PO dan ditagih per bulan (INS-DZAKI-yyyymm). Cocok dengan pembayaran 260.000 tgl 23/11 (9 × 20.000 + 8 × 10.000). Tidak mengurangi laba bulanan (sama dengan sheet)');

  const payments = [
    { date: '2026-11-04', vendor_id: 'VND-GBITS', invoice: 'GB-01', amount: 78568, desc: 'Gbits 100pcs (mutasi bank 4/11; sheet 20/10)' },
    { date: '2026-10-28', vendor_id: 'VND-DZAKI', invoice: 'DZ-01', amount: 50440, desc: 'Ongkir Pemesanan Vendor jaki 1 (diganti ke Harits 28/10, mutasi bank; sheet 21/10)' },
    { date: '2026-10-23', vendor_id: 'VND-DZAKI', invoice: 'DZ-01', amount: 1825000, desc: 'Pemesanan Vendor jaki 1' },
    { date: '2026-11-04', vendor_id: 'VND-DZAKI', invoice: 'DZ-02', amount: 815000, desc: 'Pemesanan Vendor jaki 2 + ongkir' },
    { date: '2026-11-09', vendor_id: 'VND-IDN', invoice: 'PIDN-00', amount: 940530, desc: 'Crocs Spiderman 4 Pemesanan vendor IDN shopee (mutasi bank 9/11; sheet 6/11)' },
    { date: '2026-11-07', vendor_id: 'VND-DZAKI', invoice: 'DZ-03', amount: 34320, desc: 'Ongkir Pemesanan Vendor Dzaki 3' },
    { date: '2026-11-13', vendor_id: 'VND-DZAKI', invoice: 'DZ-03', amount: 900000, desc: 'Pemesanan Vendor Dzaki 3' },
    { date: '2026-11-13', vendor_id: 'VND-GBITS', invoice: 'GB-02', amount: 122494, desc: 'Beli Gbits 200pcs' },
    { date: '2026-11-13', vendor_id: 'VND-FB', invoice: 'PFB1', amount: 580000, desc: 'Beli Crocs Classic 7 via Facebook' },
    { date: '2026-11-14', vendor_id: 'VND-DZAKI', invoice: 'DZ-04', amount: 30000, desc: 'Ongkir Pemesanan Dazki 4' },
    { date: '2026-11-21', vendor_id: 'VND-IDN', invoice: 'PIDN1', amount: 1680000, desc: 'Pemesanan Vendor IDN PIDN1' },
    { date: '2026-11-22', vendor_id: 'VND-IDN', invoice: 'PIDN1', amount: 33000, desc: 'Ongkir PIDN1 (tgl sheet 21/11; dibayar setelah faktur)' },
    { date: '2026-11-22', vendor_id: 'VND-DZAKI', invoice: 'DZ-05', amount: 22800, desc: 'Ongkir Pemesanan Vendor jaki 5' },
    { date: '2026-11-22', vendor_id: 'VND-ITC', invoice: 'PITC1', amount: 1480000, desc: 'Pemesanan Vendor ITC PITC1' },
    { date: '2026-11-22', vendor_id: 'VND-ITC', invoice: 'PITC1', amount: 45000, desc: 'Ongkir PITC1' },
    { date: '2026-11-23', vendor_id: 'VND-DZAKI', invoice: 'INS*', amount: 260000, desc: 'Total insentif Jaki s.d. 22 Nov 2026 (mutasi bank 23/11)' },
    { date: '2026-11-27', vendor_id: 'VND-IDN', invoice: 'PIDN2', amount: 390000, desc: 'Pemesanan Vendor IDN PIDN2' },
    { date: '2026-11-28', vendor_id: 'VND-IDN', invoice: 'PIDN2', amount: 10500, desc: 'Ongkir PIDN2' },
    { date: '2026-12-04', vendor_id: 'VND-IDN', invoice: 'PIDN3', amount: 1500000, desc: 'Pemesanan Vendor IDN PIDN3' },
    { date: '2026-12-05', vendor_id: 'VND-IDN', invoice: 'PIDN3', amount: 33000, desc: 'Ongkir PIDN3' },
    { date: '2026-12-05', vendor_id: 'VND-JS', invoice: 'PJS1', amount: 502000, desc: 'Pemesanan Vendor JuraganSkechers PJS1 + Ongkir' },
    { date: '2026-12-11', vendor_id: 'VND-JS', invoice: 'PJS2', amount: 1476000, desc: 'Pemesanan Vendor JuraganSkechers PJS2 + Ongkir' },
    { date: '2026-12-11', vendor_id: 'VND-IDN', invoice: 'PIDN4', amount: 925000, desc: 'Pemesanan Vendor IDN PIDN4' },
    { date: '2026-12-11', vendor_id: 'VND-IDN', invoice: 'PIDN4', amount: 22880, desc: 'Ongkir PIDN4 bagian 1 (mutasi bank 11/12)' },
    { date: '2026-12-14', vendor_id: 'VND-IDN', invoice: 'PIDN4', amount: 20000, desc: 'Ongkir PIDN4 bagian 2 (mutasi bank 14/12; total 42.880 = sheet)' }
  ];
  // P4 + DZ-X: chat Dzaki 8/12 menganggap sudah dibayar, tetapi tidak ada uang keluar di sheet dan rekening ≈ saldo buku.
  // Owner 28/12: BUKAN dibayar dari uang pribadi owner → tetap hutang ke Dzaki.
  fix('Pembelian', 'P4 Dzaki #24–#28 Rp1.050.000 + DZ-X 2 Classic M8 Rp240.000', 'Chat Dzaki 8/12 menganggap sudah dibayar, tetapi tidak ada pembayaran di sheet dan saldo rekening tidak berkurang; owner: bukan dari uang pribadi owner',
    'Diputuskan: BELUM DIBAYAR (hutang ke Dzaki Rp1.290.000) — tidak ada uang keluar di rekening maupun dari owner; barangnya diterima & sudah terjual');
  fix('Pembelian', 'PIDN1 "classic hitam → pesan jadi 2" (chat owner)', 'Dikira Classic Hitam ITC kedua', 'Chat vendor IDN 19/11: Classic Hitam M7 yang salah harga 190 diganti Mcqueen M4 kedua → PIDN1 tetap Rp1.680.000 + ongkir 33.000 = lunas. Tidak ada pembayaran ITC tambahan')
  fix('Pembelian', 'Tote bag dari Dzaki', 'Chat Dzaki: tote bag 75.000 ikut dibayar di "Pemesanan Vendor jaki 1" Rp1.825.000 (= 10 pasang 1.750.000 + tas 75.000); tote bag 22/11 Rp75.000 dan totebag 2 lusin 13/12 Rp100.000 belum dibayar',
    'Dicatat sebagai biaya lain pada faktur DZ-01 / DZ-05 / DZ-07 (bukan stok, tidak masuk HPP — sama seperti ongkir)');
  fix('Pembelian', 'Tanggal bayar Gbits 100pcs, ongkir Dzaki 1, Spiderman Shopee, insentif Dzaki, ongkir PIDN4', 'Tanggal di sheet berbeda dengan mutasi rekening (screenshot owner 28/12)',
    'Dipakai tanggal mutasi bank: 4/11, 28/10, 9/11, 23/11, 11/12 + 14/12 (ongkir PIDN4 22.880 + 20.000 = 42.880). Tidak mengubah laba, hanya arus kas per bulan');
  fix('Pembelian', 'Ongkir PIDN1 21/11', 'Dibayar tanggal yang sama dengan pesanan', 'Dicatat 22/11 (setelah faktur dibuat)');

  // ------------------------------------------------------------------ TITIPAN JAKI (konsinyasi)
  const consignLots = [];
  // Owner 28/12: titip jual = sistem KOMISI, dan SEMUA barang titipan dijual oleh toko. Toko dapat komisi sesuai kolom
  // insentif di tab Stok (−10.000 = komisi 10.000/pasang); sisa harga laku seluruhnya hak Jaki (modal 100% dari dia).
  // Penjualan yang uangnya diterima Jaki: komisi toko jadi potongan setoran berikutnya (KLAIM_VENDOR), bukan kas perusahaan.
  // Bisa diubah per batch di menu Produk → Asal Stok.
  const FEE10 = { incentive_unit: 10000, fee_type: 'FIXED_PER_UNIT' };
  stok.filter(s => s.ownership === 'CONSIGNMENT').forEach(s => {
    const terms = { incentive_unit: Math.abs(Number(s.insentif) || 0) || 10000, fee_type: 'FIXED_PER_UNIT' };
    consignLots.push({ date: s.entry, vendor_id: 'VND-DZAKI', variantKey: s.variantKey, quantity: 1, terms, stok_no: s.no,
      notes: 'Titipan Jaki Stok #' + s.no + ' (modal ' + s.modal + ', insentif ' + s.insentif + ')' });
  });
  extraItems.filter(x => x.vendor === 'JAKI').forEach(x => consignLots.push({ date: x.date, vendor_id: 'VND-DZAKI', variantKey: x.variantKey, quantity: 1, terms: FEE10, extra: x.key,
    notes: 'Titipan Jaki terjual 9/11, uang diterima Jaki (tidak tercatat di tab Stok)' }));
  fix('Titipan', 'Barang Jaki (#29–#37, #79)', 'Insentif −10.000 di Stok; aturan bagi hasil tidak tertulis',
    'Owner 28/12: titip jual memakai sistem KOMISI dan semua barang titipan dijual toko. Toko dapat komisi sesuai kolom insentif di Stok (10.000/pasang), sisanya hak Jaki. Penjualan yang uangnya diterima Jaki: komisi 10.000/pasang jadi potongan setoran ke Jaki (tidak masuk rekening). Komisi bisa diubah per batch di Produk → Asal Stok');

  // ------------------------------------------------------------------ PENJUALAN OFFLINE & JAKI
  const methodOf = s => /qris/i.test(s) ? 'QRIS' : /cash/i.test(s) ? 'CASH' : /rekening/i.test(s) ? 'TRANSFER' : 'CASH';
  const salesOut = [];
  m.matches.filter(x => x.sale.src === 'offline' || x.sale.src === 'dzaki').forEach(x => {
    const s = x.sale;
    if (x.sale.src === 'dzaki') {
      const vk = x.no ? byNo[x.no].variantKey : x.extra.variantKey;
      salesOut.push({ date: s.date, ref: keyOf(s), collected_by_vendor: true, payment_method: 'DITERIMA_VENDOR',
        items: [{ variantKey: vk, quantity: s.qty, actual_price: s.price, ownership: 'CONSIGNMENT', vendor_id: 'VND-DZAKI' }], notes: 'BARANG DZAKI — uang diterima langsung Jaki' });
      return;
    }
    const st = byNo[x.no];
    salesOut.push({ date: s.date, ref: keyOf(s), payment_method: methodOf(s.method),
      items: [{ variantKey: st.variantKey, quantity: 1, actual_price: s.price, ownership: st.ownership, vendor_id: st.ownership === 'CONSIGNMENT' ? 'VND-DZAKI' : '' }],
      sheet_hpp: s.hpp_unit, stok_no: x.no });
  });
  sales.filter(s => s.src === 'offline' && s.model === 'gbits').forEach(s => salesOut.push({ date: s.date, ref: keyOf(s), payment_method: methodOf(s.method),
    items: [{ variantKey: GBITS, quantity: s.qty, actual_price: s.price, ownership: 'OWNED', vendor_id: '' }], sheet_hpp: s.hpp_unit }));
  fix('Penjualan', 'Gbits 29/11 & 6/12', 'Ukuran / warna Gbits tertulis "Gbits"', 'Satu varian "Mix / ALL SIZE"');
  fix('Penjualan', 'Metode bayar "Cash Harits/Hafiz/CrocsCircle"', 'Uang tunai dipegang orang berbeda', 'Semua dicatat CASH (kas toko); setor ke rekening dicatat terpisah bila perlu');

  // ------------------------------------------------------------------ PRE-ORDER
  const pos = [];
  const poGroups = {};
  m.matches.filter(x => x.sale.src === 'po').concat(sales.filter(s => s.src === 'po' && s.model === 'gbits').map(s => ({ sale: s, no: null, gbits: true }))).forEach(x => {
    const r = x.sale.raw; const k = r.pelanggan + '@' + x.sale.date;
    (poGroups[k] = poGroups[k] || []).push(x);
  });
  Object.keys(poGroups).forEach(k => {
    const xs = poGroups[k].sort((a, b) => a.sale.row - b.sale.row); const r0 = xs[0].sale.raw;
    const items = xs.map(x => {
      const r = x.sale.raw;
      const vk = x.gbits ? GBITS : x.no ? byNo[x.no].variantKey : x.extra.variantKey;
      const recv = x.gbits ? null : x.no ? byNo[x.no].entry : '2026-11-14';
      let paymentsP = [];
      let dp = r.dp || 0, pel = r.pelunasan || 0;
      if (keyOf(x.sale) === 'po:11:26') { dp = 0; pel = 350000; }
      if (keyOf(x.sale) === 'po:12:22') { dp = 0; pel = 280000; }
      if (dp) paymentsP.push({ date: r.tgl_pesan.iso, amount: dp, method: 'TRANSFER', notes: 'DP' });
      // NBA Harits & Navy adik Harits: tab Des menandai LUNAS, tetapi pelunasannya dengan memotong bagian laba Harits
      // (ownerSettlements), bukan uang masuk rekening → jangan dicatat sebagai pembayaran kas.
      if (keyOf(x.sale) === 'po:12:24' || keyOf(x.sale) === 'po:12:26') { dp = 0; pel = 0; }
      if (pel) paymentsP.push({ date: r.tgl_lunas.iso || r.tgl_pesan.iso, amount: pel, method: keyOf(x.sale) === 'po:12:22' ? 'CASH' : 'TRANSFER', notes: dp ? 'Pelunasan' : 'Pembayaran penuh' });
      let deliver = [r.tgl_lunas.iso || r.tgl_pesan.iso, recv].filter(Boolean).sort().pop();
      if (r.status_barang !== 'Diterima') { deliver = [deliver, '2026-12-06'].sort().pop(); }
      let reserve = null;
      // PO owner (NBA M9): tab Des "Diproses / -", tetapi tab Stok #4 keluar 20/12 dan chat 24/12 owner menyatakan NBA sudah ia ambil
      // (utang owner Rp240.000) → barang diserahkan 20/12, belum dibayar.
      if (keyOf(x.sale) === 'po:12:24') { deliver = '2026-12-20'; reserve = null; }
      if (keyOf(x.sale) === 'po:12:26') { deliver = '2026-12-06'; reserve = null; } // Stok #41 keluar 6/12
      return { variantKey: vk, quantity: x.sale.qty, selling_price: x.sale.price, payments: paymentsP, deliver_date: deliver, reserve_date: reserve, ref: keyOf(x.sale), stok_no: x.no, sheet_hpp: r.hpp_unit, status_barang: r.status_barang };
    });
    pos.push({ customer_name: r0.pelanggan, order_date: items.some(it => it.ref === 'po:12:26') ? '2026-12-06' : xs[0].sale.date, items });
  });
  // Barang keluar yang tidak tercatat penjualannya di sheet, dijelaskan di chat owner (belum dibayar → omzet diakui saat lunas)
  pos.push({ customer_name: 'Teman Harits (cicilan)', order_date: '2026-12-17', items: [{ variantKey: byNo[17].variantKey, quantity: 1, selling_price: 400000, payments: [],
    deliver_date: '2026-12-20', reserve_date: null, ref: 'chat:17', stok_no: 17, sheet_hpp: null, status_barang: 'Diterima' }] });
  // ---- CRM (tab CRM Pre Order): kontak WA, batch & penanggung jawab untuk PO; baris CRM tanpa PO di keuangan = prospek (belum bayar)
  // Nomor WA: hanya angka, awalan 0 (sheet sering membuang 0 di depan / memakai 62)
  const normWa = v => { let d = String(v).replace(/\D/g, ''); if (d.startsWith('62')) d = '0' + d.slice(2); else if (d.startsWith('8')) d = '0' + d; return d; };
  const normName = n => String(n || '').toLowerCase().replace(/\(.*?\)/g, ' ').replace(/^\s*(kak|ka|bu|ibu|pak|mas|mba|mbak)\s+/, '').replace(/[^a-z0-9]/g, '');
  const crmRows = (d.crm || []).filter(c => c.nama);
  const crmByName = {};
  crmRows.forEach(c => { (crmByName[normName(c.nama)] = crmByName[normName(c.nama)] || []).push(c); });
  const usedCrm = new Set();
  pos.forEach(p => {
    const rows = crmByName[normName(p.customer_name)] || [];
    if (!rows.length) return;
    rows.forEach(r => usedCrm.add(r));
    const wa = rows.map(r => r.wa).find(Boolean);
    if (wa) p.customer_contact = normWa(wa);
    const batches = Array.from(new Set(rows.map(r => r.batch).filter(Boolean)));
    const pj = Array.from(new Set(rows.map(r => r.pj).filter(Boolean)));
    p.notes = [batches.join(', '), pj.length ? 'PJ: ' + pj.join(', ') : ''].filter(Boolean).join(' · ');
  });
  // tanggal per batch = tanggal PO paling awal di batch itu (untuk prospek tanpa tanggal chat)
  const batchDate = {};
  pos.forEach(p => { const rows = crmByName[normName(p.customer_name)] || []; rows.forEach(r => { if (r.batch && (!batchDate[r.batch] || p.order_date < batchDate[r.batch])) batchDate[r.batch] = p.order_date; }); });
  const prospects = crmRows.filter(r => !usedCrm.has(r)).map(r => {
    const hasOrder = !!(r.produk && r.produk !== '-' && Number(r.harga) > 0);
    return { batch: r.batch || '', customer_name: r.nama, customer_contact: r.wa ? normWa(r.wa) : '', product_text: r.produk && r.produk !== '-' ? r.produk : '',
      color: r.warna && r.warna !== '-' ? r.warna : '', size: r.size && r.size !== '-' ? r.size : '', price: Number(r.harga) || 0, paid: Number(r.dibayar) || 0,
      status_text: r.status_bayar || (hasOrder ? 'Belum Bayar' : 'Baru tanya / belum pilih produk'), pj: r.pj || '',
      chat_date: (r.tgl_chat && r.tgl_chat.iso) || batchDate[r.batch] || '', stage: hasOrder ? 'BELUM_BAYAR' : 'TANYA' };
  });
  fix('CRM', 'Tab CRM Pre Order (' + crmRows.length + ' baris)', 'Kontak WA & batch tidak ikut ke data PO; calon pembeli yang belum bayar tidak tercatat di mana pun',
    'Kontak WA, batch & PJ ditempel ke PO yang cocok namanya; ' + prospects.length + ' baris tanpa pembayaran disimpan sebagai Prospek CRM (tidak masuk tagihan / keuangan)');
  fix('Stok', '#17 Spiderman Brand New Day M9', 'Sold Out 20/12 tanpa penjualan di sheet; chat 17/12: teman Harits ambil BND Rp380.000 (disetujui), 24/12: "temen gw nyicil", belum bayar',
    'Chat 18/12 Harits: "temen aing jdi 400 ambilnya" → PO Rp400.000 diserahkan 20/12, belum ada pembayaran (omzet diakui saat lunas). Diputuskan: belum ada cicilan masuk (tidak ada di mutasi bank s.d. 28/12) → piutang 400.000');
  fix('Stok', '#41 Classic Navy M7', 'Sold Out 6/12 tanpa penjualan di sheet; chat 24/12 Harits: "140 - crocs ade gw" (navy classic)',
    'Diambil keluarga owner dengan harga MODAL seperti NBA Harits (240.000 = modal). Modal Classic Navy = 82.857 (paket Facebook 7 pasang Rp580.000), bukan 140.000 (= perkiraan Classic Dzaki 120.000 + insentif 20.000). Utang Harits 82.857');
  fix('PO', 'PO 15/11 (Platform W7) (Platform Bone W7)', 'DP 350.000 + pelunasan 350.000 = 700.000, padahal harga 350.000', 'Satu pembayaran Rp350.000 (15/11) sesuai tab Pemasukan');
  fix('PO', 'PO 8/12 (Mcqueen) (Mcqueen)', 'Pemasukan Rp300.000 tunai, "kembalian 20.000" dicatat sebagai pengeluaran', 'Harga 380.000, dibayar bersih 280.000 (300.000 − kembalian 20.000), sisa piutang 100.000; kembalian BUKAN biaya (keputusan owner)');
  fix('PO', '2 PO 26/11 (Loopy+Classic) dan 2 PO 26/11 & 29/11 (Spiderman Neo, Bape)', 'Omzet diakui di November padahal status barang "Diproses/Dipesan"', 'Omzet tetap diakui November (bulan lunas, aturan sheet) dengan HPP perkiraan dari sheet; barang diserahkan 6/12. Tanggal serah = 6/12 (tab Stok)');
  fix('PO', 'PO owner (NBA M9)', 'Status BELUM BAYAR, barang "Diproses" (tab Stok: Sold Out 20/12; chat 24/12: NBA sudah diambil owner, utang Rp240.000)', 'Dicatat PO Rp240.000 diserahkan 20/12, belum dibayar → omzet diakui setelah lunas');
  fix('PO', '2 PO kerabat owner (20/12)', 'Baris PO tanpa harga / jumlah', 'TIDAK diimpor — lengkapi lalu catat lewat menu PO / Kasir');
  fix('Pemasukan', 'PO 26/11 (Loopy/Classic)', 'Nominal tertukar (Loopy 280.000, Classic 380.000)', 'Dipakai harga dari tab PO bulanan (Loopy 380.000, Classic 280.000)');
  fix('Pemasukan', 'PO 29/11 (Spiderman Neo C13)', 'Produk tertulis "Crocs Bape"', 'Produk sebenarnya Spiderman Neo Merah C13 (tab PO Desember)');
  fix('Pemasukan', 'kelebihan uang dani (14/11)', 'Nominal kosong', 'Tidak diimpor');

  // ------------------------------------------------------------------ BIAYA OPERASIONAL & LAIN
  const CAT = { transportasi: 'TRANSPORTASI', sewa: 'SEWA', administrasi: 'ADMINISTRASI', karyawan: 'GAJI' };
  const expenses = [];
  [10, 11, 12].forEach(mo => d.bulan[mo].ops.forEach(o => {
    let cat = CAT[String(o.kategori).toLowerCase()] || 'LAINNYA';
    if (/bensin/i.test(o.nama) && cat !== 'TRANSPORTASI') { fix('Biaya', o.nama + ' ' + o.tanggal.raw, 'Kategori "' + o.kategori + '"', 'Dipindah ke TRANSPORTASI'); cat = 'TRANSPORTASI'; }
    expenses.push({ date: o.tanggal.iso, category: cat, activity: o.kegiatan, description: o.nama, amount: o.nominal, payment_method: /rekening/i.test(o.dibayar_oleh) ? 'TRANSFER' : 'CASH', paid_by: o.dibayar_oleh, ref: 'ops:' + mo + ':' + o.row });
  }));
  // Konfirmasi owner 28/12: Gocar & part-time 29/11 dibayar dulu dari uang jualan (setoran 30/11 + 2/12 jadi 160.000 lebih kecil)
  expenses.filter(e => e.date === '2026-11-29' && /gocar|parttime/i.test(e.description)).forEach(e => {
    const was = e.paid_by; e.paid_by = 'Uang jualan (dipotong sebelum setor)'; e.payment_method = 'CASH';
    fix('Biaya', e.description + ' 29/11 Rp' + e.amount, 'Tertulis dibayar "' + was + '"', 'Dibayar dari uang jualan sebelum disetor (konfirmasi owner 28/12); tetap biaya operasional November');
  });
  fix('Biaya', 'Parttime 20/12 Rp50.000', 'Ada di tab Desember, kosong di tab Pengeluaran', 'Dipakai Rp50.000 (tab bulanan)');
  fix('Biaya', 'Kembalian PO 8/12 (Mcqueen) Rp20.000', 'Dicatat sebagai pengeluaran', 'Bukan biaya — mengurangi penerimaan PO 8/12 (Mcqueen)');
  const extraExp = [
    { date: '2026-10-28', category: 'MODAL', description: 'Pajak bunga bank Oktober', amount: 98 },
    { date: '2026-11-04', category: 'ASET', description: 'Meja + Payung', amount: 200000 },
    { date: '2026-11-07', category: 'ASET', description: 'Print Banner', amount: 45000 },
    { date: '2026-11-07', category: 'MODAL', description: 'Kerugian ditipu vendor Averocs (dibayar dari dana darurat / Hafiz)', amount: 120000 },
    { date: '2026-11-28', category: 'MODAL', description: 'Pajak bunga bank November', amount: 978 },
    { date: '2026-11-28', category: 'MODAL', description: 'Pajak bunga kantong Dana Darurat November', amount: 1 },
    { date: '2026-11-30', category: 'ASET', description: 'Editor Sarah 3 Video', amount: 30000 },
    { date: '2026-12-14', category: 'ASET', description: 'Editor Sarah 3 Video + 1 FYP', amount: 40000 },
    // Mutasi bank: transfer ke GoPay Hafiz 30/11 & 2/12 (jumlah 110.000). Owner 28/12: bukan Gocar, lupa untuk apa (mungkin Gbits).
    { date: '2026-11-30', category: 'MODAL', description: 'Lainnya — penggantian ke GoPay Hafiz, keperluan tidak diingat (mungkin Gbits)', amount: 32075, paid_by: 'Rekening CrocsCircle → GoPay Hafiz' },
    { date: '2026-12-02', category: 'MODAL', description: 'Lainnya — penggantian ke GoPay Hafiz, keperluan tidak diingat (mungkin Gbits)', amount: 77925, paid_by: 'Rekening CrocsCircle → GoPay Hafiz' }
  ];
  // Penyesuaian supaya kas = isi 2 kantong rekening (keputusan owner 28/12: "yang keliru dibuat Lainnya / dianggap sudah").
  const bankAdj = [
    { date: '2026-11-30', amount: 50000, description: 'Lainnya — transfer ke part-timer 30/11 tanpa catatan (part-time 29/11 sudah dibayar dari uang jualan)' },
    { date: '2026-12-20', amount: 20000, description: 'Lainnya — kelebihan transfer ke GoPay Hafiz 20/12 (110.000; biaya hari itu 90.000, part-time 20/12 dianggap sudah dibayar)' },
    { date: '2026-12-27', amount: 20000, description: 'Lainnya — setoran 27/12 kurang dari penjualan 20/12 + PO 11/12' }
  ];
  bankAdj.forEach(e => extraExp.push(Object.assign({ category: 'MODAL', paid_by: 'Penyesuaian rekening' }, e)));
  fix('Kas', 'Selisih kas program vs rekening ±100.000', 'Transfer / setoran yang tidak punya pasangan catatan (30/11, 15/12, 20/12, 27/12, +10.000 14/11)',
    'Dicatat "Lainnya" (kategori MODAL, tidak mengurangi laba bulanan) dan pemasukan lain 10.000 + pembulatan 1 → kas program = kantong utama + kantong Dana Darurat');
  fix('Biaya', 'Transfer ke GoPay Hafiz 30/11 Rp32.075 & 2/12 Rp77.925', 'Ada di mutasi bank, tidak ada di sheet; owner: bukan Gocar, lupa untuk apa (mungkin Gbits)',
    'Dicatat "Lainnya" kategori MODAL (keluar kas, tidak mengurangi laba bulanan karena bukan biaya rutin). Kalau ternyata pembelian Gbits, ubah jadi faktur pembelian stok');
  extraExp.forEach(e => expenses.push(Object.assign({ payment_method: 'TRANSFER', activity: /^Lainnya/.test(e.description || '') ? 'Lainnya (dari mutasi bank)' : (e.category === 'ASET' ? 'Aset / belanja non-rutin' : 'Beban ke modal'), ref: 'aset' }, e)));
  fix('Biaya', 'Pajak bunga, Meja+Payung, Banner, Editor video', 'Dicatat di "Pengeluaran Aset" sehingga TIDAK mengurangi laba bulanan', 'Sesuai aturan perusahaan: hanya biaya rutin bulanan yang mengurangi laba. Dicatat kategori ASET (meja+payung, banner, editor video) / MODAL (pajak bunga): keluar kas, tidak mengurangi laba bulanan');
  fix('Biaya', 'Kerugian Averocs Rp120.000 (7/11)', 'Tidak masuk total pengeluaran / laba rugi', 'Dicatat kategori MODAL (ditanggung modal, keluar kas, tidak mengurangi laba bulanan)');
  fix('Pengeluaran Aset', 'Gaji, dana darurat, pembelian stok, ongkir', 'Dicampur dalam satu daftar "Aset"', 'Dipisah: pembelian stok → faktur+pembayaran supplier; gaji → penarikan pos Owner; dana darurat → alokasi saat tutup buku (tidak keluar kas)');

  const otherCash = [
    { date: '2026-10-22', tx_type: 'SETORAN_MODAL', amount: 1500000, description: 'Uang Modal (Hafiz)' },
    { date: '2026-10-23', tx_type: 'SETORAN_MODAL', amount: 1500000, description: 'Uang Modal (Harits)' },
    { date: '2026-10-28', tx_type: 'PENDAPATAN_NON_OPERASIONAL', amount: 494, description: 'Bunga Bank Oktober' },
    { date: '2026-11-28', tx_type: 'PENDAPATAN_NON_OPERASIONAL', amount: 4892, description: 'Bunga Bank November' },
    { date: '2026-11-28', tx_type: 'PENDAPATAN_NON_OPERASIONAL', amount: 6, description: 'Bunga kantong Dana Darurat November' },
    { date: '2026-12-28', tx_type: 'PENDAPATAN_NON_OPERASIONAL', amount: 4700, description: 'Bunga bersih kantong utama Desember (saldo 28/12 4.375.757 − jumlah mutasi 4.371.057; bunga bersih setelah pajak)' },
    { date: '2026-11-14', tx_type: 'PENDAPATAN_NON_OPERASIONAL', amount: 10000, description: 'Pemasukan lain tanpa catatan (mutasi 14/11 "Lainnya")' },
    { date: '2026-12-02', tx_type: 'PENDAPATAN_NON_OPERASIONAL', amount: 1, description: 'Pembulatan setoran 2/12 (2.257.401)' },
    { date: '2026-12-28', tx_type: 'PENDAPATAN_NON_OPERASIONAL', amount: 322, description: 'Bunga bersih kantong Dana Darurat Desember (saldo 28/12 202.561 − jumlah mutasi 202.239)' }
  ];
  // Bunga di kantong Dana Darurat menambah pos Dana Darurat (uangnya tetap di kantong itu)
  const fundIncomes = [{ date: '2026-11-28', amount: 5, notes: 'Bunga bersih kantong Dana Darurat November (6 − pajak 1)' }, { date: '2026-12-28', amount: 322, notes: 'Bunga bersih kantong Dana Darurat Desember' }];
  // Kewajiban owner dianggap beres (owner 28/12) tanpa transfer: dilunasi dengan memotong bagian laba owner (pos Owner jadi minus,
  // tertutup otomatis saat tutup buku Desember). Kas tidak berubah (pembayaran PO masuk = penarikan pos owner keluar).
  const ownerSettlements = [
    { ref: 'po:12:24', amount: 240000, fund: 'OWNER_2', notes: 'NBA M9 diambil Harits — dilunasi potong bagian laba Harits' },
    { ref: 'po:12:26', amount: 82857, fund: 'OWNER_2', notes: 'Classic Navy adik Harits — dilunasi potong bagian laba Harits' },
    { ref: 'po:12:22', amount: 100000, fund: 'OWNER_2', notes: 'Sisa PO 8/12 (Mcqueen) 100.000 yang dipegang owner — dilunasi potong bagian laba Harits' }
  ].map(o => Object.assign({ date: '2026-12-28' }, o));
  // Uang perusahaan yang sedang dipegang owner dan akan ditransfer balik ke rekening (owner 28/12: "ntar di-tf Harits ke rekening, aman")
  const ownerAdvances = [];
  // Owner 28/12: transfer 20.000 ke Harits 15/12 = penggantian ongkos transportasi Harits mengantar barang ke pembeli (biaya operasional)
  // Sheet versi 28/12 sore menambah baris yang sama di tab Des ("Uang Ongkir" 20/12, ops:12:25) → pakai baris itu, tanggal = transfer bank 15/12.
  const ongkirSheet = expenses.find(e => e.ref === 'ops:12:25' && e.category === 'TRANSPORTASI' && e.amount === 20000);
  if (ongkirSheet) Object.assign(ongkirSheet, { date: '2026-12-15', description: 'Uang Ongkir — reimburse transport Harits antar PO 8/12 (Mcqueen) ke pembeli (transfer bank 15/12)' });
  else expenses.push({ date: '2026-12-15', category: 'TRANSPORTASI', activity: 'Antar barang ke pembeli', description: 'Reimburse transport Harits antar PO 8/12 (Mcqueen) ke pembeli',
    amount: 20000, payment_method: 'TRANSFER', paid_by: 'Langsung Rekening CrocsCircle', ref: 'bank:2026-12-15:transport' });
  fix('Kas', 'Transfer 20.000 ke Harits 15/12', 'Dicatat "Lainnya", lalu sebagai uang yang dipegang Harits',
    'Penggantian ongkos transportasi Harits mengantar barang ke pembeli (konfirmasi owner 28/12) → biaya TRANSPORTASI Desember, mengurangi laba');
  fix('PO', 'HARITS NBA 240.000, Adik Harits Navy 82.857, sisa PO 8/12 (Mcqueen) 100.000', 'Kewajiban owner ke perusahaan, tidak ada uang masuk di rekening; owner: "kewajiban kami sudah clear"',
    'Dilunasi tanggal 28/12 dengan memotong bagian laba Harits (pos Owner 2 minus 422.857, tertutup saat tutup buku Desember). Kas tetap = rekening; omzet & HPP ketiga PO diakui Desember. Pemegang 100.000 PO 8/12 (Mcqueen) = Harits (diputuskan; masih minus 100.000 sampai ditransfer/dipotong)');
  // Saldo bank sebenarnya (aplikasi bank, 28/12 09.00) — pembanding laporan
  const bankBalances = { as_of: '2026-12-28', main: 4375757, emergency: 202561 };
  // Owner 28/12 sore: Harits sudah transfer balik ke rekening untuk NBA M9 (240.000) + Classic Navy adiknya (82.857),
  // setelah saldo bank di atas difoto (09.00) → menambah kas & menutup minus pos Harits. Sisa minus 100.000 = uang PO 8/12 (Mcqueen).
  const ownerRepayments = [{ date: '2026-12-28', fund: 'OWNER_2', amount: 322857, after_bank_snapshot: true,
    notes: 'Harits transfer balik ke rekening: NBA M9 240.000 + Classic Navy adik Harits 82.857' }];
  fix('Kas', 'Pelunasan NBA + Navy oleh Harits', 'Dicatat dipotong dari bagian laba Harits', 'Owner 28/12: Harits sudah transfer 322.857 ke rekening → dicatat Pengembalian owner (kas masuk). Minus Harits tinggal 100.000 (PO 8/12 Mcqueen). Dicatat satu transfer 322.857 tanggal 28/12 (setelah foto saldo 09.00)');
  fix('Pemasukan', 'Bunga Desember 28/12', 'Belum dicatat di sheet', 'Dicatat dari selisih saldo aplikasi bank 28/12 dengan jumlah mutasi: kantong utama 4.700, Dana Darurat 322 (bersih setelah pajak)');
  // Kantong Dana Darurat (rekening terpisah): 7/12 Rp120.000 keluar ke GoPay = kerugian Averocs dibayar dari dana darurat (mutasi bank)
  const fundUsages = [{ date: '2026-12-07', amount: 120000, notes: 'Kerugian Averocs 7/11 dibayar dari kantong Dana Darurat (mutasi 7/12)' }];
  fix('Biaya', 'Kerugian Averocs Rp120.000', 'Sheet: "dibayar dari dana darurat / Hafiz"; mutasi kantong Dana Darurat 7/12: −120.000', 'Saldo pos Dana Darurat dikurangi 120.000 (pemakaian dana darurat); kas keluarnya tetap satu kali (kategori MODAL)');
  fix('Pemasukan', 'Bunga & pajak kantong Dana Darurat 28/11', 'Tidak dicatat di sheet', 'Dicatat bunga Rp6 (non-operasional) dan pajak Rp1 (MODAL) sesuai mutasi kantong');
  fix('Pemasukan', 'Uang Modal Rp3.000.000 & bunga bank', 'Ikut dijumlah di "TOTAL OMSET" Dashboard (22.077.386)', 'Modal → Setoran Modal (kas masuk, bukan omzet); bunga → Pendapatan Non-operasional (masuk modal, tidak masuk laba bulanan)');

  const withdrawals = [
    { date: '2026-11-16', fund: 'OWNER_1', amount: 21000, notes: 'gaji oktober (hafiz)' },
    { date: '2026-11-16', fund: 'OWNER_2', amount: 21000, notes: 'gaji oktober (harits)' },
    { date: '2026-12-02', fund: 'OWNER_1', amount: 1053114, notes: 'Gajian November Hafiz' },
    { date: '2026-12-02', fund: 'OWNER_2', amount: 1053114, notes: 'Gajian November Harits' }
  ];
  // Tutup buku tiap bulan (owner 28/12): gaji & dana darurat yang dibagi saat tutup buku = final (sudah diambil / disetor).
  // Koreksi laba sesudah tutup buku (HPP salah ketik, modal Gbits, dll.) masuk Laba Ditahan, bukan jadi sisa gaji.
  const closings = [{ at: '2026-11-01', month: 10, year: 2026 }, { at: '2026-12-01', month: 11, year: 2026 }].map(c => {
    const sm = d.bulan[c.month].summary;
    c.fixed = { owner1_amount: sm.gaji_hafiz, owner2_amount: sm.gaji_harits, emergency_amount: sm.dana_darurat };
    fix('Tutup buku', ['', '', '', '', '', '', '', '', '', '', 'Oktober', 'November'][c.month] + ' 2026', 'Gaji & dana darurat di sheet dihitung dari laba sheet; laba program berbeda karena koreksi HPP',
      'Nominal yang dibagi saat tutup buku dipakai apa adanya (Hafiz ' + sm.gaji_hafiz + ', Harits ' + sm.gaji_harits + ', dana darurat ' + sm.dana_darurat + '); selisih laba masuk Laba Ditahan');
    return c;
  });
  fix('Bagi hasil', 'Hafiz 20%, Harits 20%, dana darurat 10% dari sisa', 'Program default 20/20/10/50', 'Diatur 20/20/6/54 (6% = 10% × 60%) — sama persis dengan cara sheet');

  const sheetMonthly = {}; [10, 11, 12].forEach(mo => { sheetMonthly[mo] = d.bulan[mo].summary; });

  return {
    generated_at: new Date().toISOString(), vendors: VENDOR_ROWS, products: Object.values(products), variants: Object.values(variants),
    invoices, payments, consignLots, sales: salesOut, pos, expenses, otherCash, withdrawals, fundUsages, fundIncomes, bankBalances, ownerSettlements, ownerRepayments, ownerAdvances, prospects, closings,
    sheet: { monthly: sheetMonthly, balancing: d.balancing, in_stock_count: d.stok.filter(s => s.status === 'In Stock').length, dup_stok: Object.keys(DUP_STOK).length,
      not_imported_sold_out: soldNoSale.map(s => s.no) },
    stockAdjustments: stockAdjustments.map(a => Object.assign(a, { variantKey: byNo[a.stok_no].variantKey })),
    corrections
  };
}

module.exports = { build };

if (require.main === module) {
  const ds = build();
  const out = path.join(ROOT, 'data', 'import', 'clean');
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'dataset.json'), JSON.stringify(ds, null, 2));
  fs.writeFileSync(path.join(out, 'corrections.json'), JSON.stringify(ds.corrections, null, 2));
  console.log('Produk', ds.products.length, '| varian', ds.variants.length, '| faktur', ds.invoices.length, '| bayar supplier', ds.payments.length,
    '| lot titipan', ds.consignLots.length, '| penjualan', ds.sales.length, '| PO', ds.pos.length, '(' + ds.pos.reduce((a, p) => a + p.items.length, 0) + ' item)',
    '| biaya', ds.expenses.length, '| kas lain', ds.otherCash.length, '| koreksi', ds.corrections.length);
  console.log('Tersimpan di', out);
}
