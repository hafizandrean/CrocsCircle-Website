// CrocsCircle.ID — Pre-Order (PO) Frontend Controller (Vanilla JS)
// Version: 1.0.0 (Phase 3D - Sub-Modul 2: Manajemen Pre-Order)

const PO_STATE = {
  token: null,
  user: null,
  variants: [],
  orders: [],
  currentPo: null,
  prospects: [],
  tab: "ALL",
  convertingProspectId: null,
  searchDebounceTimer: null
};

// Helper: Format Rupiah
function formatRupiah(num) {
  if (num === null || num === undefined || isNaN(num)) return "Rp0";
  return new Intl.NumberFormat("id-ID", {
    style: "currency",
    currency: "IDR",
    minimumFractionDigits: 0
  }).format(num);
}

// Helper: Format Date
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

// Helper: Generate UUID for Idempotency
function generateUUID() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return crypto.randomUUID();
  }
  return 'po-' + Date.now() + '-' + Math.random().toString(36).substring(2, 9);
}

// Helper: Sanitize Phone for WhatsApp
function sanitizeWaPhone(phone) {
  if (!phone) return "";
  let cleaned = String(phone).replace(/\D/g, "");
  if (cleaned.startsWith("0")) {
    cleaned = "62" + cleaned.substring(1);
  }
  return cleaned;
}

// ---------------------------------------------------------------------------
// 1. INITIALIZATION & SESSION GUARD
// ---------------------------------------------------------------------------
document.addEventListener("DOMContentLoaded", async () => {
  const urlParams = new URLSearchParams(window.location.search);
  const devToken = urlParams.get("token");
  if (devToken) {
    sessionStorage.setItem("crocscircle_admin_token", devToken);
  }

  const token = sessionStorage.getItem("crocscircle_admin_token");
  if (!token) {
    window.location.href = "login.html";
    return;
  }

  PO_STATE.token = token;

  try {
    const sessionRes = await fetch('/api/session', {
      headers: { 'Authorization': `Bearer ${token}` }
    });
    const sessionData = await sessionRes.json();

    if (!sessionData.success || !sessionData.user) {
      alert("Sesi Anda telah berakhir. Silakan masuk kembali.");
      sessionStorage.removeItem("crocscircle_admin_token");
      sessionStorage.removeItem("crocscircle_admin_user");
      window.location.href = "login.html";
      return;
    }

    PO_STATE.user = sessionData.user;
    renderUserProfile(sessionData.user);

    // Muat Varian Produk untuk Dropdown PO
    await loadVariantsForPO();

    // Muat Daftar PO
    await loadPOList();

    // Tampilkan Layout Utama
    document.getElementById("authLoadingOverlay").style.display = "none";
    document.getElementById("poMainLayout").style.display = "flex";

  } catch (err) {
    alert("Gagal memverifikasi autentikasi ke server: " + err.message);
    window.location.href = "login.html";
  }
});

// Render User Profile & RBAC UI
function renderUserProfile(user) {
  const fullNameEl = document.getElementById("userFullName");
  const roleBadgeEl = document.getElementById("userRoleBadge");
  const avatarEl = document.getElementById("userAvatar");
  const isOwner = user.role === "OWNER";

  fullNameEl.innerText = user.full_name || user.username;
  avatarEl.innerText = (user.full_name || user.username).charAt(0).toUpperCase();

  if (isOwner) {
    roleBadgeEl.innerHTML = `<span style="display:inline-flex; align-items:center; gap:0.25rem; font-weight:700; color:#166534;"><i class="fa-solid fa-crown" style="color:#EAB308;"></i> OWNER</span>`;
    document.querySelectorAll(".owner-only").forEach(el => el.style.display = "flex");
  } else {
    roleBadgeEl.innerHTML = `<span style="display:inline-flex; align-items:center; gap:0.25rem; font-weight:700; color:#0369A1;"><i class="fa-solid fa-user-gear"></i> ADMIN</span>`;
    document.querySelectorAll(".owner-only").forEach(el => el.style.display = "none");
  }
}

function handleLogout() {
  if (confirm("Apakah Anda yakin ingin keluar dari sistem?")) {
    sessionStorage.removeItem("crocscircle_admin_token");
    sessionStorage.removeItem("crocscircle_admin_user");
    window.location.href = "login.html";
  }
}

function showPlaceholder(moduleName) {
  alert(`Modul "${moduleName}" dijadwalkan pada milestone berikutnya sesuai Roadmap Implementasi CrocsCircle.ID.`);
}

// ---------------------------------------------------------------------------
// 2. LOAD VARIANTS FOR PO DROPDOWN
// ---------------------------------------------------------------------------
async function loadVariantsForPO() {
  const selectEl = document.getElementById("newPoVariantSelect");
  try {
    const res = await fetch('/api/pos/variants', {
      headers: { 'Authorization': `Bearer ${PO_STATE.token}` }
    });
    const data = await res.json();
    if (!data.success) throw new Error(data.error || "Gagal memuat varian produk");

    PO_STATE.variants = data.variants || [];
    selectEl.innerHTML = `<option value="">-- Pilih Varian Produk --</option>`;

    PO_STATE.variants.forEach(v => {
      const opt = document.createElement("option");
      opt.value = v.variant_id;
      opt.textContent = `[${v.sku}] ${v.product_name} - ${v.color} (${v.size}) — ${formatRupiah(v.catalog_price)}`;
      opt.dataset.price = v.catalog_price || 0;
      opt.dataset.sku = v.sku;
      opt.dataset.title = `${v.product_name} - ${v.color} (${v.size})`;
      selectEl.appendChild(opt);
    });
  } catch (err) {
    console.error("Error loading variants:", err);
  }
}

function handlePoVariantChange() {
  const selectEl = document.getElementById("newPoVariantSelect");
  const selectedOpt = selectEl.options[selectEl.selectedIndex];
  if (selectedOpt && selectedOpt.dataset.price) {
    const price = Number(selectedOpt.dataset.price) || 0;
    document.getElementById("newPoPrice").value = price;
  }
  calculatePoTotal();
}

function calculatePoTotal() {
  const qty = Number(document.getElementById("newPoQuantity").value) || 0;
  const price = Number(document.getElementById("newPoPrice").value) || 0;
  const total = qty * price;
  document.getElementById("newPoTotalOrderPreview").innerText = formatRupiah(total);
}

// ---------------------------------------------------------------------------
// 3. LOAD & RENDER PRE-ORDER LIST & METRICS
// ---------------------------------------------------------------------------
function handlePoSearch(val) {
  clearTimeout(PO_STATE.searchDebounceTimer);
  PO_STATE.searchDebounceTimer = setTimeout(() => {
    loadPOList();
  }, 350);
}

