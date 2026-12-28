/**
 * CROCSCIRCLE.ID — VENDOR MANAGEMENT & SETTLEMENT ENGINE
 * Version: 1.2.0
 * 
 * Modul Pengelolaan Vendor, Perjanjian Kerja Sama, Kewajiban Konsinyasi & Settlement:
 * 1. Manajemen Master Vendor (Create, Update, Deactivate).
 * 2. Perjanjian Kerja Sama Independen: SELLER_FOR_VENDOR vs BUY_STOCK_FROM_VENDOR.
 * 3. Pemantauan Saldo Kewajiban (Restricted Cash) & Saldo Piutang/Klaim Retur (KLAIM_VENDOR).
 * 4. Mesin Settlement Fleksibel:
 *    - Settlement satu transaksi atau gabungan multi-transaksi dalam 1 transfer bank.
 *    - Pembayaran bertahap / parsial.
 *    - Kompensasi otomatis klaim piutang retur (OVERPAID_CLAIM) tanpa dobel potong.
 *    - Pencegahan pembayaran ganda atau membayar transaksi yang sudah dibatalkan.
 * 5. Dashboard & Laporan Vendor lengkap dengan jejak audit.
 * 6. Perlindungan LockService (30s) dan validasi hak akses RBAC Owner.
 */

