// CrocsCircle.ID — Financial Reporting & Month-End Closing Script
// Integrates with FinancialService, ClosingService, POService, & VendorService with Owner RBAC

const FIN_STATE = {
  token: null,
  user: null,
  activeTab: "overview",
  currentMonth: new Date().getMonth() + 1,
  currentYear: new Date().getFullYear(),
  previewData: null
};

function formatRupiah(num) {
  if (num === null || num === undefined || isNaN(num)) return "Rp0";
  return new Intl.NumberFormat("id-ID", {
    style: "currency",
    currency: "IDR",
    minimumFractionDigits: 0
  }).format(num);
}

function formatDateIndo(dateStr) {
  if (!dateStr) return "-";
  const d = new Date(dateStr);
  if (isNaN(d.getTime())) return dateStr;
  return new Intl.DateTimeFormat("id-ID", {
    day: "numeric",
    month: "short",
    year: "numeric"
  }).format(d);
}

document.addEventListener("DOMContentLoaded", async () => {
  const token = sessionStorage.getItem("crocscircle_admin_token");
  if (!token) {
    window.location.href = "login.html";
    return;
  }
  FIN_STATE.token = token;

  try {
    const sessionRes = await fetch('/api/session', {
      headers: { 'Authorization': `Bearer ${token}` }
    });
    const sessionData = await sessionRes.json();

    if (!sessionData.success || !sessionData.user) {
      sessionStorage.removeItem("crocscircle_admin_token");
      window.location.href = "login.html";
      return;
    }

    if (sessionData.user.role !== "OWNER") {
      window.location.href = "admin.html";
      return;
    }

    FIN_STATE.user = sessionData.user;
    document.getElementById("userFullName").innerText = sessionData.user.full_name || sessionData.user.username;
    document.getElementById("userAvatar").innerText = (sessionData.user.full_name || sessionData.user.username).charAt(0).toUpperCase();

    // Initialize month/year selector: restore last selected period or default to current month/year
    const now = new Date();
    const savedMonth = sessionStorage.getItem("crocscircle_fin_month");
    const savedYear = sessionStorage.getItem("crocscircle_fin_year");
    const initMonth = savedMonth ? parseInt(savedMonth, 10) : (now.getMonth() + 1);
    const initYear = savedYear ? parseInt(savedYear, 10) : now.getFullYear();

    const monthEl = document.getElementById("filterMonth");
    const yearEl = document.getElementById("filterYear");
    if (yearEl) {
      const hasYear = Array.from(yearEl.options).some(opt => parseInt(opt.value, 10) === initYear);
      if (!hasYear) {
        const opt = document.createElement("option");
        opt.value = String(initYear);
        opt.textContent = String(initYear);
        yearEl.appendChild(opt);
      }
      yearEl.value = String(initYear);
    }
    if (monthEl) {
      monthEl.value = String(initMonth);
    }
    FIN_STATE.currentMonth = initMonth;
    FIN_STATE.currentYear = initYear;

    // Check URL hash for tab switching
    handleHashNav();

    await loadAllFinancialData();

    document.getElementById("authLoadingOverlay").style.display = "none";
    document.getElementById("adminMainLayout").style.display = "flex";

  } catch (err) {
    window.location.href = "login.html";
  }
});

function handleHashNav() {
  const hash = window.location.hash;
  if (hash === "#vendor") {
    switchTab("vendor");
  } else if (hash === "#closing") {
    switchTab("closing");
  } else if (hash === "#cashflow") {
    switchTab("cashflow");
  } else if (hash === "#income") {
    switchTab("income");
  } else {
    switchTab("overview");
  }
}

window.addEventListener("hashchange", handleHashNav);

