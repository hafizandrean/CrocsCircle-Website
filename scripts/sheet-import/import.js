#!/usr/bin/env node
/**
 * Replay data sheet perusahaan (Okt–Des 2026) ke program lewat service yang sama dengan aplikasi
 * (kasir, PO, pembelian, titip jual, biaya, kas lain, tutup buku, penarikan gaji) memakai jam simulasi,
 * lalu membandingkan hasil program dengan angka sheet.
 *
 *   node scripts/sheet-import/import.js                 -> uji coba di memori (tidak menyimpan apa-apa)
 *   node scripts/sheet-import/import.js --target=pglite [--reset]
 *                                                       -> simpan ke database lokal data/pglite
 *   DATABASE_URL=postgres://... node scripts/sheet-import/import.js --target=postgres [--reset]
 *
 * --reset menghapus SELURUH data transaksi (akun login tetap). Tanpa --reset, impor ditolak bila database sudah berisi transaksi.
 */
'use strict';
const path = require('path');
const fs = require('fs');

const args = process.argv.slice(2);
const opt = k => { const a = args.find(x => x === '--' + k || x.startsWith('--' + k + '=')); return a ? (a.includes('=') ? a.split('=')[1] : true) : null; };
const target = opt('target') || 'memory';
const RESET = !!opt('reset');
if (target === 'memory') { process.env.STORAGE = 'memory'; delete process.env.DATABASE_URL; }
else if (target === 'pglite') { process.env.STORAGE = 'pglite'; delete process.env.DATABASE_URL; }
else if (target === 'postgres') { if (!process.env.DATABASE_URL) { console.error('DATABASE_URL belum diatur.'); process.exit(1); } delete process.env.STORAGE; }
else { console.error('--target harus memory | pglite | postgres'); process.exit(1); }
if (process.env.NODE_ENV === 'production' && target !== 'postgres') { console.error('Jangan jalankan impor uji coba dengan NODE_ENV=production.'); process.exit(1); }

// ------------------------------------------------------------------ jam simulasi
const RealDate = Date;
let SIM = null; let tick = 0;
class SimDate extends RealDate {
  constructor(...a) { if (a.length === 0 && SIM !== null) super(SIM); else super(...a); }
  static now() { return SIM !== null ? SIM : RealDate.now(); }
}
global.Date = SimDate;
function at(isoDate, hh) { // WIB
  const base = RealDate.parse(isoDate + 'T' + (hh || '10:00') + ':00+07:00');
  if (isNaN(base)) throw new Error('Tanggal tidak valid: ' + isoDate);
  SIM = Math.max(base, SIM || 0) + (++tick % 50) * 1000;
}

const { build } = require('./normalize.js');
const ds = build();
const server = require(path.join(__dirname, '..', '..', 'server.js'));

const rp = n => (n < 0 ? '-' : '') + 'Rp' + Math.abs(Math.round(n)).toLocaleString('id-ID');
const log = [];
const note = s => { log.push(s); };