async function loadPOList() {
  const tableBody = document.getElementById("poTableBody");
  tableBody.innerHTML = `
    <tr>
      <td colspan="8" style="text-align: center; padding: 3rem; color: var(--text-muted);">
        <i class="fa-solid fa-spinner fa-spin" style="font-size: 1.8rem; color: var(--accent); margin-bottom: 0.5rem;"></i>
        <p>Memuat daftar pesanan Pre-Order...</p>
      </td>
    </tr>
  `;

  const search = document.getElementById("poSearchInput").value.trim();
  const paymentStatus = document.getElementById("filterPaymentStatus").value;
  const procurementStatus = document.getElementById("filterProcurementStatus").value;
  const fulfillmentStatus = document.getElementById("filterFulfillmentStatus").value;
  const startDate = document.getElementById("poStartDate").value;
  const endDate = document.getElementById("poEndDate").value;

  const params = new URLSearchParams();
  if (search) params.append("search", search);
  if (paymentStatus && paymentStatus !== "ALL") params.append("payment_status", paymentStatus);
  if (procurementStatus && procurementStatus !== "ALL") params.append("procurement_status", procurementStatus);
  if (fulfillmentStatus && fulfillmentStatus !== "ALL") params.append("fulfillment_status", fulfillmentStatus);
  if (startDate) params.append("startDate", startDate);
  if (endDate) params.append("endDate", endDate);

  try {
    const res = await fetch(`/api/po/list?${params.toString()}`, {
      headers: { 'Authorization': `Bearer ${PO_STATE.token}` }
    });
    const data = await res.json();
    if (!data.success) throw new Error(data.error || "Gagal mengambil data PO");

    PO_STATE.orders = data.pre_orders || data.data || [];
    await loadProspects();
    renderPOMetrics(PO_STATE.orders);
    if (!PO_STATE.tabFromHash) {
      PO_STATE.tabFromHash = true;
      const h = (location.hash || "").replace("#", "").toUpperCase();
      const map = { PROSPEK: "PROSPECT", SELESAI: "DONE", BERJALAN: "RUNNING", DP: "DP", BELUMBAYAR: "UNPAID" };
      if (map[h]) { setPoTab(map[h]); return; }
    }
    renderPoView();
  } catch (err) {
    tableBody.innerHTML = `
      <tr>
        <td colspan="8" style="text-align: center; padding: 2rem; color: var(--danger);">
          <i class="fa-solid fa-circle-exclamation" style="font-size: 1.5rem; margin-bottom: 0.5rem;"></i>
          <p>Terjadi kesalahan saat memuat data: ${err.message}</p>
        </td>
      </tr>
    `;
  }
}

// Kelompok status yang mudah dibaca: DONE (lunas & diserahkan), CANCEL, DP (bayar sebagian),
// UNPAID (belum bayar sama sekali), RUNNING = semua yang belum selesai & tidak batal.
function poGroup(po) {
  const isCancelled = po.fulfillment_status === "CANCELLED" || po.status === "CANCELLED";
  if (isCancelled) return "CANCEL";
  if (po.payment_status === "PAID" && po.fulfillment_status === "DELIVERED") return "DONE";
  if (po.payment_status === "PARTIAL") return "DP";
  return "UNPAID_OR_PAID_WAITING";
}
function poInTab(po, tab) {
  const g = poGroup(po);
  if (tab === "ALL") return true;
  if (tab === "DONE") return g === "DONE";
  if (tab === "CANCEL") return g === "CANCEL";
  if (tab === "RUNNING") return g !== "DONE" && g !== "CANCEL";
  if (tab === "DP") return g === "DP";
  if (tab === "UNPAID") return g !== "CANCEL" && po.payment_status === "UNPAID";
  return false;
}
// Catatan PO hasil impor: "Batch 3 · PJ: Hafiz | Group: POG-..." → tampilkan tanpa ID grup teknis
function poMetaText(po) {
  return String(po.notes || "").split("|").map(x => x.trim()).filter(x => x && !/^Group:/i.test(x)).join(" · ");
}

const PO_TAB_HINT = {
  ALL: "Semua pesanan Pre-Order yang pernah dicatat, terbaru di atas.",
  DONE: "Sudah lunas DAN sudah diserahkan ke pelanggan. Omzet & laba sudah masuk ke bulan selesainya.",
  RUNNING: "Belum selesai: masih menunggu pembayaran, menunggu barang dari supplier, atau belum diserahkan.",
  DP: "Pelanggan baru membayar sebagian (DP). Sisa tagihan ditagih saat barang siap.",
  UNPAID: "Sudah tercatat sebagai PO tapi belum ada pembayaran sama sekali.",
  CANCEL: "PO yang dibatalkan (beserta refund jika ada).",
  PROSPECT: "Calon pembeli dari sheet CRM. Belum bayar, jadi belum dihitung sebagai PO."
};

function setPoTab(tab) {
  PO_STATE.tab = tab;
  document.querySelectorAll("#poTabs .po-tab").forEach(b => b.classList.toggle("active", b.dataset.tab === tab));
  renderPoView();
}

function renderPoView() {
  const tab = PO_STATE.tab;
  document.getElementById("poTabHint").innerText = PO_TAB_HINT[tab] || "";
  ["ALL", "DONE", "RUNNING", "DP", "UNPAID", "CANCEL"].forEach(t => {
    const el = document.getElementById("tabCount" + t);
    if (el) el.innerText = PO_STATE.orders.filter(po => poInTab(po, t)).length;
  });
  const pc = document.getElementById("tabCountPROSPECT");
  if (pc) pc.innerText = PO_STATE.prospects.filter(p => p.stage === "BELUM_BAYAR" || p.stage === "TANYA").length;
  const isProspect = tab === "PROSPECT";
  document.getElementById("poTableWrap").style.display = isProspect ? "none" : "";
  document.getElementById("prospectWrap").style.display = isProspect ? "" : "none";
  if (isProspect) renderProspectTable(); else renderPOTable(PO_STATE.orders.filter(po => poInTab(po, tab)));
}

function renderPOMetrics(orders) {
  let doneCount = 0, doneValue = 0, activeCount = 0, heldAmount = 0, receivable = 0;
  let waitingPay = 0, waitingGoods = 0, waitingHandover = 0;
  const debtors = [];
  orders.forEach(po => {
    const g = poGroup(po);
    if (g === "CANCEL") return;
    const total = poTotal(po), paid = Number(po.total_paid) || 0, due = Math.max(0, total - paid);
    if (g === "DONE") { doneCount++; doneValue += total; return; }
    activeCount++;
    heldAmount += paid;
    if (due > 0) { receivable += due; debtors.push(po.customer_name); waitingPay++; }
    if (po.fulfillment_status !== "DELIVERED") {
      if (po.procurement_status === "RECEIVED") waitingHandover++; else waitingGoods++;
    }
  });
  const parts = [];
  if (waitingPay) parts.push(waitingPay + " menunggu bayar");
  if (waitingGoods) parts.push(waitingGoods + " menunggu barang");
  if (waitingHandover) parts.push(waitingHandover + " siap diserahkan");
  document.getElementById("metricDoneCount").innerText = doneCount + " pesanan";
  document.getElementById("metricDoneValue").innerText = formatRupiah(doneValue) + " sudah jadi omzet";
  document.getElementById("metricActivePOCount").innerText = activeCount + " pesanan";
  document.getElementById("metricActiveDetail").innerText = parts.join(" · ") || "tidak ada yang tertunda";
  document.getElementById("metricTotalDPAmount").innerText = formatRupiah(heldAmount);
  document.getElementById("metricReceivable").innerText = formatRupiah(receivable);
  const uniq = Array.from(new Set(debtors));
  document.getElementById("metricReceivableWho").innerText = uniq.length ? uniq.slice(0, 3).join(", ") + (uniq.length > 3 ? " +" + (uniq.length - 3) : "") : "semua sudah lunas";
  const open = PO_STATE.prospects.filter(p => p.stage === "BELUM_BAYAR" || p.stage === "TANYA");
  document.getElementById("metricProspectCount").innerText = open.length + " orang";
  const pick = open.filter(p => p.stage === "BELUM_BAYAR").length;
  document.getElementById("metricProspectDetail").innerText = pick + " sudah pilih barang · " + (open.length - pick) + " baru tanya";
}