function goToVendorTab() {
  switchTab("vendor");
  if (window.location.hash !== "#vendor") {
    window.location.hash = "#vendor";
  }
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function goToFinanceTab() {
  switchTab("income");
  if (window.location.hash && window.location.hash !== "#income") {
    history.pushState("", document.title, window.location.pathname + window.location.search);
  }
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function switchTab(tabId) {
  FIN_STATE.activeTab = tabId;
  const tabMap = {
    overview: { btn: "tabBtnOverview", content: "tabContentOverview" },
    income: { btn: "tabBtnIncome", content: "tabContentIncome" },
    cashflow: { btn: "tabBtnCashFlow", content: "tabContentCashFlow" },
    vendor: { btn: "tabBtnVendor", content: "tabContentVendor" },
    closing: { btn: "tabBtnClosing", content: "tabContentClosing" }
  };
  Object.keys(tabMap).forEach(key => {
    const item = tabMap[key];
    const btn = document.getElementById(item.btn);
    const content = document.getElementById(item.content);
    if (btn) btn.classList.toggle("active", key === tabId);
    if (content) content.style.display = key === tabId ? "block" : "none";
  });

  // Sync sidebar active highlight
  const sideFinance = document.getElementById("sidebarNavFinance");
  if (sideFinance) {
    sideFinance.classList.add("active");
  }
}

async function loadAllFinancialData() {
  const m = parseInt(document.getElementById("filterMonth").value, 10);
  const y = parseInt(document.getElementById("filterYear").value, 10);
  FIN_STATE.currentMonth = m;
  FIN_STATE.currentYear = y;
  sessionStorage.setItem("crocscircle_fin_month", String(m));
  sessionStorage.setItem("crocscircle_fin_year", String(y));

  const authHeader = { 'Authorization': `Bearer ${FIN_STATE.token}` };
  const periodId = `PER-${y}-${m < 10 ? '0' + m : m}`;

  try {
    // 3. Load Closing Preview & Period Status FIRST (sets FIN_STATE.previewData used by renderIncomeStatement)
    const prevRes = await fetch(`/api/closing/preview?month=${m}&year=${y}`, { headers: authHeader });
    const prevData = await prevRes.json();
    if (prevData.success && prevData.preview) {
      FIN_STATE.previewData = prevData.preview;
      renderClosingPreview(prevData.preview);
    }

    // 00. Ringkasan mudah (alur cerita)
    try {
      const ovRes = await fetch(`/api/reports/overview?month=${m}&year=${y}`, { headers: authHeader });
      const ovData = await ovRes.json();
      if (ovData.success) renderOverview(ovData); else document.getElementById("ovBody").innerHTML = '<div class="fin-card">' + escOv(ovData.error || "Ringkasan gagal dimuat") + '</div>';
    } catch (e) { console.error("Ringkasan mudah gagal dimuat:", e); }

    // 0. Ringkasan bulanan format sheet perusahaan
    try {
      FIN_STATE.monthlySummary = null;
      const msRes = await fetch(`/api/reports/monthly-summary?month=${m}&year=${y}`, { headers: authHeader });
      const msData = await msRes.json();
      if (msData.success) { FIN_STATE.monthlySummary = msData; renderMonthlySummary(msData); }
    } catch (e) { console.error("Ringkasan bulanan gagal dimuat:", e); }

    // 1. Load Income Statement (Laba Rugi) — after preview so profit_distribution is available
    const pnlRes = await fetch(`/api/reports/income-statement?month=${m}&year=${y}`, { headers: authHeader });
    const pnlData = await pnlRes.json();
    if (pnlData.success && pnlData.report) {
      renderIncomeStatement(pnlData.report);
    }

    // 2a. Balancing kumulatif (seperti Sheet Balancing)
    try {
      const balRes = await fetch(`/api/reports/balancing?month=${m}&year=${y}`, { headers: authHeader });
      const balData = await balRes.json();
      if (balData.success) renderBalancing(balData);
    } catch (e) { console.error("Balancing gagal dimuat:", e); }

    // 2. Load Cash Flow Statement (Arus Kas)
    // Route: GET /api/reports/cash-flow → { success, report: {...} }
    const cashRes = await fetch(`/api/reports/cash-flow?month=${m}&year=${y}`, { headers: authHeader });
    const cashData = await cashRes.json();
    if (cashData.success && (cashData.cash_flow || cashData.report)) {
      renderCashFlowStatement(cashData.cash_flow || cashData.report);
    }

    // 4. Load Fund Balances (4 Pos)
    // Route: GET /api/closing/fund-balances → { success, fund_balances: { balances: { OWNER_1, OWNER_2, DANA_DARURAT, LABA_DITAHAN } } }
    const fundsRes = await fetch(`/api/closing/fund-balances`, { headers: authHeader });
    const fundsData = await fundsRes.json();
    if (fundsData.success && fundsData.fund_balances) {
      const fb = fundsData.fund_balances;
      const balances = fb.balances || {};
      // Map flat OWNER_1/OWNER_2 structure to { owner1, owner2, emergency, retained }
      renderFundBalances({
        owner1:   { current_balance: balances.OWNER_1 || 0,       total_withdrawn: 0 },
        owner2:   { current_balance: balances.OWNER_2 || 0,       total_withdrawn: 0 },
        emergency:{ current_balance: balances.DANA_DARURAT || 0,  total_withdrawn: 0 },
        retained: { current_balance: balances.LABA_DITAHAN || 0,  total_withdrawn: 0 }
      });
    }
    loadOwnerLedger();

    // 5. Load Vendor Reconciliation
    // Route: GET /api/reports/vendor-reconciliation → { success, vendors: [{ vendor, consignment_summary, sold_items, settlement_history }] }
    const vndRes = await fetch(`/api/reports/vendor-reconciliation`, { headers: authHeader });
    const vndData = await vndRes.json();
    if (vndData.success) {
      // Aggregate consignment payable & history across all vendors
      const vendors = vndData.vendors || [];
      const totalGross = vendors.reduce((s, v) => {
        const cs = v.consignment_summary || {};
        return s + ((cs.outstanding_payable || 0) + (cs.total_paid_gross || 0));
      }, 0);
      const totalClaims = vendors.reduce((s, v) => {
        const cs = v.consignment_summary || {};
        return s + (cs.active_receivable_claims || 0);
      }, 0);
      const history = vendors.flatMap(v => v.settlement_history || []);
      const allSoldItems = vendors.flatMap(v => v.sold_items || []);

      FIN_STATE.soldConsignmentItems = allSoldItems;
      FIN_STATE.vendorsList = vendors;

      renderVendorReconciliation({
        vendors: vendors,
        payables: {
          total_gross_payable:   totalGross,
          total_claims_deducted: totalClaims,
          total_net_payout:      totalGross - totalClaims
        },
        sold_items: allSoldItems,
        settlement_history: history
      });
    }

    // 6. Load Snapshots Audit Trail (no dedicated endpoint yet — render empty state gracefully)
    renderSnapshots([]);

  } catch (err) {
    console.error("Error loading financial reports:", err);
  }
}

function renderIncomeStatement(report) {
  const rev = report.revenue_breakdown || {};
  const hpp = report.hpp_breakdown || {};
  const exp = report.expenses_breakdown || {};
  // profit_distribution comes from closing/preview; income-statement may not include it
  const profitDist = report.profit_distribution || (FIN_STATE.previewData && FIN_STATE.previewData.profit_distribution) || {};
  const alloc = profitDist.allocations || {};

  // Kartu = angka yang sama dengan tabel Rincian Laba & sheet: barang titipan dihitung harga jual penuh di omzet,
  // hak vendornya masuk HPP (yang tersisa ke laba hanya komisi).
  const consShare = Number(rev.consignment_vendor_share) || 0;
  const omzetShown = (Number(rev.total_omzet) || 0) + consShare;
  document.getElementById("kpiPnlOmzet").innerText = formatRupiah(omzetShown);
  document.getElementById("kpiPnlHpp").innerText = formatRupiah((Number(hpp.total_hpp) || 0) + consShare);
  { const s = document.getElementById("kpiPnlOmzetSub"); if (s) s.innerText = "Penjualan offline + PO lunas (sama seperti sheet)" + (consShare ? "; termasuk barang titipan " + formatRupiah(rev.consignment_gross_sales || 0) : ""); }
  { const s = document.getElementById("kpiPnlHppSub"); if (s) s.innerText = "Modal barang saja (ongkir & insentif vendor di arus kas)" + (consShare ? "; termasuk hak vendor titipan " + formatRupiah(consShare) : ""); }
  document.getElementById("kpiPnlGrossProfit").innerText = formatRupiah(report.gross_profit);
  // gross_margin_percentage may not be in report — compute fallback
  const grossMarginPct = report.gross_margin_percentage != null
    ? report.gross_margin_percentage
    : (omzetShown ? ((report.gross_profit / omzetShown) * 100).toFixed(1) : 0);
  document.getElementById("kpiPnlGrossMargin").innerText = `Gross Margin: ${grossMarginPct}%`;
  document.getElementById("kpiPnlExpenses").innerText = formatRupiah(exp.operational_expenses);
  document.getElementById("kpiPnlNetProfit").innerText = formatRupiah(report.net_profit);

  // Omzet details — use actual API field names
  document.getElementById("pnlOwnSales").innerText = formatRupiah(
    rev.own_sales_omzet || rev.net_owned_sales || rev.owned_sales_amount || 0
  );
  document.getElementById("pnlConsignIncentive").innerText = formatRupiah(rev.consignment_gross_sales || 0);
  { const s = document.getElementById("pnlConsignCommissionNote"); if (s) s.innerText = consShare ? "komisi toko yang jadi laba: " + formatRupiah((Number(rev.consignment_gross_sales) || 0) - consShare) : ""; }
  document.getElementById("pnlPoRecognized").innerText = formatRupiah(rev.po_recognized_omzet || 0);
  const setIf = (id, val) => { const el = document.getElementById(id); if (el) el.innerText = formatRupiah(val || 0); };
  setIf("pnlOtherIncome", rev.other_income);
  setIf("pnlSalesDiscounts", rev.sales_discounts);
  setIf("pnlInventoryAdj", hpp.inventory_adjustment);
  document.getElementById("pnlTotalOmzet").innerText = formatRupiah(omzetShown);

  // HPP details — use actual API field names
  document.getElementById("pnlSalesHpp").innerText = formatRupiah(
    hpp.sales_hpp || hpp.net_sales_hpp || hpp.gross_sales_hpp || 0
  );
  document.getElementById("pnlPoHpp").innerText = formatRupiah(hpp.po_recognized_hpp || 0);
  document.getElementById("pnlHppReturns").innerText = formatRupiah(
    hpp.hpp_returns || hpp.hpp_reversal_returns || 0
  );
  setIf("pnlConsignVendorShare", consShare);
  document.getElementById("pnlTotalHpp").innerText = formatRupiah((Number(hpp.total_hpp) || 0) + consShare);

  // Operating Expenses
  const expListEl = document.getElementById("pnlExpensesList");
  if (!exp.operational_expenses || exp.operational_expenses === 0) {
    expListEl.innerHTML = `<div class="breakdown-row" style="color: var(--text-muted);"><span>Belum ada beban operasional tercatat pada periode ini.</span></div>`;
  } else {
    expListEl.innerHTML = `
      <div class="breakdown-row">
        <span>Beban Operasional (${exp.expenses_count || 0} transaksi)</span>
        <strong>${formatRupiah(exp.operational_expenses)}</strong>
      </div>
    `;
  }
  document.getElementById("pnlTotalExpenses").innerText = formatRupiah(exp.operational_expenses || 0);

  // Profit Allocation Preview (from closing preview data)
  // Pakai angka yang sama dengan tabel Ringkasan Keuangan (bulan tutup buku = nominal resmi, bukan hitung ulang).
  const ms = FIN_STATE.monthlySummary;
  const a = ms ? { o1: ms.owner1.amount, o2: ms.owner2.amount, em: ms.emergency.amount, re: ms.retained }
    : { o1: alloc.owner1_amount || 0, o2: alloc.owner2_amount || 0, em: alloc.emergency_amount || 0, re: alloc.retained_amount || 0 };
  { const t = document.getElementById("pnlAllocTitle"); if (t) t.innerText = ms && ms.is_closed ? "Pembagian Keuntungan 4 Pos (resmi, sudah tutup buku)" : "Perkiraan Pembagian Keuntungan 4 Pos"; }
  document.getElementById("pnlAllocOwner1").innerText = formatRupiah(a.o1);
  document.getElementById("pnlAllocOwner2").innerText = formatRupiah(a.o2);
  document.getElementById("pnlAllocEmergency").innerText = formatRupiah(a.em);
  document.getElementById("pnlAllocRetained").innerText = formatRupiah(a.re);
  document.getElementById("pnlAllocTotal").innerText = formatRupiah(a.o1 + a.o2 + a.em + a.re);
}

function renderCashFlowStatement(cashFlow) {
  const isReconciled = cashFlow.reconciliation_status === "RECONCILED";
  const badgeEl = document.getElementById("cashReconBadge");
  const descEl = document.getElementById("cashReconDesc");
  const btnVerify = document.getElementById("btnOpenVerifyModal");

  if (isReconciled) {
    badgeEl.className = "status-badge badge-reconciled";
    badgeEl.innerHTML = `<i class="fa-solid fa-check-circle"></i> RECONCILED (TERVERIFIKASI)`;
    descEl.innerText = "Saldo kas terverifikasi dan telah terekonsiliasi penuh dengan rekening & brankas.";
    btnVerify.style.display = "none";
  } else {
    badgeEl.className = "status-badge badge-unreconciled";
    badgeEl.innerHTML = `<i class="fa-solid fa-triangle-exclamation"></i> NEEDS_RECONCILIATION`;
    descEl.innerText = cashFlow.verification_message || "Saldo pembukaan awal kas belum diverifikasi Owner. Klik tombol di kanan untuk memverifikasi.";
    btnVerify.style.display = "inline-flex";
  }

  document.getElementById("kpiCashBeginning").innerText = formatRupiah(cashFlow.beginning_cash);
  document.getElementById("kpiCashInflow").innerText = formatRupiah(cashFlow.cash_inflows.total_cash_inflow);
  document.getElementById("kpiCashOutflow").innerText = formatRupiah(cashFlow.cash_outflows.total_cash_outflow);
  document.getElementById("kpiCashNet").innerText = formatRupiah(cashFlow.net_cash_flow);
  document.getElementById("kpiCashEnding").innerText = isReconciled ? formatRupiah(cashFlow.ending_cash) : "Menunggu Rekonsiliasi";

  // Inflow details — actual API fields: customer_sales_cash, po_customer_cash
  document.getElementById("cashInflowRetail").innerText = formatRupiah(
    cashFlow.cash_inflows.retail_sales_cash || cashFlow.cash_inflows.customer_sales_cash || 0
  );
  const setRp = (id, v) => { const el = document.getElementById(id); if (el) el.innerText = formatRupiah(v || 0); };
  setRp("cashInflowCapital", cashFlow.cash_inflows.owner_capital_in);
  setRp("cashInflowOther", cashFlow.cash_inflows.other_income_cash);
  setRp("cashInflowClaims", cashFlow.cash_inflows.vendor_claim_receipts);
  document.getElementById("cashInflowPO").innerText = formatRupiah(
    cashFlow.cash_inflows.preorder_payments_cash || cashFlow.cash_inflows.po_customer_cash || 0
  );
  document.getElementById("cashInflowTotal").innerText = formatRupiah(cashFlow.cash_inflows.total_cash_inflow || 0);

  // Outflow details
  document.getElementById("cashOutflowSupplier").innerText = formatRupiah(cashFlow.cash_outflows.supplier_purchases_paid);
  document.getElementById("cashOutflowVendor").innerText = formatRupiah(cashFlow.cash_outflows.vendor_settlements_paid);
  document.getElementById("cashOutflowExpenses").innerText = formatRupiah(cashFlow.cash_outflows.operational_expenses_paid);
  document.getElementById("cashOutflowWithdrawals").innerText = formatRupiah((cashFlow.cash_outflows.owner_withdrawals_paid || 0) + (cashFlow.cash_outflows.owner_capital_withdrawn || 0));
  loadOtherCash();
  const refundsEl = document.getElementById("cashOutflowRefunds");
  if (refundsEl) refundsEl.innerText = formatRupiah((cashFlow.cash_outflows.customer_refunds_paid || 0) + (cashFlow.cash_outflows.po_refunds_paid || 0));
  const nonOpsEl = document.getElementById("cashOutflowNonOps");
  if (nonOpsEl) nonOpsEl.innerText = formatRupiah(cashFlow.cash_outflows.non_operational_expenses_paid || 0);
  document.getElementById("cashOutflowTotal").innerText = formatRupiah(cashFlow.cash_outflows.total_cash_outflow);

  // Kewajiban Setoran Vendor Berjalan & Analisis Posisi Kas
  const vLiability = cashFlow.vendor_payables_liability || cashFlow.restricted_cash_liabilities || {};
  document.getElementById("restrictedVendorPayables").innerText = formatRupiah(vLiability.vendor_payables_outstanding);
  document.getElementById("unrestrictedFreeCash").innerText = formatRupiah(
    vLiability.operating_cash_after_vendor_obligations !== undefined 
      ? vLiability.operating_cash_after_vendor_obligations 
      : vLiability.unrestricted_free_cash
  );
}

function renderClosingPreview(prev) {
  // API returns period data at top level (period_id, period_status, closing_version)
  const status = prev.period_status || (prev.period && prev.period.period_status) || "OPEN";
  const periodId = prev.period_id || (prev.period && prev.period.period_id) || `PER-${FIN_STATE.currentYear}-${FIN_STATE.currentMonth < 10 ? '0' + FIN_STATE.currentMonth : FIN_STATE.currentMonth}`;
  const closingVersion = prev.closing_version || 1;
  const badgeEl = document.getElementById("clsPeriodBadge");
  const descEl = document.getElementById("clsPeriodDesc");
  const btnClose = document.getElementById("btnExecuteClose");
  const btnReopen = document.getElementById("btnExecuteReopen");

  document.getElementById("clsPeriodLabel").innerText = periodId;

  if (status === "CLOSED") {
    badgeEl.className = "status-badge badge-closed";
    badgeEl.innerHTML = `<i class="fa-solid fa-lock"></i> CLOSED (TERKUNCI V${closingVersion})`;
    descEl.innerText = "Periode buku telah ditutup secara resmi. Transaksi transaksi baru pada periode ini ditolak.";
    btnClose.style.display = "none";
    btnReopen.style.display = "inline-flex";
  } else if (status === "REOPENED") {
    badgeEl.className = "status-badge badge-reopened";
    badgeEl.innerHTML = `<i class="fa-solid fa-lock-open"></i> DIBUKA KEMBALI`;
    descEl.innerText = "Periode buku dalam status REOPEN. Transaksi penyesuaian diizinkan sebelum ditutup kembali.";
    btnClose.style.display = "inline-flex";
    btnReopen.style.display = "none";
  } else {
    badgeEl.className = "status-badge badge-open";
    badgeEl.innerHTML = `<i class="fa-solid fa-check"></i> BELUM TUTUP BUKU`;
    descEl.innerText = "Bulan ini masih berjalan: penjualan, pembelian, dan pengeluaran masih bisa dicatat. Tutup buku di akhir bulan setelah semua tercatat.";
    btnClose.style.display = "inline-flex";
    btnReopen.style.display = "none";
  }
}

function renderFundBalances(funds) {
  document.getElementById("fundOwner1").innerText = formatRupiah(funds.owner1 ? funds.owner1.current_balance : 0);
  { const v = funds.owner1 ? funds.owner1.current_balance : 0; document.getElementById("subOwner1").innerText = v < 0 ? "Minus = memakai uang/barang perusahaan lebih dulu; dipotong saat tutup buku atau transfer balik" : v > 0 ? "Sudah dibagi, belum ditransfer" : "Semua jatah sudah diambil"; }

  document.getElementById("fundOwner2").innerText = formatRupiah(funds.owner2 ? funds.owner2.current_balance : 0);
  { const v = funds.owner2 ? funds.owner2.current_balance : 0; document.getElementById("subOwner2").innerText = v < 0 ? "Minus = memakai uang/barang perusahaan lebih dulu; dipotong saat tutup buku atau transfer balik" : v > 0 ? "Sudah dibagi, belum ditransfer" : "Semua jatah sudah diambil"; }

  document.getElementById("fundEmergency").innerText = formatRupiah(funds.emergency ? funds.emergency.current_balance : 0);
  document.getElementById("fundRetained").innerText = formatRupiah(funds.retained ? funds.retained.current_balance : 0);
}

// Vendor yang punya urusan selain beli putus biasa: titip jual (komisi) dan/atau insentif penjualan.
function vendorHasConsignment(v) {
  return (v.sold_items || []).length > 0 || (v.active_claims || []).length > 0 ||
    (v.settlement_history || []).length > 0 || Number(v.consignment_stock_units) > 0;
}
function vendorHasIncentive(v) {
  const i = v.incentive || {};
  return (i.bills || []).length > 0 || Number(i.total) > 0 || !!i.schedule_text;
}
function vendorDisplayName(v) {
  return v && v.vendor ? (v.vendor.vendor_name || v.vendor.vendor_id) : "";
}

window.selectVendorSection = function (vendorId) {
  FIN_STATE.selectedVendorId = vendorId;
  ["filterSoldSearch"].forEach(id => { const el = document.getElementById(id); if (el) el.value = ""; });
  ["filterSoldStatus", "filterSoldNego"].forEach(id => { const el = document.getElementById(id); if (el) el.value = "ALL"; });
  renderVendorReconciliation({ vendors: FIN_STATE.vendorsList || [] });
};

function renderVendorIncentive(v) {
  const card = document.getElementById("vndIncentiveCard");
  if (!card) return;
  if (!vendorHasIncentive(v)) { card.style.display = "none"; card.innerHTML = ""; return; }
  const i = v.incentive || {};
  const name = msEsc(vendorDisplayName(v));
  const MONTHS = ["Januari", "Februari", "Maret", "April", "Mei", "Juni", "Juli", "Agustus", "September", "Oktober", "November", "Desember"];
  const monthOf = b => { const m = String(b.bill_id || "").match(/(\d{4})(\d{2})$/); return m ? MONTHS[Number(m[2]) - 1] + " " + m[1] : (b.month || "-"); };
  const statusPill = b => b.outstanding <= 0 ? '<span class="badge badge-success">Lunas</span>'
    : b.paid > 0 ? '<span class="badge badge-warning">Kurang ' + formatRupiah(b.outstanding) + '</span>'
    : '<span class="badge badge-danger">Belum dibayar</span>';
  const box = (label, val, sub, color, bg) => `<div style="background:${bg}; padding: 1rem; border-radius: 8px; border: 1px solid var(--border); border-left: 4px solid ${color};">
      <span style="font-size: 0.75rem; color: var(--text-muted); font-weight: 700; text-transform: uppercase;">${label}</span>
      <div style="font-size: 1.35rem; font-weight: 800; color: ${color}; margin-top: 0.25rem;">${val}</div>
      <span style="font-size: 0.72rem; color: var(--text-muted);">${sub}</span></div>`;
  card.style.display = "";
  card.innerHTML = `
    <h3 style="margin: 0; font-size: 1.1rem;"><i class="fa-solid fa-hand-holding-dollar" style="color: var(--primary);"></i> Insentif penjualan untuk ${name} (barang beli putus)</h3>
    <p style="font-size: 0.82rem; color: var(--text-muted); margin: 0.25rem 0 1rem; max-width: 780px;">
      Barang yang <strong>kita beli putus</strong> dari ${name} lalu terjual: toko membayar insentif per pasang ke ${name}.
      Kesepakatan: <strong>${msEsc(i.schedule_text || "-")}</strong>.
      Tidak mengurangi laba bulanan (seperti sheet); dibayar lewat menu <a href="purchases.html">Pembelian Stok</a> (tagihan INS-…).
    </p>
    <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 1rem;">
      ${box("Total insentif", formatRupiah(i.total || 0), (i.units || 0) + " pasang terjual", "#334155", "#F8FAFC")}
      ${box("Sudah dibayar", formatRupiah(i.paid || 0), "dari rekening perusahaan", "#047857", "#ECFDF5")}
      ${box("Sisa utang insentif", formatRupiah(i.outstanding || 0), "belum dibayar ke " + name, "#B45309", "#FFFBEB")}
    </div>
    <div style="margin-top: 1.25rem; overflow-x: auto;">
      <table class="admin-table">
        <thead><tr><th>Bulan terjual</th><th>No. tagihan</th><th style="text-align:center;">Pasang</th><th style="text-align:right;">Insentif</th><th style="text-align:right;">Dibayar</th><th style="text-align:center;">Status</th></tr></thead>
        <tbody>${(i.bills || []).map(b => `<tr>
          <td><strong>${monthOf(b)}</strong></td>
          <td style="font-family: monospace; font-size: 0.8rem;">${msEsc(b.bill_id)}</td>
          <td style="text-align:center;">${b.units}</td>
          <td style="text-align:right;">${formatRupiah(b.total)}</td>
          <td style="text-align:right;">${formatRupiah(b.paid)}</td>
          <td style="text-align:center;">${statusPill(b)}</td></tr>`).join("") ||
          '<tr><td colspan="6" style="text-align:center; color: var(--text-muted); padding: 1.25rem;">Belum ada barang beli putus vendor ini yang terjual.</td></tr>'}
        </tbody>
      </table>
    </div>`;
}

function renderVendorReconciliation(vndData) {
  const allVendors = vndData.vendors || [];
  FIN_STATE.vendorsList = allVendors;
  const special = allVendors.filter(v => vendorHasConsignment(v) || vendorHasIncentive(v));
  const ids = special.map(v => v.vendor && v.vendor.vendor_id);
  if (!ids.includes(FIN_STATE.selectedVendorId)) FIN_STATE.selectedVendorId = ids[0] || null;
  const selected = special.find(v => v.vendor && v.vendor.vendor_id === FIN_STATE.selectedVendorId) || null;

  const pills = document.getElementById("vndVendorPills");
  if (pills) {
    pills.innerHTML = special.length ? special.map(v => {
      const id = v.vendor.vendor_id, on = id === FIN_STATE.selectedVendorId;
      return `<button class="btn ${on ? "btn-primary" : "btn-outline"}" style="padding: 0.45rem 0.9rem; font-size: 0.85rem;" onclick="selectVendorSection('${msEsc(id)}')">${msEsc(vendorDisplayName(v))}</button>`;
    }).join("") : '<span style="color: var(--text-muted); font-size: 0.85rem;">Belum ada vendor dengan titip jual atau insentif penjualan. Vendor beli putus biasa cukup dilihat di menu Pembelian Stok.</span>';
  }
  const wrap = document.getElementById("vndConsignmentWrap");
  const header = document.getElementById("vndVendorHeader");
  renderVendorIncentive(selected || {});
  if (!selected) {
    if (wrap) wrap.style.display = "none";
    if (header) header.innerHTML = "";
    FIN_STATE.soldConsignmentItems = [];
    return;
  }
  const hasCons = vendorHasConsignment(selected);
  if (wrap) wrap.style.display = hasCons ? "" : "none";

  const history = selected.settlement_history || [];
  const vendors = [selected];
  const soldItems = selected.sold_items || [];
  FIN_STATE.soldConsignmentItems = soldItems;

  const titleEl = document.getElementById("vndPartnerTitle");
  if (titleEl) titleEl.innerHTML = `<i class="fa-solid fa-handshake" style="color: var(--primary);"></i> Buku Titip Jual ${msEsc(vendorDisplayName(selected))} (komisi toko)`;

  // Buku titip jual (terpisah dari saldo rekening perusahaan)
  const n = v => Number(v) || 0;
  const isCollected = it => String(it.settlement_status || '').toUpperCase() === 'COLLECTED_BY_VENDOR';
  const totalSales = soldItems.reduce((s, it) => s + n(it.subtotal), 0);
  const totalComm = soldItems.reduce((s, it) => s + n(it.total_crocs_incentive), 0);
  const totalVendor = soldItems.reduce((s, it) => s + n(it.total_vendor_payable), 0);
  const collectedVendor = soldItems.filter(isCollected).reduce((s, it) => s + n(it.total_vendor_payable), 0);
  const collectedCount = soldItems.filter(isCollected).reduce((s, it) => s + n(it.quantity), 0);
  const unpaidVendor = soldItems.filter(it => !isCollected(it)).reduce((s, it) => s + n(it.vendor_remaining_payable), 0);
  const settledVendor = Math.max(0, totalVendor - collectedVendor - unpaidVendor);
  const claims = vendors.flatMap(v => v.active_claims || []);
  const isCommClaim = c => /^Komisi toko/i.test(String(c.notes || ''));
  const commClaims = claims.filter(isCommClaim).reduce((s, c) => s + n(c.remaining_claim), 0);
  const otherClaims = claims.filter(c => !isCommClaim(c)).reduce((s, c) => s + n(c.remaining_claim), 0);
  const netDue = unpaidVendor - commClaims - otherClaims;
  const units = soldItems.reduce((s, it) => s + n(it.quantity), 0);

  // Posisi akhir dengan vendor ini: gabungan insentif (toko → vendor) dan titip jual.
  if (header) {
    const inc = selected.incentive || {};
    const tags = [];
    if (vendorHasIncentive(selected)) tags.push("Beli putus + insentif per pasang");
    if (hasCons) tags.push("Titip jual (toko dapat komisi)");
    const lines = [];
    if (vendorHasIncentive(selected)) lines.push(["Sisa utang insentif ke vendor", n(inc.outstanding)]);
    if (hasCons) lines.push([netDue >= 0 ? "Sisa hak titipan yang perlu ditransfer" : "Vendor masih harus bayar ke toko (titip jual)", netDue >= 0 ? netDue : netDue]);
    const totalOwed = lines.reduce((s, l) => s + l[1], 0);
    header.innerHTML = `
      <div style="display:flex; justify-content: space-between; gap: 1rem; flex-wrap: wrap; align-items: flex-start;">
        <div>
          <div style="font-size: 1.2rem; font-weight: 800;">${msEsc(vendorDisplayName(selected))}</div>
          <div style="display:flex; gap: 0.4rem; flex-wrap: wrap; margin-top: 0.35rem;">${tags.map(t => `<span class="badge badge-info">${t}</span>`).join("")}
            ${hasCons ? `<span class="badge" style="background:#F1F5F9; color:#475569;">Barang titipan masih di toko: ${n(selected.consignment_stock_units)} pasang</span>` : ""}</div>
        </div>
        <div style="min-width: 300px; border: 1px solid var(--border); border-radius: 8px; overflow: hidden; font-size: 0.86rem;">
          ${lines.map(l => `<div style="display:flex; justify-content: space-between; gap: 1rem; padding: 0.45rem 0.8rem; border-bottom: 1px solid var(--border);"><span>${l[0]}</span><strong>${formatRupiah(l[1])}</strong></div>`).join("")}
          ${lines.length > 1 ? `<div style="display:flex; justify-content: space-between; gap: 1rem; padding: 0.55rem 0.8rem; background: #FFFBEB; font-weight: 800; color: ${totalOwed >= 0 ? "#B45309" : "#DC2626"};"><span>${totalOwed >= 0 ? "Total yang masih harus dibayar ke vendor" : "Total vendor masih harus bayar ke toko"}</span><span>${formatRupiah(Math.abs(totalOwed))}</span></div>` : ""}
        </div>
      </div>`;
  }

  document.getElementById("vndTotalSales").innerText = formatRupiah(totalSales);
  document.getElementById("vndTotalSalesSub").innerText = units + " pasang terjual";
  document.getElementById("vndTotalCommission").innerText = formatRupiah(totalComm);
  document.getElementById("vndGrossPayable").innerText = formatRupiah(totalVendor);
  document.getElementById("vndNetPayout").innerText = formatRupiah(Math.max(0, netDue));

  const calc = document.getElementById("vndCalcTable");
  if (calc) {
    const row = (label, val, opt = {}) => `<tr style="border-top: 1px solid var(--border);${opt.total ? ' background:#F8FAFC; font-weight:800;' : ''}">
      <td style="padding: 0.5rem 1rem; ${opt.indent ? 'padding-left: 2rem; color: var(--text-muted);' : ''}">${label}</td>
      <td style="padding: 0.5rem 1rem; text-align: right; white-space: nowrap; ${opt.color ? 'color:' + opt.color + ';' : ''}">${val}</td></tr>`;
    calc.innerHTML = [
      row(`Total penjualan barang titipan (${units} pasang)`, formatRupiah(totalSales)),
      row('− Komisi CrocsCircle', '−' + formatRupiah(totalComm), { indent: true, color: '#047857' }),
      row('= Total hak vendor', formatRupiah(totalVendor), { total: true }),
      row(`− Uang penjualan yang langsung diterima vendor (${collectedCount} pasang)`, '−' + formatRupiah(collectedVendor), { indent: true }),
      row('− Sudah disetor ke vendor', '−' + formatRupiah(settledVendor), { indent: true }),
      row('= Hak vendor yang belum disetor', formatRupiah(unpaidVendor), { total: true }),
      row('− Potongan: komisi CrocsCircle yang uangnya masih dipegang vendor', '−' + formatRupiah(commClaims), { indent: true, color: '#DC2626' }),
      row('− Potongan: klaim retur / barang rusak', '−' + formatRupiah(otherClaims), { indent: true, color: '#DC2626' }),
      netDue >= 0
        ? row('= Sisa yang perlu ditransfer ke vendor', formatRupiah(netDue), { total: true, color: '#B45309' })
        : row('= Vendor masih harus membayar ke CrocsCircle', formatRupiah(-netDue), { total: true, color: '#DC2626' })
    ].join('');
  }

  // Quick Stats Badges
  const totalUnits = soldItems.reduce((s, it) => s + (Number(it.quantity) || 0), 0);
  const totalStoreIncentive = soldItems.reduce((s, it) => s + (Number(it.total_crocs_incentive) || 0), 0);
  const totalPartnerPayable = soldItems.reduce((s, it) => s + (Number(it.total_vendor_payable) || 0), 0);

  const badgeUnits = document.getElementById("badgeSoldUnits");
  const badgeInc = document.getElementById("badgeStoreIncentive");
  const badgePayable = document.getElementById("badgePartnerPayable");
  if (badgeUnits) badgeUnits.innerText = totalUnits + " psg";
  if (badgeInc) badgeInc.innerText = formatRupiah(totalStoreIncentive);
  if (badgePayable) badgePayable.innerText = formatRupiah(totalPartnerPayable);

  // Render Sold Items Table
  renderSoldConsignmentItems(soldItems);

  // Render Settlement History Table
  const tableBody = document.getElementById("vndSettlementTableBody");
  if (!history || history.length === 0) {
    tableBody.innerHTML = `<tr><td colspan="7" style="text-align: center; color: var(--text-muted); padding: 1.5rem;">Belum ada setoran ke vendor yang dicatat.</td></tr>`;
  } else {
    tableBody.innerHTML = history.map(s => `
      <tr>
        <td><strong>${s.settlement_id}</strong></td>
        <td>${formatDateIndo(s.settlement_date)}</td>
        <td style="text-align: right;">${formatRupiah(s.total_gross_payable)}</td>
        <td style="text-align: right; color: #DC2626;">-${formatRupiah(s.total_claims_deducted)}</td>
        <td style="text-align: right; font-weight: 700; color: #059669;">${formatRupiah(s.total_net_payout)}</td>
        <td style="text-align: center;"><span class="badge badge-info">${s.payment_method}</span></td>
        <td style="text-align: center;"><span class="badge badge-success">COMPLETED</span></td>
      </tr>
    `).join('');
  }
}

function renderSoldConsignmentItems(items) {
  const tbody = document.getElementById("vndSoldItemsTableBody");
  if (!tbody) return;

  if (!items || items.length === 0) {
    tbody.innerHTML = `<tr><td colspan="9" style="text-align: center; color: var(--text-muted); padding: 2.5rem 1rem;">Tidak ada transaksi barang titip jual yang cocok dengan kriteria filter.</td></tr>`;
    return;
  }

  tbody.innerHTML = items.map(item => {
    const dateFormatted = item.transaction_date ? formatDateIndo(item.transaction_date) : "—";
    const normalPrice = Number(item.normal_price) || 0;
    const sellingPrice = Number(item.selling_price) || 0;
    const isNego = item.is_negotiated || (normalPrice > 0 && sellingPrice < normalPrice);
    const disc = isNego ? (normalPrice - sellingPrice) : 0;
    const isCollectedByVendor = String(item.settlement_status).toUpperCase() === "COLLECTED_BY_VENDOR";
    const isPaid = item.settlement_status === "PAID" || Number(item.vendor_remaining_payable) === 0;

    const variantBadge = [item.color, item.size ? `Size ${item.size}` : ''].filter(Boolean).join(' • ');

    return `
      <tr style="border-bottom: 1px solid var(--border);">
        <td>
          <div style="font-family: monospace; font-size: 0.78rem; font-weight: 700; color: var(--primary);">
            ${item.sales_id}
          </div>
          <div style="font-size: 0.73rem; color: var(--text-muted); margin-top: 2px;">
            <i class="fa-regular fa-calendar" style="color: #94A3B8;"></i> ${dateFormatted}
          </div>
          <div style="font-size: 0.7rem; color: #64748B;">
            ${item.sales_channel || 'OFFLINE_STORE'}
          </div>
        </td>
        <td>
          <div style="font-weight: 700; font-size: 0.86rem; color: var(--text-main);">
            ${item.product_name || 'Crocs Classic'}
          </div>
          <div style="display: flex; gap: 0.35rem; align-items: center; margin-top: 3px; flex-wrap: wrap;">
            ${variantBadge ? `<span style="font-size: 0.72rem; background: #F1F5F9; color: #475569; padding: 1px 6px; border-radius: 4px; font-weight: 600;">${variantBadge}</span>` : ''}
            <span style="font-family: monospace; font-size: 0.7rem; color: #94A3B8;">${item.sku || item.variant_id}</span>
          </div>
        </td>
        <td style="text-align: center; font-weight: 700; font-size: 0.88rem;">
          ${item.quantity || 1} psg
        </td>
        <td style="text-align: right; white-space: nowrap;">
          <span style="font-size: 0.85rem; color: var(--text-muted); font-weight: 500;">
            ${formatRupiah(normalPrice)}
          </span>
        </td>
        <td style="text-align: right; white-space: nowrap;">
          <div style="font-weight: 800; font-size: 0.95rem; color: ${isNego ? '#B45309' : 'var(--text-main)'};">
            ${formatRupiah(sellingPrice)}
          </div>
          ${isNego ? `
            <span style="display: inline-flex; align-items: center; gap: 3px; font-size: 0.68rem; background: #FEF3C7; color: #92400E; border: 1px solid #FDE68A; padding: 1px 5px; border-radius: 4px; font-weight: 700; margin-top: 2px;">
              <i class="fa-solid fa-tag"></i> Nego -${formatRupiah(disc)}
            </span>
          ` : `
            <span style="font-size: 0.68rem; color: #059669; font-weight: 600;">
              <i class="fa-solid fa-circle-check"></i> Normal
            </span>
          `}
        </td>
        <td style="text-align: center; white-space: nowrap;">
          <span style="display: inline-block; font-weight: 800; font-size: 0.8rem; color: #047857; background: #ECFDF5; border: 1px solid #A7F3D0; padding: 3px 8px; border-radius: 5px;">
            ${formatRupiah(item.crocs_incentive_unit)}
          </span>
          <div style="font-size: 0.68rem; color: #065F46; margin-top: 2px;">${String(item.settlement_status).toUpperCase() === 'COLLECTED_BY_VENDOR' ? 'dipotong dari setoran' : 'komisi toko'}</div>
        </td>
        <td style="text-align: right; white-space: nowrap;">
          <div style="font-weight: 700; font-size: 0.88rem; color: #1D4ED8;">
            ${formatRupiah(item.vendor_payable_unit)}
          </div>
          <div style="font-size: 0.68rem; color: var(--text-muted);">per pasang</div>
        </td>
        <td style="text-align: right; white-space: nowrap;">
          <span style="font-weight: 800; font-size: 0.98rem; color: #059669;">
            ${formatRupiah(item.total_vendor_payable)}
          </span>
        </td>
        <td style="text-align: center; white-space: nowrap;">
          ${isCollectedByVendor ? `
            <span style="display: inline-flex; align-items: center; gap: 4px; background: #EFF6FF; color: #1D4ED8; border: 1px solid #BFDBFE; padding: 3px 8px; border-radius: 5px; font-size: 0.74rem; font-weight: 700;" title="Pembeli membayar langsung ke vendor; komisi CrocsCircle dipotong saat setoran">
              <i class="fa-solid fa-hand-holding-dollar"></i> Uang diterima vendor
            </span>` : isPaid ? `
            <span style="display: inline-flex; align-items: center; gap: 4px; background: #ECFDF5; color: #059669; border: 1px solid #A7F3D0; padding: 3px 8px; border-radius: 5px; font-size: 0.74rem; font-weight: 700;">
              <i class="fa-solid fa-check-double"></i> Sudah Disetor
            </span>
          ` : `
            <span style="display: inline-flex; align-items: center; gap: 4px; background: #FFFBEB; color: #D97706; border: 1px solid #FDE68A; padding: 3px 8px; border-radius: 5px; font-size: 0.74rem; font-weight: 700;">
              <i class="fa-regular fa-clock"></i> Belum Disetor
            </span>
          `}
        </td>
      </tr>
    `;
  }).join('');
}

let soldSearchTimer = null;
window.onFilterSoldItems = function() {
  clearTimeout(soldSearchTimer);
  soldSearchTimer = setTimeout(() => {
    applySoldItemFilters();
  }, 200);
};

window.resetSoldFilters = function() {
  const searchEl = document.getElementById("filterSoldSearch");
  const statusEl = document.getElementById("filterSoldStatus");
  const negoEl = document.getElementById("filterSoldNego");
  if (searchEl) searchEl.value = "";
  if (statusEl) statusEl.value = "ALL";
  if (negoEl) negoEl.value = "ALL";
  applySoldItemFilters();
};

function applySoldItemFilters() {
  const all = FIN_STATE.soldConsignmentItems || [];
  const q = (document.getElementById("filterSoldSearch")?.value || "").trim().toLowerCase();
  const statusFilter = document.getElementById("filterSoldStatus")?.value || "ALL";
  const negoFilter = document.getElementById("filterSoldNego")?.value || "ALL";

  const filtered = all.filter(it => {
    if (q) {
      const matchText = [
        it.sales_id, it.product_name, it.variant_id, it.sku,
        it.color, it.size, it.customer_name
      ].join(" ").toLowerCase();
      if (!matchText.includes(q)) return false;
    }

    const isPaid = it.settlement_status === "PAID" || Number(it.vendor_remaining_payable) === 0;
    if (statusFilter === "UNPAID" && isPaid) return false;
    if (statusFilter === "PAID" && !(isPaid && it.settlement_status !== "COLLECTED_BY_VENDOR")) return false;
    if (statusFilter === "COLLECTED" && it.settlement_status !== "COLLECTED_BY_VENDOR") return false;

    const normalPrice = Number(it.normal_price) || 0;
    const sellingPrice = Number(it.selling_price) || 0;
    const isNego = it.is_negotiated || (normalPrice > 0 && sellingPrice < normalPrice);
    if (negoFilter === "NEGOTIATED" && !isNego) return false;
    if (negoFilter === "NORMAL" && isNego) return false;

    return true;
  });

  renderSoldConsignmentItems(filtered);
}

function renderSnapshots(snapshots) {
  const tableBody = document.getElementById("clsSnapshotsTableBody");
  if (!snapshots || snapshots.length === 0) {
    tableBody.innerHTML = `<tr><td colspan="8" style="text-align: center; color: var(--text-muted); padding: 1.5rem;">Belum ada riwayat snapshot penutupan buku untuk periode ini.</td></tr>`;
  } else {
    tableBody.innerHTML = snapshots.map(s => `
      <tr>
        <td><code>${s.closing_id}</code></td>
        <td><strong>V${s.closing_version}</strong></td>
        <td>${formatDateIndo(s.closing_date)}</td>
        <td>${formatRupiah(s.total_revenue)}</td>
        <td>${formatRupiah(s.total_hpp)}</td>
        <td style="font-weight: 700; color: #059669;">${formatRupiah(s.net_profit)}</td>
        <td>
          <span class="status-badge ${s.snapshot_status === 'ACTIVE' ? 'badge-reconciled' : 'badge-reopened'}">
            ${s.snapshot_status}
          </span>
        </td>
        <td>${s.closed_by || 'OWNER'}</td>
      </tr>
    `).join('');
  }
}

// Modal Triggers & Actions
function openOpeningCashModal() {
  document.getElementById("modalOpeningCash").style.display = "flex";
}

function openClosePeriodModal() {
  const prev = FIN_STATE.previewData;
  // income_statement.net_profit lives at preview.income_statement.net_profit
  const net = prev ? (prev.income_statement ? prev.income_statement.net_profit : 0) : 0;
  const periodLabel = prev ? (prev.period_id || `PER-${FIN_STATE.currentYear}-${FIN_STATE.currentMonth < 10 ? '0' + FIN_STATE.currentMonth : FIN_STATE.currentMonth}`) : `PER-${FIN_STATE.currentYear}-${FIN_STATE.currentMonth < 10 ? '0' + FIN_STATE.currentMonth : FIN_STATE.currentMonth}`;
  document.getElementById("modalCloseSummaryText").innerText = 
    `Periode: ${periodLabel} | Laba Bersih yang akan dialokasikan: ${formatRupiah(net)}`;
  document.getElementById("modalClosePeriod").style.display = "flex";
}

function openReopenModal() {
  document.getElementById("modalReopenPeriod").style.display = "flex";
}

function openWithdrawModal() {
  document.getElementById("modalWithdraw").style.display = "flex";
}

function closeModal(modalId) {
  document.getElementById(modalId).style.display = "none";
}

async function submitOpeningCash() {
  const payload = {
    opening_date: document.getElementById("openCashDate").value,
    cash_in_hand: parseFloat(document.getElementById("openCashTunai").value) || 0,
    bank_balance: parseFloat(document.getElementById("openCashBank").value) || 0,
    ewallet_balance: parseFloat(document.getElementById("openCashEwallet").value) || 0,
    source_evidence: document.getElementById("openCashEvidence").value,
    notes: "Saldo awal kas diverifikasi Owner via Web Portal"
  };

  try {
    const res = await fetch('/api/finance/opening-cash', {
      method: "POST",
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${FIN_STATE.token}`
      },
      body: JSON.stringify(payload)
    });
    const result = await res.json();
    if (!result.success) throw new Error(result.error || "Gagal verifikasi saldo awal.");

    alert("Saldo awal kas berhasil diverifikasi Owner!");
    closeModal("modalOpeningCash");
    await loadAllFinancialData();
  } catch (err) {
    alert("Error: " + err.message);
  }
}