async function main() {
  await server.ready();
  const store = server.store();
  console.log('Target penyimpanan:', store.kind, RESET ? '(reset)' : '');
  const result = await store.run(async () => {
    const SS = SpreadsheetApp.getActiveSpreadsheet();
    const TX_TABLES = ['PENJUALAN', 'PEMBELIAN_STOK', 'PRE_ORDER', 'PENGELUARAN', 'KAS_LAIN', 'BATCH_KONSINYASI', 'MUTASI_STOK'];
    const hasTx = TX_TABLES.some(t => { try { return DatabaseHelper.getAllRows(t).length > 0; } catch (e) { return false; } });
    if (hasTx && !RESET) throw new Error('Database sudah berisi transaksi. Jalankan dengan --reset untuk mengganti seluruh data transaksi dengan data sheet.');
    if (RESET || hasTx) {
      SS.getSheets().forEach(sh => {
        if (sh.name === 'USERS') return;
        store.beforeMutate(sh);
        const header = sh.cells[1];
        sh.cells = header ? { 1: header } : {};
      });
    }
    at('2026-10-01', '08:00');
    initializeCrocsCircleDatabase();
    if (DatabaseHelper.getAllRows('USERS').length === 0) seedAccounts();
    // periode bawaan (Okt CLOSED tanpa data) dibuang: buku dimulai 1 Okt 2026
    const per = SS.getSheetByName('PERIODE_KEUANGAN'); store.beforeMutate(per); per.cells = { 1: per.cells[1] };

    const P1 = process.env.OWNER1_PASSWORD || 'HafizOwner2026!';
    const owner = () => { const l = AuthService.login('hafiz', P1); if (!l.success) throw new Error('Login owner gagal: ' + l.error + ' (atur OWNER1_PASSWORD)'); return l.token; };

    // ---- pengaturan bagi hasil sesuai sheet
    const setSetting = (k, v, desc) => {
      if (DatabaseHelper.getRowByPk('PENGATURAN', 'setting_key', k)) DatabaseHelper.updateRowByPk('PENGATURAN', 'setting_key', k, { setting_value: String(v), updated_by: 'IMPORT', updated_at: new Date() });
      else DatabaseHelper.insertRow('PENGATURAN', { setting_key: k, setting_value: String(v), description: desc || k, updated_by: 'IMPORT', updated_at: new Date() });
    };
    setSetting('OWNER1_PERCENTAGE', 20); setSetting('OWNER2_PERCENTAGE', 20); setSetting('EMERGENCY_PERCENTAGE', 6); setSetting('RETAINED_PERCENTAGE', 54);
    setSetting('PO_REVENUE_RECOGNITION', String(opt('po') || 'SETTLEMENT').toUpperCase());
    setSetting('HPP_COST_BASIS', 'MODAL', 'Dasar HPP: MODAL (aturan sheet) | MODAL_INSENTIF | FULL (modal + insentif + ongkir)');
    FinancialService.recordOpeningCashBalance({ opening_date: '2026-10-01', cash_in_hand: 0, bank_balance: 0, ewallet_balance: 0, notes: 'Awal usaha — modal disetor 22–23 Okt' }, owner());

    // ---- vendor
    ds.vendors.forEach(v => {
      if (DatabaseHelper.getRowByPk('VENDORS', 'vendor_id', v.vendor_id)) {
        VendorService.updateVendor(v.vendor_id, Object.assign({ status: 'ACTIVE' }, v), owner());
      } else VendorService.createVendor(Object.assign({ status: 'ACTIVE' }, v), owner());
    });

    // ---- produk & varian
    const VID = {}; let pn = 0, vn = 0;
    ds.products.forEach(p => {
      pn++;
      const pid = 'PRD-' + String(pn).padStart(3, '0');
      ProductService.createProduct({ product_id: pid, product_name: p.product_name, category_id: p.category_id, model: p.model, is_published: !/belum tercatat/i.test(p.product_name) }, 'IMPORT');
      p.product_id = pid;
    });
    const prodOf = {}; ds.products.forEach(p => { prodOf[p.key] = p; });
    ds.variants.forEach(v => {
      vn++;
      const p = prodOf[v.product_key];
      const id = 'VAR-' + String(vn).padStart(4, '0');
      const sku = (p.model.replace(/[^A-Za-z]/g, '').slice(0, 6) + '-' + v.color.replace(/[^A-Za-z]/g, '').slice(0, 4) + '-' + v.size.split(' ')[0].replace(/[^A-Za-z0-9]/g, '')).toUpperCase() + '-' + vn;
      // Ukuran anak (C.. / J..) 30.000 lebih murah dari dewasa (owner 28/12). Tiap varian 1 pasang → minimal stok 0 (tidak ada peringatan stok menipis).
      const kids = /^\s*[CJ]\d/i.test(String(v.size || ''));
      ProductService.createVariant({ variant_id: id, product_id: p.product_id, sku, size: v.size, color: v.color, catalog_price: kids && p.catalog_price > 30000 ? p.catalog_price - 30000 : p.catalog_price, minimum_stock: 0 }, 'IMPORT');
      VID[v.key] = id;
    });

    // ---- susun semua kejadian per tanggal
    const ev = [];
    const push = (date, order, fn, label) => { if (!date) throw new Error('Tanggal kosong: ' + label); ev.push({ date, order, fn, label }); };
    ds.otherCash.forEach(c => push(c.date, 1, () => FinancialService.recordOtherCashTransaction(Object.assign({ tx_date: c.date, created_by: 'IMPORT' }, c)), 'kas ' + c.description));
    const INV = {};
    const SALE_REF = {}; const PO_REF = {};
    // Baris tab Stok -> faktur asalnya, agar penjualan/PO memakai batch vendor yang sama dengan pasangan fisik di sheet
    // (identifikasi khusus; tanpa ini FIFO bisa memakai batch vendor lain yang modalnya berbeda).
    const STOK_SRC = {};
    ds.invoices.forEach(inv => inv.items.forEach(it => (it.stok_no || []).forEach(n => { STOK_SRC[n] = { purchase_id: inv.id, variantKey: it.variantKey, base: it.base_unit_cost, inc: it.vendor_incentive }; })));
    const batchFor = (stokNo, variantKey) => {
      const src = STOK_SRC[stokNo];
      if (!src || src.variantKey !== variantKey) return '';
      const b = DatabaseHelper.getAllRows('DETAIL_PEMBELIAN', r => r.purchase_id === src.purchase_id && r.variant_id === VID[variantKey] && DatabaseHelper.num(r.base_unit_cost) === src.base &&
        DatabaseHelper.num(r.vendor_incentive) === DatabaseHelper.num(src.inc) && DatabaseHelper.num(r.remaining_qty) > 0)[0];
      if (!b) note('Peringatan: batch faktur ' + src.purchase_id + ' untuk Stok #' + stokNo + ' sudah habis; dipakai FIFO biasa.');
      return b ? b.purchase_detail_id : '';
    };
    ds.invoices.forEach(inv => {
      push(inv.date, 2, () => {
        const r = InventoryService.createPurchaseInvoice({ purchase_id: inv.id, purchase_date: inv.date, vendor_id: inv.vendor_id, supplier_name: inv.supplier_name,
          shipping_cost: inv.shipping_cost, notes: inv.notes, created_by: 'IMPORT',
          items: inv.items.map(it => ({ variant_id: VID[it.variantKey], quantity: it.quantity, base_unit_cost: it.base_unit_cost, vendor_incentive: it.vendor_incentive })) });
        INV[inv.id] = r;
      }, 'faktur ' + inv.id);
      const receiveItems = (filterFn, key) => {
        const lines = inv.items.filter(it => !it.not_received).map(it => ({ it, q: filterFn(it) })).filter(x => x.q > 0);
        if (!lines.length) return;
        InventoryService.receivePurchaseShipment({ purchase_id: inv.id, idempotency_key: 'IMP-RCV-' + inv.id + '-' + key, created_by: 'IMPORT', notes: 'Impor sheet: barang masuk',
          received_items: lines.map(x => ({ variant_id: VID[x.it.variantKey], quantity: x.q, base_unit_cost: x.it.base_unit_cost, vendor_incentive: x.it.vendor_incentive })) });
      };
      if (inv.early) push(inv.early.date, 3, () => receiveItems(it => it.stok_no.filter(n => inv.early.stok_no.includes(n)).length, 'early'), 'terima awal ' + inv.id);
      push(inv.receive_date, 3, () => receiveItems(it => it.quantity - (inv.early ? it.stok_no.filter(n => inv.early.stok_no.includes(n)).length : 0), 'main'), 'terima ' + inv.id);
    });
    ds.payments.forEach(p => push(p.date, 4, () => payVendor(p), 'bayar ' + p.desc));
    ds.consignLots.forEach(l => push(l.date, 3, () => InventoryService.receiveConsignmentStock(l.vendor_id, VID[l.variantKey], l.quantity, l.notes, 'IMPORT', l.terms), 'titip ' + l.notes));
    ds.sales.forEach(s => push(s.date, 5, () => {
      const r = SalesService.createSale({ transaction_date: s.date, payment_method: s.payment_method, collected_by_vendor: !!s.collected_by_vendor, sales_channel: 'OFFLINE',
        idempotency_key: 'IMP-' + s.ref, created_by: 'IMPORT', notes: s.notes || ('Impor sheet ' + s.ref),
        items: s.items.map((it, i) => ({ variant_id: VID[it.variantKey], quantity: it.quantity, actual_price: it.actual_price, item_ownership: it.ownership, vendor_id: it.vendor_id || undefined,
          batch_id: i === 0 && it.ownership === 'OWNED' && s.stok_no ? (batchFor(s.stok_no, it.variantKey) || undefined) : undefined })) });
      if (r && r.success === false) throw new Error(r.error);
      SALE_REF[s.ref] = { id: r.sales_id || r.salesId, sheet_hpp: s.sheet_hpp, qty: s.items[0].quantity, date: s.date, label: s.ref };
    }, 'jual ' + s.ref));
    ds.pos.forEach(po => {
      const ctx = {};
      push(po.order_date, 5, () => {
        const r = POService.createPreOrder({ customer_name: po.customer_name, customer_contact: po.customer_contact || '', notes: po.notes || '', order_date: po.order_date, created_by: 'IMPORT',
          items: po.items.map(it => ({ variant_id: VID[it.variantKey], quantity: it.quantity, selling_price: it.selling_price, estimated_hpp_unit: it.sheet_hpp || 0 })) });
        if (r && r.success === false) throw new Error(r.error);
        ctx.ids = (r.items || r.created_items || r.po_items || []).map(x => x.po_id || x.poId || x);
        po.items.forEach((it, i) => { PO_REF[it.ref] = { id: ctx.ids[i], sheet_hpp: it.sheet_hpp, qty: it.quantity, date: it.deliver_date, label: it.ref }; });
        if (ctx.ids.length !== po.items.length) throw new Error('PO tidak mengembalikan ID item: ' + JSON.stringify(r).slice(0, 300));
      }, 'PO ' + po.customer_name);
      po.items.forEach((it, i) => {
        it.payments.forEach(p => push(p.date, 6, () => {
          const r = POService.recordPayment(ctx.ids[i], { amount: p.amount, payment_method: p.method, payment_date: p.date, notes: p.notes + ' (impor sheet)', created_by: 'IMPORT', idempotency_key: 'IMP-' + it.ref + '-' + p.notes });
          if (r && r.success === false) throw new Error(r.error);
        }, 'bayar PO ' + po.customer_name));
        if (it.reserve_date) push(it.reserve_date, 7, () => POService.allocateStockForPO(ctx.ids[i], 'OWNED', 'IMPORT'), 'booking stok PO ' + po.customer_name);
        if (it.deliver_date) push(it.deliver_date, 7, () => POService.fulfillPO(ctx.ids[i], 'OWNED', 'IMPORT', it.deliver_date, it.stok_no ? batchFor(it.stok_no, it.variantKey) : ''), 'serah PO ' + po.customer_name);
      });
    });
    ds.expenses.forEach(e => push(e.date, 8, () => FinancialService.recordOperationalExpense(Object.assign({ expense_date: e.date, created_by: 'IMPORT', notes: 'Impor sheet ' + e.ref }, e)), 'biaya ' + e.description));
    ds.closings.forEach(c => push(c.at, 0, () => {
      const r = ClosingService.closePeriod(c.month, c.year, owner(), 'Tutup buku hasil impor sheet perusahaan (nominal pembagian = sheet)', c.fixed ? { fixed_amounts: c.fixed } : undefined);
      if (r && r.success === false) throw new Error(r.error);
      closings[c.month] = r;
    }, 'tutup buku ' + c.month));
    ds.withdrawals.forEach(w => push(w.date, 9, () => withdraw(w), 'tarik ' + w.notes));
    (ds.ownerSettlements || []).forEach(o => {
      push(o.date, 6, () => { const ref = PO_REF[o.ref]; if (!ref) throw new Error('PO ' + o.ref + ' tidak ditemukan');
        const r = POService.recordPayment(ref.id, { amount: o.amount, payment_method: 'POTONG_BAGIAN_OWNER', payment_date: o.date, notes: o.notes, created_by: 'IMPORT', idempotency_key: 'IMP-OWN-' + o.ref });
        if (r && r.success === false) throw new Error(r.error); }, 'lunas owner ' + o.ref);
      push(o.date, 9, () => ClosingService.recordFundWithdrawal(o.fund, o.amount, owner(), o.notes, { allow_deficit: true }), 'potong bagian owner ' + o.ref);
    });
    (ds.stockAdjustments || []).forEach(a => push(a.date, 8, () => { const r = InventoryService.adjustStock(VID[a.variantKey], "OWNED", a.quantity, a.reason, "IMPORT"); if (r && r.success === false) throw new Error(r.error); }, "stok opname #" + a.stok_no));
    (ds.ownerRepayments || []).forEach(o => push(o.date, 10, () => ClosingService.recordOwnerRepayment(o.fund, o.amount, owner(), o.notes, o.date + 'T20:00:00+07:00'), 'owner kembalikan ' + o.notes));
    (ds.ownerAdvances || []).forEach(o => push(o.date, 9, () => ClosingService.recordFundWithdrawal(o.fund, o.amount, owner(), o.notes, { allow_deficit: true }), 'dipegang owner ' + o.notes));
    (ds.fundIncomes || []).forEach(u => push(u.date, 9, () => ClosingService.recordEmergencyFundIncome(u.amount, owner(), u.notes, u.date), 'bunga dana darurat ' + u.notes));
    (ds.prospects || []).forEach((p, i) => push(p.chat_date || ds.bankBalances.as_of, 9, () => POService.addProspect(Object.assign({}, p, { created_by: 'IMPORT' })), 'prospek CRM #' + (i + 1)));
    (ds.fundUsages || []).forEach(u => push(u.date, 9, () => ClosingService.useEmergencyFund(u.amount, owner(), u.notes, u.date), 'pakai dana darurat ' + u.notes));

    const closings = {};
    function payVendor(p) {
      // pembayaran ke faktur yang disebut; sisa (atau pembayaran tanpa faktur) ke faktur vendor yang paling lama belum lunas
      let left = p.amount;
      const open = () => DatabaseHelper.getAllRows('PEMBELIAN_STOK', r => r.vendor_id === p.vendor_id)
        .map(r => ({ id: r.purchase_id, date: String(r.purchase_date), due: DatabaseHelper.num(r.total_purchase) - paidOf(r.purchase_id) }))
        .filter(r => r.due > 0).sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : a.id < b.id ? -1 : 1);
      // 'INS*' = pembayaran insentif per pasang terjual: hanya ke tagihan insentif (INS-...), yang tertua dulu
      const order = p.invoice === 'INS*' ? open().filter(r => /^INS-/.test(r.id))
        : p.invoice ? open().filter(r => r.id === p.invoice).concat(open().filter(r => r.id !== p.invoice)) : open();
      for (const inv of order) {
        if (left <= 0) break;
        const amt = Math.min(left, inv.due);
        InventoryService.recordPurchasePayment({ purchase_id: inv.id, amount: amt, payment_date: p.date, payment_method: 'TRANSFER', notes: p.desc + (inv.id !== p.invoice && p.invoice !== 'INS*' ? ' [dialokasikan ke faktur tertua]' : ''), created_by: 'IMPORT', idempotency_key: 'IMP-PAY-' + p.date + '-' + p.desc + '-' + inv.id });
        if (inv.id !== p.invoice && p.invoice !== 'INS*') note('Pembayaran "' + p.desc + '" ' + rp(amt) + ' dialokasikan ke faktur ' + inv.id);
        left -= amt;
      }
      if (left > 0) throw new Error('Pembayaran ' + p.desc + ' melebihi tagihan vendor ' + p.vendor_id + ' sebesar ' + rp(left));
    }
    function paidOf(pid) { return DatabaseHelper.getAllRows('PEMBAYARAN_PEMBELIAN', x => String(x.purchase_id) === String(pid)).reduce((a, x) => a + DatabaseHelper.num(x.amount), 0); }
    function withdraw(w) {
      const bal = ClosingService.getFundBalances().balances;
      const fromOwner = Math.min(w.amount, Math.max(0, bal[w.fund] || 0));
      if (fromOwner > 0) ClosingService.recordFundWithdrawal(w.fund, fromOwner, owner(), w.notes + ' (impor sheet)');
      const rest = w.amount - fromOwner;
      if (rest > 0) {
        ClosingService.recordFundWithdrawal('LABA_DITAHAN', rest, owner(), w.notes + ' — kelebihan bayar ' + rp(rest) + ' di atas hak ' + w.fund + ' versi program (impor sheet)');
        note('Gaji "' + w.notes + '" dibayar ' + rp(w.amount) + ', hak ' + w.fund + ' versi program ' + rp(fromOwner) + ' → kelebihan ' + rp(rest) + ' diambil dari Laba Ditahan');
      }
    }

    ev.sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : a.order - b.order);
    for (const e of ev) {
      at(e.date, '1' + Math.min(9, e.order) + ':00');
      try { e.fn(); } catch (err) { SIM = null; throw new Error('[' + e.date + '] ' + e.label + ': ' + err.message); }
    }

    at('2026-12-27', '12:00');
    const report = verify(closings);
    report.hppDiff = hppDiffs(SALE_REF, PO_REF);
    { const pr = POService.listProspects().prospects, by = {}; pr.forEach(p => { by[p.stage] = (by[p.stage] || 0) + 1; });
      const all = DatabaseHelper.getAllRows('PRE_ORDER');
      report.crm = { n: pr.length, by: by, wa: all.filter(p => String(p.customer_contact || '').trim()).length, items: all.length }; }
    // Cek FIFO per vendor: sisa tiap batch (faktur + varian + modal) harus sama dengan jumlah baris tab Stok
    // dari faktur itu yang belum keluar (setelah semua penjualan & penyerahan PO diputar ulang).
    const outStok = {};
    ds.sales.forEach(x => { if (x.stok_no && x.items[0].ownership === 'OWNED') outStok[x.stok_no] = true; });
    ds.pos.forEach(po => po.items.forEach(it => { if (it.stok_no && it.deliver_date) outStok[it.stok_no] = true; }));
    (ds.stockAdjustments || []).forEach(a => { if (a.quantity < 0) outStok[a.stok_no] = true; });
    report.batchCheck = [];
    // Per transaksi: batch yang terpakai harus berasal dari faktur baris Stok yang dijual (vendor & modal yang sama)
    const purchaseOfBatch = id => { const b = DatabaseHelper.getRowByPk('DETAIL_PEMBELIAN', 'purchase_detail_id', id); return b ? b.purchase_id : '?'; };
    ds.sales.forEach(x => {
      if (!x.stok_no || x.items[0].ownership !== 'OWNED' || !STOK_SRC[x.stok_no] || !SALE_REF[x.ref]) return;
      const used = DatabaseHelper.getAllRows('DETAIL_PENJUALAN', d => d.sales_id === SALE_REF[x.ref].id && d.item_ownership === 'OWNED').map(d => purchaseOfBatch(d.batch_id));
      if (used.some(pid => pid !== STOK_SRC[x.stok_no].purchase_id)) report.batchCheck.push(x.ref + ' (Stok #' + x.stok_no + '): memakai batch ' + used.join('+') + ', seharusnya ' + STOK_SRC[x.stok_no].purchase_id);
    });
    ds.pos.forEach(po => po.items.forEach(it => {
      if (!it.stok_no || !it.deliver_date || !STOK_SRC[it.stok_no] || !PO_REF[it.ref]) return;
      const mv = DatabaseHelper.getAllRows('MUTASI_STOK', m => m.reference_id === PO_REF[it.ref].id && m.movement_type === 'PO_FULFILLMENT')[0];
      const ids = mv ? (String(mv.notes).match(/PURD[-\w]+/g) || []) : [];
      const used = ids.map(purchaseOfBatch);
      if (!used.length || used.some(pid => pid !== STOK_SRC[it.stok_no].purchase_id)) report.batchCheck.push(it.ref + ' (Stok #' + it.stok_no + '): memakai batch ' + (used.join('+') || '?') + ', seharusnya ' + STOK_SRC[it.stok_no].purchase_id);
    }));
    ds.invoices.forEach(inv => inv.items.forEach(it => {
      if (!it.stok_no || !it.stok_no.length) return;
      const expected = it.stok_no.filter(n => !outStok[n]).length;
      const rows = DatabaseHelper.getAllRows('DETAIL_PEMBELIAN', r => r.purchase_id === inv.id && r.variant_id === VID[it.variantKey] &&
        DatabaseHelper.num(r.base_unit_cost) === it.base_unit_cost && DatabaseHelper.num(r.vendor_incentive) === DatabaseHelper.num(it.vendor_incentive));
      const actual = rows.reduce((a, r) => a + DatabaseHelper.num(r.remaining_qty), 0);
      if (actual !== expected) report.batchCheck.push(inv.id + ' ' + it.variantKey + ' (Stok #' + it.stok_no.join(', #') + '): sisa batch ' + actual + ', seharusnya ' + expected);
    }));
    SIM = null; // jam asli lagi sebelum commit (driver database butuh waktu nyata)
    return { commit: target !== 'memory', value: report };
  });
  printReport(result);
  if (target !== 'memory') console.log('\nData tersimpan di database (' + store.kind + '). Jalankan "npm start" lalu login sebagai owner.');
  else console.log('\n(Uji coba di memori — tidak ada yang disimpan. Pakai --target=pglite untuk menyimpan.)');
}

