// CrocsCircle.ID — System Settings Frontend Controller
// Version: 1.0.0

const SETTINGS_STATE = {
  token: null,
  user: null,
  settings: {}
};

document.addEventListener("DOMContentLoaded", async () => {
  const token = sessionStorage.getItem("crocscircle_admin_token");
  if (!token) {
    window.location.href = "login.html";
    return;
  }

  SETTINGS_STATE.token = token;

  try {
    const sessionRes = await fetch('/api/session', {
      headers: { 'Authorization': `Bearer ${token}` }
    });
    const sessionData = await sessionRes.json();

    if (!sessionData.success || !sessionData.user) {
      alert("Sesi Anda telah kedaluwarsa. Silakan masuk kembali.");
      sessionStorage.removeItem("crocscircle_admin_token");
      sessionStorage.removeItem("crocscircle_admin_user");
      window.location.href = "login.html";
      return;
    }

    if (sessionData.user.role !== "OWNER") {
      alert("Akses Terbatas: Hanya role OWNER yang dapat mengelola Pengaturan Sistem.");
      window.location.href = "admin.html";
      return;
    }

    SETTINGS_STATE.user = sessionData.user;
    renderUserProfile(sessionData.user);

    // Muat Pengaturan
    await loadSettings();
    loadVendorTable();

    // Sembunyikan Loading Overlay
    document.getElementById("authLoadingOverlay").style.display = "none";
    document.getElementById("adminMainLayout").style.display = "flex";

  } catch (err) {
    alert("Gagal memverifikasi autentikasi ke server: " + err.message);
    window.location.href = "login.html";
  }
});

function renderUserProfile(user) {
  const fullNameEl = document.getElementById("userFullName");
  const avatarEl = document.getElementById("userAvatar");
  fullNameEl.innerText = user.full_name || user.username;
  avatarEl.innerText = (user.full_name || user.username).charAt(0).toUpperCase();
}