async function submitClosePeriod() {
  const pending = ledgerPendingText();
  if (pending && !confirm("Masih ada yang belum beres:\n\n" + pending + "\n\nTetap tutup buku? (Talangan / pegangan owner otomatis ikut dihitung dengan bagian laba owner. Milik admin / pegawai tetap tercatat sampai diganti / disetor.)")) return;
  const notes = document.getElementById("closeNotes").value || "Tutup buku bulanan disetujui Owner";
  try {
    const res = await fetch('/api/closing/close-period', {
      method: "POST",
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${FIN_STATE.token}`
      },
      body: JSON.stringify({
        month: FIN_STATE.currentMonth,
        year: FIN_STATE.currentYear,
        notes: notes
      })
    });
    const result = await res.json();
    if (!result.success) throw new Error(result.error || "Gagal melakukan tutup buku.");

    alert("Tutup buku periode berhasil dieksekusi!");
    closeModal("modalClosePeriod");
    await loadAllFinancialData();
  } catch (err) {
    alert("Error Tutup Buku: " + err.message);
  }
}

async function submitReopenPeriod() {
  const reason = document.getElementById("reopenReason").value;
  if (!reason || reason.trim().length < 5) {
    alert("Alasan reopen wajib diisi minimal 5 karakter untuk audit trail.");
    return;
  }
  const periodId = `PER-${FIN_STATE.currentYear}-${FIN_STATE.currentMonth < 10 ? '0' + FIN_STATE.currentMonth : FIN_STATE.currentMonth}`;

  try {
    const res = await fetch('/api/closing/reopen-period', {
      method: "POST",
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${FIN_STATE.token}`
      },
      body: JSON.stringify({
        period_id: periodId,
        reason: reason
      })
    });
    const result = await res.json();
    if (!result.success) throw new Error(result.error || "Gagal reopen periode.");

    alert("Periode berhasil di-reopen! Versi penutupan dinaikkan ke V" + (result.new_version || 2));
    closeModal("modalReopenPeriod");
    await loadAllFinancialData();
  } catch (err) {
    alert("Error Reopen: " + err.message);
  }
}