// Progres 4 langkah: bayar → pesan supplier → tiba → diserahkan
function renderPoProgress(po) {
  const total = poTotal(po), paid = Number(po.total_paid) || 0;
  if (poGroup(po) === "CANCEL") return '<div class="po-steps"><i class="bad"></i><i class="bad"></i><i class="bad"></i><i class="bad"></i></div><div class="po-step-text" style="color:#991B1B;">Dibatalkan</div>';
  const delivered = po.fulfillment_status === "DELIVERED";
  const payCls = po.payment_status === "PAID" ? "on" : (paid > 0 ? "warn" : "");
  const ordered = delivered || ["ORDERED", "IN_TRANSIT", "RECEIVED"].indexOf(po.procurement_status) !== -1;
  const arrived = delivered || po.procurement_status === "RECEIVED";
  let text, sub;
  if (po.payment_status === "PAID" && delivered) { text = "Selesai"; sub = "Lunas & sudah diserahkan" + (po.fulfillment_date ? " " + formatDateIndo(po.fulfillment_date) : ""); }
  else if (delivered) { text = "Sudah diserahkan, belum lunas"; sub = "Sisa " + formatRupiah(Math.max(0, total - paid)) + " masih ditagih"; }
  else if (arrived) { text = "Barang sudah tiba"; sub = po.payment_status === "PAID" ? "Tinggal diserahkan" : "Tagih sisa lalu serahkan"; }
  else if (ordered) { text = po.procurement_status === "IN_TRANSIT" ? "Barang dalam pengiriman" : "Sudah dipesan ke supplier"; sub = "Menunggu barang tiba"; }
  else { text = paid > 0 ? "Sudah bayar, belum dipesan" : "Belum bayar"; sub = paid > 0 ? "Pesan ke supplier" : "Tunggu DP pelanggan"; }
  return '<div class="po-steps" title="Bayar · Pesan · Tiba · Diserahkan"><i class="' + payCls + '"></i><i class="' + (ordered ? "on" : "") + '"></i><i class="' + (arrived ? "on" : "") + '"></i><i class="' + (delivered ? "on" : "") + '"></i></div>' +
    '<div class="po-step-text">' + text + '</div><div class="po-step-sub">' + sub + '</div>';
}

async function loadProspects() {
  try {
    const res = await fetch("/api/po/prospects", { headers: { 'Authorization': `Bearer ${PO_STATE.token}` } });
    const data = await res.json();
    PO_STATE.prospects = data.success ? (data.prospects || []) : [];
  } catch (e) { PO_STATE.prospects = []; }
}

const STAGE_LABEL = { BELUM_BAYAR: "Sudah pilih barang, belum bayar", TANYA: "Baru tanya", JADI_PO: "Sudah jadi PO", BATAL: "Tidak jadi" };

function renderProspectTable() {
  const body = document.getElementById("prospectTableBody");
  const list = PO_STATE.prospects;
  if (!list.length) {
    body.innerHTML = '<tr><td colspan="7" style="text-align:center;padding:2.5rem;color:var(--text-muted);">Belum ada calon pembeli. Klik <b>Catat Calon Pembeli Baru</b> di atas.</td></tr>';
    return;
  }
  body.innerHTML = list.map(p => {
    const phone = sanitizeWaPhone(p.customer_contact);
    const open = p.stage === "BELUM_BAYAR" || p.stage === "TANYA";
    const produk = [p.product_text, p.color, p.size].filter(Boolean).map(escapeHtml).join(" · ") || '<span style="color:var(--text-muted);">belum memilih</span>';
    return `<tr style="border-bottom: 1px solid var(--border);${open ? "" : " opacity:0.6;"}">
      <td><div style="font-weight:700;">${escapeHtml(p.batch || "-")}</div><div class="po-meta">${p.chat_date ? formatDateIndo(p.chat_date) : "-"}</div></td>
      <td><div style="font-weight:700;">${escapeHtml(p.customer_name)}</div><div style="font-size:0.72rem;color:#0369A1;"><i class="fa-brands fa-whatsapp"></i> ${escapeHtml(p.customer_contact || "-")}</div></td>
      <td>${produk}${p.status_text ? '<div class="po-meta">Catatan CRM: ' + escapeHtml(p.status_text) + '</div>' : ''}</td>
      <td style="text-align:right;font-weight:700;">${Number(p.price) ? formatRupiah(Number(p.price)) : "-"}</td>
      <td><span class="stage-pill stage-${p.stage}">${STAGE_LABEL[p.stage] || p.stage}</span>${p.converted_po_id ? '<div class="po-meta">' + escapeHtml(p.converted_po_id) + '</div>' : ''}</td>
      <td>${escapeHtml(p.pj || "-")}</td>
      <td style="text-align:center;"><div style="display:flex;gap:4px;justify-content:center;flex-wrap:wrap;">
        ${phone ? `<a href="https://wa.me/${phone}" target="_blank" rel="noopener" title="Chat WhatsApp" style="background:#25D366;color:white;padding:4px 8px;border-radius:4px;font-size:0.72rem;"><i class="fa-brands fa-whatsapp"></i></a>` : ""}
        ${open ? `<button onclick="convertProspect('${p.prospect_id}')" title="Pelanggan sudah bayar: buat PO" style="background:#15803D;color:white;border:none;padding:4px 8px;border-radius:4px;font-size:0.72rem;cursor:pointer;"><i class="fa-solid fa-arrow-right"></i> Jadikan PO</button>
        <button onclick="setProspectStage('${p.prospect_id}','BATAL')" title="Tidak jadi beli" style="background:#F1F5F9;color:#991B1B;border:1px solid var(--border);padding:4px 8px;border-radius:4px;font-size:0.72rem;cursor:pointer;"><i class="fa-solid fa-xmark"></i></button>`
        : `<button onclick="setProspectStage('${p.prospect_id}','${p.price ? "BELUM_BAYAR" : "TANYA"}')" title="Kembalikan ke daftar calon pembeli" style="background:#F1F5F9;border:1px solid var(--border);padding:4px 8px;border-radius:4px;font-size:0.72rem;cursor:pointer;"><i class="fa-solid fa-rotate-left"></i></button>`}
      </div></td>
    </tr>`;
  }).join("");
}

