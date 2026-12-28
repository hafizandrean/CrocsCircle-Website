/**
 * CROCSCIRCLE.ID — FINANCIAL MANAGEMENT ENGINE
 * Version: 1.2.0
 * 
 * Modul Pusat Perhitungan Keuangan, Akuntansi, HPP & Rekonsiliasi Vendor:
 * 1. OMZET CROCSCIRCLE:
 *    - Penjualan stok sendiri (snapshot actual price).
 *    - Penjualan Pre-Order lunas (settlement_date). DP/cicilan BUKAN omzet.
 *    - Pendapatan insentif dari barang titip jual vendor (bukan gross customer payment).
 *    - Hak vendor dicatat sebagai kewajiban, bukan omzet CrocsCircle.
 * 2. HARGA POKOK PENJUALAN (HPP):
 *    - Diakui saat barang terjual (matching principle).
 *    - Diambil dari snapshot FIFO pada DETAIL_PENJUALAN.
 *    - Barang titipan vendor TIDAK memiliki HPP CrocsCircle (HPP = 0).
 *    - Pembelian stok supplier BUKAN HPP langsung (menambah nilai persediaan).
 * 3. LABA KOTOR:
 *    - Laba Kotor = Omzet CrocsCircle - HPP.
 * 4. PENGELUARAN OPERASIONAL:
 *    - Hanya biaya operasional yang sah (packing, transport, sewa, listrik, dll).
 *    - Pembelian stok supplier TIDAK boleh masuk pengeluaran operasional.
 *    - Transfer settlement vendor BUKAN pengeluaran operasional (pelunasan utang).
 *    - Pengembalian klaim retur BUKAN pendapatan operasional.
 * 5. LABA BERSIH:
 *    - Laba Bersih = Laba Kotor - Pengeluaran Operasional.
 * 6. REKONSILIASI KAS VS OMZET VS LABA:
 *    - Membedakan arus kas masuk aktual, pendapatan operasional, utang vendor, dan laba.
 */