async function submitWithdraw() {
  const fundType = document.getElementById("withdrawFundType").value;
  const amount = parseFloat(document.getElementById("withdrawAmount").value) || 0;
  const notes = document.getElementById("withdrawNotes").value || "Penarikan kas";

  if (amount <= 0) {
    alert("Nominal penarikan harus lebih besar dari Rp0.");
    return;
  }

  try {
    const res = await fetch('/api/closing/fund-withdrawal', {
      method: "POST",
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${FIN_STATE.token}`
      },
      body: JSON.stringify({
        fund_type: fundType,
        amount: amount,
        notes: notes
      })
    });
    const result = await res.json();
    if (!result.success) throw new Error(result.error || "Gagal mencatat penarikan.");

    alert(`Penarikan ${formatRupiah(amount)} berhasil dicatat! Sisa saldo: ${formatRupiah(result.remaining_balance)}`);
    closeModal("modalWithdraw");
    await loadAllFinancialData();
  } catch (err) {
    alert("Error Penarikan: " + err.message);
  }
}

// Settlement Modal & Submission
window.openSettlementModal = async function() {
  document.getElementById("settlementMaxAmount").value = "";
  document.getElementById("settlementBankRef").value = "";
  document.getElementById("settlementNotes").value = "";

  // Dynamically populate vendor list from API
  try {
    const res = await fetch('/api/reports/vendor-reconciliation', {
      headers: { 'Authorization': `Bearer ${FIN_STATE.token}` }
    });
    const data = await res.json();
    if (data.success && data.vendors && data.vendors.length > 0) {
      const sel = document.getElementById("settlementVendorSelect");
      // API returns [{ vendor: {...}, consignment_summary: {...}, ... }]
      const consign = data.vendors.filter(vendorHasConsignment);
      sel.innerHTML = (consign.length ? consign : data.vendors).map(v => {
        const vInfo = v.vendor || v;
        return `<option value="${vInfo.vendor_id}">${vInfo.vendor_name || vInfo.vendor_id} — Titip jual</option>`;
      }).join('');
      if (FIN_STATE.selectedVendorId && consign.some(v => v.vendor.vendor_id === FIN_STATE.selectedVendorId)) sel.value = FIN_STATE.selectedVendorId;
    }
  } catch (e) {
    // Keep existing static option as fallback
  }

  document.getElementById("modalSettlement").style.display = "flex";
};

async function submitSettlement() {
  const vendorId = document.getElementById("settlementVendorSelect").value;
  const maxNetStr = document.getElementById("settlementMaxAmount").value.trim();
  const paymentMethod = document.getElementById("settlementPaymentMethod").value;
  const bankRef = document.getElementById("settlementBankRef").value.trim();
  const notes = document.getElementById("settlementNotes").value.trim();

  const payload = {
    vendor_id: vendorId,
    payment_method: paymentMethod,
    bank_reference: bankRef || "TRF-" + Date.now(),
    notes: notes
  };
  if (maxNetStr && !isNaN(Number(maxNetStr)) && Number(maxNetStr) > 0) {
    payload.max_net_transfer = Number(maxNetStr);
  }

  const btn = document.getElementById("submitSettlementBtn");
  btn.disabled = true;

  try {
    const res = await fetch('/api/vendors/settlement', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${FIN_STATE.token}`
      },
      body: JSON.stringify(payload)
    });
    const result = await res.json();
    if (!result.success) throw new Error(result.error || "Gagal mengeksekusi settlement.");

    alert(`Settlement ID ${result.settlementId || result.settlement_id} berhasil diproses!\nTotal Transfer Bersih: ${formatRupiah(result.total_net_payout)}\nItem Terselesaikan: ${result.settled_items_count} transaksi.`);
    closeModal("modalSettlement");
    await loadAllFinancialData();
  } catch (err) {
    alert("Gagal settlement vendor: " + err.message);
  } finally {
    btn.disabled = false;
  }
}