async function setProspectStage(prospectId, stage, convertedPoId) {
  try {
    const res = await fetch("/api/po/prospect-stage", {
      method: "POST",
      headers: { "Content-Type": "application/json", 'Authorization': `Bearer ${PO_STATE.token}` },
      body: JSON.stringify({ prospect_id: prospectId, stage: stage, converted_po_id: convertedPoId || "" })
    });
    const data = await res.json();
    if (!data.success) throw new Error(data.error || "Gagal mengubah tahap prospek");
    await loadProspects();
    renderPOMetrics(PO_STATE.orders);
    renderPoView();
  } catch (err) { alert(err.message); }
}

function convertProspect(prospectId) {
  const p = PO_STATE.prospects.find(x => x.prospect_id === prospectId);
  if (!p) return;
  openCreatePOModal();
  PO_STATE.convertingProspectId = prospectId;
  document.getElementById("newPoCustomerName").value = p.customer_name || "";
  document.getElementById("newPoCustomerContact").value = p.customer_contact || "";
  if (Number(p.price)) document.getElementById("newPoPrice").value = Number(p.price);
  document.getElementById("newPoBatch").value = p.batch || "";
  document.getElementById("newPoPj").value = /hafiz/i.test(p.pj || "") ? "Hafiz" : /harits/i.test(p.pj || "") ? "Harits" : "";
  document.getElementById("newPoNotes").value = "Dari CRM: " + [p.product_text, p.color, p.size].filter(Boolean).join(" ");
  calculatePoTotal();
}

function renderPOTable(orders) {
  const tableBody = document.getElementById("poTableBody");
  if (!orders || orders.length === 0) {
    tableBody.innerHTML = `
      <tr>
        <td colspan="8" style="text-align: center; padding: 3rem; color: var(--text-muted);">
          <i class="fa-solid fa-folder-open" style="font-size: 2rem; margin-bottom: 0.5rem; color: #CBD5E1;"></i>
          <p>Belum ada data pesanan Pre-Order yang sesuai dengan filter.</p>
        </td>
      </tr>
    `;
    return;
  }

  tableBody.innerHTML = orders.map(po => {
    // Payment status badge
    let paymentBadge = `<span class="status-pill status-unpaid"><i class="fa-solid fa-clock"></i> BELUM BAYAR</span>`;
    if (po.payment_status === "PARTIAL") {
      paymentBadge = `<span class="status-pill status-partial"><i class="fa-solid fa-hand-holding-dollar"></i> DP (PARTIAL)</span>`;
    } else if (po.payment_status === "PAID") {
      paymentBadge = `<span class="status-pill status-paid"><i class="fa-solid fa-circle-check"></i> LUNAS (PAID)</span>`;
    } else if (po.payment_status === "REFUNDED" || po.payment_status === "PARTIAL_REFUNDED") {
      paymentBadge = `<span class="status-pill status-refunded"><i class="fa-solid fa-rotate-left"></i> REFUND</span>`;
    }

    // Procurement status badge
    let procBadge = `<span class="status-pill status-proc-not">BELUM DIPESAN</span>`;
    if (po.procurement_status === "ORDERED") {
      procBadge = `<span class="status-pill status-proc-ordered"><i class="fa-solid fa-cart-shopping"></i> DIPESAN</span>`;
    } else if (po.procurement_status === "IN_TRANSIT") {
      procBadge = `<span class="status-pill status-proc-ordered"><i class="fa-solid fa-truck-fast"></i> DIKIRIM</span>`;
    } else if (po.procurement_status === "RECEIVED") {
      procBadge = `<span class="status-pill status-proc-received"><i class="fa-solid fa-box-check"></i> TIBA</span>`;
    }

    // Fulfillment status badge
    let fulBadge = `<span class="status-pill status-ful-not">BELUM DISERAHKAN</span>`;
    if (po.fulfillment_status === "READY_FOR_PICKUP") {
      fulBadge = `<span class="status-pill status-proc-received"><i class="fa-solid fa-bell"></i> SIAP DIAMBIL</span>`;
    } else if (po.fulfillment_status === "DELIVERED") {
      fulBadge = `<span class="status-pill status-ful-delivered"><i class="fa-solid fa-circle-check"></i> DISERAHKAN</span>`;
    } else if (po.fulfillment_status === "CANCELLED") {
      fulBadge = `<span class="status-pill status-ful-cancelled"><i class="fa-solid fa-ban"></i> BATAL</span>`;
    }

    const totalAmt = poTotal(po);
    const paidAmt = Number(po.total_paid) || 0;
    const remainingAmt = Math.max(0, totalAmt - paidAmt);
    const isCancelled = po.fulfillment_status === "CANCELLED" || po.status === "CANCELLED";
    const isDelivered = po.fulfillment_status === "DELIVERED" || po.status === "FULFILLED";

    // Action buttons
    let actionButtons = `
      <div style="display: flex; gap: 4px; justify-content: center; flex-wrap: wrap;">
    `;

    // WhatsApp button (always available)
    actionButtons += `
      <button onclick="openWaModal('${po.po_id}')" title="Template WhatsApp" style="background: #25D366; color: white; border: none; padding: 4px 8px; border-radius: 4px; font-size: 0.72rem; cursor: pointer;">
        <i class="fa-brands fa-whatsapp"></i>
      </button>
    `;

    // Payment button (if not paid and not cancelled)
    if (po.payment_status !== "PAID" && !isCancelled) {
      actionButtons += `
        <button onclick="openPaymentModal('${po.po_id}')" title="Catat Pembayaran / Pelunasan" style="background: #15803D; color: white; border: none; padding: 4px 8px; border-radius: 4px; font-size: 0.72rem; cursor: pointer;">
          <i class="fa-solid fa-hand-holding-dollar"></i> Bayar
        </button>
      `;
    }

    // Procurement button (if not received and not cancelled)
    if (po.procurement_status !== "RECEIVED" && !isCancelled && !isDelivered) {
      actionButtons += `
        <button onclick="openProcurementModal('${po.po_id}')" title="Update Pengadaan Supplier" style="background: #0369A1; color: white; border: none; padding: 4px 8px; border-radius: 4px; font-size: 0.72rem; cursor: pointer;">
          <i class="fa-solid fa-truck"></i> Pengadaan
        </button>
      `;
    }

    // Fulfillment button (if received and not delivered and not cancelled)
    if (po.procurement_status === "RECEIVED" && !isDelivered && !isCancelled) {
      actionButtons += `
        <button onclick="openFulfillModal('${po.po_id}')" title="Serah Terima Barang ke Customer" style="background: #047857; color: white; border: none; padding: 4px 8px; border-radius: 4px; font-size: 0.72rem; cursor: pointer;">
          <i class="fa-solid fa-hand-holding-hand"></i> Serah Terima
        </button>
      `;
    }

    // Cancel button (if not delivered and not cancelled)
    if (!isDelivered && !isCancelled) {
      actionButtons += `
        <button onclick="openCancelPOModal('${po.po_id}')" title="Batalkan PO & Refund" style="background: #DC2626; color: white; border: none; padding: 4px 8px; border-radius: 4px; font-size: 0.72rem; cursor: pointer;">
          <i class="fa-solid fa-ban"></i>
        </button>
      `;
    }

    actionButtons += `</div>`;

    return `
      <tr style="border-bottom: 1px solid var(--border);">
        <td>
          <div style="font-weight: 800; color: var(--primary); font-family: monospace;">${po.po_id}</div>
          <div style="font-size: 0.7rem; color: var(--text-muted);">${formatDateIndo(po.order_date || po.created_at)}</div>
        </td>
        <td>
          <div style="font-weight: 700; color: var(--text-main);">${escapeHtml(po.customer_name || "-")}</div>
          <div style="font-size: 0.72rem; color: #0369A1;">
            <i class="fa-brands fa-whatsapp"></i> ${escapeHtml(po.customer_contact || "-")}
          </div>
        </td>
        <td>
          <div style="font-weight: 700; color: var(--text-main);">${escapeHtml(po.product_name || "Produk PO")}</div>
          <div style="font-size: 0.72rem; color: var(--text-muted);">
            ${escapeHtml(po.color || "")} | ${escapeHtml(po.size || "")} (${po.quantity || 1} pcs)
          </div>
          ${poMetaText(po) ? `<div class="po-meta"><i class="fa-solid fa-tag"></i> ${escapeHtml(poMetaText(po))}</div>` : `<div class="po-meta">SKU: ${escapeHtml(po.sku || "-")}</div>`}
        </td>
        <td style="text-align: right; font-weight: 700; color: var(--primary);">
          ${formatRupiah(totalAmt)}
        </td>
        <td style="text-align: right; font-weight: 700; color: #15803D;">
          ${formatRupiah(paidAmt)}
        </td>
        <td style="text-align: right; font-weight: 700; color: ${remainingAmt > 0 ? '#B45309' : '#059669'};">
          ${formatRupiah(remainingAmt)}
        </td>
        <td style="min-width: 170px;">${renderPoProgress(po)}<div style="margin-top: 3px;">${paymentBadge}</div></td>
        <td style="text-align: center;">${actionButtons}</td>
      </tr>
    `;
  }).join("");
}

