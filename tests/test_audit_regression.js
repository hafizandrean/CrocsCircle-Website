/**
 * CrocsCircle.ID — Regression suite for the full accounting audit (scenarios A–O + TZ + transactions).
 * Every expected number below is computed by hand from the business rules in README ("Aturan Perhitungan").
 *
 * Run: node tests/test_audit_regression.js
 */
'use strict';
process.env.STORAGE = 'memory';
const path = require('path');
const http = require('http');
const server = require(path.join(__dirname, '..', 'server.js'));

let passed = 0;
let failed = 0;
function eq(label, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (ok) { passed++; console.log('  ✅ ' + label + ' = ' + JSON.stringify(actual)); }
  else { failed++; console.log('  ❌ ' + label + ': expected ' + JSON.stringify(expected) + ', got ' + JSON.stringify(actual)); }
}
function throws(label, fn, pattern) {
  try {
    const r = fn();
    if (r && r.success === false && (!pattern || pattern.test(r.error || ''))) { passed++; console.log('  ✅ ' + label + ' (ditolak: ' + r.error + ')'); return; }
    failed++; console.log('  ❌ ' + label + ': expected rejection, got ' + JSON.stringify(r).slice(0, 200));
  } catch (e) {
    if (!pattern || pattern.test(e.message)) { passed++; console.log('  ✅ ' + label + ' (ditolak: ' + e.message.slice(0, 140) + ')'); }
    else { failed++; console.log('  ❌ ' + label + ': wrong error: ' + e.message); }
  }
}
function head(t) { console.log('\n=== ' + t + ' ==='); }

const SS = SpreadsheetApp.getActiveSpreadsheet();
const KEEP = ['USERS', 'KATEGORI', 'VENDORS'];
function reset() {
  SS.getSheets().forEach(sh => {
    if (KEEP.includes(sh.name)) return;
    const header = sh.cells[1];
    if (sh.name === 'PENGATURAN') {
      const kept = { 1: header };
      let n = 2;
      Object.keys(sh.cells).map(Number).sort((a, b) => a - b).forEach(k => {
        if (k === 1) return;
        if (String(sh.cells[k][1]).indexOf('OPENING_CASH_') === 0) return;
        kept[n++] = sh.cells[k];
      });
      sh.cells = kept;
      return;
    }
    sh.cells = header ? { 1: header } : {};
  });
  DatabaseHelper.insertRow('PERIODE_KEUANGAN', { period_id: 'PER-2026-10', month: 10, year: 2026, period_status: 'CLOSED', closing_version: 1 });
  DatabaseHelper.insertRow('PERIODE_KEUANGAN', { period_id: 'PER-2026-11', month: 11, year: 2026, period_status: 'OPEN', closing_version: 1 });
}

const OWNER = AuthService.login('hafiz', 'HafizOwner2026!').token;
// Fixture kesepakatan: Dzaki model komisi murni Rp10.000/psg (bukan default produksi)
DatabaseHelper.updateRowByPk('VENDORS', 'vendor_id', 'VND-DZAKI', { consignment_fee_type: 'FIXED_PER_UNIT', default_consignment_fee: 10000, fixed_vendor_share: 0, min_selling_price: 0 });
let seq = 0;
function variant(price) {
  seq++;
  const p = ProductService.createProduct({ product_name: 'Classic ' + seq, product_id: 'P' + seq }, 'T');
  ProductService.createVariant({ product_id: p.product_id, sku: 'SKU' + seq, size: 'M' + seq, catalog_price: price, variant_id: 'V' + seq }, 'T');
  return 'V' + seq;
}
function vendor(id, share, fee, min) {
  if (DatabaseHelper.getRowByPk('VENDORS', 'vendor_id', id)) return id;
  DatabaseHelper.insertRow('VENDORS', { vendor_id: id, vendor_name: id, consignment_fee_type: 'FIXED_PER_UNIT',
    default_consignment_fee: fee, fixed_vendor_share: share, min_selling_price: min, status: 'ACTIVE' });
  return id;
}
function buy(vid, qty, base, inc, ship, opts) {
  const inv = InventoryService.createPurchaseInvoice({ purchase_date: D.slice(0, 10), supplier_name: 'S', shipping_cost: ship,
    items: [{ variant_id: vid, quantity: qty, base_unit_cost: base, vendor_incentive: inc }] });
  if (!opts || !opts.noReceive) {
    InventoryService.receivePurchaseShipment({ purchase_id: inv.purchase_id, idempotency_key: 'rk' + (++seq),
      received_items: [{ variant_id: vid, quantity: qty }] });
  }
  return inv;
}

// Semua transaksi tes memakai bulan berjalan (karena penyerahan PO & penarikan dana memakai waktu sekarang).
const NOW = new Date();
const M = NOW.getMonth() + 1;
const Y = NOW.getFullYear();
const pad = n => (n < 10 ? '0' : '') + n;
const D = Y + '-' + pad(M) + '-' + pad(Math.min(NOW.getDate(), 28)) + 'T00:30:00+07:00';
function sale(items, extra) {
  return SalesService.createSale(Object.assign({ transaction_date: D, created_by: 'admin1', items: items }, extra || {}));
}
function pnl() { return FinancialService.calculateMonthlyIncomeStatement(M, Y); }

// ---------------------------------------------------------------- A
head('A. Total faktur supplier = HPP yang dikapitalisasi (termasuk insentif)');
reset();
{
  const v = variant(300000);
  const inv = buy(v, 2, 150000, 10000, 0);
  const row = DatabaseHelper.getRowByPk('PEMBELIAN_STOK', 'purchase_id', inv.purchase_id);
  const b = DatabaseHelper.getAllRows('DETAIL_PEMBELIAN');
  eq('total_purchase', row.total_purchase, 320000);
  eq('nilai batch FIFO', b.reduce((s, x) => s + Number(x.remaining_cost), 0), 320000);
  const pay = InventoryService.recordPurchasePayment({ purchase_id: inv.purchase_id, amount: 320000, payment_date: D.slice(0, 10) });
  eq('bayar Rp320.000 diterima', pay.success, true);
}

// ---------------------------------------------------------------- B
head('B. Ongkir dialokasikan tanpa kehilangan rupiah pada penerimaan bertahap');
reset();
{
  const v = variant(300000);
  const inv = buy(v, 3, 100000, 0, 10000, { noReceive: true });
  for (let i = 0; i < 3; i++) {
    InventoryService.receivePurchaseShipment({ purchase_id: inv.purchase_id, idempotency_key: 'b' + i, received_items: [{ variant_id: v, quantity: 1 }] });
  }
  const b = DatabaseHelper.getAllRows('DETAIL_PEMBELIAN');
  eq('total ongkir dikapitalisasi', b.reduce((s, x) => s + Number(x.shipping_cost_allocation), 0), 10000);
  eq('total nilai persediaan', b.reduce((s, x) => s + Number(x.remaining_cost), 0), 310000);
}

// ---------------------------------------------------------------- C
head('C. Diskon kasir mengurangi omzet di Laba Rugi');
reset();
{
  const v = variant(300000);
  buy(v, 1, 150000, 0, 0);
  const s = sale([{ variant_id: v, item_ownership: 'OWNED', quantity: 1, actual_price: 300000 }], { cashier_discount: 50000 });
  eq('kas diterima', s.sale.gross_customer_payment, 250000);
  const r = pnl();
  eq('omzet P&L', r.revenue_breakdown.total_omzet, 250000);
  eq('diskon P&L', r.revenue_breakdown.sales_discounts, 50000);
  eq('laba kotor P&L', r.gross_profit, 100000);
}

// ---------------------------------------------------------------- D
head('D. Diskon tidak boleh memotong hak vendor titip jual');
reset();
{
  const v = variant(200000);
  InventoryService.receiveConsignmentStock('VND-DZAKI', v, 1, 'titip', 'T');
  throws('diskon Rp30.000 > insentif toko Rp10.000',
    () => sale([{ variant_id: v, item_ownership: 'CONSIGNMENT', vendor_id: 'VND-DZAKI', quantity: 1, actual_price: 200000 }], { cashier_discount: 30000 }),
    /Diskon/);
  eq('stok titipan tetap utuh', InventoryService.getStock(v).consignment_physical_stock, 1);
  const ok = sale([{ variant_id: v, item_ownership: 'CONSIGNMENT', vendor_id: 'VND-DZAKI', quantity: 1, actual_price: 200000 }], { cashier_discount: 4000 });
  const d = DatabaseHelper.getAllRows('DETAIL_PENJUALAN')[0];
  eq('hak vendor tetap', d.total_vendor_payable, 190000);
  eq('kas', ok.sale.gross_customer_payment, 196000);
  eq('laba kotor (10rb - 4rb)', pnl().gross_profit, 6000);
}