window.handleLogout = async function() {
  if (!confirm("Apakah Anda yakin ingin keluar dari Portal Admin?")) return;
  try {
    if (FIN_STATE.token) {
      await fetch("/api/logout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: FIN_STATE.token })
      });
    }
  } catch (e) {
  } finally {
    sessionStorage.removeItem("crocscircle_admin_token");
    window.location.href = "login.html";
  }
};

// ============================================================
// MODAL SPREADSHEET & EXCEL EXPORT
// ============================================================
window.openSpreadsheetModal = function() {
  const savedUrl = localStorage.getItem('crocscircle_spreadsheet_url') || '';
  const input = document.getElementById('spreadsheetUrlInput');
  if (input) input.value = savedUrl;
  document.getElementById('modalSpreadsheet').style.display = 'flex';
};

window.saveSpreadsheetUrlOnly = function() {
  const url = (document.getElementById('spreadsheetUrlInput')?.value || '').trim();
  if (url) {
    localStorage.setItem('crocscircle_spreadsheet_url', url);
    alert('✅ Link Google Sheets berhasil disimpan.');
  } else {
    alert('Masukkan URL Google Sheets terlebih dahulu.');
  }
};

window.saveAndOpenSpreadsheet = function() {
  const url = (document.getElementById('spreadsheetUrlInput')?.value || '').trim();
  if (!url) {
    alert('Silakan tempelkan link URL Google Sheets database Anda.');
    return;
  }
  localStorage.setItem('crocscircle_spreadsheet_url', url);
  window.open(url, '_blank');
  closeModal('modalSpreadsheet');
};