async function loadSettings() {
  try {
    const res = await fetch('/api/settings', {
      headers: { 'Authorization': `Bearer ${SETTINGS_STATE.token}` }
    });
    const data = await res.json();
    if (!data.success) throw new Error(data.error);

    SETTINGS_STATE.settings = data.settings || {};

    // Isi Nilai ke Form
    document.getElementById("settingStoreName").value = SETTINGS_STATE.settings.STORE_NAME || "CrocsCircle.ID";
    document.getElementById("settingWhatsappNumber").value = SETTINGS_STATE.settings.WHATSAPP_NUMBER || "6281234567890";
    const ttEl = document.getElementById("settingTiktokHandle");
    if (ttEl) ttEl.value = SETTINGS_STATE.settings.TIKTOK_HANDLE || "@crocscircle.id";
    const igEl = document.getElementById("settingInstagramHandle");
    if (igEl) igEl.value = SETTINGS_STATE.settings.INSTAGRAM_HANDLE || "@crocscircle.id";
    const whEl = document.getElementById("settingWarehouseLocation");
    if (whEl) whEl.value = SETTINGS_STATE.settings.WAREHOUSE_LOCATION || "Jakarta & Tangerang";
    document.getElementById("settingMinStockAlert").value = SETTINGS_STATE.settings.MINIMUM_STOCK_ALERT || 2;

    const o1Name = SETTINGS_STATE.settings.OWNER1_NAME || "Owner 1";
    const o2Name = SETTINGS_STATE.settings.OWNER2_NAME || "Owner 2";
    document.getElementById("labelOwner1").innerText = `${o1Name} (%):`;
    document.getElementById("labelOwner2").innerText = `${o2Name} (%):`;

    document.getElementById("settingOwner1Pct").value = SETTINGS_STATE.settings.OWNER1_PERCENTAGE || 20;
    document.getElementById("settingOwner2Pct").value = SETTINGS_STATE.settings.OWNER2_PERCENTAGE || 20;
    // Disimpan di server sebagai % dari laba bersih; ditampilkan sebagai % dari sisa keuntungan (aturan sheet).
    {
      const sp = SETTINGS_STATE.settings;
      const o1v = Number(sp.OWNER1_PERCENTAGE !== undefined ? sp.OWNER1_PERCENTAGE : 20);
      const o2v = Number(sp.OWNER2_PERCENTAGE !== undefined ? sp.OWNER2_PERCENTAGE : 20);
      const emNet = Number(sp.EMERGENCY_PERCENTAGE !== undefined ? sp.EMERGENCY_PERCENTAGE : 6);
      const remain = 100 - o1v - o2v;
      document.getElementById("settingEmergencyPct").value = remain > 0 ? roundPct(emNet / remain * 100) : 0;
    }
    updateAllocationPreview();
    const hb = document.getElementById("settingHppBasis");
    if (hb) hb.value = SETTINGS_STATE.settings.HPP_COST_BASIS || "FULL";
    const pr = document.getElementById("settingPoRecognition");
    if (pr) pr.value = SETTINGS_STATE.settings.PO_REVENUE_RECOGNITION || "DELIVERY";

    // Render Akun Pengguna
    const usersTable = document.getElementById("usersTableBody");
    if (data.users && data.users.length > 0) {
      usersTable.innerHTML = data.users.map(u => `
        <tr>
          <td><code>${u.user_id}</code></td>
          <td><strong>${u.full_name || u.username}</strong></td>
          <td>${u.username}</td>
          <td style="text-align: center;">
            <span class="badge ${u.role === 'OWNER' ? 'badge-success' : 'badge-info'}">
              <i class="fa-solid ${u.role === 'OWNER' ? 'fa-crown' : 'fa-user-gear'}"></i> ${u.role}
            </span>
          </td>
          <td style="text-align: center;">
            <span class="badge ${u.status === 'INACTIVE' ? 'badge-danger' : 'badge-success'}">${u.status === 'INACTIVE' ? 'Nonaktif' : 'Aktif'}</span>
          </td>
          <td style="text-align: center;">${u.role === 'OWNER' ? '<span style="color:var(--text-muted);font-size:0.75rem;">-</span>'
            : `<button class="btn btn-outline btn-sm" onclick="toggleUserActive('${String(u.username).replace(/'/g, '')}', ${u.status === 'INACTIVE'})">${u.status === 'INACTIVE' ? 'Aktifkan' : 'Nonaktifkan'}</button>`}</td>
        </tr>
      `).join('');
      const pwSel = document.getElementById("pwTargetUser");
      if (pwSel) {
        const me = (SETTINGS_STATE.user && SETTINGS_STATE.user.username) || "";
        pwSel.innerHTML = '<option value="">Akun saya sendiri</option>' + data.users
          .filter(u => u.username && u.username !== me)
          .map(u => `<option value="${String(u.username).replace(/"/g, '&quot;')}">Reset: ${u.full_name || u.username} (${u.role})</option>`).join('');
        pwSel.onchange = () => {
          document.getElementById("pwOldWrap").style.display = pwSel.value ? "none" : "";
        };
      }
    }

  } catch (err) {
    console.error("Gagal memuat pengaturan:", err);
  }
}

function roundPct(n) { return Math.round(n * 10000) / 10000; }

/** Ubah isian (% gaji dari laba bersih, % dana darurat dari sisa) ke 4 pos % dari laba bersih yang disimpan server. */
function computeAllocation() {
  const o1 = parseFloat(document.getElementById("settingOwner1Pct").value) || 0;
  const o2 = parseFloat(document.getElementById("settingOwner2Pct").value) || 0;
  const emRemain = parseFloat(document.getElementById("settingEmergencyPct").value) || 0;
  const remain = Math.max(0, 100 - o1 - o2);
  const emergencyOfNet = roundPct(remain * emRemain / 100);
  const retainedOfNet = roundPct(100 - o1 - o2 - emergencyOfNet);
  return { remain, emergencyOfRemain: emRemain, emergencyOfNet, retainedOfNet };
}

function updateAllocationPreview() {
  const a = computeAllocation();
  const retEl = document.getElementById("settingRetainedPct");
  if (retEl) retEl.value = `${a.retainedOfNet}% dari laba bersih`;
  const ex = document.getElementById("allocationExplain");
  if (ex) ex.innerText = `Gaji owner = % dari laba bersih. Dana darurat ${a.emergencyOfRemain}% dari sisa ${a.remain}% = ${a.emergencyOfNet}% dari laba bersih. Sisanya (${a.retainedOfNet}%) otomatis menjadi laba ditahan.`;
}

document.addEventListener("input", (e) => {
  if (e.target && ["settingOwner1Pct", "settingOwner2Pct", "settingEmergencyPct"].includes(e.target.id)) updateAllocationPreview();
});