// ---------------------------------------------------------------- E
head('E. Syarat titip jual per-lot dibaca (format catatan lama & kolom baru)');
reset();
{
  const v = variant(200000);
  InventoryService.receiveConsignmentStock('VND-DZAKI', v, 1, 'Titip [HAK_VENDOR:180000;INSENTIF:20000]', 'T');
  sale([{ variant_id: v, item_ownership: 'CONSIGNMENT', vendor_id: 'VND-DZAKI', quantity: 1, actual_price: 200000 }]);
  const d = DatabaseHelper.getAllRows('DETAIL_PENJUALAN')[0];
  eq('hak vendor (catatan)', d.vendor_payable_unit, 180000);
  eq('insentif (catatan)', d.crocs_incentive_unit, 20000);

  const w = variant(250000);
  InventoryService.receiveConsignmentStock('VND-DZAKI', w, 1, 'lot kolom', 'T', { vendor_share_unit: 220000, incentive_unit: 30000 });
  sale([{ variant_id: w, item_ownership: 'CONSIGNMENT', vendor_id: 'VND-DZAKI', quantity: 1, actual_price: 250000 }]);
  const d2 = DatabaseHelper.getAllRows('DETAIL_PENJUALAN').filter(x => x.variant_id === w)[0];
  eq('hak vendor (kolom)', d2.vendor_payable_unit, 220000);
  eq('insentif (kolom)', d2.crocs_incentive_unit, 30000);
}

// ---------------------------------------------------------------- F
head('F. Bagi hasil titip jual kontinu, hak pokok vendor = batas bawah (hak 200rb, fee 10rb, min 210rb)');
reset();
{
  vendor('VND-FIX', 200000, 10000, 210000);
  const expected = { 200000: [200000, 0], 205000: [200000, 5000], 210000: [200000, 10000], 230000: [200000, 30000] };
  Object.keys(expected).forEach(k => {
    const price = Number(k);
    const v = variant(230000);
    InventoryService.receiveConsignmentStock('VND-FIX', v, 1, 'titip', 'T');
    const s = sale([{ variant_id: v, item_ownership: 'CONSIGNMENT', vendor_id: 'VND-FIX', quantity: 1, actual_price: price }],
      price < 210000 ? { owner_override_approval: true, caller_token: OWNER, created_by: 'hafiz' } : {});
    const d = s.details[0];
    eq('harga ' + price + ' -> [vendor, toko]', [d.vendor_payable_unit, d.crocs_incentive_unit], expected[k]);
  });
  const v = variant(230000);
  InventoryService.receiveConsignmentStock('VND-FIX', v, 1, 'titip', 'T');
  throws('harga di bawah hak pokok vendor ditolak walau ada otorisasi owner',
    () => sale([{ variant_id: v, item_ownership: 'CONSIGNMENT', vendor_id: 'VND-FIX', quantity: 1, actual_price: 199000 }], { owner_override_approval: true, caller_token: OWNER, created_by: 'hafiz' }),
    /hak pokok/);
  throws('harga di bawah minimum tanpa otorisasi owner',
    () => sale([{ variant_id: v, item_ownership: 'CONSIGNMENT', vendor_id: 'VND-FIX', quantity: 1, actual_price: 205000 }]));
  throws('nama "hafiz" saja tidak cukup sebagai otorisasi',
    () => sale([{ variant_id: v, item_ownership: 'CONSIGNMENT', vendor_id: 'VND-FIX', quantity: 1, actual_price: 205000 }], { owner_override_approval: true, created_by: 'hafiz' }));
}

// ---------------------------------------------------------------- G
head('G. Penyerahan PO memotong batch FIFO, HPP aktual');
reset();
{
  const v = variant(300000);
  buy(v, 2, 100000, 0, 0);
  buy(v, 2, 150000, 0, 0);
  const po = POService.createPreOrder({ customer_name: 'Budi', order_date: D, items: [{ variant_id: v, quantity: 1, selling_price: 300000 }] });
  const poId = po.items[0].po_id;
  POService.allocateStockForPO(poId, 'OWNED', 'T');
  POService.recordPayment(poId, { amount: 300000, payment_date: D });
  eq('PO lunas belum diserahkan: omzet PO', POService.getRecognizedMonthlyPO(M, Y).totalOmzet, 0);
  POService.fulfillPO(poId, 'OWNED', 'T');
  eq('HPP PO (FIFO batch tertua)', DatabaseHelper.getRowByPk('PRE_ORDER', 'po_id', poId).allocated_hpp, 100000);
  const s = sale([{ variant_id: v, item_ownership: 'OWNED', quantity: 3, actual_price: 300000 }]);
  eq('HPP jual 3 unit sisa', s.sale.total_hpp, 400000);
  eq('sisa unit di batch', DatabaseHelper.getAllRows('DETAIL_PEMBELIAN').reduce((t, b) => t + Number(b.remaining_qty), 0), 0);
  eq('stok fisik', InventoryService.getStock(v).owned_physical_stock, 0);
  const r = pnl();
  eq('omzet total (900rb + PO 300rb)', r.revenue_breakdown.total_omzet, 1200000);
  eq('HPP total', r.hpp_breakdown.total_hpp, 500000);
}

// ---------------------------------------------------------------- H
head('H. Batal PO hanya melepas booking milik PO itu sendiri');
reset();
{
  const v = variant(300000);
  buy(v, 1, 100000, 0, 0);
  const a = POService.createPreOrder({ customer_name: 'A', order_date: D, items: [{ variant_id: v, quantity: 1, selling_price: 300000 }] }).items[0].po_id;
  const b = POService.createPreOrder({ customer_name: 'B', order_date: D, items: [{ variant_id: v, quantity: 1, selling_price: 300000 }] }).items[0].po_id;
  POService.allocateStockForPO(a, 'OWNED', 'T');
  POService.cancelPO(b, 'batal', 0, null, 'OWNED', 'T');
  eq('available setelah batal PO B', InventoryService.getStock(v).owned_available_stock, 0);
  eq('reserved tetap milik PO A', InventoryService.getStock(v).owned_reserved_stock, 1);
  throws('booking ganda PO A', () => POService.allocateStockForPO(a, 'OWNED', 'T'), /sudah di-booking/);
  POService.cancelPO(a, 'batal', 0, null, 'OWNED', 'T');
  eq('available setelah batal PO A', InventoryService.getStock(v).owned_available_stock, 1);
}

// ---------------------------------------------------------------- I
head('I. DP PO bukan omzet, DP & pembayaran tidak boleh melebihi tagihan, DP hangus = pendapatan lain');
reset();
{
  const v1 = variant(300000), v2 = variant(300000);
  const po = POService.createPreOrder({ customer_name: 'C', order_date: D, initial_payment: { amount: 300000, payment_date: D },
    items: [{ variant_id: v1, quantity: 1, selling_price: 300000 }, { variant_id: v2, quantity: 1, selling_price: 300000 }] });
  eq('omzet PO (DP grup, belum diserahkan)', POService.getRecognizedMonthlyPO(M, Y).totalOmzet, 0);
  const v3 = variant(100000);
  throws('DP 150rb untuk PO 100rb', () => POService.createPreOrder({ customer_name: 'D', order_date: D, initial_payment: { amount: 150000, payment_date: D }, items: [{ variant_id: v3, quantity: 1, selling_price: 100000 }] }), /melebihi/);
  const p3 = POService.createPreOrder({ customer_name: 'D', order_date: D, initial_payment: { amount: 100000, payment_date: D }, items: [{ variant_id: v3, quantity: 1, selling_price: 100000 }] }).items[0].po_id;
  throws('bayar lagi PO yang sudah lunas', () => POService.recordPayment(p3, { amount: 999999, payment_date: D }), /melebihi/);

  const p4 = POService.createPreOrder({ customer_name: 'E', order_date: D, initial_payment: { amount: 50000, payment_date: D }, items: [{ variant_id: v3, quantity: 1, selling_price: 100000 }] }).items[0].po_id;
  POService.cancelPO(p4, 'customer batal, DP hangus 30rb', 20000, 'CASH', 'OWNED', 'T');
  throws('bayar PO yang sudah batal', () => POService.recordPayment(p4, { amount: 10000, payment_date: D }), /dibatalkan/);
  const r = pnl();
  eq('pendapatan lain (DP hangus)', r.revenue_breakdown.other_income, 30000);
  const cf = FinancialService.getMonthlyCashAndVendorReconciliation(M, Y);
  eq('kas masuk PO (300rb + 100rb + 50rb)', cf.cash_inflow.customer_cash_from_po_payments, 450000);
  eq('refund PO keluar', cf.cash_outflow.po_refunds_paid, 20000);
}

// ---------------------------------------------------------------- J
head('J. Retur barang berdiskon: refund proporsional');
reset();
{
  const v = variant(300000);
  buy(v, 2, 150000, 0, 0);
  const s = sale([{ variant_id: v, item_ownership: 'OWNED', quantity: 2, actual_price: 300000 }], { cashier_discount: 100000 });
  SalesService.returnSaleItem(s.sales_id, s.details[0].sales_detail_id, 1, 'barang cacat', 'T', D);
  const ret = DatabaseHelper.getAllRows('RETUR_PENJUALAN')[0];
  eq('refund retur 1 dari 2 unit', ret.refund_amount, 250000);
  const r = pnl();
  eq('omzet setelah retur', r.revenue_breakdown.total_omzet, 250000);
  eq('HPP setelah retur', r.hpp_breakdown.total_hpp, 150000);
  eq('laba kotor setelah retur', r.gross_profit, 100000);
}