const VendorService = (function() {

  /**
   * Membuat Vendor Baru
   */
  function createVendor(vendorData, callerToken) {
    AuthService.requireOwner(callerToken);
    if (!vendorData) throw new Error("Data vendor wajib diisi.");
    if (!vendorData.vendor_id || vendorData.vendor_id.trim() === "") {
      throw new Error("vendor_id wajib diisi.");
    }
    if (!vendorData.vendor_name || vendorData.vendor_name.trim() === "") {
      throw new Error("vendor_name wajib diisi.");
    }

    const cleanId = vendorData.vendor_id.trim().toUpperCase();
    const existing = DatabaseHelper.getRowByPk("VENDORS", "vendor_id", cleanId);
    if (existing) {
      throw new Error("Vendor dengan ID '" + cleanId + "' sudah terdaftar.");
    }

    const now = new Date();
    const terms = normalizeVendorTerms(vendorData, {});
    const newVendor = {
      vendor_id: cleanId,
      vendor_name: vendorData.vendor_name.trim(),
      contact_person: vendorData.contact_person || "-",
      phone: vendorData.phone || "-",
      address: vendorData.address || "-",
      cooperation_type: vendorData.cooperation_type || "SELLER_FOR_VENDOR",
      consignment_fee_type: terms.consignment_fee_type || "FIXED_PER_UNIT",
      default_consignment_fee: terms.default_consignment_fee,
      purchase_incentive_default: terms.purchase_incentive_default,
      fixed_vendor_share: terms.fixed_vendor_share,
      min_selling_price: terms.min_selling_price,
      sale_incentive_schedule: vendorData.sale_incentive_schedule !== undefined ? normalizeIncentiveSchedule(vendorData.sale_incentive_schedule) : "",
      status: "ACTIVE",
      notes: vendorData.notes || "",
      created_at: now,
      updated_at: now
    };

    DatabaseHelper.insertRow("VENDORS", newVendor);
    DatabaseHelper.logActivity("OWNER", "CREATE_VENDOR", "VENDOR", cleanId, "Vendor baru dibuat: " + newVendor.vendor_name);
    return { success: true, vendor: newVendor };
  }

  /**
   * Syarat kerja sama vendor = kesepakatan, TIDAK ada nilai default tersembunyi.
   * Kosong = belum diatur; 0 = disepakati nol (mis. vendor tanpa insentif). Nilai lama dipertahankan bila field tidak dikirim.
   */
  function normalizeVendorTerms(data, existing) {
    const out = {};
    const blank = v => v === undefined || v === null || String(v).trim() === "";
    const intField = (key, label, allowBlank) => {
      if (data[key] === undefined) { if (existing[key] === undefined) out[key] = allowBlank ? "" : 0; return; }
      if (blank(data[key])) { out[key] = allowBlank ? "" : 0; return; }
      const n = Number(data[key]);
      if (!isFinite(n) || n < 0 || !Number.isInteger(n)) throw new Error(label + " harus rupiah bulat dan tidak negatif.");
      out[key] = n;
    };
    if (data.consignment_fee_type !== undefined && !blank(data.consignment_fee_type)) {
      const ft = String(data.consignment_fee_type).toUpperCase();
      if (ft !== "FIXED_PER_UNIT" && ft !== "PERCENTAGE") throw new Error("Jenis komisi toko tidak valid: " + data.consignment_fee_type);
      out.consignment_fee_type = ft;
    }
    const feeType = out.consignment_fee_type || existing.consignment_fee_type || "FIXED_PER_UNIT";
    if (data.default_consignment_fee !== undefined) {
      if (blank(data.default_consignment_fee)) out.default_consignment_fee = "";
      else {
        const n = Number(data.default_consignment_fee);
        const ok = feeType === "PERCENTAGE" ? (isFinite(n) && n >= 0 && n <= 100) : (isFinite(n) && n >= 0 && Number.isInteger(n));
        if (!ok) throw new Error(feeType === "PERCENTAGE" ? "Komisi toko (%) harus 0 - 100." : "Komisi toko harus rupiah bulat dan tidak negatif.");
        out.default_consignment_fee = n;
      }
    } else if (existing.default_consignment_fee === undefined) {
      out.default_consignment_fee = "";
    }
    intField("purchase_incentive_default", "Insentif pembelian default", false);
    intField("fixed_vendor_share", "Hak vendor tetap", false);
    intField("min_selling_price", "Harga jual minimum", false);
    return out;
  }

  /**
   * Mengubah Data Vendor
   */
  function updateVendor(vendorId, updateData, callerToken) {
    AuthService.requireOwner(callerToken);
    if (!vendorId) throw new Error("vendorId wajib diisi.");
    const existing = DatabaseHelper.getRowByPk("VENDORS", "vendor_id", vendorId);
    if (!existing) throw new Error("Vendor '" + vendorId + "' tidak ditemukan.");

    const allowedFields = [
      "vendor_name", "contact_person", "phone", "address",
      "cooperation_type", "consignment_fee_type", "default_consignment_fee",
      "purchase_incentive_default", "fixed_vendor_share", "min_selling_price",
      "status", "notes"
    ];

    const updates = { updated_at: new Date() };
    allowedFields.forEach(field => {
      if (updateData[field] !== undefined) {
        updates[field] = updateData[field];
      }
    });
    Object.assign(updates, normalizeVendorTerms(updateData, existing));
    if (updateData.sale_incentive_schedule !== undefined) {
      updates.sale_incentive_schedule = normalizeIncentiveSchedule(updateData.sale_incentive_schedule);
    }

    const updated = DatabaseHelper.updateRowByPk("VENDORS", "vendor_id", vendorId, updates);
    DatabaseHelper.logActivity("OWNER", "UPDATE_VENDOR", "VENDOR", vendorId, "Data vendor '" + vendorId + "' diperbarui.");
    return { success: true, vendor: updated };
  }

  /**
   * Menonaktifkan Vendor (Soft Delete)
   */
  function deactivateVendor(vendorId, callerToken) {
    AuthService.requireOwner(callerToken);
    return updateVendor(vendorId, { status: "INACTIVE" }, callerToken);
  }

  /**
   * Mengambil Daftar Seluruh Vendor
   */
  function getVendorList(statusFilter) {
    return DatabaseHelper.getAllRows("VENDORS", v => {
      if (!statusFilter) return true;
      return String(v.status).toUpperCase() === String(statusFilter).toUpperCase();
    });
  }

  /**
   * Mengambil Detail Profil Vendor
   */
  function getVendorDetail(vendorId) {
    if (!vendorId) throw new Error("vendorId wajib diisi.");
    const v = DatabaseHelper.getRowByPk("VENDORS", "vendor_id", vendorId);
    if (!v) return null;
    return v;
  }

  /**
   * Mengambil Saldo Kewajiban Hutang Vendor yang Belum Disetor (Restricted Cash)
   */
  function getVendorOutstandingPayables(vendorId) {
    if (!vendorId) throw new Error("vendorId wajib diisi.");

    const allItems = DatabaseHelper.getAllRows("DETAIL_PENJUALAN", d => {
      return String(d.vendor_id) === String(vendorId) &&
             d.item_ownership === "CONSIGNMENT" &&
             d.settlement_status !== "PAID" &&
             d.settlement_status !== "CANCELLED" &&
             Number(d.vendor_remaining_payable) > 0;
    });

    const totalGrossPayable = allItems.reduce((sum, item) => sum + (Number(item.vendor_remaining_payable) || 0), 0);
    return {
      vendor_id: vendorId,
      total_gross_payable: totalGrossPayable,
      item_count: allItems.length,
      items: allItems
    };
  }

  /**
   * Mengambil Saldo Klaim / Piutang Retur kepada Vendor (KLAIM_VENDOR)
   */
  function getVendorActiveClaims(vendorId) {
    if (!vendorId) throw new Error("vendorId wajib diisi.");

    const activeClaims = DatabaseHelper.getAllRows("KLAIM_VENDOR", c => {
      return String(c.vendor_id) === String(vendorId) &&
             (c.claim_status === "ACTIVE" || c.claim_status === "PARTIALLY_COMPENSATED") &&
             Number(c.remaining_claim) > 0;
    });

    const totalClaims = activeClaims.reduce((sum, c) => sum + (Number(c.remaining_claim) || 0), 0);
    return {
      vendor_id: vendorId,
      total_active_claims: totalClaims,
      claim_count: activeClaims.length,
      claims: activeClaims
    };
  }

  /**
   * Mengambil Saldo Bersih yang Harus Ditransfer (Gross Payable - Active Claims)
   */
  function getVendorNetPayableSummary(vendorId) {
    const payables = getVendorOutstandingPayables(vendorId);
    const claims = getVendorActiveClaims(vendorId);

    const gross = payables.total_gross_payable;
    const claimTotal = claims.total_active_claims;
    const netPayout = Math.max(0, gross - claimTotal);
    const netReceivable = Math.max(0, claimTotal - gross);

    return {
      vendor_id: vendorId,
      total_gross_payable: gross,
      total_active_claims: claimTotal,
      net_payout_due: netPayout,
      net_vendor_receivable: netReceivable, // Jika klaim retur lebih besar dari hutang penjualan baru
      unpaid_sales_count: payables.item_count,
      active_claim_count: claims.claim_count
    };
  }

  /**
   * Eksekusi Pembayaran / Pelunasan Kewajiban Vendor (Settlement)
   * 
   * @param {Object} settlementData
   *   - vendor_id: string
   *   - settlement_date: Date|string (default: now)
   *   - payment_method: string ('TRANSFER_BCA', 'QRIS', 'CASH')
   *   - bank_reference: string (No resi / ref transfer)
   *   - receipt_url: string (Link bukti transfer)
   *   - notes: string
   *   - allocations: Array of { sales_detail_id, amount_to_pay } (opsional, jika kosong dialokasikan FIFO)
   *   - claim_ids_to_compensate: Array of string (opsional, jika kosong dikompensasikan otomatis dari klaim aktif tertua)
   *   - max_net_transfer: number (opsional, batas transfer yang dilakukan)
   */
  function executeSettlement(settlementData, callerToken) {
    AuthService.requireOwner(callerToken);
    if (!settlementData) throw new Error("Data settlement wajib diisi.");
    const vendorId = settlementData.vendor_id;
    if (!vendorId) throw new Error("vendor_id wajib diisi.");

    return DatabaseHelper.withLock(30000, function() {
      const vendor = DatabaseHelper.getRowByPk("VENDORS", "vendor_id", vendorId);
      if (!vendor) throw new Error("Vendor '" + vendorId + "' tidak ditemukan.");

      const now = new Date();
      const stlDate = settlementData.settlement_date ? new Date(settlementData.settlement_date) : now;
      if (isNaN(stlDate.getTime())) throw new Error("Tanggal settlement tidak valid.");

      // Idempotensi: klik ganda / retry jaringan tidak boleh membayar vendor dua kali
      const idemKey = settlementData.idempotency_key ? String(settlementData.idempotency_key) : "";
      if (idemKey) {
        const prior = DatabaseHelper.getAllRows("SETTLEMENT_VENDOR", s => String(s.idempotency_key || "") === idemKey);
        if (prior.length > 0) {
          const h = prior[0];
          return {
            success: true,
            idempotent: true,
            settlementId: h.settlement_id,
            settlement_id: h.settlement_id,
            total_gross_payable: DatabaseHelper.num(h.total_gross_payable),
            total_claims_deducted: DatabaseHelper.num(h.total_claims_deducted),
            total_net_payout: DatabaseHelper.num(h.total_net_payout),
            header: h
          };
        }
      }

      if (typeof ClosingService !== "undefined" && ClosingService.assertPeriodOpenForTransaction) {
        ClosingService.assertPeriodOpenForTransaction(stlDate);
      }
      const settlementId = DatabaseHelper.newId("STL", now);

      // 1. Tentukan Item Kewajiban yang Akan Diselesaikan
      let itemsToPay = [];
      if (settlementData.allocations && Array.isArray(settlementData.allocations) && settlementData.allocations.length > 0) {
        // Alokasi manual spesifik yang diminta
        const seenDetails = {};
        settlementData.allocations.forEach(alloc => {
          if (seenDetails[alloc.sales_detail_id]) {
            throw new Error("Item penjualan " + alloc.sales_detail_id + " tercantum lebih dari sekali dalam alokasi.");
          }
          seenDetails[alloc.sales_detail_id] = true;
          const detail = DatabaseHelper.getRowByPk("DETAIL_PENJUALAN", "sales_detail_id", alloc.sales_detail_id);
          if (!detail) throw new Error("Item penjualan " + alloc.sales_detail_id + " tidak ditemukan.");
          if (String(detail.vendor_id) !== String(vendorId)) {
            throw new Error("Item penjualan " + alloc.sales_detail_id + " bukan milik vendor " + vendorId);
          }
          if (detail.settlement_status === "PAID") {
            throw new Error("Item penjualan " + alloc.sales_detail_id + " sudah LUNAS sebelumnya.");
          }
          if (detail.settlement_status === "CANCELLED") {
            throw new Error("Item penjualan " + alloc.sales_detail_id + " telah dibatalkan/diretur.");
          }

          const rem = Math.max(0, DatabaseHelper.num(detail.vendor_remaining_payable));
          const requested = alloc.amount_to_pay;
          const payAmount = (requested === undefined || requested === null || requested === "") ? rem : Number(requested);
          if (!isFinite(payAmount) || payAmount <= 0 || !Number.isInteger(payAmount)) {
            throw new Error("Nominal alokasi untuk item " + alloc.sales_detail_id + " harus rupiah bulat lebih dari 0.");
          }
          if (payAmount > rem) {
            throw new Error("Alokasi pembayaran Rp" + payAmount + " melebihi sisa hutang Rp" + rem + " pada item " + alloc.sales_detail_id);
          }

          itemsToPay.push({
            sales_detail_id: alloc.sales_detail_id,
            pay_amount: payAmount,
            current_detail: detail
          });
        });
      } else {
        // Alokasi Otomatis: Ambil seluruh item kewajiban yang belum lunas
        const outstanding = getVendorOutstandingPayables(vendorId);
        if (outstanding.items.length === 0) {
          throw new Error("Tidak ada kewajiban penjualan konsinyasi yang belum dibayar untuk vendor " + vendorId);
        }

        // max_net_transfer = batas uang yang BENAR-BENAR ditransfer (setelah dipotong klaim retur).
        // Karena klaim aktif ikut memotong, kewajiban kotor yang bisa diselesaikan = batas transfer + klaim tersedia.
        let transferLimit = Infinity;
        if (settlementData.max_net_transfer !== undefined && settlementData.max_net_transfer !== null && settlementData.max_net_transfer !== "") {
          const lim = Number(settlementData.max_net_transfer);
          if (!isFinite(lim) || lim < 0 || !Number.isInteger(lim)) throw new Error("Batas transfer harus rupiah bulat dan tidak negatif.");
          const claimsAvailable = getVendorActiveClaims(vendorId).claims.reduce((sum, c) => sum + Math.max(0, DatabaseHelper.num(c.remaining_claim)), 0);
          transferLimit = lim + claimsAvailable;
        }
        outstanding.items.forEach(item => {
          if (transferLimit <= 0) return;
          const rem = Math.max(0, DatabaseHelper.num(item.vendor_remaining_payable));
          if (rem <= 0) return;
          const take = Math.min(rem, transferLimit);
          itemsToPay.push({
            sales_detail_id: item.sales_detail_id,
            pay_amount: take,
            current_detail: item
          });
          if (transferLimit !== Infinity) transferLimit -= take;
        });
      }

      const totalGrossPayable = itemsToPay.reduce((sum, it) => sum + it.pay_amount, 0);
      if (totalGrossPayable <= 0) {
        throw new Error("Total nilai kewajiban kotor yang diselesaikan harus lebih dari 0.");
      }

      // 2. Evaluasi Klaim Piutang Retur untuk Dikompensasikan
      const activeClaimsData = getVendorActiveClaims(vendorId);
      let claimsToCompensate = [];
      let totalClaimsDeducted = 0;

      if (activeClaimsData.claims.length > 0) {
        let maxCompensable = totalGrossPayable; // Klaim tidak boleh memotong lebih dari total gross payable

        if (settlementData.claim_ids_to_compensate && Array.isArray(settlementData.claim_ids_to_compensate)) {
          // Kompensasi klaim yang dipilih spesifik
          settlementData.claim_ids_to_compensate.forEach(cId => {
            const claim = DatabaseHelper.getRowByPk("KLAIM_VENDOR", "claim_id", cId);
            if (!claim) throw new Error("Klaim ID " + cId + " tidak ditemukan.");
            if (String(claim.vendor_id) !== String(vendorId)) throw new Error("Klaim ID " + cId + " bukan milik vendor " + vendorId + ".");
            if (claim.claim_status !== "ACTIVE" && claim.claim_status !== "PARTIALLY_COMPENSATED") throw new Error("Klaim ID " + cId + " sudah pernah dikompensasikan atau tidak aktif (" + claim.claim_status + ").");
            if (claim.claim_status === "FULLY_COMPENSATED") throw new Error("Klaim ID " + cId + " sudah pernah dikompensasikan.");
            
            const remClaim = Number(claim.remaining_claim) || 0;
            const takeClaim = Math.min(remClaim, maxCompensable);
            if (takeClaim > 0) {
              claimsToCompensate.push({ claim_id: cId, claim_record: claim, deduct_amount: takeClaim });
              totalClaimsDeducted += takeClaim;
              maxCompensable -= takeClaim;
            }
          });
        } else {
          // Kompensasi otomatis klaim tertua
          activeClaimsData.claims.forEach(claim => {
            if (maxCompensable <= 0) return;
            const remClaim = Number(claim.remaining_claim) || 0;
            const takeClaim = Math.min(remClaim, maxCompensable);
            if (takeClaim > 0) {
              claimsToCompensate.push({ claim_id: claim.claim_id, claim_record: claim, deduct_amount: takeClaim });
              totalClaimsDeducted += takeClaim;
              maxCompensable -= takeClaim;
            }
          });
        }
      }

      // 3. Hitung Jumlah Transfer Bersih (Net Payout)
      const totalNetPayout = Math.max(0, totalGrossPayable - totalClaimsDeducted);

      // 4. Eksekusi Penyimpanan Header SETTLEMENT_VENDOR
      const settlementHeader = {
        settlement_id: settlementId,
        settlement_date: stlDate,
        vendor_id: vendorId,
        total_gross_payable: totalGrossPayable,
        total_claims_deducted: totalClaimsDeducted,
        total_net_payout: totalNetPayout,
        payment_method: settlementData.payment_method || "TRANSFER_BCA",
        bank_reference: settlementData.bank_reference || "-",
        receipt_url: settlementData.receipt_url || "",
        notes: (settlementData.notes || "") + (totalClaimsDeducted > 0 ? " [Dipotong klaim retur Rp" + totalClaimsDeducted + "]" : ""),
        created_by: "OWNER",
        created_at: now,
        idempotency_key: idemKey
      };
      DatabaseHelper.insertRow("SETTLEMENT_VENDOR", settlementHeader);

      // 5. Eksekusi DETAIL_SETTLEMENT_VENDOR untuk Pembayaran Penjualan
      const detailRecords = [];
      itemsToPay.forEach(item => {
        const detailStlId = DatabaseHelper.newId("STLD", now);
        const detailStlRecord = {
          settlement_detail_id: detailStlId,
          settlement_id: settlementId,
          allocation_type: "PAYABLE_PAYMENT",
          sales_detail_id: item.sales_detail_id,
          claim_id: "",
          amount_allocated: item.pay_amount,
          notes: "Pelunasan kewajiban penjualan " + item.sales_detail_id
        };
        DatabaseHelper.insertRow("DETAIL_SETTLEMENT_VENDOR", detailStlRecord);
        detailRecords.push(detailStlRecord);

        // Update status di DETAIL_PENJUALAN
        const curPaid = Number(item.current_detail.vendor_paid_amount) || 0;
        const curRem = Number(item.current_detail.vendor_remaining_payable) || 0;
        const newPaid = curPaid + item.pay_amount;
        const newRem = Math.max(0, curRem - item.pay_amount);
        const newStatus = newRem === 0 ? "PAID" : "PARTIAL";

        DatabaseHelper.updateRowByPk("DETAIL_PENJUALAN", "sales_detail_id", item.sales_detail_id, {
          vendor_paid_amount: newPaid,
          vendor_remaining_payable: newRem,
          settlement_status: newStatus
        });
      });

      // 6. Eksekusi DETAIL_SETTLEMENT_VENDOR untuk Kompensasi Klaim Retur
      claimsToCompensate.forEach(comp => {
        const detailStlId = DatabaseHelper.newId("STLD", now);
        const detailStlRecord = {
          settlement_detail_id: detailStlId,
          settlement_id: settlementId,
          allocation_type: "CLAIM_COMPENSATION",
          sales_detail_id: "",
          claim_id: comp.claim_id,
          amount_allocated: comp.deduct_amount,
          notes: "Kompensasi klaim piutang retur " + comp.claim_id
        };
        DatabaseHelper.insertRow("DETAIL_SETTLEMENT_VENDOR", detailStlRecord);
        detailRecords.push(detailStlRecord);

        // Update status di KLAIM_VENDOR
        const curComp = Number(comp.claim_record.compensated_amount) || 0;
        const curRem = Number(comp.claim_record.remaining_claim) || 0;
        const newComp = curComp + comp.deduct_amount;
        const newRem = Math.max(0, curRem - comp.deduct_amount);
        const newStatus = newRem === 0 ? "FULLY_COMPENSATED" : "PARTIALLY_COMPENSATED";

        DatabaseHelper.updateRowByPk("KLAIM_VENDOR", "claim_id", comp.claim_id, {
          compensated_amount: newComp,
          remaining_claim: newRem,
          claim_status: newStatus
        });
      });

      DatabaseHelper.logActivity(
        "OWNER",
        "EXECUTE_SETTLEMENT",
        "VENDOR",
        settlementId,
        "Settlement " + settlementId + " ke vendor " + vendorId + ". Gross: Rp" + totalGrossPayable + ", Potongan Klaim: Rp" + totalClaimsDeducted + ", Transfer Bersih: Rp" + totalNetPayout
      );

      return {
        success: true,
        settlementId: settlementId,
        settlement_id: settlementId,
        total_gross_payable: totalGrossPayable,
        total_claims_deducted: totalClaimsDeducted,
        total_net_payout: totalNetPayout,
        header: settlementHeader,
        details: detailRecords,
        settled_items_count: itemsToPay.length,
        compensated_claims_count: claimsToCompensate.length
      };
    });
  }

  /**
   * Mengambil Riwayat Settlement Vendor
   */
  function getVendorSettlementHistory(vendorId) {
    if (!vendorId) throw new Error("vendorId wajib diisi.");
    const settlements = DatabaseHelper.getAllRows("SETTLEMENT_VENDOR", s => String(s.vendor_id) === String(vendorId));
    return settlements;
  }

  /**
   * Laporan Ringkasan Dashboard Vendor (Komprehensif & Terisolasi dari Stok Sendiri)
   */
  function getVendorDashboardSummary(vendorId, startDate, endDate) {
    if (!vendorId) throw new Error("vendorId wajib diisi.");
    const vendor = getVendorDetail(vendorId);
    if (!vendor) throw new Error("Vendor '" + vendorId + "' tidak ditemukan.");

    const payablesData = getVendorOutstandingPayables(vendorId);
    const claimsData = getVendorActiveClaims(vendorId);
    const settlements = getVendorSettlementHistory(vendorId);

    // Hitung seluruh item konsinyasi terjual (baik yang sudah dibayar maupun belum)
    const allConsignmentSold = DatabaseHelper.getAllRows("DETAIL_PENJUALAN", d => {
      return String(d.vendor_id) === String(vendorId) && d.item_ownership === "CONSIGNMENT";
    });

    const totalSoldUnits = allConsignmentSold.reduce((sum, d) => sum + (Number(d.quantity) || 0), 0);
    const totalGrossEarned = allConsignmentSold.reduce((sum, d) => sum + (Number(d.total_vendor_payable) || 0), 0);
    const totalPaidSoFar = settlements.reduce((sum, s) => sum + (Number(s.total_gross_payable) || 0), 0);
    const totalNetCashPaid = settlements.reduce((sum, s) => sum + (Number(s.total_net_payout) || 0), 0);

    // Ambil referensi penjualan, varian, dan master produk untuk enrichment detail transaksi
    const salesList = DatabaseHelper.getAllRows("PENJUALAN");
    const salesMap = {};
    salesList.forEach(s => { salesMap[s.sales_id] = s; });

    const variantsList = DatabaseHelper.getAllRows("VARIAN_PRODUK");
    const variantMap = {};
    variantsList.forEach(v => { variantMap[v.variant_id] = v; });

    const productsList = DatabaseHelper.getAllRows("MASTER_PRODUK");
    const productMap = {};
    productsList.forEach(p => { productMap[p.product_id] = p; });

    const enrichedSoldItems = allConsignmentSold.map(d => {
      const sale = salesMap[d.sales_id] || {};
      const variant = variantMap[d.variant_id] || {};
      const product = variant.product_id ? (productMap[variant.product_id] || {}) : {};

      const normalPrice = Number(variant.catalog_price) || Number(d.selling_price) || 0;
      const sellingPrice = Number(d.selling_price) || 0;
      const isNegotiated = normalPrice > 0 && sellingPrice < normalPrice;
      const discountAmount = isNegotiated ? (normalPrice - sellingPrice) : 0;
      const qty = Number(d.quantity) || 1;

      return {
        sales_detail_id: d.sales_detail_id,
        sales_id: d.sales_id,
        transaction_date: sale.transaction_date instanceof Date ? sale.transaction_date.toISOString() : (sale.transaction_date || sale.created_at || ""),
        customer_name: sale.customer_name || "Pelanggan Langsung",
        sales_channel: sale.sales_channel || "OFFLINE_STORE",
        payment_method: sale.payment_method || "CASH",
        variant_id: d.variant_id,
        sku: variant.sku || d.variant_id,
        product_name: product.product_name || "Crocs Classic",
        color: variant.color || "",
        size: variant.size || "",
        quantity: qty,
        normal_price: normalPrice,
        selling_price: sellingPrice,
        is_negotiated: isNegotiated,
        discount_amount: discountAmount,
        crocs_incentive_unit: Number(d.crocs_incentive_unit) || 0,
        vendor_payable_unit: Number(d.vendor_payable_unit) || 0,
        subtotal: Number(d.subtotal) || (sellingPrice * qty),
        total_vendor_payable: Number(d.total_vendor_payable) || (Number(d.vendor_payable_unit) * qty),
        total_crocs_incentive: Number(d.total_crocs_incentive) || (Number(d.crocs_incentive_unit) * qty),
        vendor_remaining_payable: Number(d.vendor_remaining_payable) || 0,
        settlement_status: d.settlement_status || (Number(d.vendor_remaining_payable) === 0 ? "PAID" : "UNPAID")
      };
    });

    enrichedSoldItems.sort((a, b) => {
      const timeA = a.transaction_date ? new Date(a.transaction_date).getTime() : 0;
      const timeB = b.transaction_date ? new Date(b.transaction_date).getTime() : 0;
      if (!isNaN(timeA) && !isNaN(timeB) && timeB !== timeA) return timeB - timeA;
      return String(b.sales_id || "").localeCompare(String(a.sales_id || ""));
    });

    return {
      vendor: vendor,
      consignment_summary: {
        total_units_sold: totalSoldUnits,
        total_gross_earned: totalGrossEarned,
        total_paid_gross: totalPaidSoFar,
        total_net_cash_transferred: totalNetCashPaid,
        outstanding_payable: payablesData.total_gross_payable,
        active_receivable_claims: claimsData.total_active_claims,
        net_amount_due: Math.max(0, payablesData.total_gross_payable - claimsData.total_active_claims)
      },
      sold_items: enrichedSoldItems,
      unpaid_items: payablesData.items,
      active_claims: claimsData.claims,
      settlement_history: settlements,
      incentive: getVendorIncentiveSummary(vendor),
      consignment_stock_units: DatabaseHelper.getAllRows("BATCH_KONSINYASI", b => String(b.vendor_id) === String(vendorId))
        .reduce((a, b) => a + DatabaseHelper.num(b.remaining_qty), 0)
    };
  }

  /** Ringkasan insentif penjualan barang BELI PUTUS untuk satu vendor: total, sudah dibayar, sisa, tagihan per bulan. */
  function getVendorIncentiveSummary(vendor) {
    const ledger = getIncentiveLedger({ vendor_id: vendor.vendor_id });
    const billIds = {};
    ledger.items.forEach(r => { if (r.bill_id) billIds[r.bill_id] = true; });
    DatabaseHelper.getAllRows("PEMBELIAN_STOK", p => String(p.vendor_id) === String(vendor.vendor_id) && isIncentiveBill(p.purchase_id))
      .forEach(p => { billIds[p.purchase_id] = true; });
    const bills = Object.keys(billIds).sort().map(id => {
      const rows = ledger.items.filter(r => String(r.bill_id) === id);
      const head = DatabaseHelper.getRowByPk("PEMBELIAN_STOK", "purchase_id", id) || {};
      const total = rows.length ? rows.reduce((a, r) => a + r.amount, 0) : DatabaseHelper.num(head.total_purchase);
      const paid = DatabaseHelper.getAllRows("PEMBAYARAN_PEMBELIAN", x => String(x.purchase_id) === id)
        .reduce((a, x) => a + DatabaseHelper.num(x.amount), 0);
      return { bill_id: id, month: dateKeyWIB(head.purchase_date) || (rows[0] && rows[0].incentive_date) || "", units: rows.reduce((a, r) => a + r.quantity, 0),
        total: total, paid: paid, outstanding: Math.max(0, total - paid), payment_status: head.payment_status || (paid >= total ? "PAID" : "UNPAID") };
    });
    const total = bills.reduce((a, b) => a + b.total, 0);
    const paid = bills.reduce((a, b) => a + Math.min(b.paid, Math.max(b.total, 0)), 0);
    return {
      schedule_text: describeIncentiveSchedule(vendor.sale_incentive_schedule) || "",
      units: ledger.units, total: total, paid: paid, outstanding: Math.max(0, total - paid),
      bills: bills, items: ledger.items
    };
  }


  // ===================================================================================
  // INSENTIF VENDOR PER PASANG TERJUAL (barang BELI PUTUS)
  // -----------------------------------------------------------------------------------
  // Kesepakatan: setiap barang yang kita beli dari vendor (mis. Dzaki) berhasil terjual, toko
  // berhutang insentif per pasang ke vendor itu. Besarnya mengikuti TANGGAL TERJUAL dan bisa
  // berubah di tengah kerja sama (jadwal bertanggal di VENDORS.sale_incentive_schedule):
  //   [{ from: "", amount: 20000 }, { from: "2026-11-09", amount: 10000 }]
  //   = 20.000 untuk yang terjual s.d. 8 Nov 2026, 10.000 mulai 9 Nov 2026.
  // Insentif adalah HUTANG ke vendor (kas keluar saat dibayar), BUKAN pengurang laba bulanan
  // (keputusan owner 28/12, sama dengan sheet). Hutangnya dikumpulkan per bulan sebagai tagihan
  // di PEMBELIAN_STOK (INS-<vendor>-<yyyyMM>) dan dibayar lewat menu Pembelian Stok.
  // Titik pencatatan: kasir (tanggal transaksi), serah PO (tanggal diserahkan), retur kasir (baris negatif).
  // ===================================================================================
  const INCENTIVE_BILL_PREFIX = "INS-";

  function dateKeyWIB(d) {
    if (d === "" || d === null || d === undefined) return "";
    if (typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d)) return d;
    const dt = d instanceof Date ? d : new Date(d);
    if (isNaN(dt.getTime())) return "";
    return Utilities.formatDate(dt, "GMT+7", "yyyy-MM-dd");
  }

  /** Jadwal tersimpan (string JSON / array) -> [{from, amount}] urut tanggal; "" = berlaku sejak awal. */
  function parseIncentiveSchedule(raw) {
    if (raw === undefined || raw === null || raw === "") return [];
    let arr = raw;
    if (typeof raw === "string") { try { arr = JSON.parse(raw); } catch (e) { return []; } }
    if (!Array.isArray(arr)) return [];
    return arr.map(r => ({ from: r && r.from ? String(r.from).slice(0, 10) : "", amount: Number(r && r.amount) || 0 }))
      .sort((a, b) => (a.from || "") < (b.from || "") ? -1 : (a.from || "") > (b.from || "") ? 1 : 0);
  }

  /** Validasi input jadwal dari form Pengaturan. Mengembalikan string JSON ("" = tidak ada insentif). */
  function normalizeIncentiveSchedule(input) {
    let arr = input;
    if (typeof input === "string") {
      if (input.trim() === "") return "";
      try { arr = JSON.parse(input); } catch (e) { throw new Error("Format jadwal insentif tidak valid."); }
    }
    if (!Array.isArray(arr)) throw new Error("Format jadwal insentif tidak valid.");
    const seen = {};
    const out = [];
    arr.forEach((r, i) => {
      const from = r && r.from ? String(r.from).trim().slice(0, 10) : "";
      const amtRaw = r ? r.amount : "";
      if (from === "" && (amtRaw === "" || amtRaw === null || amtRaw === undefined) && i > 0) return; // baris kosong
      if (from && !/^\d{4}-\d{2}-\d{2}$/.test(from)) throw new Error("Tanggal mulai insentif baris ke-" + (i + 1) + " tidak valid.");
      const amount = Number(amtRaw);
      if (!isFinite(amount) || amount < 0 || !Number.isInteger(amount)) throw new Error("Insentif baris ke-" + (i + 1) + " harus rupiah bulat dan tidak negatif.");
      if (seen[from]) throw new Error("Tanggal mulai insentif " + (from || "(sejak awal)") + " tercantum dua kali.");
      seen[from] = true;
      out.push({ from: from, amount: amount });
    });
    if (!out.length || out.every(r => r.amount === 0)) return ""; // tidak ada insentif
    return JSON.stringify(parseIncentiveSchedule(out));
  }

  /** Insentif per pasang yang berlaku pada tanggal terjual (yyyy-MM-dd). */
  function incentiveRateOn(schedule, dateKey) {
    let rate = 0;
    parseIncentiveSchedule(schedule).forEach(r => { if (!r.from || r.from <= dateKey) rate = r.amount; });
    return rate;
  }

  function describeIncentiveSchedule(schedule) {
    const s = parseIncentiveSchedule(schedule);
    if (!s.length) return "";
    const fmt = n => "Rp" + Number(n).toLocaleString("id-ID");
    const prevDay = iso => { const d = new Date(iso + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() - 1); return d.toISOString().slice(0, 10); };
    const idDate = iso => Number(iso.slice(8, 10)) + " " + ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"][Number(iso.slice(5, 7)) - 1] + " " + iso.slice(0, 4);
    return s.map((r, i) => {
      const next = s[i + 1];
      const range = next && next.from ? (r.from ? "terjual " + idDate(r.from) + " – " : "terjual s.d. ") + idDate(prevDay(next.from))
        : (r.from ? "terjual mulai " + idDate(r.from) : "sejak awal");
      return fmt(r.amount) + "/pasang (" + range + ")";
    }).join("; ");
  }

  function incentiveBillId(vendorId, dateKey) {
    return INCENTIVE_BILL_PREFIX + String(vendorId).replace(/^VND-/, "") + "-" + dateKey.slice(0, 4) + dateKey.slice(5, 7);
  }
  function isIncentiveBill(purchaseId) { return String(purchaseId || "").indexOf(INCENTIVE_BILL_PREFIX) === 0; }

  const MONTHS_ID = ["Januari", "Februari", "Maret", "April", "Mei", "Juni", "Juli", "Agustus", "September", "Oktober", "November", "Desember"];

  /** Hitung ulang total & status tagihan insentif bulanan dari baris INSENTIF_VENDOR. */
  function refreshIncentiveBill(billId, vendor, dateKey, createdBy) {
    const rows = DatabaseHelper.getAllRows("INSENTIF_VENDOR", r => String(r.bill_id) === String(billId) && String(r.status).toUpperCase() !== "VOID");
    const total = Math.round(rows.reduce((a, r) => a + DatabaseHelper.num(r.amount), 0));
    const paid = DatabaseHelper.getAllRows("PEMBAYARAN_PEMBELIAN", p => String(p.purchase_id) === String(billId))
      .reduce((a, p) => a + DatabaseHelper.num(p.amount), 0);
    const status = total <= 0 ? (paid > 0 ? "PAID" : "UNPAID") : paid >= total ? "PAID" : paid > 0 ? "PARTIAL" : "UNPAID";
    const units = rows.reduce((a, r) => a + DatabaseHelper.num(r.quantity), 0);
    const monthLabel = MONTHS_ID[Number(dateKey.slice(5, 7)) - 1] + " " + dateKey.slice(0, 4);
    const notes = JSON.stringify({
      bill_type: "SALE_INCENTIVE",
      user_notes: "Tagihan insentif " + (vendor.vendor_name || vendor.vendor_id) + " — barang beli putus yang terjual " + monthLabel +
        " (" + units + " pasang). Kesepakatan: " + (describeIncentiveSchedule(vendor.sale_incentive_schedule) || "-"),
      planned_items: []
    });
    const existing = DatabaseHelper.getRowByPk("PEMBELIAN_STOK", "purchase_id", billId);
    if (existing) {
      DatabaseHelper.updateRowByPk("PEMBELIAN_STOK", "purchase_id", billId, { subtotal: total, total_purchase: total, payment_status: status, notes: notes });
    } else {
      DatabaseHelper.insertRow("PEMBELIAN_STOK", {
        purchase_id: billId,
        purchase_date: dateKey,
        vendor_id: vendor.vendor_id,
        supplier_name: vendor.vendor_name || vendor.vendor_id,
        subtotal: total,
        shipping_cost: 0,
        total_purchase: total,
        payment_status: status,
        receiving_status: "FULLY_RECEIVED", // bukan barang: tidak ada yang perlu diterima
        notes: notes,
        created_by: createdBy || "SYSTEM"
      });
    }
    return { bill_id: billId, total: total, paid: paid, payment_status: status };
  }

  /**
   * Catat insentif untuk barang milik sendiri yang keluar karena terjual.
   * lines: [{ batch_id, quantity, source_detail_id }]  (batch_id = DETAIL_PEMBELIAN.purchase_detail_id)
   */
  function recordSaleIncentives(sourceType, sourceId, saleDate, variantId, lines, createdBy) {
    const dateKey = dateKeyWIB(saleDate);
    if (!dateKey) throw new Error("Tanggal terjual untuk insentif vendor tidak valid.");
    const recorded = [];
    const touched = {};
    (lines || []).forEach(line => {
      const qty = DatabaseHelper.num(line.quantity);
      if (!line.batch_id || qty <= 0) return;
      const batch = DatabaseHelper.getRowByPk("DETAIL_PEMBELIAN", "purchase_detail_id", line.batch_id);
      if (!batch) return;
      const purchase = DatabaseHelper.getRowByPk("PEMBELIAN_STOK", "purchase_id", batch.purchase_id);
      if (!purchase || !purchase.vendor_id) return;
      const vendor = DatabaseHelper.getRowByPk("VENDORS", "vendor_id", purchase.vendor_id);
      if (!vendor) return;
      const rate = incentiveRateOn(vendor.sale_incentive_schedule, dateKey);
      if (rate <= 0) return;
      const billId = incentiveBillId(vendor.vendor_id, dateKey);
      const row = {
        incentive_id: DatabaseHelper.newId("INC", new Date()),
        incentive_date: dateKey,
        vendor_id: vendor.vendor_id,
        source_type: sourceType,
        source_id: sourceId,
        source_detail_id: line.source_detail_id || "",
        variant_id: variantId || batch.variant_id,
        purchase_id: batch.purchase_id,
        purchase_detail_id: line.batch_id,
        quantity: qty,
        rate_unit: rate,
        amount: Math.round(qty * rate),
        bill_id: billId,
        status: "ACTIVE",
        notes: "",
        created_by: createdBy || "SYSTEM",
        created_at: new Date()
      };
      DatabaseHelper.insertRow("INSENTIF_VENDOR", row);
      recorded.push(row);
      touched[billId] = { vendor: vendor, dateKey: dateKey };
    });
    Object.keys(touched).forEach(id => refreshIncentiveBill(id, touched[id].vendor, touched[id].dateKey, createdBy));
    return recorded;
  }

  /** Retur barang yang sudah dikenai insentif: baris negatif di tagihan yang sama (hutang ke vendor berkurang). */
  function reverseSaleIncentive(sourceDetailId, quantity, returnDate, reference, createdBy) {
    const qty = DatabaseHelper.num(quantity);
    if (!sourceDetailId || qty <= 0) return null;
    const rows = DatabaseHelper.getAllRows("INSENTIF_VENDOR", r => String(r.source_detail_id) === String(sourceDetailId) && String(r.status).toUpperCase() !== "VOID");
    const orig = rows.filter(r => DatabaseHelper.num(r.quantity) > 0)[0];
    if (!orig) return null;
    const netQty = rows.reduce((a, r) => a + DatabaseHelper.num(r.quantity), 0);
    const take = Math.min(qty, netQty);
    if (take <= 0) return null;
    const rate = DatabaseHelper.num(orig.rate_unit);
    const row = Object.assign({}, orig, {
      incentive_id: DatabaseHelper.newId("INC", new Date()),
      incentive_date: dateKeyWIB(returnDate) || orig.incentive_date,
      source_type: "RETUR",
      quantity: -take,
      amount: -Math.round(take * rate),
      notes: "Retur " + (reference || "") + ": insentif dibatalkan",
      created_by: createdBy || "SYSTEM",
      created_at: new Date()
    });
    DatabaseHelper.insertRow("INSENTIF_VENDOR", row);
    const vendor = DatabaseHelper.getRowByPk("VENDORS", "vendor_id", orig.vendor_id) || { vendor_id: orig.vendor_id };
    refreshIncentiveBill(orig.bill_id, vendor, String(orig.incentive_date), createdBy);
    return row;
  }

  /** Rincian insentif untuk layar (tagihan tertentu / vendor tertentu). */
  function getIncentiveLedger(filter) {
    filter = filter || {};
    const rows = DatabaseHelper.getAllRows("INSENTIF_VENDOR", r =>
      String(r.status).toUpperCase() !== "VOID" &&
      (!filter.bill_id || String(r.bill_id) === String(filter.bill_id)) &&
      (!filter.vendor_id || String(r.vendor_id) === String(filter.vendor_id)));
    const variantMap = {}; DatabaseHelper.getAllRows("VARIAN_PRODUK").forEach(v => { variantMap[v.variant_id] = v; });
    const productMap = {}; DatabaseHelper.getAllRows("MASTER_PRODUK").forEach(p => { productMap[p.product_id] = p; });
    const items = rows.map(r => {
      const v = variantMap[r.variant_id] || {};
      const p = v.product_id ? (productMap[v.product_id] || {}) : {};
      return {
        incentive_id: r.incentive_id, incentive_date: dateKeyWIB(r.incentive_date), source_type: r.source_type, source_id: r.source_id,
        product_name: p.product_name || "", color: v.color || "", size: v.size || "", variant_id: r.variant_id,
        purchase_id: r.purchase_id, quantity: DatabaseHelper.num(r.quantity), rate_unit: DatabaseHelper.num(r.rate_unit),
        amount: DatabaseHelper.num(r.amount), bill_id: r.bill_id, notes: r.notes || ""
      };
    }).sort((a, b) => a.incentive_date < b.incentive_date ? -1 : a.incentive_date > b.incentive_date ? 1 : 0);
    return { items: items, total: items.reduce((a, r) => a + r.amount, 0), units: items.reduce((a, r) => a + r.quantity, 0) };
  }

  return {
    parseIncentiveSchedule: parseIncentiveSchedule,
    normalizeIncentiveSchedule: normalizeIncentiveSchedule,
    incentiveRateOn: incentiveRateOn,
    describeIncentiveSchedule: describeIncentiveSchedule,
    isIncentiveBill: isIncentiveBill,
    recordSaleIncentives: recordSaleIncentives,
    reverseSaleIncentive: reverseSaleIncentive,
    getIncentiveLedger: getIncentiveLedger,
    createVendor: createVendor,
    updateVendor: updateVendor,
    deactivateVendor: deactivateVendor,
    getVendorList: getVendorList,
    getVendorDetail: getVendorDetail,
    getVendorOutstandingPayables: getVendorOutstandingPayables,
    getVendorActiveClaims: getVendorActiveClaims,
    getVendorNetPayableSummary: getVendorNetPayableSummary,
    executeSettlement: executeSettlement,
    getVendorSettlementHistory: getVendorSettlementHistory,
    getVendorDashboardSummary: getVendorDashboardSummary,
    getVendorReconciliationReport: getVendorDashboardSummary
  };
})();