function seedAccounts() {
  const p1 = process.env.OWNER1_PASSWORD || 'HafizOwner2026!';
  const p2 = process.env.OWNER2_PASSWORD || 'HaritsOwner2026!';
  AuthService.setupOwnerAccount('hafiz', 'Hafiz Owner', p1);
  AuthService.setupOwnerAccount('harits', 'Harits Owner', p2);
}

function verify(closings) {
  const months = {};
  [10, 11, 12].forEach(mo => {
    const p = FinancialService.calculateMonthlyIncomeStatement(mo, 2026);
    const cf = FinancialService.getMonthlyCashFlowStatement(mo, 2026);
    months[mo] = { pnl: p, cf, sheet: ds.sheet.monthly[mo], closing: closings[mo] || null, summary: ClosingService.getMonthlySummary(mo, 2026) };
  });
  const stockRows = DatabaseHelper.getAllRows('STOK');
  let owned = 0, cons = 0, gbits = 0, ownedValue = 0;
  stockRows.forEach(s => {
    const v = DatabaseHelper.getRowByPk('VARIAN_PRODUK', 'variant_id', s.variant_id);
    const isG = v && /^GBITS/.test(v.sku);
    if (isG) gbits += DatabaseHelper.num(s.owned_physical_stock); else { owned += DatabaseHelper.num(s.owned_physical_stock); cons += DatabaseHelper.num(s.consignment_physical_stock); }
  });
  DatabaseHelper.getAllRows('DETAIL_PEMBELIAN').forEach(b => { ownedValue += InventoryService.batchRemainingCost ? InventoryService.batchRemainingCost(b) : 0; });
  const payables = {};
  DatabaseHelper.getAllRows('PEMBELIAN_STOK').forEach(r => {
    const paid = DatabaseHelper.getAllRows('PEMBAYARAN_PEMBELIAN', x => x.purchase_id === r.purchase_id).reduce((a, x) => a + DatabaseHelper.num(x.amount), 0);
    const due = DatabaseHelper.num(r.total_purchase) - paid;
    if (due !== 0) (payables[r.vendor_id] = payables[r.vendor_id] || []).push({ id: r.purchase_id, total: DatabaseHelper.num(r.total_purchase), paid, due, receiving: r.receiving_status });
  });
  // Insentif Dzaki per pasang terjual, dikelompokkan per bulan & tarif
  const incentives = {};
  VendorService.getIncentiveLedger({}).items.forEach(it => {
    const k = it.incentive_date.slice(0, 7) + ' @' + it.rate_unit;
    const g = incentives[k] = incentives[k] || { qty: 0, amount: 0, first: it.incentive_date, last: it.incentive_date };
    g.qty += it.quantity; g.amount += it.amount; if (it.incentive_date > g.last) g.last = it.incentive_date;
  });
  const claims = DatabaseHelper.getAllRows('KLAIM_VENDOR').filter(c => String(c.claim_status).toUpperCase() === 'ACTIVE').reduce((a, c) => a + DatabaseHelper.num(c.remaining_claim), 0);
  const partial = DatabaseHelper.getAllRows('PEMBELIAN_STOK').filter(r => r.receiving_status !== 'FULLY_RECEIVED').map(r => r.purchase_id + ' (' + r.receiving_status + ')');
  const poOpen = DatabaseHelper.getAllRows('PRE_ORDER').filter(p => p.payment_status !== 'PAID').map(p => ({ customer: p.customer_name, total: DatabaseHelper.num(p.total_order), status: p.payment_status, delivered: p.fulfillment_status }));
  const funds = ClosingService.getFundBalances().balances;
  // Hak Jaki atas barang titipan yang dijual TOKO (uang masuk ke toko, modal Jaki belum disetor)
  const consPayable = DatabaseHelper.getAllRows('DETAIL_PENJUALAN', d => d.item_ownership === 'CONSIGNMENT').filter(d => {
    const st = String(d.settlement_status || '').toUpperCase(); return st !== 'PAID' && st !== 'CANCELLED' && st !== 'COLLECTED_BY_VENDOR' && DatabaseHelper.num(d.vendor_remaining_payable) > 0;
  }).map(d => { const sale = DatabaseHelper.getRowByPk('PENJUALAN', 'sales_id', d.sales_id) || {}; const v = DatabaseHelper.getRowByPk('VARIAN_PRODUK', 'variant_id', d.variant_id) || {};
    return { sales_id: d.sales_id, date: (x => x instanceof Date ? Utilities.formatDate(x, 'Asia/Jakarta', 'yyyy-MM-dd') : String(x || '').slice(0, 10))(sale.sales_date || sale.created_at), variant: v.sku || d.variant_id, due: DatabaseHelper.num(d.vendor_remaining_payable) }; });
  return { months, stock: { owned, consignment: cons, gbits, ownedValue }, payables, consPayable, claims, incentives, partial, poOpen, funds,
    counts: { sales: DatabaseHelper.getAllRows('PENJUALAN').length, po: DatabaseHelper.getAllRows('PRE_ORDER').length, purchases: DatabaseHelper.getAllRows('PEMBELIAN_STOK').length,
      expenses: DatabaseHelper.getAllRows('PENGELUARAN').length, variants: DatabaseHelper.getAllRows('VARIAN_PRODUK').length } };
}