// ---------------------------------------------------------------- K
head('K. Kewajiban vendor tidak negatif setelah kompensasi klaim retur');
reset();
{
  const v = variant(200000);
  InventoryService.receiveConsignmentStock('VND-DZAKI', v, 3, 'titip', 'T');
  const s1 = sale([{ variant_id: v, item_ownership: 'CONSIGNMENT', vendor_id: 'VND-DZAKI', quantity: 2, actual_price: 200000 }]);
  VendorService.executeSettlement({ vendor_id: 'VND-DZAKI', settlement_date: D }, OWNER);
  SalesService.returnSaleItem(s1.sales_id, s1.details[0].sales_detail_id, 1, 'retur customer', 'T', D);
  sale([{ variant_id: v, item_ownership: 'CONSIGNMENT', vendor_id: 'VND-DZAKI', quantity: 1, actual_price: 200000 }]);
  const st = VendorService.executeSettlement({ vendor_id: 'VND-DZAKI', settlement_date: D, idempotency_key: 'STL-K' }, OWNER);
  const again = VendorService.executeSettlement({ vendor_id: 'VND-DZAKI', settlement_date: D, idempotency_key: 'STL-K' }, OWNER);
  eq('settlement kedua idempoten', again.idempotent === true && again.settlement_id === st.settlement_id, true);
  const cf = FinancialService.getMonthlyCashFlowStatement(M, Y);
  eq('vendor_payables_outstanding', cf.vendor_payables_liability.vendor_payables_outstanding, 0);
  eq('klaim vendor tersisa', cf.vendor_payables_liability.vendor_claims_receivable, 0);
  eq('total transfer ke vendor (380rb + 0)', cf.cash_outflows.vendor_settlements_paid, 380000);
}

// ---------------------------------------------------------------- M
head('M. Pembagian laba: 0% diperbolehkan & total tepat');
{
  const r = ClosingService.simulateProfitDistribution(1000001, { owner1_percentage: 25, owner2_percentage: 25, emergency_percentage: 0, retained_percentage: 50 });
  eq('alokasi', [r.allocations.owner1_amount, r.allocations.owner2_amount, r.allocations.emergency_amount, r.allocations.retained_amount], [250000, 250000, 0, 500001]);
  eq('total = laba', r.allocations.total_allocated, 1000001);
  const c = ClosingService.simulateProfitDistribution(500000, null, 200000);
  eq('loss carryforward: laba dibagi', c.distributable_profit, 300000);
  eq('loss carryforward: total alokasi', c.allocations.total_allocated, 300000);
}

// ---------------------------------------------------------------- N
head('N. Retry dengan idempotency_key sama setelah transaksi gagal');
reset();
{
  const v = variant(300000), w = variant(300000);
  buy(v, 1, 100000, 0, 0);
  throws('penjualan gagal (stok w kosong)', () => sale([{ variant_id: v, item_ownership: 'OWNED', quantity: 1, actual_price: 300000 }, { variant_id: w, item_ownership: 'OWNED', quantity: 1, actual_price: 300000 }], { idempotency_key: 'K1' }));
  eq('stok v utuh setelah gagal', InventoryService.getStock(v).owned_physical_stock, 1);
  const s = sale([{ variant_id: v, item_ownership: 'OWNED', quantity: 1, actual_price: 300000 }], { idempotency_key: 'K1' });
  eq('retry tercatat penuh', [s.success, s.details.length, s.sale.gross_customer_payment], [true, 1, 300000]);
  const again = sale([{ variant_id: v, item_ownership: 'OWNED', quantity: 1, actual_price: 300000 }], { idempotency_key: 'K1' });
  eq('kirim ulang tidak dobel', DatabaseHelper.getAllRows('PENJUALAN').length, 1);
  eq('kirim ulang mengembalikan sales_id sama', again.sales_id, s.sales_id);
}

// ---------------------------------------------------------------- TZ
head('TZ. Transaksi 1 tgl 00:30 WIB masuk bulan yang benar');
reset();
{
  const v = variant(300000);
  buy(v, 1, 100000, 0, 0);
  const first = Y + '-' + pad(M) + '-01T00:30:00+07:00';
  SalesService.createSale({ transaction_date: first, created_by: 'admin1', items: [{ variant_id: v, item_ownership: 'OWNED', quantity: 1, actual_price: 300000 }] });
  eq('omzet bulan ini', pnl().revenue_breakdown.total_omzet, 300000);
  const pm = M === 1 ? 12 : M - 1, py = M === 1 ? Y - 1 : Y;
  eq('omzet bulan lalu', FinancialService.calculateMonthlyIncomeStatement(pm, py).revenue_breakdown.total_omzet, 0);
  eq('Utilities.formatDate WIB', Utilities.formatDate(new Date('2026-11-30T17:30:00Z'), 'GMT+7', 'yyyy-MM-dd HH:mm'), '2026-12-01 00:30');
}

// ---------------------------------------------------------------- L + O
head('L/O. Saldo kas: tidak ada 0 palsu, roll-forward ikut penarikan owner');
reset();
{
  const v = variant(300000);
  buy(v, 1, 100000, 0, 0, { noReceive: false });
  SalesService.createSale({ transaction_date: '2026-11-15T10:00:00+07:00', created_by: 'admin1', items: [{ variant_id: v, item_ownership: 'OWNED', quantity: 1, actual_price: 300000 }] });
  const nov = FinancialService.getMonthlyCashFlowStatement(11, 2026);
  eq('Nov tanpa saldo awal', nov.reconciliation_status, 'NEEDS_RECONCILIATION');
  ClosingService.closePeriod(11, 2026, OWNER, 'tes');
  eq('ending_cash_balance Nov (tidak terverifikasi)', DatabaseHelper.getRowByPk('PERIODE_KEUANGAN', 'period_id', 'PER-2026-11').ending_cash_balance, '');
  eq('Des tetap NEEDS_RECONCILIATION', FinancialService.getMonthlyCashFlowStatement(12, 2026).reconciliation_status, 'NEEDS_RECONCILIATION');

  ClosingService.reopenPeriod('PER-2026-11', OWNER, 'isi saldo awal');
  throws('saldo awal bukan tanggal 1', () => FinancialService.recordOpeningCashBalance({ opening_date: '2026-11-05', cash_in_hand: 1000000 }, OWNER), /tanggal 1/);
  FinancialService.recordOpeningCashBalance({ opening_date: '2026-11-01', cash_in_hand: 1000000 }, OWNER);
  DatabaseHelper.insertRow('SALDO_DANA', { fund_transaction_id: 'W1', fund_type: 'OWNER_1', transaction_date: new Date('2026-11-20T10:00:00+07:00'), transaction_type: 'WITHDRAWAL', amount: -50000 });
  const nov2 = FinancialService.getMonthlyCashFlowStatement(11, 2026);
  // Kas Nov: +1.000.000 awal +300.000 penjualan -50.000 prive. Pembelian dibayar? tidak (faktur UNPAID).
  eq('Nov ending cash', nov2.ending_cash, 1250000);
  eq('Des beginning cash (roll-forward)', FinancialService.getMonthlyCashFlowStatement(12, 2026).beginning_cash, 1250000);
  ClosingService.closePeriod(11, 2026, OWNER, 'tes 2');
  eq('ending_cash_balance Nov tersimpan', DatabaseHelper.getRowByPk('PERIODE_KEUANGAN', 'period_id', 'PER-2026-11').ending_cash_balance, 1250000);
  throws('transaksi di periode tertutup', () => SalesService.createSale({ transaction_date: '2026-11-16T10:00:00+07:00', created_by: 'admin1', items: [{ variant_id: v, item_ownership: 'OWNED', quantity: 1, actual_price: 300000 }] }), /DITUTUP|CLOSED/);
}