window.downloadFinancialExcel = function() {
  const monthNames = ['', 'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
  const monthLabel = monthNames[FIN_STATE.currentMonth] || `Bulan_${FIN_STATE.currentMonth}`;
  const yearLabel = FIN_STATE.currentYear;

  // Retrieve current report figures
  const rev = (FIN_STATE.incomeReport && FIN_STATE.incomeReport.revenue_breakdown) || {};
  const exp = (FIN_STATE.incomeReport && FIN_STATE.incomeReport.expenses_breakdown) || {};
  const hpp = (FIN_STATE.incomeReport && FIN_STATE.incomeReport.hpp_breakdown) || {};
  const pnl = FIN_STATE.incomeReport || {};
  const cash = FIN_STATE.cashFlowReport || {};
  const soldItems = FIN_STATE.soldConsignmentItems || [];

  let csvContent = `\uFEFF`; // UTF-8 BOM for Microsoft Excel compatibility

  // 1. Header
  csvContent += `LAPORAN KEUANGAN & PEMBUKUAN CROCSCIRCLE.ID\n`;
  csvContent += `Periode;${monthLabel} ${yearLabel}\n`;
  csvContent += `Tanggal Export;${new Date().toLocaleString('id-ID')}\n\n`;

  // 2. Laba Rugi
  csvContent += `=== LAPORAN LABA RUGI (P&L) ===\n`;
  csvContent += `Komponen Akuntansi;Nominal (Rp)\n`;
  csvContent += `Penjualan Retail Stok Sendiri;${rev.own_sales_omzet || 0}\n`;
  csvContent += `Insentif / Laba Jual Titip Jual (Dzaki);${rev.consignment_incentive_omzet || 0}\n`;
  csvContent += `Pre-Order (PO) Lunas Diakui;${rev.po_recognized_omzet || 0}\n`;
  csvContent += `TOTAL OMZET RESMI;${rev.total_omzet || 0}\n`;
  csvContent += `Total HPP FIFO Terakui;${hpp.total_hpp || 0}\n`;
  csvContent += `LABA KOTOR (GROSS PROFIT);${pnl.gross_profit || 0}\n`;
  csvContent += `Beban Operasional Usaha;${exp.operational_expenses || 0}\n`;
  csvContent += `LABA BERSIH BERJALAN;${pnl.net_profit || 0}\n\n`;

  // 3. Arus Kas
  csvContent += `=== LAPORAN ARUS KAS (CASH FLOW) ===\n`;
  csvContent += `Komponen Kas;Nominal (Rp)\n`;
  csvContent += `Saldo Awal Kas;${cash.beginning_cash || 0}\n`;
  csvContent += `Total Kas Masuk (Customer Receipts);${(cash.cash_inflows && cash.cash_inflows.total_cash_inflow) || 0}\n`;
  csvContent += `Total Kas Keluar (Disbursements);${(cash.cash_outflows && cash.cash_outflows.total_cash_outflow) || 0}\n`;
  csvContent += `Net Cash Flow Periode Ini;${cash.net_cash_flow || 0}\n`;
  csvContent += `SALDO AKHIR KAS BERJALAN;${cash.ending_cash || 0}\n\n`;

  // 4. Rincian Barang Titip Jual
  csvContent += `=== RINCIAN PENJUALAN BARANG TITIP JUAL (DZAKI) ===\n`;
  csvContent += `ID Penjualan;Tanggal;Produk;Varian;SKU;Qty;Harga Normal;Harga Laku Kasir;Status Nego;Laba Toko;Hak Bersih Partner;Total Setor;Status Setoran\n`;

  if (soldItems.length > 0) {
    soldItems.forEach(it => {
      const isNego = it.is_negotiated ? 'NEGO' : 'NORMAL';
      const variantStr = [it.color, it.size ? `Size ${it.size}` : ''].filter(Boolean).join(' ');
      csvContent += `${it.sales_id};${it.transaction_date || ''};"${it.product_name || ''}";"${variantStr}";${it.sku || it.variant_id};${it.quantity || 1};${it.normal_price || 0};${it.selling_price || 0};${isNego};${it.crocs_incentive_unit || 0};${it.vendor_payable_unit || 0};${it.total_vendor_payable || 0};${it.settlement_status || 'UNPAID'}\n`;
    });
  } else {
    csvContent += `Belum ada transaksi titip jual pada periode ini.;;;;;;;;;;;;\n`;
  }

  // Trigger download as CSV blob
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `Laporan_Keuangan_CrocsCircle_${monthLabel}_${yearLabel}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
};

// ---------------------------------------------------------------------------
// KAS MASUK / KELUAR LAIN (Setoran modal, pendapatan lain, penarikan modal, komisi vendor)
// ---------------------------------------------------------------------------
const OTHER_CASH_LABELS = {
  SETORAN_MODAL: "Setoran Modal",
  PENDAPATAN_LAIN: "Pendapatan Lain",
  PENDAPATAN_NON_OPERASIONAL: "Bunga Bank / Non-operasional",
  PENARIKAN_MODAL: "Penarikan Modal",
  TERIMA_KLAIM_VENDOR: "Terima Komisi Vendor",
  TALANGAN_PEGAWAI: "Talangan admin / pegawai",
  GANTI_TALANGAN_PEGAWAI: "Ganti talangan admin / pegawai",
  UANG_DIPEGANG_PEGAWAI: "Uang dipegang admin / pegawai",
  SETOR_UANG_DIPEGANG: "Setoran uang yang dipegang"
};

function otherCashEscape(s) {
  return String(s === undefined || s === null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

async function loadOtherCash() {
  const tbody = document.getElementById("otherCashTableBody");
  if (!tbody) return;
  const dateEl = document.getElementById("otherCashDate");
  const m = FIN_STATE.currentMonth || "";
  const y = FIN_STATE.currentYear || "";
  if (dateEl && !dateEl.value) {
    const d = new Date();
    dateEl.value = d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  }
  try {
    const res = await fetch(`/api/finance/other-cash?month=${encodeURIComponent(m)}&year=${encodeURIComponent(y)}`, {
      headers: { "Authorization": `Bearer ${FIN_STATE.token}` }
    });
    const data = await res.json();
    if (!data.success) { tbody.innerHTML = `<tr><td colspan="6" style="text-align:center; color: var(--text-muted);">${otherCashEscape(data.error || "Hanya Owner")}</td></tr>`; return; }
    const rows = data.transactions || [];
    if (rows.length === 0) { tbody.innerHTML = `<tr><td colspan="6" style="text-align:center; color: var(--text-muted);">Belum ada transaksi bulan ini.</td></tr>`; return; }
    tbody.innerHTML = rows.map(t => {
      const isVoid = String(t.status).toUpperCase() === "VOID";
      const date = String(t.tx_date || "").slice(0, 10);
      return `<tr style="${isVoid ? "opacity:0.5; text-decoration: line-through;" : ""}">
        <td>${otherCashEscape(date)}</td>
        <td>${otherCashEscape(OTHER_CASH_LABELS[t.tx_type] || t.tx_type)}</td>
        <td>${otherCashEscape(t.description)}</td>
        <td style="text-align:right; font-weight:700;">${formatRupiah(t.amount)}</td>
        <td>${isVoid ? "BATAL" : "AKTIF"}</td>
        <td>${!isVoid && t.tx_type !== "TERIMA_KLAIM_VENDOR" ? `<button class="btn btn-outline" style="font-size:0.7rem; padding:1px 6px;" onclick="voidOtherCash('${otherCashEscape(t.cash_tx_id)}')">Batalkan</button>` : ""}</td>
      </tr>`;
    }).join("");
  } catch (e) {
    tbody.innerHTML = `<tr><td colspan="6" style="text-align:center; color:#DC2626;">Gagal memuat: ${otherCashEscape(e.message)}</td></tr>`;
  }
}

async function submitOtherCash() {
  const type = document.getElementById("otherCashType").value;
  const amount = Number(document.getElementById("otherCashAmount").value);
  const txDate = document.getElementById("otherCashDate").value;
  const description = document.getElementById("otherCashDesc").value.trim();
  const vendorId = document.getElementById("otherCashVendor").value.trim();
  if (!Number.isInteger(amount) || amount <= 0) return alert("Nominal harus rupiah bulat lebih dari 0.");
  if (!txDate) return alert("Tanggal wajib diisi.");
  if (type === "TERIMA_KLAIM_VENDOR" && !vendorId) return alert("Isi Vendor ID untuk penerimaan komisi/klaim vendor.");
  const btn = document.getElementById("otherCashBtn");
  btn.disabled = true;
  try {
    const res = await fetch("/api/finance/other-cash", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Authorization": `Bearer ${FIN_STATE.token}` },
      body: JSON.stringify({ tx_type: type, amount: amount, tx_date: txDate, description: description, vendor_id: vendorId || undefined })
    });
    const result = await res.json();
    if (!result.success) throw new Error(result.error);
    document.getElementById("otherCashAmount").value = "";
    document.getElementById("otherCashDesc").value = "";
    await loadAllFinancialData();
  } catch (e) {
    alert("Gagal mencatat: " + e.message);
  } finally {
    btn.disabled = false;
  }
}

async function voidOtherCash(id) {
  const reason = prompt("Alasan pembatalan transaksi kas (min. 5 karakter):");
  if (!reason) return;
  try {
    const res = await fetch("/api/finance/other-cash/void", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Authorization": `Bearer ${FIN_STATE.token}` },
      body: JSON.stringify({ cash_tx_id: id, reason: reason })
    });
    const result = await res.json();
    if (!result.success) throw new Error(result.error);
    await loadAllFinancialData();
  } catch (e) {
    alert("Gagal membatalkan: " + e.message);
  }
}


// =====================================================================
// RINGKASAN BULANAN (susunan sama dengan tab bulanan di sheet perusahaan)
// =====================================================================
const MS_MONTHS = ["", "Januari", "Februari", "Maret", "April", "Mei", "Juni", "Juli", "Agustus", "September", "Oktober", "November", "Desember"];
// Palet kategorikal tervalidasi (urutan tetap): biru, oranye, aqua, kuning, magenta, hijau, ungu
const MS_SERIES = ["#257de0", "#f47230", "#00b894", "#f2a600", "#ee7fac", "#008a17", "#6a4ce2"];

function msEsc(s) { return String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); }

function msPill(status) {
  const map = {
    DIBAYAR: ["ok", "✔ Dibayar"], SEBAGIAN: ["part", "◐ Sebagian"], BELUM_DIBAYAR: ["no", "✖ Belum dibayar"],
    DISISIHKAN: ["ok", "✔ Disisihkan"], BELUM_TUTUP_BUKU: ["est", "Perkiraan"], TIDAK_ADA: ["est", "—"]
  };
  const p = map[status] || ["est", status];
  return `<span class="ms-pill ${p[0]}">${p[1]}</span>`;
}

function renderMonthlySummary(d) {
  document.getElementById("msMonthLabel").innerText = MS_MONTHS[d.month] + " " + d.year;
  const badge = document.getElementById("msStatusBadge");
  badge.innerText = d.is_closed ? "Sudah tutup buku" : "Periode berjalan";
  badge.style.background = d.is_closed ? "#DCFCE7" : "#FEF3C7";
  badge.style.color = d.is_closed ? "#166534" : "#92400E";

  const pct = d.percentages || {};
  const p1 = pct.owner1 !== undefined ? pct.owner1 : pct.owner1_percentage;
  const p2 = pct.owner2 !== undefined ? pct.owner2 : pct.owner2_percentage;
  const pe = pct.emergency !== undefined ? pct.emergency : pct.emergency_percentage;
  const remainPct = 100 - (Number(p1) || 0) - (Number(p2) || 0);
  const emOfRemain = remainPct > 0 ? Math.round((Number(pe) || 0) / remainPct * 1000) / 10 : 0;
  const row = (label, val, cls, extra) => `<tr class="${cls || ""}"><td>${label}</td><td class="v">${formatRupiah(val)}</td><td>${extra || ""}</td></tr>`;
  const sub = (label, val) => `<tr class="ms-sub"><td>${label}</td><td class="v">${formatRupiah(val)}</td><td></td></tr>`;
  let html = "";
  html += row("Total Omzet Offline", d.omzet_offline);
  if (d.omzet_offline_consignment) {
    html += sub("barang milik sendiri", d.omzet_offline_owned);
    html += sub("barang titipan dijual toko (harga jual)", d.omzet_offline_consignment);
    if (d.hpp_consignment_vendor_share) html += sub("↳ komisi toko dari barang titipan (yang jadi laba)", d.omzet_offline_consignment - d.hpp_consignment_vendor_share);
  }
  html += row(d.po_recognition === "SETTLEMENT" ? "Total Omzet PO Lunas" : "Total Omzet PO (lunas & diserahkan)", d.omzet_po);
  if (d.other_income) html += row("Pendapatan lain", d.other_income);
  html += row("TOTAL OMZET", d.total_omzet, "ms-strong");
  html += row("Total HPP Produk Terjual", d.total_hpp);
  if (d.hpp_consignment_vendor_share) html += sub("termasuk hak vendor barang titipan (disetor ke vendor, bukan laba)", d.hpp_consignment_vendor_share);
  if (d.po_estimated_hpp) html += sub(`termasuk perkiraan modal ${d.po_estimated_hpp_count} PO yang barangnya belum diserahkan`, d.po_estimated_hpp);
  if (d.po_hpp_true_up) html += sub("koreksi modal PO yang lunas bulan lalu, barangnya baru datang (modal asli − perkiraan)", d.po_hpp_true_up);
  html += row("Laba Kotor", d.gross_profit);
  html += row("Total Pengeluaran Operasional", d.operational_expenses);
  html += row("LABA BERSIH", d.net_profit, "ms-strong");
  if (d.loss_carryforward_applied) html += row("Dipakai menutup rugi sebelumnya", d.loss_carryforward_applied);
  // Bulan yang sudah tutup buku memakai nominal saat tutup buku (mis. dari sheet). Koreksi laba sesudahnya masuk Laba ditahan,
  // sehingga persentase hitungan ulang bisa jadi 19,84% — tampilkan persentase kesepakatan, bukan angka pecahan itu.
  const fixedClose = d.is_closed && [p1, p2].some(p => Math.abs(Number(p) - Math.round(Number(p))) > 0.001);
  const pLabel = p => fixedClose ? Math.round(Number(p)) + "% laba saat tutup buku" : p + "%";
  html += row(`Gaji ${msEsc(d.owner1.name)} (${pLabel(p1)})`, d.owner1.amount, "", msPill(d.owner1.payment.status));
  html += row(`Gaji ${msEsc(d.owner2.name)} (${pLabel(p2)})`, d.owner2.amount, "", msPill(d.owner2.payment.status));
  html += row("SISA KEUNTUNGAN", d.remaining_profit, "ms-strong");
  html += row(`Dana Darurat (${fixedClose ? Math.round(emOfRemain) + "% dari sisa saat tutup buku" : emOfRemain + "% dari sisa"})`, d.emergency.amount, "", msPill(d.emergency.status));
  html += row("Laba ditahan (modal usaha)", d.retained);
  if (fixedClose) html += `<tr class="ms-sub"><td colspan="3">Gaji &amp; dana darurat memakai angka saat tutup buku. Koreksi laba sesudahnya masuk ke Laba ditahan; gaji tidak berubah.</td></tr>`;
  document.getElementById("msTableBody").innerHTML = html;

  // Bagan: total omzet = HPP + biaya operasional + pembagian laba (bila laba > 0)
  const parts = [
    ["HPP", d.total_hpp], ["Biaya operasional", d.operational_expenses],
    ["Gaji " + d.owner1.name, d.owner1.amount], ["Gaji " + d.owner2.name, d.owner2.amount],
    ["Dana darurat", d.emergency.amount], ["Laba ditahan", d.retained]
  ];
  if (d.loss_carryforward_applied) parts.push(["Tutup rugi sebelumnya", d.loss_carryforward_applied]);
  const bar = document.getElementById("msBar"), legend = document.getElementById("msLegend");
  const sum = parts.reduce((a, p) => a + Math.max(0, p[1]), 0);
  if (d.net_profit < 0 || sum <= 0) {
    bar.innerHTML = ""; bar.style.display = "none";
    legend.innerHTML = `<div style="grid-column: 1/-1; color: #991B1B;">${d.total_omzet > 0 ? "Bulan ini rugi " + formatRupiah(-d.net_profit) + ": HPP + biaya melebihi omzet, tidak ada pembagian laba." : "Belum ada omzet di bulan ini."}</div>`;
  } else {
    bar.style.display = "flex";
    bar.innerHTML = parts.map((p, i) => p[1] > 0 ? `<div style="flex: ${p[1]} 1 0; background: ${MS_SERIES[i]};" data-tip="${msEsc(p[0])}: ${formatRupiah(p[1])} (${(p[1] / sum * 100).toFixed(1)}% dari omzet)"></div>` : "").join("");
    legend.innerHTML = parts.map((p, i) => p[1] > 0 ? `<div><span class="sw" style="background: ${MS_SERIES[i]};"></span>${msEsc(p[0])} <span class="lv">${formatRupiah(p[1])} · ${(p[1] / sum * 100).toFixed(1)}%</span></div>` : "").join("");
  }
  document.getElementById("msChartSub").innerText = d.is_closed
    ? "HPP + biaya operasional + pembagian laba = total omzet"
    : "HPP + biaya operasional + perkiraan pembagian laba = total omzet";

  const nr = d.non_routine || {};
  const notes = [];
  if (nr.aset_expenses) notes.push("Belanja aset / non-rutin " + formatRupiah(nr.aset_expenses));
  if (nr.modal_expenses) notes.push("Beban ke modal " + formatRupiah(nr.modal_expenses));
  if (nr.non_operational_income) notes.push("Pendapatan non-operasional (bunga bank) " + formatRupiah(nr.non_operational_income));
  if (d.vendor_collected && d.vendor_collected.sales) notes.push("Barang titipan dijual & uangnya diterima vendor sendiri " + formatRupiah(d.vendor_collected.sales) + " (dicatat terpisah)");
  const basisLabel = { MODAL: "HPP = modal saja (insentif & ongkir di arus kas)", MODAL_INSENTIF: "HPP = modal + insentif", FULL: "HPP = modal + insentif + ongkir" }[d.hpp_cost_basis] || "";
  const poLabel = d.po_recognition === "SETTLEMENT" ? "Omzet PO saat lunas" : "Omzet PO saat lunas & diserahkan";
  notes.push("Aturan aktif: " + basisLabel + " · " + poLabel + " (ubah di Pengaturan)");
  const last = notes.pop();
  document.getElementById("msNonRoutine").innerHTML = (notes.length
    ? "<strong>Di luar laba bulanan</strong> (tetap tercatat di arus kas / Balancing): " + notes.map(msEsc).join(" · ") + "<br>"
    : "") + "<span>" + msEsc(last) + "</span>";
}

(function initMsTooltip() {
  document.addEventListener("mousemove", e => {
    const tip = document.getElementById("msTooltip");
    if (!tip) return;
    const t = e.target && e.target.closest ? e.target.closest("#msBar > div") : null;
    if (!t) { tip.hidden = true; return; }
    tip.textContent = t.getAttribute("data-tip");
    tip.hidden = false;
    tip.style.left = Math.min(window.innerWidth - tip.offsetWidth - 8, e.clientX + 12) + "px";
    tip.style.top = (e.clientY - 34) + "px";
  });
})();


// =====================================================================
// BALANCING (seperti Sheet Balancing perusahaan)
// =====================================================================
let BAL_STATE = null;
function renderBalancing(b) {
  BAL_STATE = b;
  document.getElementById("balAsOf").innerText = MS_MONTHS[b.as_of.month] + " " + b.as_of.year;
  const r = (l, v, cls) => `<tr class="${cls || ""}"><td>${l}</td><td class="v">${formatRupiah(v)}</td></tr>`;
  const ci = b.cash_in, co = b.cash_out;
  let inn = r("<strong>UANG MASUK</strong>", b.total_in, "ms-strong");
  if (b.beginning_cash) inn += r("Saldo awal pembukuan", b.beginning_cash);
  inn += r("Penjualan offline", ci.sales) + r("Pembayaran PO (DP & pelunasan)", ci.po) + r("Setoran modal owner", ci.capital) +
    r("Bunga bank & pendapatan lain", ci.other_income) + (ci.vendor_claims ? r("Komisi diterima dari vendor", ci.vendor_claims) : "");
  let out = r("<strong>UANG KELUAR</strong>", b.total_out, "ms-strong");
  out += r("Pembelian stok (modal + insentif + ongkir)", co.purchases) + (co.vendor_settlements ? r("Bayar hak vendor titipan", co.vendor_settlements) : "") +
    r("Biaya operasional", co.operational) + r("Aset / beban modal", co.non_routine) + r("Gaji owner (penarikan)", co.owner_withdrawals) +
    (co.capital_withdrawn ? r("Penarikan modal", co.capital_withdrawn) : "") + (co.refunds ? r("Refund pelanggan", co.refunds) : "");
  document.getElementById("balInBody").innerHTML = inn;
  document.getElementById("balOutBody").innerHTML = out;
  document.getElementById("balSummaryBody").innerHTML =
    r("SALDO BUKU (masuk − keluar)", b.book_balance, "ms-strong") +
    r("Dana darurat yang sudah disisihkan", b.emergency_fund_set_aside) +
    r("Seharusnya ada di rekening operasional", b.operating_account_balance, "ms-strong");
  const saved = localStorage.getItem("crocscircle_bank_check");
  const inp = document.getElementById("balBankInput");
  if (saved && inp && !inp.value) inp.value = saved;
  renderBalancingDiff();
}
function renderBalancingDiff() {
  const inp = document.getElementById("balBankInput"), el = document.getElementById("balDiff");
  if (!inp || !el || !BAL_STATE) return;
  if (inp.value === "") { el.innerText = ""; return; }
  localStorage.setItem("crocscircle_bank_check", inp.value);
  const diff = Number(inp.value) - BAL_STATE.operating_account_balance;
  el.style.color = diff === 0 ? "#166534" : "#991B1B";
  el.innerText = diff === 0 ? "✔ Cocok dengan rekening" : (diff < 0 ? "✖ Rekening kurang " : "✖ Rekening lebih ") + formatRupiah(Math.abs(diff)) + " — cek uang tunai yang belum disetor / transaksi yang belum dicatat";
}

// ---------------------------------------------------------------------------
// RINGKASAN MUDAH: alur keuangan dalam bahasa sehari-hari
// ---------------------------------------------------------------------------
function escOv(v) { return String(v === null || v === undefined ? "" : v).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); }
const OV_MONTHS = ["Januari", "Februari", "Maret", "April", "Mei", "Juni", "Juli", "Agustus", "September", "Oktober", "November", "Desember"];

function ovRows(items, emptyText) {
  if (!items.length) return '<tr><td style="color:var(--text-muted);">' + emptyText + '</td><td></td></tr>';
  return items.map(x => '<tr><td>' + escOv(x.label) + '</td><td>' + formatRupiah(x.amount) + '</td></tr>').join("");
}

function renderOverview(d) {
  const bulan = OV_MONTHS[d.month - 1] + " " + d.year;
  const c = d.cash, p = d.profit, sp = d.split;
  const net = c.total_in - c.total_out;

  // 3. komposisi laba: omzet → modal barang → biaya → laba
  const omzet = Math.max(1, p.omzet);
  const pct = v => Math.max(0, Math.round(v / omzet * 1000) / 10);
  const profitBar = p.net >= 0
    ? '<div class="ov-bar" role="img" aria-label="Komposisi omzet"><span style="width:' + pct(p.hpp) + '%;background:#94A3B8;"></span><span style="width:' + pct(p.operational) + '%;background:#F59E0B;"></span><span style="width:' + pct(p.net) + '%;background:#059669;"></span></div>' +
      '<div class="ov-legend"><span><i style="background:#94A3B8;"></i>Modal barang ' + pct(p.hpp) + '%</span><span><i style="background:#F59E0B;"></i>Biaya operasional ' + pct(p.operational) + '%</span><span><i style="background:#059669;"></i>Laba bersih ' + pct(p.net) + '%</span></div>'
    : '';

  // 4. bagi hasil
  const statusTag = st => st === "DIBAYAR" ? '<span class="ov-tag ov-ok">sudah diambil</span>' : st === "SEBAGIAN" ? '<span class="ov-tag ov-warn">baru sebagian</span>' : st === "BELUM_DIBAYAR" ? '<span class="ov-tag ov-warn">belum diambil</span>' : st === "BELUM_TUTUP_BUKU" ? '<span class="ov-tag" style="background:#E0F2FE;color:#075985;">perkiraan</span>' : '';

  // 5. hutang & piutang dikelompokkan per pihak
  const group = items => { const g = {}; items.forEach(x => { const k = x.who + "|" + x.note; (g[k] = g[k] || { who: x.who, note: x.note, amount: 0, n: 0 }).amount += x.amount; g[k].n++; }); return Object.values(g).sort((a, b) => b.amount - a.amount); };
  const debtRows = group(d.debts.items).map(x => '<tr><td><b>' + escOv(x.who) + '</b><div style="font-size:0.72rem;color:var(--text-muted);">' + escOv(x.note) + (x.n > 1 ? ' (' + x.n + ' transaksi)' : '') + '</div></td><td>' + formatRupiah(x.amount) + '</td></tr>').join("");
  const recRows = group(d.receivables.items).map(x => '<tr><td><b>' + escOv(x.who) + '</b><div style="font-size:0.72rem;color:var(--text-muted);">' + escOv(x.note) + '</div></td><td>' + formatRupiah(x.amount) + '</td></tr>').join("");

  // 6. posisi owner
  const ownerBoxes = d.owners.map(o => {
    const b = o.balance;
    const txt = b < 0 ? "Pernah mengambil " + formatRupiah(-b) + " uang/barang perusahaan lebih dulu. Ditutup dengan transfer balik ke rekening, atau otomatis dipotong dari bagian laba " + escOv(o.name) + " saat tutup buku."
      : b > 0 ? "Jatah laba yang sudah dibagi tapi belum diambil." : "Jatah laba sudah diambil semua.";
    const btn = b < 0 ? '<button onclick="recordOwnerRepaymentPrompt(\'' + o.key + '\',' + (-b) + ',\'' + escOv(o.name) + '\')" style="margin-top:0.5rem;background:#0F766E;color:white;border:none;padding:0.35rem 0.7rem;border-radius:6px;font-size:0.74rem;font-weight:700;cursor:pointer;"><i class="fa-solid fa-money-bill-transfer"></i> Catat transfer balik ke rekening</button>' : '';
    return '<div class="ov-box"><div class="lbl">' + escOv(o.name) + '</div><div class="val" style="color:' + (b < 0 ? '#B91C1C' : b > 0 ? '#047857' : 'var(--text-main)') + ';">' + (b < 0 ? "− " + formatRupiah(-b) : formatRupiah(b)) + '</div><div class="sub">' + txt + '</div>' + btn + '</div>';
  }).join("");
  const retained = (d.funds_now && d.funds_now.LABA_DITAHAN) || 0;
  const lt = d.lifetime || { months: [], totals: {} };
  const lmName = h => OV_MONTHS[h.month - 1].slice(0, 3) + " " + h.year + (h.is_closed ? "" : " *");
  const ltRows = lt.months.map(h => '<tr><td>' + lmName(h) + '</td><td>' + formatRupiah(h.omzet) + '</td><td>' + formatRupiah(h.hpp) + '</td><td>' + formatRupiah(h.operational) + '</td><td style="color:' + (h.net >= 0 ? '#047857' : '#B91C1C') + ';">' + formatRupiah(h.net) + '</td><td>' + formatRupiah(h.owner1 + h.owner2) + '</td></tr>').join("");
  const T = lt.totals;
  const firstM = lt.months[0], lastM = lt.months[lt.months.length - 1];
  const ltRange = firstM ? OV_MONTHS[firstM.month - 1] + " " + firstM.year + " – " + OV_MONTHS[lastM.month - 1] + " " + lastM.year : bulan;

  document.getElementById("ovBody").innerHTML = `
    <div class="ov-step"><div class="ov-num">1</div><div class="ov-col">
      <div class="ov-title">Uang kita di rekening (akhir ${bulan})</div>
      <div class="ov-lead">Totalnya harus sama dengan saldo di aplikasi bank. Kantong Dana Darurat dipisah supaya tidak terpakai untuk operasional.</div>
      <div class="ov-eq">
        <div class="chip">Kantong utama<b>${formatRupiah(c.main_pocket)}</b></div><span class="op">+</span>
        <div class="chip">Kantong Dana Darurat<b>${formatRupiah(c.emergency_pocket)}</b></div><span class="op">=</span>
        <div class="chip" style="background:#ECFDF5;border-color:#A7F3D0;">Total uang perusahaan<b style="color:#047857;">${formatRupiah(c.ending)}</b></div>
      </div>
    </div></div>

    <div class="ov-step"><div class="ov-num">2</div><div class="ov-col">
      <div class="ov-title">Uang masuk & keluar selama ${bulan}</div>
      <div class="ov-lead">Awal bulan ada <b>${formatRupiah(c.beginning)}</b>. Masuk <b style="color:#047857;">${formatRupiah(c.total_in)}</b>, keluar <b style="color:#B91C1C;">${formatRupiah(c.total_out)}</b>, jadi saldo ${net >= 0 ? "bertambah" : "berkurang"} <b>${formatRupiah(Math.abs(net))}</b> dan sisa akhir bulan <b>${formatRupiah(c.ending)}</b>.</div>
      <div class="ov-grid">
        <div class="ov-box"><div class="lbl" style="color:#047857;"><i class="fa-solid fa-arrow-down"></i> Uang masuk dari</div><table class="ov-list">${ovRows(c.inflows, "Tidak ada uang masuk")}<tr class="total"><td>Total masuk</td><td style="color:#047857;">${formatRupiah(c.total_in)}</td></tr></table></div>
        <div class="ov-box"><div class="lbl" style="color:#B91C1C;"><i class="fa-solid fa-arrow-up"></i> Uang keluar untuk</div><table class="ov-list">${ovRows(c.outflows, "Tidak ada uang keluar")}<tr class="total"><td>Total keluar</td><td style="color:#B91C1C;">${formatRupiah(c.total_out)}</td></tr></table></div>
      </div>
      <div class="ov-lead" style="margin-top:0.5rem;"><i class="fa-solid fa-circle-info"></i> Uang masuk ≠ untung. Contoh: DP Pre-Order sudah masuk rekening, tapi baru dihitung untung setelah lunas & barangnya diserahkan. Bayar faktur supplier juga uang keluar, tapi baru jadi "modal barang" saat barangnya laku.</div>
    </div></div>

    <div class="ov-step"><div class="ov-num">3</div><div class="ov-col">
      <div class="ov-title">Untung bulan ${bulan}</div>
      <div class="ov-lead">Dari semua barang yang <b>laku</b> bulan ini: harga jual dikurangi modal barangnya, lalu dikurangi biaya operasional.</div>
      <div class="ov-eq">
        <div class="chip">Penjualan (omzet)<b>${formatRupiah(p.omzet)}</b></div><span class="op">−</span>
        <div class="chip">Modal barang yang laku<b>${formatRupiah(p.hpp)}</b></div><span class="op">−</span>
        <div class="chip">Biaya operasional<b>${formatRupiah(p.operational)}</b></div><span class="op">=</span>
        <div class="chip" style="background:${p.net >= 0 ? '#ECFDF5' : '#FEF2F2'};border-color:${p.net >= 0 ? '#A7F3D0' : '#FECACA'};">Laba bersih<b style="color:${p.net >= 0 ? '#047857' : '#B91C1C'};">${formatRupiah(p.net)}</b></div>
      </div>
      ${profitBar}
      <div class="ov-lead" style="margin-top:0.35rem;">Omzet terdiri dari jualan langsung ${formatRupiah(p.omzet_offline)} + Pre-Order yang selesai ${formatRupiah(p.omzet_po)}${p.other_income ? " + pendapatan lain " + formatRupiah(p.other_income) : ""}.</div>
    </div></div>

    <div class="ov-step"><div class="ov-num">4</div><div class="ov-col">
      <div class="ov-title">Laba dibagi ke mana? ${sp.is_final ? '<span class="ov-tag ov-ok">sudah tutup buku, angka final</span>' : '<span class="ov-tag" style="background:#E0F2FE;color:#075985;">belum tutup buku, masih perkiraan</span>'}</div>
      <div class="ov-lead">${sp.is_final ? "Bulan ini sudah ditutup. Pembagian di bawah sudah resmi dan tidak berubah lagi." : "Angka ini bisa berubah sampai bulan ditutup (tab Tutup Buku)."}</div>
      <div class="ov-grid">
        <div class="ov-box"><div class="lbl">Gaji ${escOv(sp.owner1.name)}</div><div class="val">${formatRupiah(sp.owner1.amount)}</div><div class="sub">${statusTag(sp.owner1.status)}</div></div>
        <div class="ov-box"><div class="lbl">Gaji ${escOv(sp.owner2.name)}</div><div class="val">${formatRupiah(sp.owner2.amount)}</div><div class="sub">${statusTag(sp.owner2.status)}</div></div>
        <div class="ov-box"><div class="lbl">Ke kantong Dana Darurat</div><div class="val">${formatRupiah(sp.emergency)}</div><div class="sub">Dipindah ke kantong terpisah</div></div>
        <div class="ov-box"><div class="lbl">Tetap di perusahaan</div><div class="val">${formatRupiah(sp.retained)}</div><div class="sub">Modal putar untuk belanja stok berikutnya</div></div>
      </div>
    </div></div>

    <div class="ov-step"><div class="ov-num">5</div><div class="ov-col">
      <div class="ov-title">Yang masih harus kita bayar & kita tagih (posisi hari ini)</div>
      <div class="ov-lead">Sebagian uang di rekening sebenarnya milik orang lain (hutang), dan ada uang kita yang masih di tangan orang lain (piutang).</div>
      <div class="ov-grid">
        <div class="ov-box"><div class="lbl" style="color:#B91C1C;">Kita masih berhutang</div><div class="val" style="color:#B91C1C;">${formatRupiah(d.debts.total)}</div><table class="ov-list" style="margin-top:0.4rem;">${debtRows || '<tr><td style="color:var(--text-muted);">Tidak ada hutang 🎉</td><td></td></tr>'}</table></div>
        <div class="ov-box"><div class="lbl" style="color:#047857;">Orang lain masih berhutang ke kita</div><div class="val" style="color:#047857;">${formatRupiah(d.receivables.total)}</div><table class="ov-list" style="margin-top:0.4rem;">${recRows || '<tr><td style="color:var(--text-muted);">Tidak ada tagihan</td><td></td></tr>'}</table></div>
      </div>
      <div class="ov-eq" style="margin-top:0.75rem;">
        <div class="chip">Uang di rekening<b>${formatRupiah(c.ending)}</b></div><span class="op">−</span>
        <div class="chip">Hutang<b>${formatRupiah(d.debts.total)}</b></div><span class="op">+</span>
        <div class="chip">Piutang<b>${formatRupiah(d.receivables.total)}</b></div><span class="op">=</span>
        <div class="chip" style="background:#F0F9FF;border-color:#BAE6FD;">Uang yang benar-benar milik perusahaan<b style="color:#0369A1;">${formatRupiah(c.ending - d.debts.total + d.receivables.total)}</b></div>
      </div>
      <div class="ov-lead" style="margin-top:0.35rem;">Belum termasuk nilai sepatu yang masih di gudang (lihat Produk & Stok).</div>
    </div></div>

    <div class="ov-step"><div class="ov-num">★</div><div class="ov-col">
      <div class="ov-title">Sejak awal berdiri (${ltRange})</div>
      <div class="ov-lead">Total semua bulan, dari bulan pertama usaha sampai bulan yang dipilih di atas.</div>
      <div class="ov-grid">
        <div class="ov-box"><div class="lbl">Total omzet</div><div class="val" style="color:var(--primary);">${formatRupiah(T.omzet)}</div><div class="sub">Jualan langsung ${formatRupiah(T.omzet_offline)} + Pre-Order ${formatRupiah(T.omzet_po)}</div></div>
        <div class="ov-box"><div class="lbl">Total laba bersih</div><div class="val" style="color:#047857;">${formatRupiah(T.net)}</div><div class="sub">Sesudah modal barang & biaya operasional</div></div>
        <div class="ov-box"><div class="lbl">Total gaji owner</div><div class="val">${formatRupiah(T.owner1 + T.owner2)}</div><div class="sub">Hafiz ${formatRupiah(T.owner1)} · Harits ${formatRupiah(T.owner2)}</div></div>
        <div class="ov-box"><div class="lbl">Total ke Dana Darurat</div><div class="val">${formatRupiah(T.emergency)}</div><div class="sub">Sisanya ${formatRupiah(T.retained)} tetap di perusahaan</div></div>
      </div>
      <div class="ov-box" style="margin-top:0.75rem;overflow-x:auto;">
        <table class="ov-list multi"><tr style="font-size:0.72rem;color:var(--text-muted);font-weight:700;"><td>Bulan</td><td>Omzet</td><td>Modal barang</td><td>Biaya</td><td>Laba bersih</td><td>Gaji 2 owner</td></tr>
        ${ltRows}
        <tr class="total"><td>Total</td><td>${formatRupiah(T.omzet)}</td><td>${formatRupiah(T.hpp)}</td><td>${formatRupiah(T.operational)}</td><td style="color:#047857;">${formatRupiah(T.net)}</td><td>${formatRupiah(T.owner1 + T.owner2)}</td></tr></table>
        <div style="font-size:0.7rem;color:var(--text-muted);margin-top:0.35rem;">* belum tutup buku, angka gaji masih perkiraan</div>
      </div>
    </div></div>

    <div class="ov-step"><div class="ov-num">6</div><div class="ov-col">
      <div class="ov-title">Posisi masing-masing owner & dana cadangan</div>
      <div class="ov-lead">Minus artinya owner pernah memakai uang/barang perusahaan lebih dulu. Ini bukan hutang baru: otomatis dipotong dari bagian laba berikutnya.</div>
      <div class="ov-grid">${ownerBoxes}
        <div class="ov-box"><div class="lbl">Laba ditahan (total)</div><div class="val">${formatRupiah(retained)}</div><div class="sub">Akumulasi laba yang dibiarkan di perusahaan sejak awal</div></div>
      </div>
    </div></div>
  `;
}

async function recordOwnerRepaymentPrompt(fundType, owed, name) {
  const raw = prompt("Berapa yang ditransfer " + name + " ke rekening perusahaan? (maks " + formatRupiah(owed) + ")", String(owed));
  if (raw === null) return;
  const amount = parseInt(String(raw).replace(/[^0-9]/g, ""), 10);
  if (!(amount > 0)) return alert("Nominal tidak valid.");
  try {
    const res = await fetch("/api/closing/owner-repayment", { method: "POST", headers: { "Content-Type": "application/json", "Authorization": `Bearer ${FIN_STATE.token}` },
      body: JSON.stringify({ fund_type: fundType, amount: amount, notes: name + " mentransfer balik uang perusahaan ke rekening" }) });
    const data = await res.json();
    if (!data.success) throw new Error(data.error || "Gagal mencatat");
    alert("Tercatat. Sisa minus " + name + ": " + formatRupiah(data.remaining_owed));
    loadAllFinancialData();
  } catch (e) { alert(e.message); }
}

// Pakai Dana Darurat untuk biaya yang SUDAH dicatat di menu Pengeluaran (hanya mengurangi saldo kantong DD, kas keluar tidak dihitung dua kali)
async function useEmergencyFundPrompt() {
  const ok = confirm("Pakai Dana Darurat\n\n1) Pastikan biayanya SUDAH dicatat di menu Pengeluaran (kalau belum, lebih mudah: catat di Pengeluaran lalu centang \"Dibayar pakai Dana Darurat\").\n2) Langkah ini hanya mengurangi saldo Dana Darurat — uang keluarnya sudah dihitung dari catatan biaya.\n\nLanjut?");
  if (!ok) return;
  const raw = prompt("Berapa Dana Darurat yang dipakai? (Rp)");
  if (raw === null) return;
  const amount = parseInt(String(raw).replace(/[^0-9]/g, ""), 10);
  if (!(amount > 0)) return alert("Nominal tidak valid.");
  const notes = prompt("Dipakai untuk apa?", "") || "Pemakaian dana darurat";
  try {
    const res = await fetch("/api/closing/emergency-usage", { method: "POST", headers: { "Content-Type": "application/json", "Authorization": `Bearer ${FIN_STATE.token}` },
      body: JSON.stringify({ amount: amount, notes: notes }) });
    const data = await res.json();
    if (!data.success) throw new Error(data.error || "Gagal mencatat");
    alert("Tercatat. Sisa Dana Darurat: " + formatRupiah(data.remaining_balance));
    loadAllFinancialData();
  } catch (e) { alert(e.message); }
}

// Bunga bank / uang yang masuk langsung ke kantong Dana Darurat
async function recordEmergencyIncomePrompt() {
  const raw = prompt("Uang yang masuk langsung ke kantong Dana Darurat (mis. bunga bulanan), Rp:");
  if (raw === null) return;
  const amount = parseInt(String(raw).replace(/[^0-9]/g, ""), 10);
  if (!(amount > 0)) return alert("Nominal tidak valid.");
  const notes = prompt("Keterangan:", "Bunga kantong Dana Darurat") || "Bunga kantong Dana Darurat";
  try {
    const res = await fetch("/api/closing/emergency-income", { method: "POST", headers: { "Content-Type": "application/json", "Authorization": `Bearer ${FIN_STATE.token}` },
      body: JSON.stringify({ amount: amount, notes: notes }) });
    const data = await res.json();
    if (!data.success) throw new Error(data.error || "Gagal mencatat");
    alert("Tercatat. Saldo Dana Darurat bertambah " + formatRupiah(amount) + ".");
    loadAllFinancialData();
  } catch (e) { alert(e.message); }
}

// ===== Talangan & uang yang dipegang =====
const OWNER_NAME = { OWNER_1: "Hafiz", OWNER_2: "Harits" };
function ledgerPendingText() {
  const L = FIN_STATE.ledger; if (!L) return "";
  const lines = [];
  ["OWNER_1", "OWNER_2"].forEach(f => {
    const o = L.owners && L.owners[f]; if (!o) return;
    if (o.talangan_open > 0) lines.push("• Perusahaan belum mengganti talangan " + OWNER_NAME[f] + " " + formatRupiah(o.talangan_open));
    if (o.balance < 0) lines.push("• " + OWNER_NAME[f] + " masih memegang uang perusahaan " + formatRupiah(-o.balance));
  });
  ((L.people && L.people.people) || []).forEach(p => {
    if (p.company_owes > 0) lines.push("• Perusahaan belum mengganti talangan " + p.name + " " + formatRupiah(p.company_owes));
    if (p.person_holds > 0) lines.push("• " + p.name + " masih memegang uang perusahaan " + formatRupiah(p.person_holds));
  });
  return lines.join("\n");
}
async function loadOwnerLedger() {
  try {
    const res = await fetch("/api/closing/owner-ledger", { headers: { "Authorization": `Bearer ${FIN_STATE.token}` } });
    const data = await res.json();
    if (!data.success) return;
    FIN_STATE.ledger = data;
    renderOwnerLedger(data);
  } catch (e) { /* tidak fatal */ }
}
function renderOwnerLedger(data) {
  const esc = otherCashEscape;
  // Perjelas kotak jatah owner: bedakan talangan dari jatah laba
  [["OWNER_1", "subOwner1"], ["OWNER_2", "subOwner2"]].forEach(([f, id]) => {
    const o = data.owners[f]; const el = document.getElementById(id);
    if (!o || !el) return;
    if (o.talangan_open > 0 && o.balance > 0) {
      const jatah = Math.max(0, o.balance - o.talangan_open);
      el.innerText = "Talangan belum diganti " + formatRupiah(Math.min(o.talangan_open, o.balance)) + (jatah > 0 ? " + jatah laba " + formatRupiah(jatah) : "");
    }
  });
  const own = document.getElementById("ledgerOwners");
  if (own) own.innerHTML = ["OWNER_1", "OWNER_2"].map(f => {
    const o = data.owners[f] || { balance: 0, talangan_open: 0, recent: [] };
    const status = [];
    if (o.talangan_open > 0) status.push('<div style="color:#1D4ED8;font-weight:700;">Perusahaan masih harus mengganti talangan ' + formatRupiah(o.talangan_open) + '</div>');
    if (o.balance < 0) status.push('<div style="color:#B91C1C;font-weight:700;">Masih memegang uang perusahaan ' + formatRupiah(-o.balance) + '</div>');
    if (!status.length) status.push('<div style="color:#15803D;font-weight:700;">Beres, tidak ada talangan / pegangan</div>');
    const recent = (o.recent || []).slice(0, 5).map(t => '<div style="display:flex;justify-content:space-between;gap:0.5rem;font-size:0.72rem;border-top:1px dashed var(--border);padding:3px 0;"><span>' + formatDateShort(t.date) + ' · ' + esc(t.label) + (t.notes ? ' — <span style="color:var(--text-muted);">' + esc(String(t.notes).slice(0, 60)) + '</span>' : '') + '</span><b style="white-space:nowrap;color:' + (t.amount < 0 ? '#B91C1C' : '#15803D') + ';">' + (t.amount > 0 ? '+' : '') + formatRupiah(t.amount) + '</b></div>').join('');
    return '<div style="border:1px solid var(--border);border-radius:10px;padding:0.75rem;">' +
      '<div style="display:flex;justify-content:space-between;align-items:center;gap:0.35rem;flex-wrap:wrap;"><b>' + OWNER_NAME[f] + '</b><span style="display:flex;gap:0.35rem;flex-wrap:wrap;">' +
      '<button class="btn btn-sm btn-outline" onclick="recordOwnerLoanPrompt(\'' + f + '\')" title="Owner pinjam uang perusahaan"><i class="fa-solid fa-hand-holding-dollar"></i> Catat pinjaman</button>' +
      (o.talangan_open > 0 ? '<button class="btn btn-sm btn-primary" onclick="reimburseOwnerTalanganPrompt(\'' + f + '\',' + o.talangan_open + ')"><i class="fa-solid fa-money-bill-transfer"></i> Ganti talangan</button>' : '') +
      (o.balance < 0 ? '<button class="btn btn-sm btn-outline" onclick="recordOwnerRepaymentPrompt(\'' + f + '\',' + (-o.balance) + ',\'' + OWNER_NAME[f] + '\')">Catat transfer balik</button>' : '') +
      '</span></div><div style="font-size:0.8rem;margin:0.35rem 0;">' + status.join('') + '</div>' +
      (recent ? '<div style="margin-top:0.35rem;"><div style="font-size:0.7rem;color:var(--text-muted);text-transform:uppercase;">Riwayat terakhir</div>' + recent + '</div>' : '') + '</div>';
  }).join('');
  const ppl = document.getElementById("ledgerPeople");
  const list = (data.people && data.people.people) || [];
  if (ppl) ppl.innerHTML = '<div style="font-size:0.78rem;font-weight:700;margin-bottom:0.35rem;">Admin / pegawai</div>' + (list.length
    ? '<table class="data-table" style="width:100%;"><thead><tr><th style="text-align:left;">Nama</th><th style="text-align:right;">Perusahaan harus mengganti</th><th style="text-align:right;">Masih memegang uang perusahaan</th><th style="text-align:center;">Aksi</th></tr></thead><tbody>' +
      list.map(p => '<tr><td><b>' + esc(p.name) + '</b><div style="font-size:0.7rem;color:var(--text-muted);">' + esc((p.items[0] || {}).description || '') + '</div></td>' +
        '<td style="text-align:right;">' + (p.company_owes > 0 ? formatRupiah(p.company_owes) : '-') + '</td>' +
        '<td style="text-align:right;">' + (p.person_holds > 0 ? formatRupiah(p.person_holds) : '-') + '</td><td style="text-align:center;white-space:nowrap;">' +
        (p.company_owes > 0 ? '<button class="btn btn-sm btn-primary" onclick="personCashPrompt(\'GANTI_TALANGAN_PEGAWAI\',\'' + esc(p.name).replace(/'/g, '') + '\',' + p.company_owes + ')">Ganti talangan</button> ' : '') +
        (p.person_holds > 0 ? '<button class="btn btn-sm btn-outline" onclick="personCashPrompt(\'SETOR_UANG_DIPEGANG\',\'' + esc(p.name).replace(/'/g, '') + '\',' + p.person_holds + ')">Catat setoran</button>' : '') + '</td></tr>').join('') + '</tbody></table>'
    : '<div style="font-size:0.78rem;color:var(--text-muted);">Tidak ada talangan / uang yang dipegang admin atau pegawai.</div>');
}
function formatDateShort(d) { const x = new Date(d); return isNaN(x.getTime()) ? "-" : x.toLocaleDateString("id-ID", { day: "numeric", month: "short" }); }
async function recordOwnerLoanPrompt(fundType) {
  const raw = prompt(OWNER_NAME[fundType] + " pinjam uang perusahaan (sudah ditransfer dari rekening ke " + OWNER_NAME[fundType] + "). Nominal (Rp):");
  if (raw === null) return;
  const amount = parseInt(String(raw).replace(/[^0-9]/g, ""), 10);
  if (!(amount > 0)) return alert("Nominal tidak valid.");
  const why = prompt("Keperluan pinjaman:", "") || "-";
  try {
    const res = await fetch("/api/closing/owner-loan", { method: "POST", headers: { "Content-Type": "application/json", "Authorization": `Bearer ${FIN_STATE.token}` },
      body: JSON.stringify({ fund_type: fundType, amount: amount, notes: why }) });
    const data = await res.json();
    if (!data.success) throw new Error(data.error || "Gagal mencatat");
    alert("Tercatat. Nanti dilunasi dengan transfer balik ke rekening (tombol Catat transfer balik), atau otomatis terpotong bagian laba " + OWNER_NAME[fundType] + " saat tutup buku.");
    loadAllFinancialData();
  } catch (e) { alert(e.message); }
}

async function reimburseOwnerTalanganPrompt(fundType, open) {
  const raw = prompt("Perusahaan sudah transfer ganti talangan ke " + OWNER_NAME[fundType] + "? Isi nominal yang ditransfer (maks " + formatRupiah(open) + "):", String(open));
  if (raw === null) return;
  const amount = parseInt(String(raw).replace(/[^0-9]/g, ""), 10);
  if (!(amount > 0)) return alert("Nominal tidak valid.");
  try {
    const res = await fetch("/api/closing/talangan-reimburse", { method: "POST", headers: { "Content-Type": "application/json", "Authorization": `Bearer ${FIN_STATE.token}` },
      body: JSON.stringify({ fund_type: fundType, amount: amount, notes: "Ganti talangan " + OWNER_NAME[fundType] + " (transfer dari rekening)" }) });
    const data = await res.json();
    if (!data.success) throw new Error(data.error || "Gagal mencatat");
    alert("Tercatat. Sisa talangan " + OWNER_NAME[fundType] + " yang belum diganti: " + formatRupiah(data.remaining_open));
    loadAllFinancialData();
  } catch (e) { alert(e.message); }
}
async function personCashPrompt(type, name, open) {
  const q = type === "GANTI_TALANGAN_PEGAWAI" ? "Nominal ganti talangan yang ditransfer ke " + name : "Nominal yang disetor " + name + " ke rekening";
  const raw = prompt(q + (open ? " (maks " + formatRupiah(open) + ")" : "") + ":", open ? String(open) : "");
  if (raw === null) return;
  const amount = parseInt(String(raw).replace(/[^0-9]/g, ""), 10);
  if (!(amount > 0)) return alert("Nominal tidak valid.");
  try {
    const res = await fetch("/api/finance/other-cash", { method: "POST", headers: { "Content-Type": "application/json", "Authorization": `Bearer ${FIN_STATE.token}` },
      body: JSON.stringify({ tx_type: type, amount: amount, reference: name, description: OTHER_CASH_LABELS[type] + " — " + name }) });
    const data = await res.json();
    if (!data.success) throw new Error(data.error || "Gagal mencatat");
    loadAllFinancialData();
  } catch (e) { alert(e.message); }
}
async function recordStaffHoldPrompt() {
  const name = prompt("Siapa admin / pegawai yang meminjam / memegang uang perusahaan? (mis. pinjam dulu, atau uang jualan yang belum disetor)");
  if (!name || !name.trim()) return;
  const raw = prompt("Berapa uang perusahaan yang dipegang " + name.trim() + "? (Rp)");
  if (raw === null) return;
  const amount = parseInt(String(raw).replace(/[^0-9]/g, ""), 10);
  if (!(amount > 0)) return alert("Nominal tidak valid.");
  const why = prompt("Keterangan (mis. Pinjam uang perusahaan / Uang jualan belum disetor):", "Pinjam uang perusahaan") || "Pinjam uang perusahaan";
  try {
    const res = await fetch("/api/finance/other-cash", { method: "POST", headers: { "Content-Type": "application/json", "Authorization": `Bearer ${FIN_STATE.token}` },
      body: JSON.stringify({ tx_type: "UANG_DIPEGANG_PEGAWAI", amount: amount, reference: name.trim(), description: why + " — " + name.trim() }) });
    const data = await res.json();
    if (!data.success) throw new Error(data.error || "Gagal mencatat");
    loadAllFinancialData();
  } catch (e) { alert(e.message); }
}