// ---------------------------------------------------------------------------
// 4. MODAL 1: CREATE PRE-ORDER
// ---------------------------------------------------------------------------
function openCreatePOModal() {
  PO_STATE.convertingProspectId = null;
  document.getElementById("newPoCustomerName").value = "";
  document.getElementById("newPoCustomerContact").value = "";
  document.getElementById("newPoVariantSelect").value = "";
  document.getElementById("newPoQuantity").value = "1";
  document.getElementById("newPoPrice").value = "0";
  { const e = document.getElementById("newPoEstimatedHpp"); if (e) e.value = ""; }
  document.getElementById("newPoSupplier").value = "";
  document.getElementById("newPoNotes").value = "";
  { const b = document.getElementById("newPoBatch"); if (b) b.value = ""; const pj = document.getElementById("newPoPj"); if (pj) pj.value = ""; }
  fillPoFormLists();
  document.getElementById("newPoDpAmount").value = "0";
  document.getElementById("newPoDpMethod").value = "TRANSFER";

  // Target ETA: today + 10 days
  const etaDate = new Date();
  etaDate.setDate(etaDate.getDate() + 10);
  document.getElementById("newPoEta").value = new Date(etaDate.getTime() - etaDate.getTimezoneOffset() * 60000).toISOString().substring(0, 10);

  calculatePoTotal();
  document.getElementById("createPOModal").style.display = "flex";
}

function closeCreatePOModal() {
  document.getElementById("createPOModal").style.display = "none";
}

async function submitCreatePO() {
  const customerName = document.getElementById("newPoCustomerName").value.trim();
  const customerContact = document.getElementById("newPoCustomerContact").value.trim();
  const variantId = document.getElementById("newPoVariantSelect").value;
  const quantity = Number(document.getElementById("newPoQuantity").value) || 0;
  const agreedPrice = Number(document.getElementById("newPoPrice").value) || 0;
  const estHppEl = document.getElementById("newPoEstimatedHpp");
  const estimatedHppUnit = estHppEl && estHppEl.value !== "" ? Number(estHppEl.value) : "";
  const supplier = document.getElementById("newPoSupplier").value.trim();
  const targetEta = document.getElementById("newPoEta").value;
  const dpAmount = Number(document.getElementById("newPoDpAmount").value) || 0;
  const dpMethod = document.getElementById("newPoDpMethod").value;
  const batchVal = (document.getElementById("newPoBatch")?.value || "").trim();
  const pjVal = (document.getElementById("newPoPj")?.value || "").trim();
  const notes = [batchVal, pjVal ? "PJ: " + pjVal : "", document.getElementById("newPoNotes").value.trim()].filter(Boolean).join(" · ");

  if (!customerName) {
    alert("Mohon masukkan nama pelanggan.");
    return;
  }
  if (!variantId) {
    alert("Mohon pilih varian produk yang dipesan.");
    return;
  }
  if (quantity <= 0) {
    alert("Kuantitas pemesanan harus lebih besar dari 0.");
    return;
  }
  if (agreedPrice <= 0) {
    alert("Harga jual yang disepakati harus lebih besar dari 0.");
    return;
  }

  const btn = document.getElementById("saveNewPoBtn");
  btn.disabled = true;
  btn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> Menyimpan...`;

  try {
    const payload = {
      customer_name: customerName,
      customer_contact: customerContact,
      variant_id: variantId,
      quantity: quantity,
      agreed_price: agreedPrice,
      estimated_hpp_unit: estimatedHppUnit,
      supplier_info: supplier,
      target_eta: targetEta,
      initial_dp: dpAmount,
      initial_dp_method: dpMethod,
      notes: notes,
      idempotency_key: generateUUID()
    };

    const res = await fetch('/api/po/create', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${PO_STATE.token}`
      },
      body: JSON.stringify(payload)
    });

    const result = await res.json();
    if (!result.success) {
      throw new Error(result.error || "Gagal menyimpan Pre-Order");
    }

    alert(`Pre-Order berhasil dibuat dengan No. PO: ${result.po_id}!`);
    closeCreatePOModal();
    if (PO_STATE.convertingProspectId) {
      const pid = PO_STATE.convertingProspectId;
      PO_STATE.convertingProspectId = null;
      await setProspectStage(pid, "JADI_PO", result.po_id || (result.items && result.items[0] && result.items[0].po_id) || "");
    }
    await loadPOList();

  } catch (err) {
    alert("Gagal membuat Pre-Order: " + err.message);
  } finally {
    btn.disabled = false;
    btn.innerHTML = `<i class="fa-solid fa-floppy-disk"></i> Simpan Pre-Order`;
  }
}