// ---------------------------------------------------------------- L2
head('L2. Tutup buku dengan nominal yang benar-benar dibagikan (gaji final, koreksi → Laba Ditahan)');
reset();
{
  const v = variant(300000);
  buy(v, 2, 100000, 0, 0, { noReceive: false });
  SalesService.createSale({ transaction_date: '2026-11-15T10:00:00+07:00', created_by: 'admin1', items: [{ variant_id: v, item_ownership: 'OWNED', quantity: 2, actual_price: 300000 }] });
  // laba 400.000; owner membagi gaji 75.000 + 75.000, dana darurat 20.000 (mis. dari laba versi sheet yang lebih kecil)
  const r = ClosingService.closePeriod(11, 2026, OWNER, 'tes nominal', { fixed_amounts: { owner1_amount: 75000, owner2_amount: 75000, emergency_amount: 20000 } });
  eq('owner1 = nominal tetap', r.profit_distribution.allocations.owner1_amount, 75000);
  eq('laba ditahan = sisa', r.profit_distribution.allocations.retained_amount, 230000);
  eq('total alokasi = laba', r.profit_distribution.allocations.total_allocated, 400000);
  const fb = ClosingService.getFundBalances().balances;
  eq('saldo OWNER_2', fb.OWNER_2, 75000);
  eq('saldo DANA_DARURAT', fb.DANA_DARURAT, 20000);
  ClosingService.reopenPeriod('PER-2026-11', OWNER, 'tes melebihi');
  throws('nominal melebihi laba ditolak', () => ClosingService.closePeriod(11, 2026, OWNER, 'x', { fixed_amounts: { owner1_amount: 300000, owner2_amount: 200000, emergency_amount: 0 } }), /melebihi/);
  ClosingService.closePeriod(11, 2026, OWNER, 'tutup lagi', { fixed_amounts: { owner1_amount: 75000, owner2_amount: 75000, emergency_amount: 20000 } });
  // Pakai dana darurat untuk kerugian yang sudah dicatat di Biaya: saldo pos turun, kas keluar TIDAK bertambah
  const outBefore = FinancialService.getMonthlyCashFlowStatement(12, 2026).cash_outflows.total_cash_outflow;
  ClosingService.useEmergencyFund(15000, OWNER, 'kerugian', '2026-12-07T10:00:00+07:00');
  eq('dana darurat berkurang', ClosingService.getFundBalances().balances.DANA_DARURAT, 5000);
  eq('kas keluar Des tidak bertambah', FinancialService.getMonthlyCashFlowStatement(12, 2026).cash_outflows.total_cash_outflow, outBefore);
  ClosingService.recordEmergencyFundIncome(322, OWNER, 'bunga kantong', '2026-12-28T10:00:00+07:00');
  eq('bunga kantong menambah dana darurat', ClosingService.getFundBalances().balances.DANA_DARURAT, 5322);
  ClosingService.useEmergencyFund(322, OWNER, 'balik', '2026-12-28T11:00:00+07:00');
  throws('pemakaian melebihi saldo ditolak', () => ClosingService.useEmergencyFund(6000, OWNER, 'x', '2026-12-08T10:00:00+07:00'), /tidak mencukupi/);
}

// ---------------------------------------------------------------- L3
head('L3. Prospek CRM terpisah dari keuangan + Ringkasan Mudah konsisten dengan kas');
reset();
{
  const before = FinancialService.getMonthlyCashFlowStatement(M, Y).ending_cash;
  const pr = POService.addProspect({ customer_name: 'Calon A', batch: 'Batch 9', product_text: 'classic', price: 280000, stage: 'BELUM_BAYAR' });
  POService.addProspect({ customer_name: 'Calon B', stage: 'TANYA' });
  eq('prospek tersimpan', POService.listProspects().count, 2);
  eq('prospek yang sudah pilih barang di urutan atas', POService.listProspects().prospects[0].stage, 'BELUM_BAYAR');
  eq('prospek tidak membuat PO', POService.getPOList({}).count, 0);
  eq('prospek tidak mengubah kas', FinancialService.getMonthlyCashFlowStatement(M, Y).ending_cash, before);
  throws('tahap prospek tidak dikenal ditolak', () => POService.updateProspectStage(pr.prospect_id, 'LUNAS'), /tidak valid/);
  POService.updateProspectStage(pr.prospect_id, 'JADI_PO', null, 'hafiz', 'PO-X');
  const row = POService.listProspects().prospects.find(p => p.prospect_id === pr.prospect_id);
  eq('prospek ditandai jadi PO', row.stage + '/' + row.converted_po_id, 'JADI_PO/PO-X');

  // Ringkasan: kantong utama + kantong dana darurat = kas akhir; hutang faktur & minus owner tampil
  const v = variant(300000);
  buy(v, 2, 100000, 0, 0);
  sale([{ variant_id: v, item_ownership: 'OWNED', quantity: 1, actual_price: 300000 }]);
  const ov = ClosingService.getFinancialOverview(M, Y);
  eq('kantong utama + dana darurat = kas akhir', ov.cash.main_pocket + ov.cash.emergency_pocket, ov.cash.ending);
  eq('kas akhir = laporan arus kas', ov.cash.ending, DatabaseHelper.num(FinancialService.getMonthlyCashFlowStatement(M, Y).ending_cash));
  eq('laba = laporan laba rugi', ov.profit.net, pnl().net_profit);
  eq('total hutang = jumlah rinciannya', ov.debts.total, ov.debts.items.reduce((a, x) => a + x.amount, 0));
  eq('total masuk = jumlah rinciannya', ov.cash.inflows.reduce((a, x) => a + x.amount, 0), ov.cash.total_in);

  // Owner memegang uang perusahaan lalu mentransfer balik: kas keluar lalu masuk lagi, laba tidak berubah
  const netBefore = pnl().net_profit;
  ClosingService.recordFundWithdrawal('OWNER_2', 20000, OWNER, 'dipegang Harits', { allow_deficit: true });
  eq('pos Harits minus', ClosingService.getFundBalances().balances.OWNER_2, -20000);
  throws('pengembalian melebihi minus ditolak', () => ClosingService.recordOwnerRepayment('OWNER_2', 30000, OWNER, 'x'), /melebihi/);
  const inBefore = FinancialService.getMonthlyCashFlowStatement(M, Y).cash_inflows.total_cash_inflow;
  ClosingService.recordOwnerRepayment('OWNER_2', 20000, OWNER, 'transfer balik');
  eq('pos Harits kembali 0', ClosingService.getFundBalances().balances.OWNER_2, 0);
  eq('kas masuk bertambah 20.000', FinancialService.getMonthlyCashFlowStatement(M, Y).cash_inflows.total_cash_inflow - inBefore, 20000);
  eq('laba tidak berubah', pnl().net_profit, netBefore);
}

// ---------------------------------------------------------------- P
head('P. Syarat titip jual tanpa default tersembunyi + syarat per lot bisa diubah');
reset();
{
  const v = variant(300000);
  // Vendor baru tanpa syarat: tidak boleh jatuh ke "komisi 10rb" diam-diam
  DatabaseHelper.insertRow('VENDORS', { vendor_id: 'VND-NOTERMS', vendor_name: 'Penitip Baru', status: 'ACTIVE', default_consignment_fee: '', fixed_vendor_share: 0 });
  InventoryService.receiveConsignmentStock('VND-NOTERMS', v, 3, 'titip', 'T');
  throws('jual titipan vendor tanpa syarat', () => sale([{ variant_id: v, item_ownership: 'CONSIGNMENT', vendor_id: 'VND-NOTERMS', quantity: 1, actual_price: 300000 }]), /belum diatur/);
  const lot = DatabaseHelper.getAllRows('BATCH_KONSINYASI', l => l.vendor_id === 'VND-NOTERMS')[0];
  // Owner mengatur kesepakatan lot: komisi toko 15%
  InventoryService.updateConsignmentLotTerms(lot.consignment_lot_id, { incentive_unit: 15, fee_type: 'PERCENTAGE' }, OWNER);
  const s1 = sale([{ variant_id: v, item_ownership: 'CONSIGNMENT', vendor_id: 'VND-NOTERMS', quantity: 1, actual_price: 300000 }]);
  eq('komisi 15% dari 300rb (toko)', s1.details[0].crocs_incentive_unit, 45000);
  eq('hak vendor (sisa)', s1.details[0].vendor_payable_unit, 255000);
  // Kesepakatan berubah: hak vendor tetap 240rb (toko dapat sisa) — penjualan lama tidak berubah
  InventoryService.updateConsignmentLotTerms(lot.consignment_lot_id, { vendor_share_unit: 240000 }, OWNER);
  const s2 = sale([{ variant_id: v, item_ownership: 'CONSIGNMENT', vendor_id: 'VND-NOTERMS', quantity: 1, actual_price: 300000 }]);
  eq('hak vendor tetap', s2.details[0].vendor_payable_unit, 240000);
  eq('toko dapat sisa', s2.details[0].crocs_incentive_unit, 60000);
  eq('penjualan pertama tidak berubah', DatabaseHelper.getRowByPk('DETAIL_PENJUALAN', 'sales_detail_id', s1.details[0].sales_detail_id).vendor_payable_unit, 255000);
  throws('admin tidak boleh ubah syarat lot', () => InventoryService.updateConsignmentLotTerms(lot.consignment_lot_id, { vendor_share_unit: 1 }, AuthService.login('admin1', 'AdminOperasional2026!').token), /403|Owner/);
  // Vendor dengan komisi 0 (disepakati tanpa komisi) harus tersimpan 0, bukan 10.000
  const created = VendorService.createVendor({ vendor_id: 'VND-ZERO', vendor_name: 'Tanpa Komisi', default_consignment_fee: 0 }, OWNER);
  eq('komisi 0 tersimpan 0', created.vendor.default_consignment_fee, 0);
  const created2 = VendorService.createVendor({ vendor_id: 'VND-BLANK', vendor_name: 'Belum Sepakat' }, OWNER);
  eq('komisi kosong = belum diatur', created2.vendor.default_consignment_fee, '');
}