function hppDiffs(SALE_REF, PO_REF) {
  const out = [];
  Object.values(SALE_REF).forEach(x => {
    if (!x.sheet_hpp) return;
    const det = DatabaseHelper.getAllRows('DETAIL_PENJUALAN', d => d.sales_id === x.id);
    const prog = det.reduce((a, d) => a + DatabaseHelper.num(d.item_ownership === 'CONSIGNMENT' ? d.total_vendor_payable : d.total_hpp), 0);
    const sheet = x.sheet_hpp * x.qty;
    if (prog !== sheet) out.push({ ref: x.label, date: x.date, program: prog, sheet });
  });
  Object.values(PO_REF).forEach(x => {
    if (!x.sheet_hpp) return;
    const po = DatabaseHelper.getRowByPk('PRE_ORDER', 'po_id', x.id);
    const prog = DatabaseHelper.num(po.allocated_hpp);
    const sheet = x.sheet_hpp * x.qty;
    if (prog !== sheet) out.push({ ref: x.label, date: x.date, program: prog, sheet });
  });
  return out.sort((a, b) => a.date < b.date ? -1 : 1);
}

function printReport(r) {
  const out = [];
  const w = s => { out.push(s); console.log(s); };
  w('\n================ HASIL IMPOR vs SHEET ================');
  w('Transaksi: ' + JSON.stringify(r.counts));
  [10, 11, 12].forEach(mo => {
    const { pnl, cf, sheet } = r.months[mo];
    const rb = pnl.revenue_breakdown, hb = pnl.hpp_breakdown;
    w('\n--- ' + ['', '', '', '', '', '', '', '', '', '', 'Oktober', 'November', 'Desember'][mo] + ' 2026 ---');
    w('                         PROGRAM        SHEET');
    const row = (l, a, b) => w('  ' + l.padEnd(22) + String(rp(a)).padStart(14) + (b === null || b === undefined ? '' : String(rp(b)).padStart(14)) + (b !== null && b !== undefined && a !== b ? '   selisih ' + rp(a - b) : ''));
    const sm0 = r.months[mo].summary;
    row('Penjualan offline', sm0.omzet_offline, sheet.omzet_offline || 0);
    if (sm0.omzet_offline_consignment) w('    (milik sendiri ' + rp(sm0.omzet_offline_owned) + ', barang titipan dijual toko ' + rp(sm0.omzet_offline_consignment) + ')');
    row('Omzet PO', sm0.omzet_po, sheet.omzet_po);
    if (sm0.other_income) row('Pendapatan lain', sm0.other_income, 0);
    row('TOTAL OMZET', sm0.total_omzet, sheet.omzet);
    row('HPP', sm0.total_hpp, sheet.hpp);
    row('Laba kotor', sm0.gross_profit, sheet.laba_kotor);
    row('Biaya operasional', sm0.operational_expenses, sheet.ops);
    row('LABA BERSIH', sm0.net_profit, sheet.laba_bersih);
    const sm = r.months[mo].summary;
    const st = x => ({ DIBAYAR: ' [dibayar]', SEBAGIAN: ' [sebagian]', BELUM_DIBAYAR: ' [belum dibayar]', BELUM_TUTUP_BUKU: ' [perkiraan]' }[x] || '');
    row('Gaji Hafiz 20%', sm.owner1.amount, sheet.gaji_hafiz); w('    status' + st(sm.owner1.payment.status));
    row('Gaji Harits 20%', sm.owner2.amount, sheet.gaji_harits);
    row('SISA KEUNTUNGAN', sm.remaining_profit, sheet.sisa);
    row('Dana darurat', sm.emergency.amount, sheet.dana_darurat);
    const nr = sm.non_routine;
    if (nr.aset_expenses || nr.modal_expenses || nr.non_operational_income) w('  Di luar laba bulanan: aset ' + rp(nr.aset_expenses) + ', beban modal ' + rp(nr.modal_expenses) + ', bunga bank ' + rp(nr.non_operational_income));
    w('  Kas: awal ' + rp(cf.beginning_cash) + ' + masuk ' + rp(cf.cash_inflows.total_cash_inflow) + ' − keluar ' + rp(cf.cash_outflows.total_cash_outflow) + ' = akhir ' + rp(cf.ending_cash));
  });
  w('\nStok sepatu tersisa: milik sendiri ' + r.stock.owned + ' psg + titipan ' + r.stock.consignment + ' psg = ' + (r.stock.owned + r.stock.consignment) + ' (sheet "In Stock": ' + ds.sheet.in_stock_count + ' − 1 Mcqueen untuk PO 8/12 − ' + (ds.sheet.dup_stok || 0) + ' baris Stok dobel; ' + ds.sheet.not_imported_sold_out.length + ' barang "Sold Out" tanpa penjualan dihapus sebagai kerugian stok: #' + ds.sheet.not_imported_sold_out.join(', #') + ')');
  w('Gbits tersisa: ' + r.stock.gbits + ' pcs');
  w('Hutang ke supplier:');
  Object.keys(r.payables).forEach(v => r.payables[v].forEach(p => w('  ' + v.padEnd(10) + p.id.padEnd(9) + ' tagihan ' + rp(p.total).padStart(13) + '  dibayar ' + rp(p.paid).padStart(13) + '  sisa ' + rp(p.due).padStart(12) + (p.receiving !== 'FULLY_RECEIVED' ? '  [' + p.receiving + ']' : ''))));
  const tot = Object.values(r.payables).flat().reduce((a, p) => a + p.due, 0);
  w('  TOTAL sisa hutang: ' + rp(tot));
  w('Hak Jaki atas titipan yang dijual toko (belum disetor): ' + (r.consPayable.length ? r.consPayable.map(c => c.date + ' ' + c.variant + ' ' + rp(c.due)).join('; ') + ' = ' + rp(r.consPayable.reduce((a, c) => a + c.due, 0)) : 'Rp0'));
  w('Komisi toko yang uangnya masih dipegang Jaki (dipotong saat setor): ' + rp(r.claims));
  w('Insentif Dzaki per pasang terjual (bulan @tarif: pasang = nominal, tanggal terjual):');
  Object.keys(r.incentives || {}).sort().forEach(k => { const g = r.incentives[k]; w('  ' + k.padEnd(14) + String(g.qty).padStart(3) + ' psg = ' + rp(g.amount).padStart(10) + '  (' + g.first + ' s.d. ' + g.last + ')'); });
  w('  TOTAL insentif: ' + rp(Object.values(r.incentives || {}).reduce((a, g) => a + g.amount, 0)));
  w('Faktur belum diterima penuh: ' + (r.partial.join(', ') || '-'));
  w('PO belum lunas: ' + r.poOpen.map(p => p.customer + ' ' + rp(p.total) + ' (' + p.status + ', ' + p.delivered + ')').join('; '));
  w('Saldo pos dana: ' + Object.keys(r.funds).map(k => k + ' ' + rp(r.funds[k])).join(', '));
  if (ds.bankBalances) { const bb = ds.bankBalances, dd = DatabaseHelper.num(r.funds.DANA_DARURAT), after = (ds.ownerRepayments || []).filter(o => o.after_bank_snapshot).reduce((a, o) => a + o.amount, 0), tot = DatabaseHelper.num(r.months[12].cf.ending_cash) - after;
    if (after) w('Transfer masuk SESUDAH saldo bank difoto (pengembalian owner): ' + rp(after) + ' → saldo kantong utama sekarang seharusnya ' + rp(bb.main + after));
    w('Saldo bank ' + bb.as_of + ': kantong utama ' + rp(bb.main) + ' + Dana Darurat ' + rp(bb.emergency) + ' = ' + rp(bb.main + bb.emergency) + ' | program: operasional ' + rp(tot - dd) + ' + pos Dana Darurat ' + rp(dd) + ' = ' + rp(tot) + ' | selisih (bank − program) ' + rp(bb.main + bb.emergency - tot)); }
  if (r.crm) w('Prospek CRM (belum bayar, tidak masuk keuangan): ' + r.crm.n + ' (' + Object.keys(r.crm.by).map(k => k + ' ' + r.crm.by[k]).join(', ') + ') | item PO dengan nomor WA: ' + r.crm.wa + ' / ' + r.crm.items);
  w('Sheet Balancing: saldo buku ' + rp(ds.sheet.balancing.balance) + ', uang di rekening ' + rp(ds.sheet.balancing.rekening));
  w('\nBaris dengan HPP program ≠ HPP sheet (modal dari tab Stok / FIFO vs angka yang diketik di tab bulanan):');
  r.hppDiff.forEach(d => w('  ' + d.date + '  ' + d.ref.padEnd(14) + ' program ' + rp(d.program).padStart(11) + '  sheet ' + rp(d.sheet).padStart(11) + '  selisih ' + rp(d.program - d.sheet)));
  w('\nCek FIFO per vendor (tiap penjualan/PO memakai batch faktur baris Stok-nya, dan sisa batch = baris Stok yang belum keluar): ' + (r.batchCheck.length ? r.batchCheck.length + ' SELISIH' : 'SEMUA COCOK'));
  r.batchCheck.forEach(x => w('  ' + x));
  if (log.length) { w('\nCatatan impor:'); log.forEach(s => w('  - ' + s)); }
  const dir = path.join(__dirname, '..', '..', 'data', 'import', 'clean');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'import-report.txt'), out.join('\n'));
  fs.writeFileSync(path.join(dir, 'import-report.json'), JSON.stringify(r, (k, v) => (k === 'excluded_expenses' ? undefined : v), 2));
}

main().catch(e => { console.error('\nIMPOR GAGAL — tidak ada data yang disimpan.\n' + e.message); process.exit(1); });