// ---------------------------------------------------------------------------
// 5. MODAL 2: CATAT PEMBAYARAN (DP / PELUNASAN)
// ---------------------------------------------------------------------------
function openPaymentModal(poId) {
  const po = PO_STATE.orders.find(o => o.po_id === poId);
  if (!po) return;
  PO_STATE.currentPo = po;

  const total = poTotal(po);
  const paid = Number(po.total_paid) || 0;
  const remaining = Math.max(0, total - paid);

  document.getElementById("paymentPoInfo").innerHTML = `
    <div><strong>No. PO:</strong> <span style="font-family: monospace;">${po.po_id}</span></div>
    <div><strong>Pelanggan:</strong> ${escapeHtml(po.customer_name)} (${escapeHtml(po.customer_contact || "-")})</div>
    <div><strong>Produk:</strong> ${escapeHtml(po.product_name)} - ${escapeHtml(po.color)} (${escapeHtml(po.size)}) [${po.quantity} pcs]</div>
    <div style="margin-top: 0.4rem; padding-top: 0.4rem; border-top: 1px dashed var(--border); display: flex; justify-content: space-between;">
      <span>Total Tagihan: <strong>${formatRupiah(total)}</strong></span>
      <span>Sudah Terbayar: <strong style="color: #15803D;">${formatRupiah(paid)}</strong></span>
    </div>
    <div style="margin-top: 0.25rem; color: #B45309; font-weight: 700;">
      Sisa Pelunasan: ${formatRupiah(remaining)}
    </div>
  `;

  document.getElementById("poPaymentAmountInput").value = remaining > 0 ? remaining : 0;
  document.getElementById("poPaymentMethodSelect").value = "TRANSFER";
  document.getElementById("poPaymentNotesInput").value = remaining > 0 ? "Pelunasan Pre-Order" : "Pembayaran PO";

  document.getElementById("paymentModal").style.display = "flex";
}

function closePaymentModal() {
  document.getElementById("paymentModal").style.display = "none";
  PO_STATE.currentPo = null;
}

async function submitPoPayment() {
  if (!PO_STATE.currentPo) return;
  const amount = Number(document.getElementById("poPaymentAmountInput").value) || 0;
  const method = document.getElementById("poPaymentMethodSelect").value;
  const notes = document.getElementById("poPaymentNotesInput").value.trim();

  if (amount <= 0) {
    alert("Nominal pembayaran harus lebih besar dari 0.");
    return;
  }

  const btn = document.getElementById("submitPaymentBtn");
  btn.disabled = true;
  btn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> Menyimpan...`;

  try {
    const payload = {
      po_id: PO_STATE.currentPo.po_id,
      payment_amount: amount,
      payment_method: method,
      notes: notes,
      idempotency_key: generateUUID()
    };

    const res = await fetch('/api/po/payment', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${PO_STATE.token}`
      },
      body: JSON.stringify(payload)
    });

    const result = await res.json();
    if (!result.success) {
      throw new Error(result.error || "Gagal mencatat pembayaran");
    }

    alert(`Pembayaran berhasil dicatat! Status pembayaran PO sekarang: ${result.new_status || 'BERHASIL'}`);
    closePaymentModal();
    await loadPOList();

  } catch (err) {
    alert("Gagal mencatat pembayaran: " + err.message);
  } finally {
    btn.disabled = false;
    btn.innerHTML = `<i class="fa-solid fa-check"></i> Simpan Pembayaran`;
  }
}

// ---------------------------------------------------------------------------
// 6. MODAL 3: STATUS PENGADAAN SUPPLIER
// ---------------------------------------------------------------------------
function openProcurementModal(poId) {
  const po = PO_STATE.orders.find(o => o.po_id === poId);
  if (!po) return;
  PO_STATE.currentPo = po;

  document.getElementById("procurementPoInfo").innerHTML = `
    <div><strong>No. PO:</strong> <span style="font-family: monospace;">${po.po_id}</span></div>
    <div><strong>Produk:</strong> ${escapeHtml(po.product_name)} - ${escapeHtml(po.color)} (${escapeHtml(po.size)}) [${po.quantity} pcs]</div>
    <div><strong>Supplier:</strong> ${escapeHtml(po.supplier_info || "Supplier")}</div>
    <div><strong>Target ETA:</strong> ${formatDateIndo(po.target_eta)}</div>
    <div style="margin-top: 0.3rem;">Status Saat Ini: <strong>${po.procurement_status || "NOT_ORDERED"}</strong></div>
  `;

  // Select matching radio
  const radios = document.getElementsByName("procStatusRadio");
  radios.forEach(r => {
    r.checked = (r.value === (po.procurement_status || "NOT_ORDERED"));
  });

  document.getElementById("procurementModal").style.display = "flex";
}

function closeProcurementModal() {
  document.getElementById("procurementModal").style.display = "none";
  PO_STATE.currentPo = null;
}