// ---------------------------------------------------------------- Q
head('Q. Penjualan titipan, uang diterima langsung vendor → tanpa kas toko, bagian toko = piutang');
reset();
{
  const v = variant(380000);
  InventoryService.receiveConsignmentStock('VND-DZAKI', v, 2, 'titip', 'T', { incentive_unit: 10000, fee_type: 'FIXED_PER_UNIT' });
  const s1 = sale([{ variant_id: v, item_ownership: 'CONSIGNMENT', vendor_id: 'VND-DZAKI', quantity: 2, actual_price: 380000 }], { payment_method: 'DITERIMA_VENDOR' });
  eq('kas masuk toko', s1.header.gross_customer_payment, 0);
  eq('penjualan oleh vendor sendiri di luar laba rugi bulanan', pnl().revenue_breakdown.net_vendor_incentive, 0);
  eq('komisinya tercatat sebagai info terpisah', pnl().revenue_breakdown.vendor_collected_commission, 20000);
  const cf = FinancialService.getMonthlyCashFlowStatement(M, Y);
  eq('kas masuk penjualan', cf.cash_inflows.customer_sales_cash, 0);
  eq('hutang ke vendor', cf.vendor_payables_liability.vendor_payables_outstanding, 0);
  eq('piutang ke vendor', cf.vendor_payables_liability.vendor_claims_receivable, 20000);
  throws('lebih dari piutang', () => FinancialService.recordOtherCashTransaction({ tx_type: 'TERIMA_KLAIM_VENDOR', vendor_id: 'VND-DZAKI', amount: 30000, tx_date: D }), /melebihi/);
  FinancialService.recordOtherCashTransaction({ tx_type: 'TERIMA_KLAIM_VENDOR', vendor_id: 'VND-DZAKI', amount: 20000, tx_date: D });
  const cf2 = FinancialService.getMonthlyCashFlowStatement(M, Y);
  eq('komisi diterima = kas masuk', cf2.cash_inflows.vendor_claim_receipts, 20000);
  eq('piutang lunas', cf2.vendor_payables_liability.vendor_claims_receivable, 0);
  const own = variant(100000); buy(own, 1, 50000, 0, 0);
  throws('stok sendiri tidak boleh "diterima vendor"', () => sale([{ variant_id: own, item_ownership: 'OWNED', quantity: 1, actual_price: 100000 }], { payment_method: 'DITERIMA_VENDOR' }), /hanya untuk barang titipan/);
  throws('retur penjualan via vendor', () => SalesService.returnSaleItem(s1.sales_id, s1.details[0].sales_detail_id, 1, 'barang cacat', 'T', D), /langsung dengan vendor/);
}

// ---------------------------------------------------------------- R
head('R. Setoran modal & bunga bank: kas masuk; hanya bunga yang masuk laba');
reset();
{
  FinancialService.recordOtherCashTransaction({ tx_type: 'SETORAN_MODAL', amount: 1500000, tx_date: D, description: 'Modal Hafiz' });
  FinancialService.recordOtherCashTransaction({ tx_type: 'PENDAPATAN_LAIN', amount: 494, tx_date: D, description: 'Bunga bank' });
  const r = FinancialService.recordOtherCashTransaction({ tx_type: 'PENARIKAN_MODAL', amount: 100000, tx_date: D });
  const p = pnl();
  eq('pendapatan lain di laba rugi', p.revenue_breakdown.other_cash_income, 494);
  eq('laba bersih (hanya bunga)', p.net_profit, 494);
  const cf = FinancialService.getMonthlyCashFlowStatement(M, Y);
  eq('setoran modal kas masuk', cf.cash_inflows.owner_capital_in, 1500000);
  eq('arus kas bersih', cf.net_cash_flow, 1500000 + 494 - 100000);
  FinancialService.voidOtherCashTransaction(r.cash_tx_id, 'salah input', 'T');
  eq('setelah batal', FinancialService.getMonthlyCashFlowStatement(M, Y).net_cash_flow, 1500494);
  throws('nominal desimal ditolak', () => FinancialService.recordOtherCashTransaction({ tx_type: 'SETORAN_MODAL', amount: 10.5, tx_date: D }), /bulat/);
}

// ---------------------------------------------------------------- S
head('S. Pembagian laba versi sheet perusahaan (20% / 20% / 6% darurat / 54% ditahan) — November 2026');
{
  const sim = ClosingService.simulateProfitDistribution(5265569, { owner1_percentage: 20, owner2_percentage: 20, emergency_percentage: 6, retained_percentage: 54 }, 0);
  const a = sim.allocations || sim;
  eq('Hafiz', a.owner1_amount, 1053114);
  eq('Harits', a.owner2_amount, 1053114);
  eq('Dana darurat (=10% dari sisa 60%)', a.emergency_amount, 315934);
  eq('Total = laba', a.owner1_amount + a.owner2_amount + a.emergency_amount + a.retained_amount, 5265569);
}

// ---------------------------------------------------------------- U
head('U. Aturan perusahaan: hanya biaya rutin bulanan mengurangi laba; aset/modal & bunga bank di luar laba');
reset();
{
  const v = variant(300000); buy(v, 1, 100000, 0, 0);
  sale([{ variant_id: v, item_ownership: 'OWNED', quantity: 1, actual_price: 300000 }]);
  FinancialService.recordOperationalExpense({ category: 'SEWA', amount: 20000, expense_date: D.slice(0, 10) });
  FinancialService.recordOperationalExpense({ category: 'ASET', amount: 200000, expense_date: D.slice(0, 10), description: 'Meja + payung' });
  FinancialService.recordOperationalExpense({ category: 'MODAL', amount: 120000, expense_date: D.slice(0, 10), description: 'Kerugian ditipu' });
  FinancialService.recordOtherCashTransaction({ tx_type: 'PENDAPATAN_NON_OPERASIONAL', amount: 4892, tx_date: D });
  const p = pnl();
  eq('biaya operasional hanya rutin', p.expenses_breakdown.operational_expenses, 20000);
  eq('laba bersih = 300rb − 100rb − 20rb', p.net_profit, 180000);
  eq('bunga bank tidak masuk omzet', p.revenue_breakdown.total_omzet, 300000);
  const cf = FinancialService.getMonthlyCashFlowStatement(M, Y);
  eq('aset & modal tetap kas keluar', cf.cash_outflows.non_operational_expenses_paid, 320000);
  eq('bunga bank tetap kas masuk', cf.cash_inflows.other_income_cash, 4892);
  const sm = ClosingService.getMonthlySummary(M, Y);
  eq('ringkasan: omzet offline', sm.omzet_offline, 300000);
  eq('ringkasan: laba bersih', sm.net_profit, 180000);
  eq('ringkasan: gaji owner 1 (20%)', sm.owner1.amount, 36000);
  eq('ringkasan: sisa = darurat + ditahan', sm.remaining_profit, sm.emergency.amount + sm.retained);
  eq('ringkasan: total pembagian = laba', sm.owner1.amount + sm.owner2.amount + sm.remaining_profit, 180000);
  eq('ringkasan: status perkiraan sebelum tutup buku', sm.owner1.payment.status, 'BELUM_TUTUP_BUKU');
  eq('ringkasan: pos non-rutin', sm.non_routine, { aset_expenses: 200000, modal_expenses: 120000, non_operational_income: 4892 });
}

// ---------------------------------------------------------------- V
head('V. Aturan sheet: HPP = modal saja (insentif & ongkir di arus kas), titipan disajikan bruto, Balancing kumulatif');
reset();
{
  DatabaseHelper.insertRow('PENGATURAN', { setting_key: 'HPP_COST_BASIS', setting_value: 'MODAL' });
  const v = variant(380000); buy(v, 2, 210000, 20000, 10000); // tagihan = 2 x 230.000 + 10.000 = 470.000
  sale([{ variant_id: v, item_ownership: 'OWNED', quantity: 1, actual_price: 380000 }]);
  const p = pnl();
  eq('HPP = modal saja', p.hpp_breakdown.total_hpp, 210000);
  eq('laba kotor = 380.000 − 210.000', p.gross_profit, 170000);
  const inv = DatabaseHelper.getAllRows('PEMBELIAN_STOK')[0];
  eq('tagihan supplier tetap penuh (modal + insentif + ongkir)', DatabaseHelper.num(inv.total_purchase), 470000);
  InventoryService.recordPurchasePayment({ purchase_id: inv.purchase_id, amount: 470000, payment_date: D.slice(0, 10) });
  // barang titipan dijual toko: hak vendor 250.000, harga 450.000
  const c = variant(450000);
  vendor('VND-JK', 0, 0, 0);
  InventoryService.receiveConsignmentStock('VND-JK', c, 1, 'titip', 'T', { vendor_share_unit: 250000 });
  sale([{ variant_id: c, item_ownership: 'CONSIGNMENT', vendor_id: 'VND-JK', quantity: 1, actual_price: 450000 }]);
  const sm = ClosingService.getMonthlySummary(M, Y);
  eq('omzet offline bruto = 380.000 + 450.000', sm.omzet_offline, 830000);
  eq('HPP ringkasan = 210.000 + hak vendor 250.000', sm.total_hpp, 460000);
  eq('laba bersih ringkasan = laba rugi resmi', sm.net_profit, pnl().net_profit);
  eq('laba bersih = 830.000 − 460.000', sm.net_profit, 370000);
  FinancialService.recordOtherCashTransaction({ tx_type: 'SETORAN_MODAL', amount: 1000000, tx_date: D });
  const b = FinancialService.getCumulativeBalancing(M, Y);
  eq('balancing: uang masuk = modal + 2 penjualan', b.total_in, 1000000 + 380000 + 450000);
  eq('balancing: pembelian termasuk insentif & ongkir', b.cash_out.purchases, 470000);
  eq('balancing: saldo buku', b.book_balance, b.beginning_cash + b.total_in - b.total_out);
}