const FinancialService = (function() {

  /**
   * Kategori pengeluaran non-operasional yang dilarang masuk beban operasional
   */
  const NON_OPERATIONAL_CATEGORIES = [
    "PEMBELIAN_STOK",
    "STOCK_PURCHASE",
    "PENGADAAN_STOK",
    "SETTLEMENT_VENDOR",
    "BAYAR_VENDOR",
    "VENDOR_PAYMENT",
    "HAK_VENDOR",
    "PENGEMBALIAN_KLAIM",
    "WITHDRAWAL_OWNER",
    // Pengeluaran non-rutin (aturan perusahaan): hanya biaya rutin bulanan yang mengurangi laba bulanan.
    "ASET",   // belanja aset / non-rutin: perlengkapan, banner, konten promosi sekali jalan
    "MODAL"   // beban yang ditanggung modal: kerugian luar biasa (mis. ditipu), pajak bunga bank
  ];

  /** Kategori pengeluaran non-rutin yang boleh dicatat lewat form pengeluaran (keluar kas, tidak masuk laba bulanan). */
  const CAPITAL_EXPENSE_CATEGORIES = {
    ASET: "Belanja aset / non-rutin (tidak mengurangi laba bulanan)",
    MODAL: "Beban ke modal: kerugian luar biasa, pajak bunga (tidak mengurangi laba bulanan)"
  };

  function inMonth(value, month, year) {
    if (value === "" || value === null || value === undefined) return false;
    const d = value instanceof Date ? value : new Date(value);
    if (isNaN(d.getTime())) return false;
    return (d.getMonth() + 1) === month && d.getFullYear() === year;
  }

  function validateMonthYear(month, year) {
    const targetMonth = parseInt(month, 10);
    const targetYear = parseInt(year, 10);
    if (isNaN(targetMonth) || targetMonth < 1 || targetMonth > 12) {
      throw new Error("Bulan tidak valid: " + month);
    }
    if (isNaN(targetYear) || targetYear < 2020 || targetYear > 2099) {
      throw new Error("Tahun tidak valid: " + year);
    }
    return { month: targetMonth, year: targetYear };
  }

  /**
   * Menghitung Laporan Laba Rugi Bulanan Resmi (Income Statement)
   *
   * Omzet CrocsCircle = (Penjualan stok sendiri + Insentif titip jual) - Diskon kasir - Retur
   *                     + Omzet PO (lunas & sudah diserahkan) + Pendapatan lain (DP PO hangus)
   * HPP               = HPP FIFO penjualan - HPP retur + HPP PO diserahkan + Selisih stok opname
   * Laba Kotor        = Omzet - HPP
   * Laba Bersih       = Laba Kotor - Beban Operasional
   */
  function calculateMonthlyIncomeStatement(month, year) {
    const my = validateMonthYear(month, year);
    const targetMonth = my.month;
    const targetYear = my.year;

    return DatabaseHelper.withLock(30000, function() {
      const num = DatabaseHelper.num;

      // 1. PENJUALAN (POS) — dengan diskon dipisah per jenis pendapatan
      const allSales = DatabaseHelper.getAllRows("PENJUALAN");
      const allDetails = DatabaseHelper.getAllRows("DETAIL_PENJUALAN");
      const detailsBySale = {};
      allDetails.forEach(d => {
        (detailsBySale[d.sales_id] = detailsBySale[d.sales_id] || []).push(d);
      });

      let grossOwnedSales = 0;
      let grossVendorIncentive = 0;
      let ownedDiscounts = 0;
      let incentiveDiscounts = 0;
      let grossCustomerSalesPayment = 0;
      let salesHpp = 0;
      let consignmentVendorShare = 0;      // hak vendor atas barang titipan yang dijual toko (penyajian bruto / gaya sheet)
      let vendorCollectedSales = 0;        // penjualan titipan yang uangnya diterima langsung vendor (catatan terpisah)
      let vendorCollectedCommission = 0;   // komisi toko dari penjualan itu: piutang, masuk kas saat diterima (bukan laba bulanan)
      const matchingSales = [];

      allSales.forEach(s => {
        if (!inMonth(s.transaction_date, targetMonth, targetYear)) return;
        if (s.sales_type === "PO_SETTLEMENT") return; // dihitung via PRE_ORDER
        if (String(s.collected_by_vendor).toUpperCase() === "TRUE" || String(s.payment_method).toUpperCase() === "DITERIMA_VENDOR") {
          // Barang titipan yang dijual & uangnya diterima vendor sendiri: tidak masuk laba rugi bulanan toko.
          (detailsBySale[s.sales_id] || []).forEach(d => { vendorCollectedSales += num(d.subtotal); });
          vendorCollectedCommission += num(s.vendor_incentive_amount);
          return;
        }
        (detailsBySale[s.sales_id] || []).forEach(d => { if (d.item_ownership === "CONSIGNMENT") consignmentVendorShare += num(d.total_vendor_payable); });

        const owned = num(s.owned_sales_amount);
        const incentive = num(s.vendor_incentive_amount);
        let ownedDisc = 0;
        let incDisc = 0;

        const details = detailsBySale[s.sales_id] || [];
        const hasLineDiscount = s.discount_amount !== "" && s.discount_amount !== undefined && s.discount_amount !== null;
        if (hasLineDiscount) {
          details.forEach(d => {
            if (d.item_ownership === "OWNED") ownedDisc += num(d.line_discount);
            else if (d.item_ownership === "CONSIGNMENT") incDisc += num(d.line_discount);
          });
          // Pengaman: bila baris tidak lengkap, selisih dari header dibebankan ke stok sendiri lebih dulu
          const headerDisc = num(s.discount_amount);
          const diff = headerDisc - (ownedDisc + incDisc);
          if (diff !== 0) ownedDisc += diff;
        } else {
          // Data lama: diskon = (penjualan sendiri + insentif) - net_operational_revenue
          const legacyNet = s.net_operational_revenue === "" || s.net_operational_revenue === undefined ? owned + incentive : num(s.net_operational_revenue);
          const legacyDisc = Math.max(0, owned + incentive - legacyNet);
          ownedDisc = Math.min(owned, legacyDisc);
          incDisc = legacyDisc - ownedDisc;
        }

        grossOwnedSales += owned;
        grossVendorIncentive += incentive;
        ownedDiscounts += ownedDisc;
        incentiveDiscounts += incDisc;
        grossCustomerSalesPayment += num(s.gross_customer_payment);
        salesHpp += num(s.total_hpp);
        matchingSales.push(s);
      });

      // 1b. RETUR pada bulan terjadinya retur (contra-revenue & pembalikan HPP)
      const allReturns = DatabaseHelper.getAllRows("RETUR_PENJUALAN");
      let ownedSalesReturns = 0;
      let vendorIncentiveReturns = 0;
      let hppReturns = 0;
      const matchingReturns = [];
      allReturns.forEach(ret => {
        if (!inMonth(ret.return_date, targetMonth, targetYear)) return;
        const hasRevenueReversal = ret.revenue_reversal !== "" && ret.revenue_reversal !== undefined && ret.revenue_reversal !== null;
        if (ret.item_ownership === "OWNED") {
          ownedSalesReturns += hasRevenueReversal ? num(ret.revenue_reversal) : num(ret.refund_amount);
          hppReturns += num(ret.hpp_reversal);
        } else if (ret.item_ownership === "CONSIGNMENT") {
          vendorIncentiveReturns += hasRevenueReversal ? num(ret.revenue_reversal) : num(ret.crocs_incentive_reversal);
          consignmentVendorShare -= num(ret.vendor_payable_reversal);
        }
        matchingReturns.push(ret);
      });

      const netOwnedSales = grossOwnedSales - ownedDiscounts - ownedSalesReturns;
      const netVendorIncentive = grossVendorIncentive - incentiveDiscounts - vendorIncentiveReturns;
      const salesDiscounts = ownedDiscounts + incentiveDiscounts;

      // 2. PRE-ORDER: DELIVERY = diakui saat lunas & diserahkan; SETTLEMENT = di bulan lunas (cara sheet),
      //    HPP sementara dari perkiraan modal bila barang belum diserahkan. DP & cicilan bukan omzet.
      const recognizedPO = POService.getRecognizedMonthlyPO(targetMonth, targetYear);
      const poOmzetAmount = num(recognizedPO.totalOmzet);
      const poHppAmount = num(recognizedPO.totalHpp);
      const poForfeitedIncome = num(recognizedPO.forfeitedIncome);
      // Pendapatan lain di luar penjualan (mis. bunga bank) dari KAS_LAIN
      let otherCashIncome = 0;
      getActiveOtherCash().forEach(t => {
        if (String(t.tx_type).toUpperCase() === "PENDAPATAN_LAIN" && inMonth(t.tx_date, targetMonth, targetYear)) otherCashIncome += num(t.amount);
      });
      const otherIncome = poForfeitedIncome + otherCashIncome;

      const totalOmzet = netOwnedSales + netVendorIncentive + poOmzetAmount + otherIncome;

      // 3. SELISIH STOK OPNAME (kerugian persediaan menambah HPP, temuan mengurangi)
      let inventoryAdjustment = 0;
      DatabaseHelper.getAllRows("MUTASI_STOK", m => m.movement_type === "STOCK_ADJUSTMENT" && m.stock_category === "OWNED").forEach(m => {
        if (inMonth(m.movement_date, targetMonth, targetYear)) inventoryAdjustment -= num(m.value_amount);
      });

      const netSalesHpp = salesHpp - hppReturns;
      const totalHpp = netSalesHpp + poHppAmount + inventoryAdjustment;
      const grossProfit = totalOmzet - totalHpp;

      // 4. BEBAN OPERASIONAL (pembelian stok, bayar vendor, prive owner DILARANG)
      const allExpenses = DatabaseHelper.getAllRows("PENGELUARAN");
      let operationalExpenses = 0;
      let nonOperationalPaid = 0;
      const matchingExpenses = [];
      const excludedExpenses = [];
      allExpenses.forEach(exp => {
        if (isVoidExpense(exp)) return;
        if (!inMonth(exp.expense_date, targetMonth, targetYear)) return;
        const category = String(exp.category || "").trim().toUpperCase();
        const amount = num(exp.amount);
        if (NON_OPERATIONAL_CATEGORIES.indexOf(category) !== -1) {
          nonOperationalPaid += amount;
          excludedExpenses.push({
            expense_id: exp.expense_id,
            category: category,
            amount: amount,
            reason: "Kategori non-operasional (pembelian stok / transfer vendor / prive tidak boleh masuk beban operasional)."
          });
        } else {
          operationalExpenses += amount;
          matchingExpenses.push(exp);
        }
      });

      const netProfit = grossProfit - operationalExpenses;
      const grossMargin = totalOmzet !== 0 ? Math.round((grossProfit / totalOmzet) * 1000) / 10 : 0;

      return {
        period: {
          month: targetMonth,
          year: targetYear,
          period_id: "PER-" + targetYear + "-" + (targetMonth < 10 ? "0" + targetMonth : targetMonth)
        },
        revenue_breakdown: {
          owned_sales_amount: netOwnedSales,
          own_sales_omzet: netOwnedSales,
          gross_owned_sales: grossOwnedSales,
          owned_sales_discounts: ownedDiscounts,
          owned_sales_returns: ownedSalesReturns,
          net_owned_sales: netOwnedSales,
          po_recognized_omzet: poOmzetAmount,
          other_income: otherIncome,
          po_forfeited_income: poForfeitedIncome,
          other_cash_income: otherCashIncome,
          vendor_incentive_amount: netVendorIncentive,
          consignment_incentive_omzet: netVendorIncentive,
          gross_vendor_incentive: grossVendorIncentive,
          vendor_incentive_discounts: incentiveDiscounts,
          vendor_incentive_returns: vendorIncentiveReturns,
          net_vendor_incentive: netVendorIncentive,
          consignment_vendor_share: consignmentVendorShare,
          consignment_gross_sales: netVendorIncentive + consignmentVendorShare,
          vendor_collected_sales: vendorCollectedSales,
          vendor_collected_commission: vendorCollectedCommission,
          sales_discounts: salesDiscounts,
          gross_customer_sales_payment: grossCustomerSalesPayment,
          total_omzet: totalOmzet,
          po_count: recognizedPO.count,
          sales_count: matchingSales.length,
          returns_count: matchingReturns.length
        },
        hpp_breakdown: {
          gross_sales_hpp: salesHpp,
          hpp_reversal_returns: hppReturns,
          hpp_returns: hppReturns,
          net_sales_hpp: netSalesHpp,
          sales_hpp: netSalesHpp,
          po_recognized_hpp: poHppAmount,
          po_pending_hpp_count: recognizedPO.pendingHppCount || 0,
          po_estimated_hpp: num(recognizedPO.estimatedHppUsed),
          po_estimated_hpp_count: recognizedPO.estimatedHppCount || 0,
          po_hpp_true_up: num(recognizedPO.hppTrueUp),
          inventory_adjustment: inventoryAdjustment,
          total_hpp: totalHpp,
          consignment_hpp: 0,
          note: "HPP FIFO diakui saat barang terjual/diserahkan. Barang titipan vendor tidak memiliki HPP CrocsCircle."
        },
        gross_profit: grossProfit,
        gross_margin_percentage: grossMargin,
        expenses_breakdown: {
          operational_expenses: operationalExpenses,
          expenses_count: matchingExpenses.length,
          excluded_non_operational_count: excludedExpenses.length,
          non_operational_paid: nonOperationalPaid,
          excluded_expenses: excludedExpenses
        },
        net_profit: netProfit,
        generated_at: new Date()
      };
    });
  }

  /**
   * Rekonsiliasi Komprehensif Arus Kas vs Omzet vs Kewajiban Vendor (seluruh kas masuk & keluar bulan ini).
   */
  function getMonthlyCashAndVendorReconciliation(month, year) {
    const my = validateMonthYear(month, year);
    const targetMonth = my.month;
    const targetYear = my.year;

    return DatabaseHelper.withLock(30000, function() {
      const num = DatabaseHelper.num;
      const incomeStatement = calculateMonthlyIncomeStatement(targetMonth, targetYear);

      // Kas masuk penjualan langsung
      const allSales = DatabaseHelper.getAllRows("PENJUALAN");
      const saleDateMap = {};
      let customerCashFromSales = 0;
      allSales.forEach(s => {
        saleDateMap[s.sales_id] = s.transaction_date;
        if (s.sales_type !== "PO_SETTLEMENT" && inMonth(s.transaction_date, targetMonth, targetYear)) {
          customerCashFromSales += num(s.gross_customer_payment);
        }
      });

      // Kewajiban vendor yang timbul bulan ini (nilai awal saat penjualan)
      let totalVendorPayableIncurred = 0;
      DatabaseHelper.getAllRows("DETAIL_PENJUALAN", d => d.item_ownership === "CONSIGNMENT").forEach(d => {
        if (inMonth(saleDateMap[d.sales_id], targetMonth, targetYear)) {
          totalVendorPayableIncurred += num(d.quantity) * num(d.vendor_payable_unit);
        }
      });

      // Kas PO: pembayaran (+) dan refund (-)
      let customerCashFromPO = 0;
      let poRefundsPaid = 0;
      DatabaseHelper.getAllRows("PEMBAYARAN_PO").forEach(p => {
        if (!inMonth(p.payment_date, targetMonth, targetYear)) return;
        const amt = num(p.amount);
        if (amt >= 0) customerCashFromPO += amt; else poRefundsPaid += -amt;
      });

      const totalCustomerCashReceived = customerCashFromSales + customerCashFromPO;

      // Kas masuk/keluar lain: setoran modal owner, pendapatan lain (bunga), penarikan modal, penerimaan klaim vendor
      let capitalIn = 0, otherIncomeCash = 0, capitalOut = 0, vendorClaimReceipts = 0;
      getActiveOtherCash().forEach(t => {
        if (!inMonth(t.tx_date, targetMonth, targetYear)) return;
        const type = String(t.tx_type).toUpperCase();
        const amt = num(t.amount);
        if (type === "SETORAN_MODAL") capitalIn += amt;
        else if (type === "PENDAPATAN_LAIN" || type === "PENDAPATAN_NON_OPERASIONAL") otherIncomeCash += amt;
        else if (type === "PENARIKAN_MODAL") capitalOut += amt;
        else if (type === "TERIMA_KLAIM_VENDOR") vendorClaimReceipts += amt;
      });
      // Owner mengembalikan uang perusahaan yang dipegangnya (SALDO_DANA tipe REPAYMENT, menutup minus pos owner)
      let ownerRepaymentIn = 0;
      DatabaseHelper.getAllRows("SALDO_DANA").forEach(tx => {
        if (tx.transaction_type === "REPAYMENT" && inMonth(tx.transaction_date, targetMonth, targetYear)) ownerRepaymentIn += Math.abs(num(tx.amount));
      });
      // Talangan & uang dipegang (owner via SALDO_DANA, admin/pegawai via KAS_LAIN):
      //  masuk  = seseorang membayar biaya perusahaan pakai uang pribadi (menetralkan biaya yang sudah dihitung keluar)
      //           + pegawai menyetor uang perusahaan yang dipegangnya
      //  keluar = perusahaan mengganti talangan + uang jualan yang dipegang pegawai (belum masuk rekening)
      let talanganIn = 0, talanganOut = 0;
      DatabaseHelper.getAllRows("SALDO_DANA").forEach(tx => {
        if (!inMonth(tx.transaction_date, targetMonth, targetYear)) return;
        if (tx.transaction_type === "TALANGAN") talanganIn += num(tx.amount); // negatif = talangan dibatalkan
        else if (tx.transaction_type === "GANTI_TALANGAN") talanganOut += Math.abs(num(tx.amount));
      });
      getActiveOtherCash().forEach(t => {
        if (!inMonth(t.tx_date, targetMonth, targetYear)) return;
        const type = String(t.tx_type).toUpperCase();
        if (type === "TALANGAN_PEGAWAI" || type === "SETOR_UANG_DIPEGANG") talanganIn += num(t.amount);
        else if (type === "GANTI_TALANGAN_PEGAWAI" || type === "UANG_DIPEGANG_PEGAWAI") talanganOut += num(t.amount);
      });
      const totalCashInflow = totalCustomerCashReceived + capitalIn + otherIncomeCash + vendorClaimReceipts + ownerRepaymentIn + talanganIn;

      // Settlement vendor
      let vendorSettlementsPaid = 0;
      let vendorClaimsCompensated = 0;
      DatabaseHelper.getAllRows("SETTLEMENT_VENDOR").forEach(st => {
        if (!inMonth(st.settlement_date, targetMonth, targetYear)) return;
        vendorSettlementsPaid += num(st.total_net_payout);
        vendorClaimsCompensated += num(st.total_claims_deducted);
      });

      let vendorClaimsIncurred = 0;
      DatabaseHelper.getAllRows("KLAIM_VENDOR").forEach(c => {
        if (inMonth(c.claim_date, targetMonth, targetYear)) vendorClaimsIncurred += num(c.claim_amount);
      });

      // Pembayaran supplier: buku besar PEMBAYARAN_PEMBELIAN + faktur lama berstatus PAID tanpa buku besar
      let stockPurchasesCashPaid = 0;
      const ledgerByPurchase = {};
      DatabaseHelper.getAllRows("PEMBAYARAN_PEMBELIAN").forEach(pm => {
        ledgerByPurchase[pm.purchase_id] = true;
        if (inMonth(pm.payment_date, targetMonth, targetYear)) stockPurchasesCashPaid += num(pm.amount);
      });
      let legacyUnverifiedPurchases = 0;
      DatabaseHelper.getAllRows("PEMBELIAN_STOK").forEach(pur => {
        if (ledgerByPurchase[pur.purchase_id]) return;
        if (!inMonth(pur.purchase_date, targetMonth, targetYear)) return;
        const status = String(pur.payment_status || "").toUpperCase();
        if (status === "PAID") stockPurchasesCashPaid += num(pur.total_purchase);
        else if (status === "PARTIAL") legacyUnverifiedPurchases++;
      });

      const operationalExpensesPaid = incomeStatement.expenses_breakdown.operational_expenses;
      const nonOperationalExpensesPaid = incomeStatement.expenses_breakdown.non_operational_paid || 0;

      let customerRefundsPaid = 0;
      DatabaseHelper.getAllRows("RETUR_PENJUALAN").forEach(ret => {
        if (inMonth(ret.return_date, targetMonth, targetYear)) customerRefundsPaid += num(ret.refund_amount);
      });

      let ownerWithdrawalsPaid = 0;
      DatabaseHelper.getAllRows("SALDO_DANA").forEach(tx => {
        if (tx.transaction_type === "WITHDRAWAL" && inMonth(tx.transaction_date, targetMonth, targetYear)) {
          ownerWithdrawalsPaid += Math.abs(num(tx.amount));
        }
      });

      const totalCashDisbursed = vendorSettlementsPaid + stockPurchasesCashPaid + operationalExpensesPaid +
        nonOperationalExpensesPaid + customerRefundsPaid + poRefundsPaid + ownerWithdrawalsPaid + capitalOut + talanganOut;
      const netCashFlow = totalCashInflow - totalCashDisbursed;

      return {
        period: incomeStatement.period,
        cash_inflow: {
          customer_cash_from_sales: customerCashFromSales,
          customer_cash_from_po_payments: customerCashFromPO,
          total_customer_cash_received: totalCustomerCashReceived,
          owner_capital_in: capitalIn,
          owner_repayment_in: ownerRepaymentIn,
          talangan_in: talanganIn,
          other_income_cash: otherIncomeCash,
          vendor_claim_receipts: vendorClaimReceipts,
          total_cash_inflow: totalCashInflow
        },
        cash_outflow: {
          vendor_settlements_paid: vendorSettlementsPaid,
          stock_purchases_paid: stockPurchasesCashPaid,
          operational_expenses_paid: operationalExpensesPaid,
          non_operational_expenses_paid: nonOperationalExpensesPaid,
          customer_refunds_paid: customerRefundsPaid,
          po_refunds_paid: poRefundsPaid,
          owner_withdrawals_paid: ownerWithdrawalsPaid,
          owner_capital_withdrawn: capitalOut,
          talangan_out: talanganOut,
          total_cash_disbursed: totalCashDisbursed
        },
        net_cash_flow: netCashFlow,
        warnings: legacyUnverifiedPurchases > 0
          ? [legacyUnverifiedPurchases + " faktur lama berstatus PARTIAL tanpa riwayat pembayaran; nilai kas keluarnya tidak dapat dihitung."]
          : [],
        accounting_comparison: {
          total_customer_cash_received: totalCustomerCashReceived,
          crocscircle_revenue: incomeStatement.revenue_breakdown.total_omzet,
          gross_profit: incomeStatement.gross_profit,
          net_profit: incomeStatement.net_profit,
          vendor_payables_incurred: totalVendorPayableIncurred,
          vendor_settlements_paid: vendorSettlementsPaid,
          vendor_claims_incurred: vendorClaimsIncurred,
          vendor_claims_compensated: vendorClaimsCompensated,
          explanation: "Saldo Kas != Omzet != Laba Bersih. Transfer ke vendor melunasi kewajiban dan TIDAK mengurangi laba bersih."
        }
      };
    });
  }

  // -------------------------------------------------------------------------
  // KAS LAIN-LAIN: setoran modal owner, pendapatan lain (bunga bank, dll.), penarikan modal
  // -------------------------------------------------------------------------
  const OTHER_CASH_TYPES = {
    SETORAN_MODAL: "Setoran modal owner (kas masuk, bukan omzet)",
    PENDAPATAN_LAIN: "Pendapatan lain di luar penjualan — masuk laba bulanan",
    PENDAPATAN_NON_OPERASIONAL: "Pendapatan non-operasional (mis. bunga bank) — masuk modal, tidak masuk laba bulanan",
    PENARIKAN_MODAL: "Pengembalian / penarikan modal owner (kas keluar, bukan beban)",
    TERIMA_KLAIM_VENDOR: "Penerimaan uang klaim / komisi dari vendor (melunasi piutang vendor)",
    TALANGAN_PEGAWAI: "Admin / pegawai membayar biaya perusahaan pakai uang pribadi (perusahaan berhutang ke orang itu)",
    GANTI_TALANGAN_PEGAWAI: "Perusahaan mengganti talangan admin / pegawai (kas keluar)",
    UANG_DIPEGANG_PEGAWAI: "Uang perusahaan dipegang admin / pegawai, belum disetor ke rekening",
    SETOR_UANG_DIPEGANG: "Admin / pegawai menyetor uang perusahaan yang dipegangnya ke rekening"
  };
  const PERSON_CASH_TYPES = ["TALANGAN_PEGAWAI", "GANTI_TALANGAN_PEGAWAI", "UANG_DIPEGANG_PEGAWAI", "SETOR_UANG_DIPEGANG"];

  /**
   * Saldo terbuka per admin / pegawai: perusahaan masih berhutang (talangan belum diganti) dan
   * uang perusahaan yang masih dipegang (belum disetor). Nama orang disimpan di kolom reference KAS_LAIN.
   */
  function getPersonOpenBalances() {
    const people = {};
    getActiveOtherCash().forEach(t => {
      const type = String(t.tx_type).toUpperCase();
      if (PERSON_CASH_TYPES.indexOf(type) === -1) return;
      const name = String(t.reference || "").trim() || "(tanpa nama)";
      const key = name.toLowerCase();
      const p = people[key] = people[key] || { name: name, company_owes: 0, person_holds: 0, items: [] };
      const amt = DatabaseHelper.num(t.amount);
      if (type === "TALANGAN_PEGAWAI") p.company_owes += amt;
      else if (type === "GANTI_TALANGAN_PEGAWAI") p.company_owes -= amt;
      else if (type === "UANG_DIPEGANG_PEGAWAI") p.person_holds += amt;
      else if (type === "SETOR_UANG_DIPEGANG") p.person_holds -= amt;
      p.items.push({ cash_tx_id: t.cash_tx_id, date: t.tx_date, type: type, amount: amt, description: t.description || "" });
    });
    const list = Object.keys(people).map(k => people[k]).filter(p => p.company_owes !== 0 || p.person_holds !== 0);
    list.forEach(p => p.items.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime()));
    return { success: true, people: list,
      total_company_owes: list.reduce((s, p) => s + Math.max(0, p.company_owes), 0),
      total_person_holds: list.reduce((s, p) => s + Math.max(0, p.person_holds), 0) };
  }

  function getActiveOtherCash() {
    return DatabaseHelper.getAllRows("KAS_LAIN").filter(t => String(t.status || "ACTIVE").toUpperCase() !== "VOID");
  }

  function recordOtherCashTransaction(data) {
    return DatabaseHelper.withLock(30000, function() {
      if (!data) throw new Error("Data transaksi kas wajib diisi.");
      const type = String(data.tx_type || "").toUpperCase();
      if (!OTHER_CASH_TYPES[type]) throw new Error("Jenis transaksi kas tidak valid. Pilihan: " + Object.keys(OTHER_CASH_TYPES).join(", "));
      const amount = Number(data.amount);
      if (!isFinite(amount) || amount <= 0 || !Number.isInteger(amount)) throw new Error("Nominal harus rupiah bulat lebih dari 0.");
      const now = new Date();
      const txDate = data.tx_date ? new Date(data.tx_date) : now;
      if (isNaN(txDate.getTime())) throw new Error("Tanggal transaksi tidak valid.");
      if (typeof ClosingService !== "undefined" && ClosingService.assertPeriodOpenForTransaction) {
        ClosingService.assertPeriodOpenForTransaction(txDate);
      }
      if (PERSON_CASH_TYPES.indexOf(type) !== -1) {
        const who = String(data.reference || data.person_name || "").trim();
        if (!who) throw new Error("Nama admin / pegawai wajib diisi.");
        data.reference = who;
        if (type === "GANTI_TALANGAN_PEGAWAI" || type === "SETOR_UANG_DIPEGANG") {
          const p = getPersonOpenBalances().people.find(x => x.name.toLowerCase() === who.toLowerCase());
          const open = p ? (type === "GANTI_TALANGAN_PEGAWAI" ? p.company_owes : p.person_holds) : 0;
          if (amount > open) throw new Error((type === "GANTI_TALANGAN_PEGAWAI" ? "Ganti talangan" : "Setoran") + " Rp" + amount.toLocaleString("id-ID") +
            " melebihi sisa " + (type === "GANTI_TALANGAN_PEGAWAI" ? "talangan " : "uang yang dipegang ") + who + " (Rp" + Math.max(0, open).toLocaleString("id-ID") + ").");
        }
      }
      if (type === "TERIMA_KLAIM_VENDOR") {
        if (!data.vendor_id) throw new Error("vendor_id wajib untuk penerimaan klaim vendor.");
        applyVendorClaimReceipt(data.vendor_id, amount, data.created_by || "SYSTEM");
      }
      const id = DatabaseHelper.newId("KAS", now);
      DatabaseHelper.insertRow("KAS_LAIN", {
        cash_tx_id: id,
        tx_date: data.tx_date || Utilities.formatDate(now, "Asia/Jakarta", "yyyy-MM-dd"),
        tx_type: type,
        amount: amount,
        description: data.description || OTHER_CASH_TYPES[type],
        account: data.account || "",
        reference: type === "TERIMA_KLAIM_VENDOR" ? String(data.vendor_id) : (data.reference || ""),
        status: "ACTIVE",
        void_reason: "",
        created_by: data.created_by || "SYSTEM",
        created_at: now
      });
      DatabaseHelper.logActivity(data.created_by || "SYSTEM", "RECORD_OTHER_CASH", "FINANCE", id, type + " Rp" + amount + " — " + (data.description || ""));
      return { success: true, cash_tx_id: id, tx_type: type, amount: amount };
    });
  }

  /** Melunasi klaim/komisi vendor (FIFO klaim tertua) dari uang yang diterima langsung dari vendor. */
  function applyVendorClaimReceipt(vendorId, amount, createdBy) {
    const claims = DatabaseHelper.getAllRows("KLAIM_VENDOR", c => String(c.vendor_id) === String(vendorId) &&
      (String(c.claim_status).toUpperCase() === "ACTIVE" || String(c.claim_status).toUpperCase() === "PARTIALLY_COMPENSATED"))
      .sort((a, b) => new Date(a.claim_date).getTime() - new Date(b.claim_date).getTime());
    const open = claims.reduce((s, c) => s + Math.max(0, DatabaseHelper.num(c.claim_amount) - DatabaseHelper.num(c.compensated_amount)), 0);
    if (amount > open) {
      throw new Error("Nominal (Rp" + amount.toLocaleString("id-ID") + ") melebihi sisa klaim vendor " + vendorId + " (Rp" + open.toLocaleString("id-ID") + ").");
    }
    let left = amount;
    claims.forEach(c => {
      if (left <= 0) return;
      const rem = Math.max(0, DatabaseHelper.num(c.claim_amount) - DatabaseHelper.num(c.compensated_amount));
      const take = Math.min(rem, left);
      if (take <= 0) return;
      left -= take;
      const comp = DatabaseHelper.num(c.compensated_amount) + take;
      DatabaseHelper.updateRowByPk("KLAIM_VENDOR", "claim_id", c.claim_id, {
        compensated_amount: comp,
        remaining_claim: DatabaseHelper.num(c.claim_amount) - comp,
        claim_status: comp >= DatabaseHelper.num(c.claim_amount) ? "FULLY_COMPENSATED" : "PARTIALLY_COMPENSATED"
      });
    });
  }

  function listOtherCashTransactions(filters) {
    const f = filters || {};
    const rows = DatabaseHelper.getAllRows("KAS_LAIN").filter(t => {
      if (f.month && f.year && !inMonth(t.tx_date, Number(f.month), Number(f.year))) return false;
      if (f.tx_type && String(t.tx_type).toUpperCase() !== String(f.tx_type).toUpperCase()) return false;
      return true;
    });
    rows.sort((a, b) => new Date(b.tx_date).getTime() - new Date(a.tx_date).getTime());
    return { success: true, transactions: rows, types: OTHER_CASH_TYPES };
  }

  function voidOtherCashTransaction(cashTxId, reason, voidedBy) {
    return DatabaseHelper.withLock(30000, function() {
      const row = DatabaseHelper.getRowByPk("KAS_LAIN", "cash_tx_id", cashTxId);
      if (!row) throw new Error("Transaksi kas " + cashTxId + " tidak ditemukan.");
      if (String(row.status).toUpperCase() === "VOID") throw new Error("Transaksi sudah dibatalkan.");
      if (String(row.tx_type).toUpperCase() === "TERIMA_KLAIM_VENDOR") throw new Error("Penerimaan klaim vendor tidak bisa dibatalkan dari sini; catat koreksi melalui settlement vendor.");
      if (String(row.tx_type).toUpperCase() === "TALANGAN_PEGAWAI" && String(row.description || "").indexOf("Talangan EXP-") === 0) throw new Error("Talangan ini menempel pada pengeluaran — batalkan pengeluarannya di menu Pengeluaran.");
      if (!reason || String(reason).trim().length < 5) throw new Error("Alasan pembatalan wajib diisi (min. 5 karakter).");
      if (typeof ClosingService !== "undefined" && ClosingService.assertPeriodOpenForTransaction) {
        ClosingService.assertPeriodOpenForTransaction(row.tx_date);
      }
      DatabaseHelper.updateRowByPk("KAS_LAIN", "cash_tx_id", cashTxId, { status: "VOID", void_reason: String(reason).trim() });
      DatabaseHelper.logActivity(voidedBy || "SYSTEM", "VOID_OTHER_CASH", "FINANCE", cashTxId, "Dibatalkan: " + reason);
      return { success: true, cash_tx_id: cashTxId };
    });
  }

  /**
   * Mencatat Pengeluaran Operasional ke tabel PENGELUARAN.
   * WAJIB menolak keras kategori yang seharusnya TIDAK masuk pengeluaran operasional:
   * pembelian stok supplier dan settlement vendor.
   *
   * @param {Object} expenseData
   *   { expense_date, category, activity, description, amount, payment_method, paid_by, notes, created_by }
   * @return {Object} { success, expense_id, ... }
   */
  function recordOperationalExpense(expenseData) {
    return DatabaseHelper.withLock(30000, function() {
      const FORBIDDEN_CATEGORIES = [
        "STOCK_PURCHASE", "PEMBELIAN_STOK", "PENGADAAN_STOK",
        "VENDOR_SETTLEMENT", "SETTLEMENT_VENDOR", "BAYAR_VENDOR",
        "HUTANG_VENDOR", "VENDOR_PAYMENT", "HAK_VENDOR",
        "STOCK_IN", "PURCHASE"
      ];

      const category = String(expenseData.category || "").trim().toUpperCase();
      if (!category) {
        throw new Error("Kategori pengeluaran wajib diisi.");
      }

      if (FORBIDDEN_CATEGORIES.indexOf(category) !== -1) {
        throw new Error(
          "Kategori '" + expenseData.category + "' TIDAK DIIZINKAN masuk ke pengeluaran operasional. " +
          "Pembelian stok supplier dicatat via createPurchaseInvoice/receivePurchaseShipment. " +
          "Settlement vendor dicatat via VendorService. " +
          "Kategori terlarang: " + FORBIDDEN_CATEGORIES.join(", ")
        );
      }

      const amount = Number(expenseData.amount);
      if (!isFinite(amount) || amount <= 0 || !Number.isInteger(amount)) {
        throw new Error("Jumlah pengeluaran harus rupiah bulat lebih dari 0.");
      }
      if (expenseData.expense_date && isNaN(new Date(expenseData.expense_date).getTime())) {
        throw new Error("Tanggal pengeluaran tidak valid.");
      }

      const now = new Date();
      // Validasi Periode Buku Aktif
      const expDate = expenseData.expense_date ? new Date(expenseData.expense_date) : now;
      if (typeof ClosingService !== "undefined" && ClosingService.assertPeriodOpenForTransaction) {
        ClosingService.assertPeriodOpenForTransaction(expDate);
      }

      const dateStr = Utilities.formatDate(now, "GMT+7", "yyyyMMdd");
      const expense_id = "EXP-" + dateStr + "-" + DatabaseHelper.randomSuffix(6);

      DatabaseHelper.insertRow("PENGELUARAN", {
        expense_id: expense_id,
        expense_date: expenseData.expense_date || Utilities.formatDate(now, "GMT+7", "yyyy-MM-dd"),
        category: expenseData.category,
        activity: expenseData.activity || "",
        description: expenseData.description || "",
        amount: amount,
        payment_method: expenseData.payment_method || "",
        paid_by: expenseData.paid_by || "",
        receipt_url: expenseData.receipt_url || "",
        notes: expenseData.notes || "",
        created_by: expenseData.created_by || "SYSTEM"
      });

      // Dibayar pakai uang pribadi (talangan): biaya tetap tercatat, tapi kas perusahaan tidak berkurang sampai diganti
      const tal = String(expenseData.talangan_by || "").trim();
      if (tal) {
        const note = "Talangan " + expense_id + ": " + (expenseData.activity || expenseData.category) + (expenseData.description ? " — " + expenseData.description : "");
        const tDate = expenseData.expense_date || Utilities.formatDate(now, "GMT+7", "yyyy-MM-dd");
        if (tal === "OWNER_1" || tal === "OWNER_2") {
          ClosingService.recordOwnerTalanganInternal(tal, amount, tDate, note, expense_id, expenseData.created_by || "SYSTEM");
        } else {
          recordOtherCashTransaction({ tx_type: "TALANGAN_PEGAWAI", amount: amount, tx_date: tDate, reference: tal,
            description: note, created_by: expenseData.created_by || "SYSTEM", expense_ref: expense_id });
        }
      }

      DatabaseHelper.logActivity(
        expenseData.created_by || "SYSTEM",
        "RECORD_EXPENSE",
        "FINANCE",
        expense_id,
        "Pengeluaran operasional dicatat: " + expense_id + " — Kategori: " + expenseData.category + " — Jumlah: " + amount
      );

      return {
        success: true,
        expense_id: expense_id,
        category: expenseData.category,
        amount: amount,
        expense_date: expenseData.expense_date || Utilities.formatDate(now, "GMT+7", "yyyy-MM-dd")
      };
    });
  }

  /**
   * Mendapatkan daftar pengeluaran operasional dengan filter opsional.
   *
   * @param {Object} filters
   *   { month, year, category, payment_method, date_from, date_to }
   * @return {Object} { success, expenses: [...], count, total_amount }
   */
  function getExpensesList(filters) {
    filters = filters || {};
    const allExpenses = DatabaseHelper.getAllRows("PENGELUARAN");

    const filtered = allExpenses.filter(function(exp) {
      if (!exp.expense_date) return false;
      const expDate = new Date(exp.expense_date);

      if (filters.month && (expDate.getMonth() + 1) !== parseInt(filters.month, 10)) return false;
      if (filters.year && expDate.getFullYear() !== parseInt(filters.year, 10)) return false;
      if (filters.category && String(exp.category || "").toUpperCase() !== String(filters.category).toUpperCase()) return false;
      if (filters.payment_method && String(exp.payment_method || "").toUpperCase() !== String(filters.payment_method).toUpperCase()) return false;
      if (filters.date_from) {
        const df = new Date(filters.date_from);
        if (expDate < df) return false;
      }
      if (filters.date_to) {
        const dt = new Date(filters.date_to);
        if (expDate > dt) return false;
      }
      return true;
    });

    let totalAmount = 0;
    const enriched = filtered.map(function(e) {
      const voidFlag = isVoidExpense(e);
      if (!voidFlag) {
        totalAmount += (parseFloat(e.amount) || 0);
      }
      return Object.assign({}, e, { is_void: voidFlag });
    });

    return {
      success: true,
      expenses: enriched,
      count: enriched.length,
      total_amount: totalAmount
    };
  }

  function isVoidExpense(exp) {
    if (!exp) return false;
    const notesStr = String(exp.notes || "").trim();
    const statusStr = String(exp.status || "").trim().toUpperCase();
    return statusStr === "VOID" || notesStr.indexOf("[VOID") === 0;
  }

  /**
   * Membatalkan (Void) Pengeluaran Operasional tanpa menghapus baris audit.
   * Hanya diizinkan jika periode akuntansi masih OPEN.
   *
   * @param {string} expenseId
   * @param {string} reason
   * @param {string} [voidedBy]
   * @return {Object} { success, expense_id, message }
   */
  function voidOperationalExpense(expenseId, reason, voidedBy) {
    return DatabaseHelper.withLock(30000, function() {
      if (!expenseId) throw new Error("ID pengeluaran wajib diisi.");
      const cleanReason = String(reason || "").trim();
      if (cleanReason.length < 3) {
        throw new Error("Alasan pembatalan wajib diisi minimal 3 karakter.");
      }

      const existing = DatabaseHelper.getRowByPk("PENGELUARAN", "expense_id", expenseId);
      if (!existing) {
        throw new Error("Pengeluaran dengan ID '" + expenseId + "' tidak ditemukan.");
      }
      if (isVoidExpense(existing)) {
        throw new Error("Pengeluaran '" + expenseId + "' sudah berstatus VOID (dibatalkan).");
      }

      const expDate = existing.expense_date ? new Date(existing.expense_date) : new Date();
      if (typeof ClosingService !== "undefined" && ClosingService.assertPeriodOpenForTransaction) {
        ClosingService.assertPeriodOpenForTransaction(expDate);
      }

      const actor = voidedBy || "OWNER";
      const oldNotes = String(existing.notes || "").trim();
      const voidTag = "[VOID: " + cleanReason + " | oleh " + actor + "]";
      const newNotes = oldNotes ? (voidTag + " " + oldNotes) : voidTag;

      DatabaseHelper.updateRowByPk("PENGELUARAN", "expense_id", expenseId, {
        notes: newNotes
      });
      // Batalkan talangan yang menempel pada pengeluaran ini (supaya kas & pos tetap seimbang)
      DatabaseHelper.getAllRows("SALDO_DANA", t => t.transaction_type === "TALANGAN" && String(t.reference_id) === String(expenseId)).forEach(t => {
        ClosingService.recordOwnerTalanganInternal(t.fund_type, -DatabaseHelper.num(t.amount), existing.expense_date, "Batal talangan " + expenseId + " (pengeluaran dibatalkan)", expenseId, actor);
      });
      getActiveOtherCash().filter(t => String(t.tx_type).toUpperCase() === "TALANGAN_PEGAWAI" && String(t.description || "").indexOf("Talangan " + expenseId + ":") === 0).forEach(t => {
        DatabaseHelper.updateRowByPk("KAS_LAIN", "cash_tx_id", t.cash_tx_id, { status: "VOID", void_reason: "Pengeluaran " + expenseId + " dibatalkan" });
      });

      DatabaseHelper.logActivity(
        actor,
        "VOID_EXPENSE",
        "FINANCE",
        expenseId,
        "Pembatalan (VOID) pengeluaran " + expenseId + " (Rp" + (Number(existing.amount) || 0) + ") — Alasan: " + cleanReason
      );

      return {
        success: true,
        expense_id: expenseId,
        message: "Pengeluaran '" + expenseId + "' berhasil dibatalkan (VOID)."
      };
    });
  }

  /**
   * Mencatat dan Memverifikasi Saldo Pembukaan Kas Riil (Opening Cash Balance)
   * Wajib otorisasi OWNER
   *
   * @param {Object} openingData
   *   { opening_date, cash_in_hand, bank_balance, ewallet_balance, source_evidence, notes }
   * @param {string} [callerToken]
   * @return {Object} { success, opening_data }
   */
  function recordOpeningCashBalance(openingData, callerToken) {
    let caller = { username: "OWNER" };
    if (typeof AuthService !== "undefined" && AuthService.requireOwner && callerToken) {
      caller = AuthService.requireOwner(callerToken);
    }

    if (!openingData) throw new Error("Data saldo pembukaan wajib diisi.");
    const openingDate = normalizeOpeningDate(openingData.opening_date);
    const cashInHand = DatabaseHelper.num(openingData.cash_in_hand);
    const bankBalance = DatabaseHelper.num(openingData.bank_balance);
    const ewalletBalance = DatabaseHelper.num(openingData.ewallet_balance);
    if (cashInHand < 0 || bankBalance < 0 || ewalletBalance < 0) {
      throw new Error("Saldo kas, bank, dan e-wallet tidak boleh negatif.");
    }
    const totalOpeningCash = cashInHand + bankBalance + ewalletBalance;

    if (totalOpeningCash < 0) {
      throw new Error("Total saldo awal kas tidak boleh negatif.");
    }

    return DatabaseHelper.withLock(30000, function() {
      const now = new Date();
      const payload = {
        opening_date: openingDate,
        cash_in_hand: cashInHand,
        bank_balance: bankBalance,
        ewallet_balance: ewalletBalance,
        total_opening_cash: totalOpeningCash,
        source_evidence: openingData.source_evidence || "Catatan Fisik & Rekening Koran",
        notes: openingData.notes || "",
        recorded_by: caller.username,
        recorded_at: now,
        verified_by_owner: true
      };

      // Simpan ke PENGATURAN dengan key OPENING_CASH_YYYYMMDD
      const settingKey = "OPENING_CASH_" + openingDate.replace(/-/g, "");
      const existing = DatabaseHelper.getRowByPk("PENGATURAN", "setting_key", settingKey);

      if (existing) {
        DatabaseHelper.updateRowByPk("PENGATURAN", "setting_key", settingKey, {
          setting_value: JSON.stringify(payload),
          description: "Saldo Pembukaan Kas terverifikasi Owner per " + openingDate,
          updated_by: caller.username,
          updated_at: now
        });
      } else {
        DatabaseHelper.insertRow("PENGATURAN", {
          setting_key: settingKey,
          setting_value: JSON.stringify(payload),
          description: "Saldo Pembukaan Kas terverifikasi Owner per " + openingDate,
          updated_by: caller.username,
          updated_at: now
        });
      }

      DatabaseHelper.logActivity(
        caller.username,
        "RECORD_OPENING_CASH",
        "FINANCE",
        settingKey,
        "Saldo pembukaan kas per " + openingDate + " diverifikasi sebesar Rp" + totalOpeningCash.toLocaleString("id-ID")
      );

      return {
        success: true,
        opening_data: payload
      };
    });
  }

  /**
   * Mengambil saldo pembukaan kas untuk tanggal tertentu
   *
   * @param {string} targetDate - format YYYY-MM-DD
   * @return {Object|null}
   */
  function getOpeningCashBalance(targetDate) {
    const cleanDate = (targetDate || "2026-10-01").substring(0, 10);
    const settingKey = "OPENING_CASH_" + cleanDate.replace(/-/g, "");
    try {
      const row = DatabaseHelper.getRowByPk("PENGATURAN", "setting_key", settingKey);
      if (row && row.setting_value) {
        return JSON.parse(row.setting_value);
      }
    } catch (e) {}
    return null;
  }

  function normalizeOpeningDate(value) {
    const raw = String(value || "").substring(0, 10);
    const m = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) throw new Error("Format tanggal saldo awal wajib YYYY-MM-DD.");
    if (m[3] !== "01") {
      throw new Error("Saldo awal kas wajib dicatat per tanggal 1 (awal bulan) agar laporan arus kas bulanan konsisten. Contoh: " + m[1] + "-" + m[2] + "-01");
    }
    return raw;
  }

  function periodKey(month, year) {
    return year * 12 + (month - 1);
  }

  function earliestOpeningKey() {
    let earliest = null;
    DatabaseHelper.getAllRows("PENGATURAN").forEach(r => {
      const m = String(r.setting_key || "").match(/^OPENING_CASH_(\d{4})(\d{2})01$/);
      if (!m) return;
      const key = periodKey(parseInt(m[2], 10), parseInt(m[1], 10));
      if (earliest === null || key < earliest) earliest = key;
    });
    return earliest;
  }

  /**
   * Saldo awal kas bulan (month, year):
   *  1) Saldo pembukaan terverifikasi per tanggal 1 bulan tsb, atau
   *  2) Saldo akhir periode sebelumnya yang sudah CLOSED & terverifikasi, atau
   *  3) Roll-forward: saldo awal bulan sebelumnya + arus kas bersih bulan sebelumnya.
   */
  function getBeginningCash(month, year, earliestKey) {
    const mm = month < 10 ? "0" + month : String(month);
    const opening = getOpeningCashBalance(year + "-" + mm + "-01");
    if (opening && opening.verified_by_owner) {
      return { verified: true, amount: DatabaseHelper.num(opening.total_opening_cash), details: opening, source: "OPENING_BALANCE" };
    }

    const prevMonth = month === 1 ? 12 : month - 1;
    const prevYear = month === 1 ? year - 1 : year;
    const prevPeriodId = "PER-" + prevYear + "-" + (prevMonth < 10 ? "0" + prevMonth : prevMonth);
    const prevPeriod = DatabaseHelper.getRowByPk("PERIODE_KEUANGAN", "period_id", prevPeriodId);
    if (prevPeriod && String(prevPeriod.period_status).toUpperCase() === "CLOSED" &&
        prevPeriod.ending_cash_balance !== "" && prevPeriod.ending_cash_balance !== null && prevPeriod.ending_cash_balance !== undefined &&
        !isNaN(Number(prevPeriod.ending_cash_balance))) {
      return {
        verified: true,
        amount: Number(prevPeriod.ending_cash_balance),
        details: { source: "Saldo Akhir " + prevPeriodId + " (tutup buku)", total_opening_cash: Number(prevPeriod.ending_cash_balance), verified_by_owner: true },
        source: "PREVIOUS_CLOSING"
      };
    }

    if (earliestKey === null || periodKey(month, year) <= earliestKey) {
      return { verified: false, amount: null, details: null, source: "NONE" };
    }

    const prev = getBeginningCash(prevMonth, prevYear, earliestKey);
    if (!prev.verified) return prev;
    const prevRecon = getMonthlyCashAndVendorReconciliation(prevMonth, prevYear);
    const amount = prev.amount + prevRecon.net_cash_flow;
    return {
      verified: true,
      amount: amount,
      details: { source: "Saldo Akhir " + prevPeriodId + " (roll-forward)", total_opening_cash: amount, verified_by_owner: true },
      source: "ROLL_FORWARD"
    };
  }

  /**
   * Menghasilkan Laporan Arus Kas Bulanan Resmi (Cash Flow Statement)
   */
  function getMonthlyCashFlowStatement(month, year) {
    const my = validateMonthYear(month, year);
    const targetMonth = my.month;
    const targetYear = my.year;

    return DatabaseHelper.withLock(30000, function() {
      const num = DatabaseHelper.num;
      const recon = getMonthlyCashAndVendorReconciliation(targetMonth, targetYear);

      const begin = getBeginningCash(targetMonth, targetYear, earliestOpeningKey());
      const isVerified = begin.verified;
      const beginningCash = isVerified ? begin.amount : null;

      const totalCashInflow = recon.cash_inflow.total_cash_inflow;
      const totalCashOutflow = recon.cash_outflow.total_cash_disbursed;
      const netCashFlow = totalCashInflow - totalCashOutflow;
      const endingCash = isVerified ? (beginningCash + netCashFlow) : null;

      // Kewajiban vendor berjalan (posisi saat ini): Σ max(0, sisa hak vendor)
      let vendorPayablesOutstanding = 0;
      DatabaseHelper.getAllRows("DETAIL_PENJUALAN", d => d.item_ownership === "CONSIGNMENT").forEach(d => {
        const st = String(d.settlement_status || "").toUpperCase();
        if (st === "PAID" || st === "CANCELLED") return;
        vendorPayablesOutstanding += Math.max(0, num(d.vendor_remaining_payable));
      });

      // Klaim vendor yang belum dikompensasi (piutang ke vendor)
      let vendorClaimsReceivable = 0;
      DatabaseHelper.getAllRows("KLAIM_VENDOR").forEach(c => {
        const st = String(c.claim_status || "").toUpperCase();
        if (st !== "ACTIVE" && st !== "PARTIALLY_COMPENSATED") return;
        vendorClaimsReceivable += Math.max(0, num(c.claim_amount) - num(c.compensated_amount));
      });

      // Uang muka PO yang belum diakui (kewajiban ke pelanggan)
      const paymentsByPo = {};
      DatabaseHelper.getAllRows("PEMBAYARAN_PO").forEach(pm => {
        paymentsByPo[pm.po_id] = (paymentsByPo[pm.po_id] || 0) + num(pm.amount);
      });
      let unfulfilledPoDpBalance = 0;
      DatabaseHelper.getAllRows("PRE_ORDER").forEach(po => {
        if (po.fulfillment_status === "DELIVERED" || po.fulfillment_status === "CANCELLED") return;
        unfulfilledPoDpBalance += Math.max(0, paymentsByPo[po.po_id] || 0);
      });

      const operatingCashAfterVendorObligations = endingCash !== null ? (endingCash - vendorPayablesOutstanding) : null;
      const freeOperatingCash = endingCash !== null ? (endingCash - vendorPayablesOutstanding - unfulfilledPoDpBalance) : null;

      return {
        period: recon.period,
        reconciliation_status: isVerified ? "RECONCILED" : "NEEDS_RECONCILIATION",
        is_verified: isVerified,
        beginning_cash_source: begin.source,
        verification_message: isVerified
          ? "Saldo kas terverifikasi dan direkonsiliasi penuh dengan mutasi kas riil."
          : "BELUM DIREKONSILIASI: Belum ada saldo pembukaan kas terverifikasi Owner (per tanggal 1) untuk bulan ini atau bulan-bulan sebelumnya.",
        beginning_cash: beginningCash,
        opening_details: begin.details,
        warnings: recon.warnings,
        cash_inflows: {
          customer_sales_cash: recon.cash_inflow.customer_cash_from_sales,
          po_customer_cash: recon.cash_inflow.customer_cash_from_po_payments,
          owner_capital_in: recon.cash_inflow.owner_capital_in,
          owner_repayment_in: recon.cash_inflow.owner_repayment_in || 0,
          talangan_in: recon.cash_inflow.talangan_in || 0,
          other_income_cash: recon.cash_inflow.other_income_cash,
          vendor_claim_receipts: recon.cash_inflow.vendor_claim_receipts,
          total_cash_inflow: totalCashInflow
        },
        cash_outflows: {
          supplier_purchases_paid: recon.cash_outflow.stock_purchases_paid,
          vendor_settlements_paid: recon.cash_outflow.vendor_settlements_paid,
          operational_expenses_paid: recon.cash_outflow.operational_expenses_paid,
          non_operational_expenses_paid: recon.cash_outflow.non_operational_expenses_paid,
          customer_refunds_paid: recon.cash_outflow.customer_refunds_paid,
          po_refunds_paid: recon.cash_outflow.po_refunds_paid,
          owner_withdrawals_paid: recon.cash_outflow.owner_withdrawals_paid,
          owner_capital_withdrawn: recon.cash_outflow.owner_capital_withdrawn,
          talangan_out: recon.cash_outflow.talangan_out || 0,
          total_cash_outflow: totalCashOutflow
        },
        net_cash_flow: netCashFlow,
        ending_cash: endingCash,
        vendor_payables_liability: {
          title: "Kewajiban Setoran Vendor Berjalan",
          vendor_payables_outstanding: vendorPayablesOutstanding,
          vendor_claims_receivable: vendorClaimsReceivable,
          operating_cash_after_vendor_obligations: operatingCashAfterVendorObligations,
          classification: "CURRENT_LIABILITY",
          note: "Jumlah uang yang masih menjadi hak vendor konsinyasi dan belum disetorkan. Klaim retur ke vendor ditampilkan terpisah (piutang)."
        },
        cash_position_analysis: {
          ending_cash_balance: endingCash,
          vendor_payables_outstanding: vendorPayablesOutstanding,
          vendor_claims_receivable: vendorClaimsReceivable,
          operating_cash_after_vendor_obligations: operatingCashAfterVendorObligations,
          unfulfilled_po_dp_liability: unfulfilledPoDpBalance,
          free_operating_cash: freeOperatingCash,
          note: "Estimasi kas operasional setelah memperhitungkan kewajiban setoran vendor berjalan dan uang muka PO."
        },
        restricted_cash_liabilities: {
          vendor_payables_outstanding: vendorPayablesOutstanding,
          unrestricted_free_cash: operatingCashAfterVendorObligations
        }
      };
    });
  }

  /**
   * BALANCING (seperti tab "Sheet Balancing" perusahaan): arus kas KUMULATIF dari awal pembukuan s.d. akhir bulan terpilih.
   * Semua uang masuk (penjualan, PO, modal, bunga, komisi vendor) dan semua uang keluar (pembelian stok termasuk insentif & ongkir,
   * biaya operasional, aset/modal, gaji owner, refund). TIDAK ada pembagian laba di sini.
   * Dana darurat yang sudah disisihkan ditampilkan terpisah, karena di perusahaan dipindah ke rekening sendiri.
   */
  function getCumulativeBalancing(month, year) {
    const num = DatabaseHelper.num;
    const my = validateMonthYear(month, year);
    const target = periodKey(my.month, my.year);
    let start = earliestOpeningKey();
    if (start === null) {
      // tanpa saldo pembukaan: mulai dari transaksi paling awal
      let minKey = null;
      const consider = v => { const d = v ? new Date(v) : null; if (d && !isNaN(d.getTime())) { const k = periodKey(d.getMonth() + 1, d.getFullYear()); if (minKey === null || k < minKey) minKey = k; } };
      DatabaseHelper.getAllRows("PENJUALAN").forEach(r => consider(r.transaction_date));
      DatabaseHelper.getAllRows("PEMBAYARAN_PEMBELIAN").forEach(r => consider(r.payment_date));
      DatabaseHelper.getAllRows("PENGELUARAN").forEach(r => consider(r.expense_date));
      getActiveOtherCash().forEach(r => consider(r.tx_date));
      start = minKey === null ? target : minKey;
    }
    const inflow = { sales: 0, po: 0, capital: 0, other_income: 0, vendor_claims: 0, talangan: 0 };
    const outflow = { purchases: 0, vendor_settlements: 0, operational: 0, non_routine: 0, refunds: 0, owner_withdrawals: 0, capital_withdrawn: 0, talangan: 0 };
    let beginning = 0;
    const months = [];
    for (let k = start; k <= target; k++) {
      const m = (k % 12) + 1, y = Math.floor(k / 12);
      const cf = getMonthlyCashFlowStatement(m, y);
      if (k === start) beginning = num(cf.beginning_cash);
      const ci = cf.cash_inflows || {}, co = cf.cash_outflows || {};
      inflow.sales += num(ci.customer_sales_cash); inflow.po += num(ci.po_customer_cash);
      inflow.capital += num(ci.owner_capital_in) + num(ci.owner_repayment_in); inflow.other_income += num(ci.other_income_cash); inflow.vendor_claims += num(ci.vendor_claim_receipts); inflow.talangan += num(ci.talangan_in); outflow.talangan += num(co.talangan_out);
      outflow.purchases += num(co.supplier_purchases_paid); outflow.vendor_settlements += num(co.vendor_settlements_paid);
      outflow.operational += num(co.operational_expenses_paid); outflow.non_routine += num(co.non_operational_expenses_paid);
      outflow.refunds += num(co.customer_refunds_paid) + num(co.po_refunds_paid);
      outflow.owner_withdrawals += num(co.owner_withdrawals_paid); outflow.capital_withdrawn += num(co.owner_capital_withdrawn);
      months.push({ month: m, year: y, inflow: num(ci.total_cash_inflow), outflow: num(co.total_cash_outflow), ending: num(cf.ending_cash) });
    }
    const totalIn = Object.keys(inflow).reduce((a, x) => a + inflow[x], 0);
    const totalOut = Object.keys(outflow).reduce((a, x) => a + outflow[x], 0);
    const ending = beginning + totalIn - totalOut;
    // Dana darurat disisihkan s.d. bulan ini = alokasi DANA_DARURAT periode <= target - pemakaian dana darurat
    let emergency = 0;
    DatabaseHelper.getAllRows("SALDO_DANA").forEach(t => {
      if (t.fund_type !== "DANA_DARURAT") return;
      const pm = String(t.period_id || "").match(/(\d{4})-(\d{2})/);
      const d = new Date(t.transaction_date);
      const k = pm ? periodKey(Number(pm[2]), Number(pm[1])) : (isNaN(d.getTime()) ? target : periodKey(d.getMonth() + 1, d.getFullYear()));
      if (k <= target) emergency += num(t.amount);
    });
    return {
      success: true, as_of: { month: my.month, year: my.year },
      beginning_cash: beginning, cash_in: inflow, total_in: totalIn, cash_out: outflow, total_out: totalOut,
      book_balance: ending, emergency_fund_set_aside: emergency, operating_account_balance: ending - emergency,
      months: months,
      note: "Saldo buku = semua uang masuk − semua uang keluar sejak awal. Bandingkan 'rekening operasional' dengan saldo rekening bank."
    };
  }

  return {
    calculateMonthlyIncomeStatement: calculateMonthlyIncomeStatement,
    getMonthlyCashAndVendorReconciliation: getMonthlyCashAndVendorReconciliation,
    getMonthlyCashFlowStatement: getMonthlyCashFlowStatement,
    getCumulativeBalancing: getCumulativeBalancing,
    recordOpeningCashBalance: recordOpeningCashBalance,
    getOpeningCashBalance: getOpeningCashBalance,
    getBeginningCash: function(month, year) { return getBeginningCash(parseInt(month, 10), parseInt(year, 10), earliestOpeningKey()); },
    recordOtherCashTransaction: recordOtherCashTransaction,
    listOtherCashTransactions: listOtherCashTransactions,
    getPersonOpenBalances: getPersonOpenBalances,
    voidOtherCashTransaction: voidOtherCashTransaction,
    OTHER_CASH_TYPES: OTHER_CASH_TYPES,
    NON_OPERATIONAL_CATEGORIES: NON_OPERATIONAL_CATEGORIES,
    CAPITAL_EXPENSE_CATEGORIES: CAPITAL_EXPENSE_CATEGORIES,
    inMonth: inMonth,
    isVoidExpense: isVoidExpense,
    getActiveOtherCash: getActiveOtherCash,
    recordOperationalExpense: recordOperationalExpense,
    getExpensesList: getExpensesList,
    voidOperationalExpense: voidOperationalExpense
  };

})();