async function submitProcurementStatus() {
  if (!PO_STATE.currentPo) return;
  const radios = document.getElementsByName("procStatusRadio");
  let selectedStatus = null;
  radios.forEach(r => {
    if (r.checked) selectedStatus = r.value;
  });

  if (!selectedStatus) {
    alert("Pilih status pengadaan yang baru.");
    return;
  }

  const btn = document.getElementById("saveProcurementBtn");
  btn.disabled = true;
  btn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> Menyimpan...`;

  try {
    const res = await fetch('/api/po/procurement', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${PO_STATE.token}`
      },
      body: JSON.stringify({
        po_id: PO_STATE.currentPo.po_id,
        status: selectedStatus
      })
    });

    const result = await res.json();
    if (!result.success) {
      throw new Error(result.error || "Gagal memperbarui status pengadaan");
    }

    // Jika status RECEIVED dan belum dialokasikan stok, tawarkan alokasi/reservasi otomatis
    if (selectedStatus === "RECEIVED") {
      try {
        const allocRes = await fetch('/api/po/allocate', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${PO_STATE.token}`
          },
          body: JSON.stringify({
            po_id: PO_STATE.currentPo.po_id,
            stock_category: 'OWNED'
          })
        });
        const allocJson = await allocRes.json();
        if (!allocJson.success && !/sudah di-booking/.test(allocJson.error || "")) {
          alert("Catatan: stok belum bisa di-booking untuk PO ini — " + (allocJson.error || "stok belum tersedia") + ". Booking dapat diulang setelah stok masuk.");
        }
      } catch (allocErr) {
        console.warn("Stock allocation notice:", allocErr);
      }
    }

    alert(`Status pengadaan PO berhasil diperbarui menjadi ${selectedStatus}!`);
    closeProcurementModal();
    await loadPOList();

  } catch (err) {
    alert("Gagal memperbarui status pengadaan: " + err.message);
  } finally {
    btn.disabled = false;
    btn.innerHTML = `<i class="fa-solid fa-floppy-disk"></i> Simpan Status`;
  }
}

// ---------------------------------------------------------------------------
// 7. MODAL 4: SERAH TERIMA BARANG (FULFILLMENT)
// ---------------------------------------------------------------------------
function poTotal(po) {
  return Number(po.total_order !== undefined && po.total_order !== "" ? po.total_order : po.total_amount) || 0;
}

function openFulfillModal(poId) {
  const po = PO_STATE.orders.find(o => o.po_id === poId);
  if (!po) return;
  PO_STATE.currentPo = po;

  const total = poTotal(po);
  const paid = Number(po.total_paid) || 0;
  const isPaid = po.payment_status === "PAID" || paid >= total;

  let warningBox = "";
  if (!isPaid) {
    warningBox = `
      <div style="background: #FEF3C7; border: 1px solid #FDE68A; padding: 0.5rem; border-radius: 6px; color: #92400E; margin-top: 0.5rem; font-size: 0.75rem;">
        <i class="fa-solid fa-triangle-exclamation"></i> <strong>Perhatian:</strong> Pesanan ini belum lunas (Sisa: ${formatRupiah(total - paid)}). Pastikan pembayaran telah diterima atau disepakati sebelum penyerahan barang.
      </div>
    `;
  }

  document.getElementById("fulfillPoInfo").innerHTML = `
    <div><strong>No. PO:</strong> <span style="font-family: monospace;">${po.po_id}</span></div>
    <div><strong>Pelanggan:</strong> ${escapeHtml(po.customer_name)} (${escapeHtml(po.customer_contact || "-")})</div>
    <div><strong>Barang yang Diserahkan:</strong> ${escapeHtml(po.product_name)} - ${escapeHtml(po.color)} (${escapeHtml(po.size)}) [${po.quantity} pcs]</div>
    <div><strong>Status Pembayaran:</strong> <span style="font-weight: 700; color: ${isPaid ? '#15803D' : '#B45309'};">${po.payment_status || "UNPAID"}</span></div>
    ${warningBox}
  `;

  document.getElementById("fulfillModal").style.display = "flex";
}

function closeFulfillModal() {
  document.getElementById("fulfillModal").style.display = "none";
  PO_STATE.currentPo = null;
}

async function submitFulfillPO() {
  if (!PO_STATE.currentPo) return;

  const btn = document.getElementById("confirmFulfillBtn");
  btn.disabled = true;
  btn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> Memproses...`;

  try {
    const res = await fetch('/api/po/fulfill', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${PO_STATE.token}`
      },
      body: JSON.stringify({
        po_id: PO_STATE.currentPo.po_id,
        stock_category: 'OWNED'
      })
    });

    const result = await res.json();
    if (!result.success) {
      throw new Error(result.error || "Gagal memproses penyerahan barang");
    }

    alert(`Barang PO berhasil diserahkan kepada pelanggan dan stok reservasi telah dipotong secara resmi!`);
    closeFulfillModal();
    await loadPOList();

  } catch (err) {
    alert("Gagal memproses penyerahan: " + err.message);
  } finally {
    btn.disabled = false;
    btn.innerHTML = `<i class="fa-solid fa-hand-holding-hand"></i> Serahkan Barang`;
  }
}

// ---------------------------------------------------------------------------
// 8. MODAL 5: PEMBATALAN PO & REFUND
// ---------------------------------------------------------------------------
function openCancelPOModal(poId) {
  const po = PO_STATE.orders.find(o => o.po_id === poId);
  if (!po) return;
  PO_STATE.currentPo = po;

  const paid = Number(po.total_paid) || 0;
  const refunded = Number(po.total_refunded) || 0;
  const maxRefund = Math.max(0, paid - refunded);

  const isReceived = po.procurement_status === "RECEIVED";

  document.getElementById("cancelPoInfo").innerHTML = `
    <div><strong>No. PO:</strong> <span style="font-family: monospace;">${po.po_id}</span></div>
    <div><strong>Pelanggan:</strong> ${escapeHtml(po.customer_name)}</div>
    <div><strong>Total Pembayaran Masuk:</strong> ${formatRupiah(paid)}</div>
    <div><strong>Refund Sebelumnya:</strong> ${formatRupiah(refunded)}</div>
    <div style="font-weight: 700; margin-top: 0.25rem;">Maksimal Refund Tersedia: ${formatRupiah(maxRefund)}</div>
    ${isReceived ? '<div style="margin-top: 0.4rem; font-size: 0.72rem; color: #B91C1C;"><strong>Catatan Stok:</strong> Barang sudah diterima di gudang/toko. Pembatalan akan otomatis melepaskan reservasi barang ini menjadi stok siap jual (ready stock).</div>' : ''}
  `;

  document.getElementById("cancelPoRefundAmountInput").value = maxRefund;
  document.getElementById("cancelPoRefundAmountInput").max = maxRefund;
  document.getElementById("cancelPoMaxRefundNotice").innerText = `Maksimal refund: ${formatRupiah(maxRefund)}`;
  document.getElementById("cancelPoReasonInput").value = "";

  document.getElementById("cancelPoModal").style.display = "flex";
}

function closeCancelPOModal() {
  document.getElementById("cancelPoModal").style.display = "none";
  PO_STATE.currentPo = null;
}

async function submitCancelPO() {
  if (!PO_STATE.currentPo) return;
  const refundAmount = Number(document.getElementById("cancelPoRefundAmountInput").value) || 0;
  const refundMethod = document.getElementById("cancelPoRefundMethodSelect").value;
  const reason = document.getElementById("cancelPoReasonInput").value.trim();

  if (!reason) {
    alert("Mohon isi alasan pembatalan PO.");
    return;
  }

  const btn = document.getElementById("confirmCancelPoBtn");
  btn.disabled = true;
  btn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> Memproses...`;

  try {
    const res = await fetch('/api/po/cancel', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${PO_STATE.token}`
      },
      body: JSON.stringify({
        po_id: PO_STATE.currentPo.po_id,
        reason: reason,
        refund_amount: refundAmount,
        payment_method: refundMethod,
        stock_category: 'OWNED',
        idempotency_key: generateUUID()
      })
    });

    const result = await res.json();
    if (!result.success) {
      throw new Error(result.error || "Gagal membatalkan PO");
    }

    alert(`Pesanan Pre-Order berhasil dibatalkan. Dana refund ${formatRupiah(refundAmount)} telah dicatat!`);
    closeCancelPOModal();
    await loadPOList();

  } catch (err) {
    alert("Gagal membatalkan PO: " + err.message);
  } finally {
    btn.disabled = false;
    btn.innerHTML = `<i class="fa-solid fa-ban"></i> Konfirmasi Pembatalan`;
  }
}

// ---------------------------------------------------------------------------
// 9. MODAL 6: TEMPLATE PESAN WHATSAPP
// ---------------------------------------------------------------------------
function openWaModal(poId) {
  const po = PO_STATE.orders.find(o => o.po_id === poId);
  if (!po) return;
  PO_STATE.currentPo = po;

  generateWaText('DP_CONFIRM');
  document.getElementById("waTemplateModal").style.display = "flex";
}

function closeWaTemplateModal() {
  document.getElementById("waTemplateModal").style.display = "none";
  PO_STATE.currentPo = null;
}

function generateWaText(type) {
  const po = PO_STATE.currentPo;
  if (!po) return;

  const total = poTotal(po);
  const paid = Number(po.total_paid) || 0;
  const remaining = Math.max(0, total - paid);
  const etaStr = formatDateIndo(po.target_eta);
  const prodTitle = `${po.product_name} - ${po.color} (${po.size}) [${po.quantity} pcs]`;

  let text = "";
  if (type === 'DP_CONFIRM') {
    text = `Halo Kak ${po.customer_name},\n\nTerima kasih telah melakukan pemesanan Pre-Order di *CrocsCircle.ID*! 🐊✨\n\nBerikut rincian pesanan Kakak:\n• No. PO: *${po.po_id}*\n• Produk: *${prodTitle}*\n• Total Pesanan: *${formatRupiah(total)}*\n• Uang Muka (DP) Diterima: *${formatRupiah(paid)}*\n• Sisa Pelunasan: *${formatRupiah(remaining)}*\n• Estimasi Tiba (Target ETA): *${etaStr}*\n\nPesanan Kakak sudah masuk antrean pengadaan ke supplier kami. Kami akan segera menginfokan begitu barang tiba di CrocsCircle.ID.\n\nTerima kasih atas kepercayaannya! 🙏`;
  } else if (type === 'ARRIVED_READY') {
    text = `Kabar gembira Kak ${po.customer_name}! 🎉\n\nPesanan Pre-Order Kakak di *CrocsCircle.ID* telah tiba di gudang/toko kami!\n\n• No. PO: *${po.po_id}*\n• Produk: *${prodTitle}*\n• Sisa Pelunasan: *${formatRupiah(remaining)}*\n\nMohon lakukan pelunasan sisa tagihan agar pesanan Kakak dapat segera kami kirimkan / siap diambil di toko.\n\nRekening Pembayaran Resmi:\n• Bank BCA: *1234567890* a.n. CrocsCircle Indonesia\n\nSilakan kirimkan bukti transfer setelah melakukan pembayaran ya Kak. Terima kasih! 🙏`;
  } else if (type === 'SETTLEMENT_DONE') {
    text = `Halo Kak ${po.customer_name},\n\nTerima kasih banyak! Pembayaran pesanan Pre-Order Kakak (*${po.po_id}*) telah *LUNAS* dan pesanan Kakak telah berhasil diserahkan/dikirimkan. 📦✨\n\n• Produk: *${prodTitle}*\n• Status: *Selesai & Diserahkan*\n\nSemoga produknya pas dan nyaman dipakai ya Kak. Jangan lupa tag kami di Instagram @crocscircle.id jika Kakak suka dengan produknya!\n\nSalam hangat,\n*Tim CrocsCircle.ID* 🐊`;
  }

  document.getElementById("waMessageTextarea").value = text;
}

function copyWaText() {
  const textarea = document.getElementById("waMessageTextarea");
  textarea.select();
  textarea.setSelectionRange(0, 99999);
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(textarea.value).then(() => {
      alert("Template pesan WhatsApp berhasil disalin ke clipboard!");
    }).catch(() => {
      document.execCommand("copy");
      alert("Template pesan WhatsApp berhasil disalin!");
    });
  } else {
    document.execCommand("copy");
    alert("Template pesan WhatsApp berhasil disalin!");
  }
}

function openWaDirect() {
  if (!PO_STATE.currentPo) return;
  const phone = sanitizeWaPhone(PO_STATE.currentPo.customer_contact);
  if (!phone) {
    alert("Nomor WhatsApp pelanggan tidak valid atau belum diisi.");
    return;
  }
  const text = encodeURIComponent(document.getElementById("waMessageTextarea").value);
  window.open(`https://wa.me/${phone}?text=${text}`, "_blank");
}

// Utility: Escape HTML
function escapeHtml(str) {
  if (!str) return "";
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

// Isi pilihan vendor & batch di form PO dari data yang sudah ada (bukan data contoh)
async function fillPoFormLists() {
  const batches = new Set();
  PO_STATE.orders.forEach(po => { const m = String(po.notes || "").match(/(Pre Order Batch \d+|Batch \d+)/i); if (m) batches.add(m[1]); });
  PO_STATE.prospects.forEach(p => { if (p.batch) batches.add(p.batch); });
  const bl = document.getElementById("poBatchList");
  if (bl) bl.innerHTML = Array.from(batches).sort().map(b => '<option value="' + escapeHtml(b) + '">').join("");
  const vl = document.getElementById("poVendorList");
  if (vl && !vl.dataset.loaded) {
    try {
      const res = await fetch("/api/vendors/list", { headers: { 'Authorization': `Bearer ${PO_STATE.token}` } });
      const data = await res.json();
      if (data.success) { vl.innerHTML = (data.vendors || []).map(v => '<option value="' + escapeHtml(v.vendor_name) + '">').join(""); vl.dataset.loaded = "1"; }
    } catch (e) { /* daftar vendor opsional */ }
  }
}

function setPoDpPreset(fraction) {
  const qty = Number(document.getElementById("newPoQuantity").value) || 1;
  const price = Number(document.getElementById("newPoPrice").value) || 0;
  document.getElementById("newPoDpAmount").value = Math.round(qty * price * fraction);
}

// ===== Catat calon pembeli baru (CRM) =====
function openProspectModal() {
  ["prsName","prsWa","prsProduct","prsColor","prsSize","prsPrice","prsBatch","prsNotes"].forEach(id => { document.getElementById(id).value = ""; });
  document.getElementById("prsStage").value = "TANYA";
  document.getElementById("prsPj").value = "";
  document.getElementById("prsDate").value = new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);
  document.getElementById("prsAlert").style.display = "none";
  if (typeof fillPoFormLists === "function") fillPoFormLists();
  document.getElementById("prospectModal").style.display = "flex";
}
function closeProspectModal() { document.getElementById("prospectModal").style.display = "none"; }
async function submitProspect() {
  const alertEl = document.getElementById("prsAlert");
  const v = id => document.getElementById(id).value.trim();
  if (!v("prsName")) { alertEl.textContent = "Nama pelanggan wajib diisi."; alertEl.style.display = "block"; return; }
  let wa = v("prsWa").replace(/[^0-9]/g, "");
  if (wa.startsWith("62")) wa = "0" + wa.slice(2); else if (wa.startsWith("8")) wa = "0" + wa;
  if (wa && !/^08\d{8,12}$/.test(wa)) { alertEl.textContent = "Nomor WA kurang tepat. Contoh: 081234567890."; alertEl.style.display = "block"; return; }
  const btn = document.getElementById("prsSaveBtn"); btn.disabled = true;
  try {
    const res = await fetch("/api/po/prospect-add", { method: "POST", headers: { "Content-Type": "application/json", 'Authorization': `Bearer ${PO_STATE.token}` },
      body: JSON.stringify({ customer_name: v("prsName"), customer_contact: wa, product_text: v("prsProduct"), color: v("prsColor"), size: v("prsSize"),
        price: Number(v("prsPrice")) || 0, stage: v("prsStage"), chat_date: v("prsDate"), batch: v("prsBatch"), pj: v("prsPj"), notes: v("prsNotes") }) });
    const data = await res.json();
    if (!data.success) throw new Error(data.error || "Gagal menyimpan");
    closeProspectModal();
    await loadProspects();
    renderPOMetrics(PO_STATE.orders);
    setPoTab("PROSPECT");
  } catch (e) { alertEl.textContent = e.message; alertEl.style.display = "block"; }
  finally { btn.disabled = false; }
}