// ---------------------------------------------------------------- W
head('W. Omzet PO di bulan lunas (cara sheet): HPP perkiraan sampai barang diserahkan, koreksi di bulan serah');
reset();
{
  if (DatabaseHelper.getRowByPk('PENGATURAN', 'setting_key', 'PO_REVENUE_RECOGNITION')) DatabaseHelper.updateRowByPk('PENGATURAN', 'setting_key', 'PO_REVENUE_RECOGNITION', { setting_value: 'SETTLEMENT' });
  else DatabaseHelper.insertRow('PENGATURAN', { setting_key: 'PO_REVENUE_RECOGNITION', setting_value: 'SETTLEMENT' });
  const v = variant(380000);
  const id = POService.createPreOrder({ customer_name: 'W', order_date: D, items: [{ variant_id: v, quantity: 1, selling_price: 380000, estimated_hpp_unit: 190000 }] }).items[0].po_id;
  eq('perkiraan modal tersimpan', DatabaseHelper.num(DatabaseHelper.getRowByPk('PRE_ORDER', 'po_id', id).estimated_hpp), 190000);
  POService.recordPayment(id, { amount: 380000, payment_date: D });
  let r = POService.getRecognizedMonthlyPO(M, Y);
  eq('lunas, barang belum datang: omzet diakui', r.totalOmzet, 380000);
  eq('HPP = perkiraan modal', r.totalHpp, 190000);
  eq('tidak menahan tutup buku', r.pendingHppCount, 0);
  const sm = ClosingService.getMonthlySummary(M, Y);
  eq('ringkasan: perkiraan HPP PO tampil', sm.po_estimated_hpp, 190000);

  // tanpa perkiraan modal → tetap menunggu alokasi
  const id2 = POService.createPreOrder({ customer_name: 'W2', order_date: D, items: [{ variant_id: v, quantity: 1, selling_price: 300000 }] }).items[0].po_id;
  POService.recordPayment(id2, { amount: 300000, payment_date: D });
  eq('PO lunas tanpa perkiraan & belum diserahkan = pending', POService.getRecognizedMonthlyPO(M, Y).pendingHppCount, 1);
  DatabaseHelper.updateRowByPk('PRE_ORDER', 'po_id', id2, { fulfillment_status: 'CANCELLED', cancelled_at: new Date(Y, M + 1, 1) }); // keluarkan dari sisa skenario

  // barang datang & diserahkan di bulan yang sama → modal sebenarnya
  buy(v, 1, 200000, 0, 0);
  POService.fulfillPO(id, 'OWNED', 'T');
  r = POService.getRecognizedMonthlyPO(M, Y);
  eq('diserahkan di bulan lunas: HPP = modal FIFO sebenarnya', r.totalHpp, 200000);
  eq('tanpa koreksi', r.hppTrueUp, 0);

  // lunas bulan lalu, diserahkan bulan ini → bulan lalu pakai perkiraan, bulan ini koreksi selisihnya
  DatabaseHelper.updateRowByPk('PRE_ORDER', 'po_id', id, { settlement_date: new Date(Y, M - 2, 15) });
  const pm = M === 1 ? 12 : M - 1, py = M === 1 ? Y - 1 : Y;
  const prev = POService.getRecognizedMonthlyPO(pm, py);
  eq('bulan lunas: omzet', prev.totalOmzet, 380000);
  eq('bulan lunas: HPP perkiraan (tidak berubah walau barang sudah datang)', prev.totalHpp, 190000);
  r = POService.getRecognizedMonthlyPO(M, Y);
  eq('bulan serah: tidak ada omzet lagi', r.totalOmzet, 0);
  eq('bulan serah: koreksi HPP = 200.000 − 190.000', r.totalHpp, 10000);
  eq('total HPP dua bulan = modal sebenarnya', prev.totalHpp + r.totalHpp, 200000);
}

// ---------------------------------------------------------------- TX
head('X. Stok per vendor: batch FIFO menunjukkan vendor & modal; kasir/PO bisa memilih batch vendor tertentu');
reset();
{
  const v = variant(380000);
  const vA = vendor('VND-XA', 0, 0, 0), vB = vendor('VND-XB', 0, 0, 0);
  const buyFrom = (vid, base) => {
    const inv = InventoryService.createPurchaseInvoice({ purchase_date: D.slice(0, 10), vendor_id: vid, supplier_name: vid, shipping_cost: 0,
      items: [{ variant_id: v, quantity: 1, base_unit_cost: base, vendor_incentive: 0 }] });
    InventoryService.receivePurchaseShipment({ purchase_id: inv.purchase_id, idempotency_key: 'xk' + (++seq), received_items: [{ variant_id: v, quantity: 1 }] });
    return inv.purchase_id;
  };
  buyFrom(vA, 220000); // batch tertua: vendor A, modal 220rb
  buyFrom(vB, 190000); // batch baru: vendor B, modal 190rb
  const inv = ProductService.listInventory({}, 'OWNER').find(i => i.variant_id === v);
  eq('antrean FIFO: 2 batch', inv.fifo_batches.length, 2);
  eq('batch #1 = vendor A', inv.fifo_batches[0].vendor_id, vA);
  eq('batch #1 urutan 1', inv.fifo_batches[0].fifo_order, 1);
  eq('batch #2 = vendor B modal 190rb', inv.fifo_batches[1].vendor_id + '/' + inv.fifo_batches[1].base_unit_cost, vB + '/190000');
  eq('ringkasan asal stok per vendor', inv.stock_sources.map(x => x.vendor_name + ':' + x.qty).join(','), vA + ':1,' + vB + ':1');
  eq('cari stok berdasarkan nama vendor', ProductService.listInventory({ search: 'vnd-xb' }, 'OWNER').some(i => i.variant_id === v), true);
  const adm = ProductService.listInventory({}, 'ADMIN').find(i => i.variant_id === v);
  eq('admin: vendor terlihat, modal disembunyikan', adm.fifo_batches[0].vendor_id + '/' + adm.fifo_batches[0].unit_cost + '/' + adm.fifo_batches[0].base_unit_cost, vA + '/null/null');
  const src = InventoryService.listOwnedBatchSources()[v];
  eq('sumber batch untuk kasir (tanpa modal)', src.map(b => b.vendor_id).join(',') + '|' + ('unit_cost' in src[0]), vA + ',' + vB + '|false');

  // Kasir memilih batch vendor B (pasangan fisik yang dijual berasal dari vendor B) → HPP 190rb, batch A tetap utuh
  const bB = inv.fifo_batches[1].batch_id;
  const r1 = sale([{ variant_id: v, quantity: 1, actual_price: 380000, item_ownership: 'OWNED', batch_id: bB }]);
  eq('penjualan dengan batch dipilih sukses', r1.success, true);
  const d1 = DatabaseHelper.getAllRows('DETAIL_PENJUALAN', d => d.sales_id === r1.sales_id);
  eq('HPP = modal vendor B', d1.reduce((a, d) => a + DatabaseHelper.num(d.total_hpp), 0), 190000);
  eq('detail mencatat batch vendor B', d1[0].batch_id, bB);
  eq('batch vendor A masih utuh', DatabaseHelper.num(DatabaseHelper.getRowByPk('DETAIL_PEMBELIAN', 'purchase_detail_id', inv.fifo_batches[0].batch_id).remaining_qty), 1);
  throws('batch yang sudah habis ditolak', () => InventoryService.consumeBatchesFIFO(v, 1, bB), /tidak ditemukan atau sudah habis/);

  // PO: serah barang dari batch tertentu; tanpa pilihan = FIFO tertua
  buyFrom(vB, 185000);
  const inv2 = ProductService.listInventory({}, 'OWNER').find(i => i.variant_id === v);
  eq('setelah beli lagi: A dulu lalu B', inv2.fifo_batches.map(b => b.vendor_id).join(','), vA + ',' + vB);
  const po = POService.createPreOrder({ customer_name: 'X', order_date: D, items: [{ variant_id: v, quantity: 1, selling_price: 380000 }] }).items[0].po_id;
  POService.recordPayment(po, { amount: 380000, payment_date: D });
  POService.fulfillPO(po, 'OWNED', 'T', undefined, inv2.fifo_batches[1].batch_id);
  eq('PO dari batch vendor B: HPP 185rb', DatabaseHelper.num(DatabaseHelper.getRowByPk('PRE_ORDER', 'po_id', po).allocated_hpp), 185000);
  const mv = DatabaseHelper.getAllRows('MUTASI_STOK', m => m.reference_id === po && m.movement_type === 'PO_FULFILLMENT')[0];
  eq('mutasi PO mencatat batch & nilai', String(mv.notes).indexOf(inv2.fifo_batches[1].batch_id) >= 0 && DatabaseHelper.num(mv.value_amount) === -185000, true);
  const r2 = sale([{ variant_id: v, quantity: 1, actual_price: 380000, item_ownership: 'OWNED' }]);
  eq('tanpa pilihan batch: FIFO memakai batch tertua (vendor A 220rb)', DatabaseHelper.getAllRows('DETAIL_PENJUALAN', d => d.sales_id === r2.sales_id)[0].total_hpp, 220000);
}