async function saveAllSettings() {
  const storeName = document.getElementById("settingStoreName").value.trim();
  const waNumber = document.getElementById("settingWhatsappNumber").value.trim();
  const ttHandle = document.getElementById("settingTiktokHandle")?.value.trim() || "@crocscircle.id";
  const igHandle = document.getElementById("settingInstagramHandle")?.value.trim() || "@crocscircle.id";
  const whLocation = document.getElementById("settingWarehouseLocation")?.value.trim() || "Jakarta & Tangerang";
  const minStock = Math.max(0, parseInt(document.getElementById("settingMinStockAlert").value, 10) || 0);

  const o1 = parseFloat(document.getElementById("settingOwner1Pct").value) || 0;
  const o2 = parseFloat(document.getElementById("settingOwner2Pct").value) || 0;
  const alloc = computeAllocation();
  const em = alloc.emergencyOfNet;
  const ret = alloc.retainedOfNet;

  const total = o1 + o2;
  const warnEl = document.getElementById("allocationSumWarning");
  if (o1 < 0 || o2 < 0 || total > 100 || alloc.emergencyOfRemain < 0 || alloc.emergencyOfRemain > 100) {
    warnEl.style.display = "block";
    document.getElementById("currentTotalAllocation").innerText = total;
    alert(`Gaji owner maksimal 100% total (saat ini ${total}%), dan dana darurat harus 0 - 100% dari sisa.`);
    return;
  }
  warnEl.style.display = "none";

  const btn = document.getElementById("saveSettingsBtn");
  btn.disabled = true;

  try {
    const res = await fetch('/api/settings', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${SETTINGS_STATE.token}`
      },
      body: JSON.stringify({
        settings: {
          STORE_NAME: storeName,
          WHATSAPP_NUMBER: waNumber,
          TIKTOK_HANDLE: ttHandle,
          INSTAGRAM_HANDLE: igHandle,
          WAREHOUSE_LOCATION: whLocation,
          MINIMUM_STOCK_ALERT: String(minStock),
          OWNER1_PERCENTAGE: String(o1),
          OWNER2_PERCENTAGE: String(o2),
          EMERGENCY_PERCENTAGE: String(em),
          RETAINED_PERCENTAGE: String(ret),
          HPP_COST_BASIS: (document.getElementById("settingHppBasis") || {}).value || "FULL",
          PO_REVENUE_RECOGNITION: (document.getElementById("settingPoRecognition") || {}).value || "DELIVERY"
        }
      })
    });
    const result = await res.json();
    if (!result.success) throw new Error(result.error);

    alert("Pengaturan sistem berhasil disimpan!");
    await loadSettings();
  } catch (e) {
    alert("Gagal menyimpan pengaturan: " + e.message);
  } finally {
    btn.disabled = false;
  }
}

window.handleLogout = async function() {
  if (!confirm("Apakah Anda yakin ingin keluar dari Portal Admin?")) return;
  try {
    if (SETTINGS_STATE.token) {
      await fetch("/api/logout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: SETTINGS_STATE.token })
      });
    }
  } catch (e) {
  } finally {
    sessionStorage.removeItem("crocscircle_admin_token");
    sessionStorage.removeItem("crocscircle_admin_user");
    window.location.href = "login.html";
  }
};

async function submitChangePassword() {
  const target = document.getElementById("pwTargetUser").value;
  const oldPw = document.getElementById("pwOld").value;
  const newPw = document.getElementById("pwNew").value;
  const newPw2 = document.getElementById("pwNew2").value;

  if (newPw !== newPw2) { alert("Konfirmasi password baru tidak sama."); return; }
  if (newPw.length < 10 || !/[A-Za-z]/.test(newPw) || !/[0-9]/.test(newPw)) {
    alert("Password baru minimal 10 karakter dan wajib mengandung huruf dan angka."); return;
  }
  if (!target && !oldPw) { alert("Masukkan password lama Anda."); return; }
  if (target && !confirm("Reset password akun '" + target + "'? Semua sesi login akun tersebut akan diputus.")) return;

  const btn = document.getElementById("changePwBtn");
  btn.disabled = true;
  try {
    const res = await fetch('/api/auth/change-password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${SETTINGS_STATE.token}` },
      body: JSON.stringify({ old_password: oldPw, new_password: newPw, target_username: target || undefined })
    });
    const result = await res.json();
    if (!result.success) throw new Error(result.error);
    alert(result.message || "Password berhasil disimpan.");
    ["pwOld", "pwNew", "pwNew2"].forEach(id => { document.getElementById(id).value = ""; });
  } catch (err) {
    alert("Gagal mengganti password: " + err.message);
  } finally {
    btn.disabled = false;
  }
}