head('TX. Request API gagal = rollback total (tidak ada data setengah jadi)');
reset();
// ---------------------------------------------------------------- L6
head('L6. Insentif vendor per pasang TERJUAL (beli putus Dzaki: 20rb s.d. 8 Nov, 10rb mulai 9 Nov) — hutang, bukan pengurang laba');
reset();
{
  const SCH = [{ from: '', amount: 20000 }, { from: '2026-11-09', amount: 10000 }];
  const norm = VendorService.normalizeIncentiveSchedule(SCH);
  eq('tarif terjual 8 Nov = 20.000', VendorService.incentiveRateOn(norm, '2026-11-08'), 20000);
  eq('tarif terjual 9 Nov = 10.000', VendorService.incentiveRateOn(norm, '2026-11-09'), 10000);
  eq('tarif terjual 28 Okt = 20.000', VendorService.incentiveRateOn(norm, '2026-10-28'), 20000);
  eq('jadwal kosong = tidak ada insentif', VendorService.normalizeIncentiveSchedule([]), '');
  throws('tanggal mulai dobel ditolak', () => VendorService.normalizeIncentiveSchedule([{ from: '2026-11-09', amount: 1 }, { from: '2026-11-09', amount: 2 }]), /dua kali/);
  throws('insentif negatif ditolak', () => VendorService.normalizeIncentiveSchedule([{ from: '', amount: -5 }]), /tidak negatif/);
  // Tarif berganti TEPAT di tanggal transaksi tes: sebelum D = 20.000, mulai D = 10.000
  VendorService.updateVendor('VND-DZAKI', { sale_incentive_schedule: [{ from: '', amount: 20000 }, { from: D.slice(0, 10), amount: 10000 }] }, OWNER);
  vendor('VND-LAIN', 0, 0, 0);
  const v = variant(380000), w = variant(280000);
  const inv = InventoryService.createPurchaseInvoice({ purchase_date: D.slice(0, 10), vendor_id: 'VND-DZAKI', supplier_name: 'Dzaki', shipping_cost: 0,
    items: [{ variant_id: v, quantity: 4, base_unit_cost: 210000, vendor_incentive: 0 }] });
  InventoryService.receivePurchaseShipment({ purchase_id: inv.purchase_id, idempotency_key: 'rk' + (++seq), received_items: [{ variant_id: v, quantity: 4 }] });
  const inv2 = InventoryService.createPurchaseInvoice({ purchase_date: D.slice(0, 10), vendor_id: 'VND-LAIN', supplier_name: 'Lain', shipping_cost: 0,
    items: [{ variant_id: w, quantity: 1, base_unit_cost: 120000, vendor_incentive: 0 }] });
  InventoryService.receivePurchaseShipment({ purchase_id: inv2.purchase_id, idempotency_key: 'rk' + (++seq), received_items: [{ variant_id: w, quantity: 1 }] });
  eq('faktur beli Dzaki = modal saja (insentif tidak di faktur)', DatabaseHelper.getRowByPk('PEMBELIAN_STOK', 'purchase_id', inv.purchase_id).total_purchase, 840000);
  eq('belum ada yang laku → belum ada insentif', DatabaseHelper.getAllRows('INSENTIF_VENDOR').length, 0);

  const net0 = pnl().net_profit;
  const s = sale([{ variant_id: v, item_ownership: 'OWNED', quantity: 2, actual_price: 380000 }, { variant_id: w, item_ownership: 'OWNED', quantity: 1, actual_price: 280000 }]);
  const billId = 'INS-DZAKI-' + Y + pad(M);
  const bill = () => DatabaseHelper.getRowByPk('PEMBELIAN_STOK', 'purchase_id', billId) || {};
  eq('2 pasang Dzaki laku → insentif 2 × 10.000', VendorService.getIncentiveLedger({ vendor_id: 'VND-DZAKI' }).total, 20000);
  eq('vendor lain tanpa insentif', VendorService.getIncentiveLedger({ vendor_id: 'VND-LAIN' }).items.length, 0);
  eq('tagihan insentif bulanan otomatis', [Number(bill().total_purchase), bill().payment_status, bill().vendor_id], [20000, 'UNPAID', 'VND-DZAKI']);
  eq('laba bulanan TIDAK dipotong insentif (laba = omzet − modal)', pnl().net_profit - net0, 2 * (380000 - 210000) + (280000 - 120000));
  eq('HPP tetap modal saja', pnl().hpp_breakdown.total_hpp, 2 * 210000 + 120000);

  const dzDetail = s.details.find(d => d.variant_id === v);
  SalesService.returnSaleItem(s.sales_id, dzDetail.sales_detail_id, 1, 'retur customer', 'T', D);
  eq('retur 1 pasang → insentif berkurang 10.000', [VendorService.getIncentiveLedger({ vendor_id: 'VND-DZAKI' }).total, Number(bill().total_purchase)], [10000, 10000]);

  const po = POService.createPreOrder({ customer_name: 'Uji', order_date: D, items: [{ variant_id: v, quantity: 1, selling_price: 380000 }] });
  const poId = po.items[0].po_id;
  POService.recordPayment(poId, { amount: 380000, payment_date: D });
  eq('PO lunas belum diserahkan → belum ada insentif', VendorService.getIncentiveLedger({ vendor_id: 'VND-DZAKI' }).total, 10000);
  POService.fulfillPO(poId, 'OWNED', 'T');
  eq('PO diserahkan → insentif +10.000', VendorService.getIncentiveLedger({ vendor_id: 'VND-DZAKI' }).total, 20000);

  const cash0 = FinancialService.getMonthlyCashAndVendorReconciliation(M, Y).net_cash_flow;
  InventoryService.recordPurchasePayment({ purchase_id: billId, amount: 20000, payment_date: D.slice(0, 10), notes: 'bayar insentif' });
  eq('bayar tagihan insentif → lunas', bill().payment_status, 'PAID');
  eq('bayar insentif = kas keluar 20.000', cash0 - FinancialService.getMonthlyCashAndVendorReconciliation(M, Y).net_cash_flow, 20000);
  throws('bayar melebihi tagihan insentif ditolak', () => InventoryService.recordPurchasePayment({ purchase_id: billId, amount: 5000, payment_date: D.slice(0, 10) }));
  const listed = InventoryService.getPurchasesList({ vendor_id: 'VND-DZAKI' }).purchases.find(p => p.purchase_id === billId);
  eq('tagihan tampil di Pembelian sebagai tagihan insentif', listed && listed.bill_type, 'SALE_INCENTIVE');
  eq('rincian tagihan = barang yang terjual', InventoryService.getPurchaseDetail(billId).incentive_items.map(i => [i.source_type, i.quantity, i.amount]), [['SALE', 2, 20000], ['RETUR', -1, -10000], ['PO', 1, 10000]]);
  VendorService.updateVendor('VND-DZAKI', { sale_incentive_schedule: [] }, OWNER);
}

(async () => {
  await server.ready();
  const srv = server.listen(0);
  const port = srv.address().port;
  function call(method, p, body, token) {
    return new Promise((resolve, reject) => {
      const data = body ? JSON.stringify(body) : '';
      const req = http.request({ host: '127.0.0.1', port, path: p, method,
        headers: Object.assign({ 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) }, token ? { Authorization: 'Bearer ' + token } : {}) },
        res => { let b = ''; res.on('data', c => b += c); res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(b || '{}') })); });
      req.on('error', reject);
      req.end(data);
    });
  }
  try {
    const login = await call('POST', '/api/login', { username: 'hafiz', password: 'HafizOwner2026!' });
    eq('login via API', login.json.success, true);
    const original = SalesService.createSale;
    SalesService.createSale = function() {
      DatabaseHelper.insertRow('PENJUALAN', { sales_id: 'HALF-WRITTEN', transaction_date: new Date() });
      throw new Error('simulasi crash di tengah transaksi');
    };
    const r = await call('POST', '/api/sales/create', { items: [] }, login.json.token);
    SalesService.createSale = original;
    eq('response gagal', r.json.success, false);
    eq('baris setengah jadi di-rollback', DatabaseHelper.getRowByPk('PENJUALAN', 'sales_id', 'HALF-WRITTEN'), null);

    head('L4. Input baru via API: prospek manual, koreksi stok, dana darurat, akun admin');
    const T = login.json.token;
    const pr = await call('POST', '/api/po/prospect-add', { customer_name: 'Calon Uji', customer_contact: '081200000000', stage: 'TANYA' }, T);
    eq('prospek manual tersimpan', pr.json.success, true);
    eq('prospek muncul di daftar', (await call('GET', '/api/po/prospects', null, T)).json.prospects.some(p => p.prospect_id === pr.json.prospect_id), true);
    eq('prospek tanpa nama ditolak', (await call('POST', '/api/po/prospect-add', { customer_name: '' }, T)).json.success, false);

    const vAdj = variant(300000);
    buy(vAdj, 3, 150000, 0, 0);
    const hppBefore = pnl().hpp_breakdown.total_hpp;
    const adjMinus = await call('POST', '/api/stock/adjust', { variant_id: vAdj, stock_category: 'OWNED', quantity: -1, reason: 'Barang hilang (uji)' }, T);
    eq('koreksi stok -1 berhasil', adjMinus.json.success, true);
    eq('stok fisik berkurang jadi 2', InventoryService.getStock(vAdj).owned_physical_stock, 2);
    eq('modal barang hilang masuk HPP', pnl().hpp_breakdown.total_hpp - hppBefore, 150000);
    const adjPlus = await call('POST', '/api/stock/adjust', { variant_id: vAdj, stock_category: 'OWNED', quantity: 1, reason: 'Ditemukan barang lebih (uji)' }, T);
    eq('koreksi stok +1 (modal pembelian terakhir)', adjPlus.json.value_amount, 150000);
    eq('koreksi tanpa alasan ditolak', (await call('POST', '/api/stock/adjust', { variant_id: vAdj, stock_category: 'OWNED', quantity: -1, reason: '' }, T)).json.success, false);

    const ddBefore = ClosingService.getFundBalances().balances.DANA_DARURAT || 0;
    eq('bunga dana darurat tercatat', (await call('POST', '/api/closing/emergency-income', { amount: 500, notes: 'bunga uji' }, T)).json.success, true);
    eq('saldo dana darurat +500', (ClosingService.getFundBalances().balances.DANA_DARURAT || 0) - ddBefore, 500);
    eq('pakai dana darurat 300', (await call('POST', '/api/closing/emergency-usage', { amount: 300, notes: 'uji' }, T)).json.success, true);
    eq('saldo dana darurat -300', (ClosingService.getFundBalances().balances.DANA_DARURAT || 0) - ddBefore, 200);
    eq('tarik pos DANA_DARURAT (kode baru) diterima', (await call('POST', '/api/closing/fund-withdrawal', { fund_type: 'DANA_DARURAT', amount: 100, notes: 'uji' }, T)).json.success, true);

    const ca = await call('POST', '/api/auth/create-admin', { username: 'parttimeuji', full_name: 'Part Time Uji', password: 'PartTime2026x' }, T);
    eq('akun admin baru dibuat', ca.json.success, true);
    const lg = await call('POST', '/api/login', { username: 'parttimeuji', password: 'PartTime2026x' });
    eq('admin baru bisa login', lg.json.success, true);
    eq('admin tidak bisa koreksi stok', (await call('POST', '/api/stock/adjust', { variant_id: vAdj, stock_category: 'OWNED', quantity: -1, reason: 'coba admin' }, lg.json.token)).status, 403);
    eq('nonaktifkan admin', (await call('POST', '/api/auth/user-active', { username: 'parttimeuji', active: false }, T)).json.success, true);
    eq('sesi admin nonaktif langsung tidak berlaku', (await call('GET', '/api/session', null, lg.json.token)).json.success === true, false);
    eq('admin nonaktif tidak bisa login', (await call('POST', '/api/login', { username: 'parttimeuji', password: 'PartTime2026x' })).json.success, false);
    eq('status nonaktif tampil di pengaturan', (await call('GET', '/api/settings', null, T)).json.users.find(u => u.username === 'parttimeuji').status, 'INACTIVE');
    eq('akun owner tidak bisa dinonaktifkan', (await call('POST', '/api/auth/user-active', { username: 'harits', active: false }, T)).json.success, false);

    head('L5. Talangan & uang dipegang: kas tetap = bank, laba benar, pos owner / pegawai benar');
    const cash = () => FinancialService.getMonthlyCashAndVendorReconciliation(M, Y).net_cash_flow;
    const net = () => pnl().net_profit;
    const o1 = () => ClosingService.getFundBalances().balances.OWNER_1 || 0;
    const ledger = async () => (await call('GET', '/api/closing/owner-ledger', null, T)).json;
    let c0 = cash(), n0 = net(), b0 = o1();
    const e1 = await call('POST', '/api/expenses/create', { expense_date: D.slice(0, 10), category: 'SEWA', activity: 'Sewa lapak', amount: 20000, payment_method: 'TALANGAN', talangan_by: 'OWNER_1' }, T);
    eq('pengeluaran talangan owner tersimpan', e1.json.success, true);
    eq('kas TIDAK berkurang saat talangan', cash() - c0, 0);
    eq('laba tetap berkurang 20.000', n0 - net(), 20000);
    eq('pos Hafiz +20.000 (perusahaan berhutang)', o1() - b0, 20000);
    eq('talangan Hafiz terbuka 20.000', (await ledger()).owners.OWNER_1.talangan_open, 20000);
    eq('ganti talangan melebihi sisa ditolak', (await call('POST', '/api/closing/talangan-reimburse', { fund_type: 'OWNER_1', amount: 25000 }, T)).json.success, false);
    eq('ganti talangan 20.000', (await call('POST', '/api/closing/talangan-reimburse', { fund_type: 'OWNER_1', amount: 20000 }, T)).json.success, true);
    eq('kas berkurang 20.000 saat diganti', c0 - cash(), 20000);
    eq('pos Hafiz kembali', o1() - b0, 0);
    eq('talangan Hafiz beres', (await ledger()).owners.OWNER_1.talangan_open, 0);
    c0 = cash(); n0 = net(); b0 = o1();
    const e2 = await call('POST', '/api/expenses/create', { expense_date: D.slice(0, 10), category: 'SEWA', activity: 'Sewa lapak', amount: 15000, payment_method: 'TALANGAN', talangan_by: 'OWNER_1' }, T);
    await call('POST', '/api/expenses/void', { expense_id: e2.json.expense_id, reason: 'salah input' }, T);
    eq('batal pengeluaran → talangan ikut batal (pos)', o1() - b0, 0);
    eq('batal pengeluaran → kas & laba kembali', [cash() - c0, net() - n0], [0, 0]);
    c0 = cash();
    const e3 = await call('POST', '/api/expenses/create', { expense_date: D.slice(0, 10), category: 'TRANSPORTASI', activity: 'Bensin antar', amount: 30000, payment_method: 'TALANGAN', talangan_by: 'Pegawai Uji' }, T);
    eq('talangan pegawai tersimpan', e3.json.success, true);
    eq('kas tidak berkurang (talangan pegawai)', cash() - c0, 0);
    let pp = (await ledger()).people.people.find(p => p.name === 'Pegawai Uji');
    eq('perusahaan harus mengganti pegawai 30.000', pp && pp.company_owes, 30000);
    eq('ganti talangan pegawai melebihi sisa ditolak', (await call('POST', '/api/finance/other-cash', { tx_type: 'GANTI_TALANGAN_PEGAWAI', amount: 40000, reference: 'Pegawai Uji' }, T)).json.success, false);
    eq('ganti talangan pegawai 30.000', (await call('POST', '/api/finance/other-cash', { tx_type: 'GANTI_TALANGAN_PEGAWAI', amount: 30000, reference: 'Pegawai Uji', tx_date: D.slice(0, 10) }, T)).json.success, true);
    eq('kas berkurang 30.000 saat pegawai diganti', c0 - cash(), 30000);
    c0 = cash();
    await call('POST', '/api/finance/other-cash', { tx_type: 'UANG_DIPEGANG_PEGAWAI', amount: 50000, reference: 'Pegawai Uji', tx_date: D.slice(0, 10) }, T);
    eq('uang dipegang pegawai: kas rekening -50.000', c0 - cash(), 50000);
    pp = (await ledger()).people.people.find(p => p.name === 'Pegawai Uji');
    eq('pegawai masih memegang 50.000', pp && pp.person_holds, 50000);
    await call('POST', '/api/finance/other-cash', { tx_type: 'SETOR_UANG_DIPEGANG', amount: 50000, reference: 'Pegawai Uji', tx_date: D.slice(0, 10) }, T);
    eq('setoran pegawai: kas kembali', cash() - c0, 0);
    eq('pegawai beres', (await ledger()).people.people.some(p => p.name === 'Pegawai Uji'), false);
    c0 = cash(); n0 = net(); b0 = o1();
    eq('owner pinjam uang perusahaan 100.000', (await call('POST', '/api/closing/owner-loan', { fund_type: 'OWNER_1', amount: 100000, notes: 'uji pinjam' }, T)).json.success, true);
    eq('pinjaman: kas -100.000, laba tetap', [c0 - cash(), net() - n0], [100000, 0]);
    eq('pinjaman: pos Hafiz -100.000', o1() - b0, -100000);
    eq('kembalikan pinjaman lewat transfer balik', (await call('POST', '/api/closing/owner-repayment', { fund_type: 'OWNER_1', amount: Math.min(100000, -o1()) }, T)).json.success, true);
    eq('setelah dikembalikan: kas & pos kembali', [cash() - c0, o1() - b0], [0, 0]);
    eq('admin tidak bisa catat pinjaman owner', (await call('POST', '/api/closing/owner-loan', { fund_type: 'OWNER_1', amount: 1000 }, lg.json.token)).json.success, false);
  } catch (e) {
    failed++;
    console.log('  ❌ HTTP test error: ' + e.message);
  } finally {
    srv.close();
  }

  console.log('\n====================================');
  console.log('PASSED: ' + passed + ' | FAILED: ' + failed);
  console.log('====================================');
  process.exit(failed === 0 ? 0 : 1);
})();