// ===== Vendor & Kesepakatan =====
const VD_TYPE_LABEL = { BUY_STOCK_FROM_VENDOR: "Beli putus", SELLER_FOR_VENDOR: "Titip jual", BOTH: "Beli putus + titip jual" };
function vdEsc(t) { return String(t === undefined || t === null ? "" : t).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); }
function vdRp(n) { return "Rp" + Number(n || 0).toLocaleString("id-ID"); }
async function loadVendorTable() {
  const body = document.getElementById("vendorTableBody");
  if (!body) return;
  try {
    const res = await fetch("/api/vendors/list", { headers: { "Authorization": "Bearer " + SETTINGS_STATE.token } });
    const data = await res.json();
    SETTINGS_STATE.vendors = data.success ? (data.vendors || []) : [];
  } catch (e) { SETTINGS_STATE.vendors = []; }
  const list = SETTINGS_STATE.vendors;
  if (!list.length) { body.innerHTML = '<tr><td colspan="6" style="text-align:center; color:var(--text-muted);">Belum ada vendor.</td></tr>'; return; }
  body.innerHTML = list.map(v => {
    const terms = [];
    const sched = describeSchedule(v.sale_incentive_schedule);
    if (sched) terms.push("Insentif terjual: " + sched);
    else if (Number(v.purchase_incentive_default)) terms.push("Insentif " + vdRp(v.purchase_incentive_default) + "/psg");
    if (Number(v.fixed_vendor_share)) terms.push("Hak vendor " + vdRp(v.fixed_vendor_share) + "/psg");
    if (v.default_consignment_fee !== "" && v.default_consignment_fee !== undefined && v.default_consignment_fee !== null && String(v.cooperation_type) !== "BUY_STOCK_FROM_VENDOR")
      terms.push("Komisi toko " + (v.consignment_fee_type === "PERCENTAGE" ? v.default_consignment_fee + "%" : vdRp(v.default_consignment_fee)));
    if (Number(v.min_selling_price)) terms.push("Min. jual " + vdRp(v.min_selling_price));
    const active = String(v.status || "ACTIVE").toUpperCase() !== "INACTIVE";
    return '<tr' + (active ? '' : ' style="opacity:0.55;"') + '><td><b>' + vdEsc(v.vendor_name) + '</b><div style="font-size:0.7rem;color:var(--text-muted);">' + vdEsc(v.vendor_id) + '</div></td>' +
      '<td>' + vdEsc(v.contact_person || "-") + '<div style="font-size:0.72rem;">' + vdEsc(v.phone || "") + '</div></td>' +
      '<td>' + (VD_TYPE_LABEL[v.cooperation_type] || vdEsc(v.cooperation_type || "-")) + '</td>' +
      '<td style="font-size:0.78rem;">' + (terms.map(vdEsc).join("<br>") || '<span style="color:var(--text-muted);">-</span>') + '</td>' +
      '<td style="text-align:center;"><span class="badge ' + (active ? 'badge-success' : 'badge-danger') + '">' + (active ? 'Aktif' : 'Nonaktif') + '</span></td>' +
      '<td style="text-align:center;"><button class="btn btn-outline btn-sm" onclick="openVendorModal(\'' + vdEsc(v.vendor_id) + '\')"><i class="fa-solid fa-pen"></i> Ubah</button></td></tr>';
  }).join("");
}
// Jadwal insentif per pasang terjual: [{from: "yyyy-mm-dd" | "", amount}]
function parseSchedule(raw) {
  let s = raw;
  if (typeof raw === "string") { try { s = raw ? JSON.parse(raw) : []; } catch (e) { s = []; } }
  return (Array.isArray(s) ? s : []).map(r => ({ from: r.from || "", amount: Number(r.amount) || 0 }))
    .sort((a, b) => (a.from || "") < (b.from || "") ? -1 : 1);
}
function vdDate(iso) { const [y, m, d] = iso.split("-"); return Number(d) + " " + ["Jan","Feb","Mar","Apr","Mei","Jun","Jul","Agu","Sep","Okt","Nov","Des"][Number(m) - 1] + " " + y; }
function describeSchedule(raw) {
  const s = parseSchedule(raw);
  if (!s.length || s.every(r => !r.amount)) return "";
  const prev = iso => { const x = new Date(iso + "T00:00:00Z"); x.setUTCDate(x.getUTCDate() - 1); return x.toISOString().slice(0, 10); };
  return s.map((r, i) => {
    const next = s[i + 1];
    const range = next && next.from ? (r.from ? vdDate(r.from) + " – " : "s.d. ") + vdDate(prev(next.from)) : (r.from ? "mulai " + vdDate(r.from) : "sejak awal");
    return vdRp(r.amount) + "/psg (" + range + ")";
  }).join(", ");
}
function addScheduleRow(from, amount) {
  const body = document.getElementById("vdScheduleBody");
  const first = body.children.length === 0;
  const tr = document.createElement("tr");
  tr.innerHTML = '<td style="padding:0.2rem 0.4rem 0.2rem 0;">' + (first
      ? '<input type="hidden" class="vd-sch-from" value=""><span style="font-size:0.8rem; color:var(--text-muted);">Sejak awal kerja sama</span>'
      : '<input type="date" class="form-input vd-sch-from" value="' + vdEsc(from) + '" oninput="refreshSchedulePreview()">') + '</td>' +
    '<td style="padding:0.2rem 0.4rem;"><input type="number" class="form-input vd-sch-amt" min="0" step="1000" placeholder="0" value="' + vdEsc(amount) + '" oninput="refreshSchedulePreview()"></td>' +
    '<td style="text-align:right;">' + (first ? '' : '<button type="button" class="btn btn-outline btn-sm" title="Hapus" onclick="this.closest(\'tr\').remove(); refreshSchedulePreview()"><i class="fa-solid fa-trash"></i></button>') + '</td>';
  body.appendChild(tr);
  refreshSchedulePreview();
}
function collectSchedule() {
  const rows = [...document.querySelectorAll("#vdScheduleBody tr")].map(tr => ({
    from: tr.querySelector(".vd-sch-from").value.trim(), amount: tr.querySelector(".vd-sch-amt").value.trim()
  }));
  if (rows.every(r => r.amount === "" || Number(r.amount) === 0) && rows.slice(1).every(r => !r.from)) return [];
  return rows.filter((r, i) => i === 0 || r.from || r.amount !== "").map(r => ({ from: r.from, amount: r.amount === "" ? 0 : Number(r.amount) }));
}
function refreshSchedulePreview() {
  const el = document.getElementById("vdSchedulePreview");
  if (!el) return;
  const d = describeSchedule(collectSchedule().filter((r, i) => i === 0 || r.from));
  el.style.display = d ? "block" : "none";
  el.innerHTML = d ? '<i class="fa-solid fa-circle-info"></i> Yang berlaku: ' + vdEsc(d) : "";
}
function toggleVendorTerms() {
  const t = document.getElementById("vdType").value;
  document.getElementById("vdBuyTerms").style.display = t === "SELLER_FOR_VENDOR" ? "none" : "block";
  document.getElementById("vdConsTerms").style.display = t === "BUY_STOCK_FROM_VENDOR" ? "none" : "block";
}
function openVendorModal(vendorId) {
  const v = (SETTINGS_STATE.vendors || []).find(x => x.vendor_id === vendorId) || {};
  SETTINGS_STATE.editVendorId = vendorId || "";
  document.getElementById("vendorModalTitle").innerHTML = vendorId ? '<i class="fa-solid fa-pen"></i> Ubah Vendor' : '<i class="fa-solid fa-plus"></i> Tambah Vendor';
  const set = (id, val) => { document.getElementById(id).value = (val === undefined || val === null) ? "" : val; };
  set("vdName", v.vendor_name); set("vdType", v.cooperation_type || "BUY_STOCK_FROM_VENDOR"); set("vdPic", v.contact_person); set("vdPhone", v.phone);
  set("vdAddress", v.address); set("vdFeeType", v.consignment_fee_type || "FIXED_PER_UNIT");
  document.getElementById("vdScheduleBody").innerHTML = "";
  const sch = parseSchedule(v.sale_incentive_schedule);
  if (!sch.length) addScheduleRow("", "");
  else { if (sch[0].from) addScheduleRow("", ""); sch.forEach(r => addScheduleRow(r.from, r.amount || "")); }
  set("vdFee", v.default_consignment_fee); set("vdFixedShare", Number(v.fixed_vendor_share) || ""); set("vdMinPrice", Number(v.min_selling_price) || "");
  set("vdNotes", v.notes); set("vdStatus", String(v.status || "ACTIVE").toUpperCase() === "INACTIVE" ? "INACTIVE" : "ACTIVE");
  document.getElementById("vdAlert").style.display = "none";
  toggleVendorTerms();
  document.getElementById("vendorModal").style.display = "flex";
}
function closeVendorModal() { document.getElementById("vendorModal").style.display = "none"; }
async function submitVendor() {
  const g = id => document.getElementById(id).value.trim();
  const alertEl = document.getElementById("vdAlert");
  const fail = m => { alertEl.textContent = m; alertEl.style.display = "block"; };
  if (!g("vdName")) return fail("Nama vendor wajib diisi.");
  const schedule = collectSchedule();
  if (schedule.slice(1).some(r => !r.from)) return fail("Isi tanggal mulai untuk setiap perubahan tarif insentif.");
  const payload = { vendor_name: g("vdName"), cooperation_type: g("vdType"), contact_person: g("vdPic"), phone: g("vdPhone"), address: g("vdAddress"),
    sale_incentive_schedule: g("vdType") === "SELLER_FOR_VENDOR" ? [] : schedule, consignment_fee_type: g("vdFeeType"), default_consignment_fee: g("vdFee"),
    fixed_vendor_share: g("vdFixedShare"), min_selling_price: g("vdMinPrice"), notes: g("vdNotes"), status: g("vdStatus") };
  const post = async (url, body) => { const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", "Authorization": "Bearer " + SETTINGS_STATE.token }, body: JSON.stringify(body) }); const d = await r.json(); if (!d.success) throw new Error(d.error || "Gagal menyimpan vendor"); return d; };
  const btn = document.getElementById("vdSaveBtn"); btn.disabled = true;
  try {
    let id = SETTINGS_STATE.editVendorId;
    if (!id) {
      id = "VND-" + g("vdName").toUpperCase().replace(/[^A-Z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 20);
      const created = await post("/api/vendors/create", Object.assign({ vendor_id: id }, payload));
      id = (created.vendor && created.vendor.vendor_id) || created.vendor_id || id;
    }
    await post("/api/vendors/update", Object.assign({ vendor_id: id }, payload));
    closeVendorModal();
    loadVendorTable();
  } catch (e) { fail(e.message); }
  finally { btn.disabled = false; }
}

// ===== Akun admin: buat & aktif/nonaktif =====
async function submitCreateAdmin() {
  const g = id => document.getElementById(id).value.trim();
  const el = document.getElementById("newAdmAlert");
  const show = (ok, m) => { el.style.display = "block"; el.style.color = ok ? "#15803D" : "#B91C1C"; el.textContent = m; };
  const username = g("newAdmUser").toLowerCase(), pass = document.getElementById("newAdmPass").value;
  if (!/^[a-z0-9._-]{3,}$/.test(username)) return show(false, "Username minimal 3 karakter: huruf kecil/angka, tanpa spasi.");
  if (pass.length < 10 || !/[A-Za-z]/.test(pass) || !/[0-9]/.test(pass)) return show(false, "Password minimal 10 karakter dan berisi huruf + angka.");
  const btn = document.getElementById("newAdmBtn"); btn.disabled = true;
  try {
    const res = await fetch("/api/auth/create-admin", { method: "POST", headers: { "Content-Type": "application/json", "Authorization": "Bearer " + SETTINGS_STATE.token },
      body: JSON.stringify({ username: username, full_name: g("newAdmName") || username, password: pass }) });
    const data = await res.json();
    if (!data.success) throw new Error(data.error || "Gagal membuat akun");
    ["newAdmName","newAdmUser","newAdmPass"].forEach(id => document.getElementById(id).value = "");
    show(true, "Akun admin '" + username + "' dibuat. Berikan password awalnya secara pribadi, lalu minta diganti.");
    loadSettings();
  } catch (e) { show(false, e.message); }
  finally { btn.disabled = false; }
}
async function toggleUserActive(username, activate) {
  if (!confirm((activate ? "Aktifkan" : "Nonaktifkan") + " akun " + username + "?" + (activate ? "" : " Akun ini langsung tidak bisa login."))) return;
  try {
    const res = await fetch("/api/auth/user-active", { method: "POST", headers: { "Content-Type": "application/json", "Authorization": "Bearer " + SETTINGS_STATE.token },
      body: JSON.stringify({ username: username, active: activate }) });
    const data = await res.json();
    if (!data.success) throw new Error(data.error || "Gagal");
    loadSettings();
  } catch (e) { alert(e.message); }
}
