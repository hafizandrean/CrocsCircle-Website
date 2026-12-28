/**
 * CROCSCIRCLE.ID — PRE-ORDER (PO) ENGINE
 * Version: 1.2.0
 * 
 * Modul Pengelolaan Pre-Order, Pembayaran Bertahap & Pengakuan Omzet:
 * 1. Pembuatan PO Customer (Mendukung Multi-Produk).
 * 2. Pembayaran Bertahap (DP vs Pelunasan) dengan Riwayat Pembayaran Terpisah (PEMBAYARAN_PO).
 * 3. Tiga Dimensi Status Independen:
 *    - Payment Status: UNPAID, PARTIAL, PAID.
 *    - Procurement Status: NOT_ORDERED, ORDERED, IN_TRANSIT, RECEIVED.
 *    - Fulfillment Status: NOT_DELIVERED, DELIVERED, CANCELLED.
 * 4. Aturan Pengakuan Omzet Baku:
 *    - DP dan pembayaran parsial BUKAN omzet bulanan.
 *    - Omzet diakui saat PO LUNAS (PAID) DAN SUDAH DISERAHKAN (DELIVERED).
 *    - Tanggal pengakuan = tanggal terakhir di antara pelunasan dan penyerahan.
 *    - HPP = HPP FIFO aktual saat penyerahan. Dana PO batal yang tidak direfund = pendapatan lain.
 * 5. Integrasi Stok: Booking/Reservasi stok saat barang ada, dan pemotongan saat penyerahan (DELIVERED).
 * 6. Pembatalan: Pelepasan reservasi otomatis dan pencatatan audit refund.
 */

const POService = (function() {

  /**
   * Membuat Pesanan Pre-Order Baru (Mendukung Multi-Produk dalam 1 Batch Pemesanan)
   * 
   * @param {Object} poData
   *   - order_date: Date|string
   *   - customer_name: string
   *   - customer_contact: string (Nomor WhatsApp)
   *   - supplier: string (Vendor pengadaan)
   *   - estimated_arrival: Date|string
   *   - notes: string
   *   - created_by: string
   *   - initial_payment: Object (opsional: { amount, payment_method, notes })
   *   - items: Array of { variant_id, quantity, selling_price, estimated_hpp_unit, notes }
   *     estimated_hpp_unit = perkiraan modal per unit (harga beli dari supplier). Dipakai sebagai HPP
   *     sementara bila omzet PO diakui saat lunas sebelum barangnya datang.
   */
  function createPreOrder(poData) {
    if (!poData) throw new Error("Data PO wajib diisi.");
    if (!poData.customer_name || poData.customer_name.trim() === "") {
      throw new Error("Nama customer wajib diisi.");
    }

    // Normalisasi input jika dikirim dari single-item form
    if ((!poData.items || !Array.isArray(poData.items) || poData.items.length === 0) && poData.variant_id) {
      poData.items = [{
        variant_id: poData.variant_id,
        quantity: poData.quantity || 1,
        selling_price: poData.agreed_price !== undefined ? poData.agreed_price : poData.selling_price,
        estimated_hpp_unit: poData.estimated_hpp_unit,
        notes: poData.notes || ""
      }];
    }

    if (!poData.supplier && poData.supplier_info) {
      poData.supplier = poData.supplier_info;
    }
    if (!poData.estimated_arrival && poData.target_eta) {
      poData.estimated_arrival = poData.target_eta;
    }

    if ((!poData.initial_payment || !poData.initial_payment.amount) && Number(poData.initial_dp) > 0) {
      poData.initial_payment = {
        amount: Number(poData.initial_dp),
        payment_method: poData.initial_dp_method || "TRANSFER_BCA",
        notes: "DP Awal Pre-Order"
      };
    }

    if (!poData.items || !Array.isArray(poData.items) || poData.items.length === 0) {
      throw new Error("PO harus memiliki minimal 1 item produk.");
    }

    return DatabaseHelper.withLock(30000, function() {
      const now = new Date();
      const orderDate = poData.order_date ? new Date(poData.order_date) : now;
      const createdBy = poData.created_by || "SYSTEM";
      const poGroupId = DatabaseHelper.newId("POG", now);

      assertOpen(orderDate);
      const createdItems = [];
      let totalOrderAmount = 0;

      // 1. Buat Baris untuk Setiap Item PO
      for (let i = 0; i < poData.items.length; i++) {
        const item = poData.items[i];
        const qty = Number(item.quantity);
        const price = Number(item.selling_price);

        if (!item.variant_id) throw new Error("Item PO ke-" + (i + 1) + " tidak memiliki variant_id.");
        if (!Number.isInteger(qty) || qty <= 0) throw new Error("Kuantitas item PO ke-" + (i + 1) + " harus bilangan bulat lebih dari 0.");
        if (!Number.isInteger(price) || price < 0) throw new Error("Harga jual item PO ke-" + (i + 1) + " harus rupiah bulat dan tidak negatif.");
        const estUnitRaw = item.estimated_hpp_unit;
        const estUnit = (estUnitRaw === "" || estUnitRaw === null || estUnitRaw === undefined) ? 0 : Number(estUnitRaw);
        if (!Number.isInteger(estUnit) || estUnit < 0) throw new Error("Perkiraan modal item PO ke-" + (i + 1) + " harus rupiah bulat dan tidak negatif.");

        const subtotal = qty * price;
        totalOrderAmount += subtotal;

        const poId = DatabaseHelper.newId("PO", now) + "-" + (i + 1);

        const poRecord = {
          po_id: poId,
          order_date: orderDate,
          customer_name: poData.customer_name.trim(),
          customer_contact: poData.customer_contact || "",
          variant_id: item.variant_id,
          quantity: qty,
          selling_price: price,
          total_order: subtotal,
          supplier: poData.supplier || "",
          estimated_arrival: poData.estimated_arrival ? new Date(poData.estimated_arrival) : "",
          payment_status: "UNPAID",
          procurement_status: "NOT_ORDERED",
          fulfillment_status: "NOT_DELIVERED",
          settlement_date: "",
          estimated_hpp: estUnit * qty,
          notes: (poData.notes ? poData.notes + " | " : "") + "Group: " + poGroupId + (item.notes ? " | " + item.notes : ""),
          created_by: createdBy
        };

        DatabaseHelper.insertRow("PRE_ORDER", poRecord);
        createdItems.push(poRecord);
      }

      // 2. Jika ada Pembayaran Awal (DP) — tidak boleh melebihi total tagihan
      if (poData.initial_payment && Number(poData.initial_payment.amount) > 0) {
        const dpAmount = Number(poData.initial_payment.amount);
        if (!Number.isInteger(dpAmount)) throw new Error("Nominal DP harus rupiah bulat.");
        if (dpAmount > totalOrderAmount) {
          throw new Error("DP (Rp" + dpAmount.toLocaleString("id-ID") + ") melebihi total tagihan PO (Rp" + totalOrderAmount.toLocaleString("id-ID") + ").");
        }
        const paymentDate = poData.initial_payment.payment_date ? new Date(poData.initial_payment.payment_date) : now;
        
        // Alokasikan DP ke item-item PO secara berurutan
        let remainingDp = dpAmount;
        createdItems.forEach(item => {
          if (remainingDp <= 0) return;
          const take = Math.min(item.total_order, remainingDp);
          remainingDp -= take;

          recordPayment(item.po_id, {
            amount: take,
            payment_method: poData.initial_payment.payment_method || "QRIS",
            payment_date: paymentDate,
            notes: (poData.initial_payment.notes || "DP Awal") + " [Group Total: " + dpAmount + "]",
            created_by: createdBy
          });
        });
      }

      DatabaseHelper.logActivity(
        createdBy,
        "CREATE_PRE_ORDER",
        "PRE_ORDER",
        poGroupId,
        "PO dibuat untuk " + poData.customer_name + " (" + createdItems.length + " item). Total tagihan: Rp" + totalOrderAmount
      );

      return {
        success: true,
        poGroupId: poGroupId,
        po_id: createdItems.length > 0 ? createdItems[0].po_id : null,
        totalOrderAmount: totalOrderAmount,
        total_amount: totalOrderAmount,
        items: createdItems
      };
    });
  }

  function sumPayments(poId) {
    let gross = 0;
    let refunds = 0;
    DatabaseHelper.getAllRows("PEMBAYARAN_PO", p => String(p.po_id) === String(poId)).forEach(p => {
      const amt = DatabaseHelper.num(p.amount);
      if (amt > 0) gross += amt; else if (amt < 0) refunds += -amt;
    });
    return { gross: gross, refunds: refunds, net: gross - refunds };
  }

  /**
   * Jumlah unit yang sedang di-booking oleh PO ini.
   * Memakai kolom reserved_qty; untuk data lama (kolom kosong) dihitung dari riwayat MUTASI_STOK.
   */
  function getReservedQty(po) {
    if (po.reserved_qty !== "" && po.reserved_qty !== undefined && po.reserved_qty !== null) {
      return { qty: Math.max(0, parseInt(po.reserved_qty, 10) || 0), category: String(po.reserved_category || "OWNED").toUpperCase() };
    }
    let qty = 0;
    let category = "OWNED";
    DatabaseHelper.getAllRows("MUTASI_STOK", m => String(m.reference_id) === String(po.po_id) &&
      (m.movement_type === "STOCK_RESERVATION" || m.movement_type === "RELEASE_RESERVATION")).forEach(m => {
      qty += DatabaseHelper.num(m.quantity);
      if (m.movement_type === "STOCK_RESERVATION") category = String(m.stock_category || "OWNED").toUpperCase();
    });
    return { qty: Math.max(0, qty), category: category };
  }

  function assertOpen(date) {
    if (typeof ClosingService !== "undefined" && ClosingService.assertPeriodOpenForTransaction) {
      ClosingService.assertPeriodOpenForTransaction(date);
    }
  }

  /**
   * Mencatat Pembayaran untuk Item PO Tertentu (DP atau Pelunasan)
   * - Tidak boleh untuk PO yang dibatalkan.
   * - Tidak boleh melebihi sisa tagihan (kelebihan bayar ditolak).
   */
  function recordPayment(poId, paymentData) {
    if (!poId) throw new Error("poId wajib diisi.");
    if (!paymentData) throw new Error("paymentData wajib diisi.");

    return DatabaseHelper.withLock(30000, function() {
      const rawAmt = paymentData.amount !== undefined ? paymentData.amount : paymentData.payment_amount;
      const amount = Number(rawAmt);
      if (!isFinite(amount) || amount <= 0) {
        throw new Error("Nominal pembayaran harus lebih dari 0.");
      }
      if (!Number.isInteger(amount)) {
        throw new Error("Nominal pembayaran harus dalam rupiah bulat (tanpa desimal).");
      }

      const poRow = DatabaseHelper.getRowByPk("PRE_ORDER", "po_id", poId);
      if (!poRow) throw new Error("PO dengan ID " + poId + " tidak ditemukan.");

      const idempTag = paymentData.idempotency_key ? "[IDEMP:" + paymentData.idempotency_key + "]" : "";
      if (idempTag) {
        const existingIdemp = DatabaseHelper.getAllRows("PEMBAYARAN_PO", p => p.notes && String(p.notes).indexOf(idempTag) !== -1);
        if (existingIdemp.length > 0) {
          const p = existingIdemp[0];
          return {
            success: true,
            idempotent: true,
            payment_id: p.payment_id,
            po_id: p.po_id,
            amount_paid: DatabaseHelper.num(p.amount),
            payment_status: poRow.payment_status,
            new_status: poRow.payment_status
          };
        }
      }

      if (poRow.fulfillment_status === "CANCELLED") {
        throw new Error("PO " + poId + " sudah dibatalkan. Pembayaran tidak dapat dicatat.");
      }

      const totalOrder = DatabaseHelper.num(poRow.total_order);
      const before = sumPayments(poId);
      const remainingBefore = totalOrder - before.net;
      if (amount > remainingBefore) {
        throw new Error("Nominal pembayaran (Rp" + amount.toLocaleString("id-ID") + ") melebihi sisa tagihan PO (Rp" +
          Math.max(0, remainingBefore).toLocaleString("id-ID") + ").");
      }

      const now = new Date();
      const paymentDate = paymentData.payment_date ? new Date(paymentData.payment_date) : now;
      if (isNaN(paymentDate.getTime())) throw new Error("Tanggal pembayaran tidak valid.");
      const createdBy = paymentData.created_by || "SYSTEM";
      assertOpen(paymentDate);

      const paymentId = DatabaseHelper.newId("POP", now);
      DatabaseHelper.insertRow("PEMBAYARAN_PO", {
        payment_id: paymentId,
        po_id: poId,
        payment_date: paymentDate,
        amount: amount,
        payment_method: paymentData.payment_method || "QRIS",
        notes: (paymentData.notes || "") + (idempTag ? " " + idempTag : ""),
        created_by: createdBy
      });

      const totalPaid = before.net + amount;
      const remainingBalance = Math.max(0, totalOrder - totalPaid);
      let newPaymentStatus = "UNPAID";
      let settlementDate = "";
      if (totalPaid >= totalOrder) {
        newPaymentStatus = "PAID";
        settlementDate = paymentDate; // tanggal pelunasan penuh
      } else if (totalPaid > 0) {
        newPaymentStatus = "PARTIAL";
      }

      DatabaseHelper.updateRowByPk("PRE_ORDER", "po_id", poId, {
        payment_status: newPaymentStatus,
        settlement_date: settlementDate
      });

      DatabaseHelper.logActivity(
        createdBy,
        "RECORD_PO_PAYMENT",
        "PRE_ORDER",
        poId,
        "Pembayaran " + paymentId + " sebesar Rp" + amount + " (" + newPaymentStatus + "). Total terbayar: Rp" + totalPaid + "/" + totalOrder
      );

      return {
        success: true,
        payment_id: paymentId,
        po_id: poId,
        amount_paid: amount,
        total_paid: totalPaid,
        total_order: totalOrder,
        remaining_balance: remainingBalance,
        payment_status: newPaymentStatus,
        new_status: newPaymentStatus,
        settlement_date: settlementDate ? Utilities.formatDate(settlementDate, "Asia/Jakarta", "yyyy-MM-dd") : ""
      };
    });
  }

  /**
   * Mengambil data PO lengkap beserta riwayat pembayarannya
   */
  function getPOById(poId) {
    if (!poId) throw new Error("poId wajib diisi.");
    const po = DatabaseHelper.getRowByPk("PRE_ORDER", "po_id", poId);
    if (!po) return null;

    const payments = DatabaseHelper.getAllRows("PEMBAYARAN_PO", p => String(p.po_id) === String(poId));
    const sums = sumPayments(poId);
    const totalOrder = DatabaseHelper.num(po.total_order);

    return {
      po: po,
      payments: payments,
      total_paid: sums.net,
      remaining_balance: Math.max(0, totalOrder - sums.net)
    };
  }

  /**
   * Memperbarui Status Pengadaan Supplier (Procurement Status)
   */
  function updateProcurementStatus(poId, newStatus, createdBy) {
    return DatabaseHelper.withLock(30000, function() {
      const validStatuses = ["NOT_ORDERED", "ORDERED", "IN_TRANSIT", "RECEIVED"];
      if (!validStatuses.includes(newStatus)) {
        throw new Error("Status pengadaan tidak valid: " + newStatus);
      }

      const po = DatabaseHelper.getRowByPk("PRE_ORDER", "po_id", poId);
      if (!po) throw new Error("PO " + poId + " tidak ditemukan.");
      if (po.fulfillment_status === "CANCELLED") throw new Error("PO " + poId + " sudah dibatalkan.");

      DatabaseHelper.updateRowByPk("PRE_ORDER", "po_id", poId, {
        procurement_status: newStatus
      });

      DatabaseHelper.logActivity(createdBy, "UPDATE_PO_PROCUREMENT", "PRE_ORDER", poId, "Status pengadaan diubah menjadi " + newStatus);
      return { success: true, poId: poId, procurement_status: newStatus };
    });
  }

  /**
   * Booking Stok Milik Sendiri untuk PO ketika Barang Fisik Telah Tersedia.
   * HPP TIDAK ditebak di sini: HPP diambil dari FIFO aktual saat barang diserahkan.
   */
  function allocateStockForPO(poId, stockCategory, createdBy) {
    return DatabaseHelper.withLock(30000, function() {
      const po = DatabaseHelper.getRowByPk("PRE_ORDER", "po_id", poId);
      if (!po) throw new Error("PO " + poId + " tidak ditemukan.");
      if (po.fulfillment_status === "DELIVERED" || po.fulfillment_status === "CANCELLED") {
        throw new Error("Tidak dapat mereservasi PO yang sudah selesai atau dibatalkan.");
      }
      const category = String(stockCategory || "OWNED").toUpperCase();
      if (category !== "OWNED") {
        throw new Error("Booking PO hanya dari stok milik sendiri (OWNED). Barang titipan vendor dijual melalui kasir agar hak vendor tercatat.");
      }

      const existing = getReservedQty(po);
      const qty = parseInt(po.quantity, 10) || 0;
      if (existing.qty >= qty) {
        throw new Error("Stok untuk PO " + poId + " sudah di-booking sebelumnya (" + existing.qty + " unit).");
      }
      const toReserve = qty - existing.qty;
      const res = InventoryService.reserveStock(poId, po.variant_id, toReserve, "OWNED", createdBy);

      DatabaseHelper.updateRowByPk("PRE_ORDER", "po_id", poId, {
        reserved_qty: existing.qty + toReserve,
        reserved_category: "OWNED",
        hpp_status: "PENDING_FULFILLMENT"
      });

      DatabaseHelper.logActivity(createdBy, "ALLOCATE_PO_STOCK", "PRE_ORDER", poId, "Stok " + toReserve + " unit berhasil di-booking untuk PO " + poId);
      return Object.assign({}, res, { reserved_qty: existing.qty + toReserve, hpp_status: "PENDING_FULFILLMENT" });
    });
  }

  /**
   * Penyerahan Barang PO kepada Pelanggan (Fulfillment).
   * Memotong batch FIFO dan mencatat HPP aktual pada PO.
   */
  function fulfillPO(poId, stockCategory, createdBy, fulfillmentDate, sourceBatchId) {
    return DatabaseHelper.withLock(30000, function() {
      const po = DatabaseHelper.getRowByPk("PRE_ORDER", "po_id", poId);
      if (!po) throw new Error("PO " + poId + " tidak ditemukan.");
      if (po.fulfillment_status === "DELIVERED") {
        throw new Error("PO ini sudah pernah diserahkan sebelumnya.");
      }
      if (po.fulfillment_status === "CANCELLED") {
        throw new Error("Tidak dapat menyerahkan PO yang telah dibatalkan.");
      }
      const now = new Date();
      const deliveredAt = fulfillmentDate ? new Date(fulfillmentDate) : now;
      if (isNaN(deliveredAt.getTime())) throw new Error("Tanggal penyerahan tidak valid.");
      if (deliveredAt.getTime() > now.getTime() + 5 * 60 * 1000) throw new Error("Tanggal penyerahan tidak boleh di masa depan.");
      assertOpen(deliveredAt);

      const reserved = getReservedQty(po);
      if (reserved.qty > 0 && reserved.category !== "OWNED") {
        throw new Error("PO ini di-booking dari stok titipan (data lama). Batalkan booking lalu jual melalui kasir agar hak vendor tercatat.");
      }
      const res = InventoryService.fulfillReservedStock(poId, po.variant_id, po.quantity, "OWNED", createdBy, reserved.qty, sourceBatchId || "");

      DatabaseHelper.updateRowByPk("PRE_ORDER", "po_id", poId, {
        fulfillment_status: "DELIVERED",
        fulfillment_date: deliveredAt,
        reserved_qty: 0,
        allocated_hpp: res.total_hpp,
        hpp_status: "RECOGNIZED"
      });

      // Insentif vendor per pasang terjual (barang beli putus, mis. Dzaki): dihitung pada tanggal barang diserahkan.
      if (typeof VendorService !== "undefined" && VendorService.recordSaleIncentives) VendorService.recordSaleIncentives("PO", poId, deliveredAt, po.variant_id,
        (res.allocations || []).map(a => ({ batch_id: a.batch_id, quantity: a.quantity, source_detail_id: poId + ":" + a.batch_id })), createdBy);

      DatabaseHelper.logActivity(createdBy, "FULFILL_PO", "PRE_ORDER", poId, "Barang PO " + poId + " diserahkan kepada customer. HPP FIFO: Rp" + res.total_hpp);
      return { success: true, poId: poId, fulfillment_status: "DELIVERED", allocated_hpp: res.total_hpp };
    });
  }

  /**
   * Pembatalan Pesanan PO & Pencatatan Refund Akumulatif.
   * Dana yang TIDAK direfund menjadi "Pendapatan Lain (DP Hangus)" pada bulan pembatalan.
   */
  function cancelPO(poId, reason, refundAmount, paymentMethod, stockCategory, createdBy, idempotencyKey) {
    // Kompatibilitas tanda tangan lama: cancelPO(poId, reason, stockCategory, createdBy)
    if (typeof refundAmount === "string" && /^(OWNED|CONSIGNMENT)$/i.test(refundAmount)) {
      createdBy = paymentMethod;
      stockCategory = refundAmount;
      paymentMethod = undefined;
      refundAmount = 0;
    }
    return DatabaseHelper.withLock(30000, function() {
      const po = DatabaseHelper.getRowByPk("PRE_ORDER", "po_id", poId);
      if (!po) throw new Error("PO " + poId + " tidak ditemukan.");
      if (po.fulfillment_status === "DELIVERED") {
        throw new Error("PO yang sudah diserahkan (DELIVERED) tidak dapat dibatalkan melalui fungsi ini.");
      }
      const refTag = idempotencyKey ? "[Ref: " + idempotencyKey + "]" : "";
      if (refTag) {
        const existingRef = DatabaseHelper.getAllRows("PEMBAYARAN_PO", p => p.notes && String(p.notes).indexOf(refTag) !== -1);
        if (existingRef.length > 0) {
          return {
            success: true,
            idempotent: true,
            poId: poId,
            fulfillment_status: po.fulfillment_status,
            payment_status: po.payment_status
          };
        }
      }

      const refundAmt = refundAmount !== undefined && refundAmount !== null && refundAmount !== "" ? Number(refundAmount) : 0;
      if (!isFinite(refundAmt) || refundAmt < 0 || !Number.isInteger(refundAmt)) {
        throw new Error("Nominal refund harus rupiah bulat dan tidak negatif.");
      }

      const alreadyCancelled = po.fulfillment_status === "CANCELLED";
      if (alreadyCancelled) {
        if (po.payment_status === "REFUNDED") {
          throw new Error("PO ini sudah dibatalkan dan seluruh dana telah direfund penuh (Maksimal refund sisa: Rp0).");
        }
        if (refundAmt <= 0) {
          throw new Error("PO ini sudah dibatalkan sebelumnya.");
        }
      }

      const now = new Date();
      const creator = createdBy || "SYSTEM";
      assertOpen(now);

      const sums = sumPayments(poId);
      const maxRefundAllowed = Math.max(0, sums.net);

      if (refundAmt > 0) {
        if (refundAmt > maxRefundAllowed) {
          throw new Error("Nominal refund (Rp" + refundAmt.toLocaleString("id-ID") + ") melebihi sisa dana yang dapat direfund (Rp" + maxRefundAllowed.toLocaleString("id-ID") + " dari total pembayaran diterima Rp" + sums.gross.toLocaleString("id-ID") + ").");
        }
        DatabaseHelper.insertRow("PEMBAYARAN_PO", {
          payment_id: DatabaseHelper.newId("REF", now),
          po_id: poId,
          payment_date: now,
          amount: -refundAmt,
          payment_method: paymentMethod || "TRANSFER_BCA",
          notes: "Refund Pembatalan PO: " + (reason || "Pembatalan pesanan") + (refTag ? " " + refTag : ""),
          created_by: creator
        });
      }

      // Lepaskan HANYA booking milik PO ini
      let reservationReleased = false;
      if (!alreadyCancelled) {
        const reserved = getReservedQty(po);
        if (reserved.qty > 0) {
          InventoryService.releaseReservation(poId, po.variant_id, reserved.qty, reserved.category, creator);
          reservationReleased = true;
        }
      }

      const newTotalRefund = sums.refunds + refundAmt;
      let newPaymentStatus = po.payment_status;
      if (sums.gross > 0) {
        if (newTotalRefund >= sums.gross) newPaymentStatus = "REFUNDED";
        else if (newTotalRefund > 0) newPaymentStatus = "PARTIAL_REFUNDED";
      } else {
        newPaymentStatus = "UNPAID";
      }

      const updates = {
        fulfillment_status: "CANCELLED",
        payment_status: newPaymentStatus,
        reserved_qty: 0
      };
      if (!alreadyCancelled) {
        updates.cancelled_at = now;
        updates.notes = (po.notes ? po.notes + " | " : "") + "DIBATALKAN: " + (reason || "Tanpa alasan");
      }
      DatabaseHelper.updateRowByPk("PRE_ORDER", "po_id", poId, updates);

      DatabaseHelper.logActivity(
        creator,
        "CANCEL_PO",
        "PRE_ORDER",
        poId,
        "PO " + poId + " dibatalkan. Alasan: " + reason + ". Refund: Rp" + refundAmt + " (" + newPaymentStatus + "). Reservasi dilepas: " + reservationReleased
      );

      return {
        success: true,
        poId: poId,
        fulfillment_status: "CANCELLED",
        payment_status: newPaymentStatus,
        refund_amount: refundAmt,
        total_paid_received: sums.gross,
        total_refunded: newTotalRefund,
        retained_amount: sums.net - refundAmt,
        reservation_released: reservationReleased
      };
    });
  }

  /**
   * Mengambil Daftar Pre-Order Terfilter untuk Antarmuka Admin
   * 
   * @param {Object} [filters] { payment_status, procurement_status, fulfillment_status, startDate, endDate, search }
   * @param {string} [callerToken]
   */
  // ---------------------------------------------------------------------------
  // PROSPEK CRM: calon pembeli yang belum bayar. Tidak memengaruhi stok, tagihan, kas, maupun laba.
  // stage: TANYA (baru tanya) → BELUM_BAYAR (sudah pilih produk) → JADI_PO (sudah dibuat PO) / BATAL
  // ---------------------------------------------------------------------------
  const PROSPECT_STAGES = ["TANYA", "BELUM_BAYAR", "JADI_PO", "BATAL"];

  function addProspect(data) {
    if (!data || !String(data.customer_name || "").trim()) throw new Error("Nama calon pembeli wajib diisi.");
    const stage = String(data.stage || "TANYA").toUpperCase();
    if (PROSPECT_STAGES.indexOf(stage) === -1) throw new Error("Tahap prospek tidak valid: " + stage);
    const now = new Date();
    const row = {
      prospect_id: DatabaseHelper.newId("PRS", now), batch: data.batch || "", customer_name: String(data.customer_name).trim(),
      customer_contact: data.customer_contact || "", product_text: data.product_text || "", color: data.color || "", size: data.size || "",
      price: Number(data.price) || 0, paid: Number(data.paid) || 0, status_text: data.status_text || "", pj: data.pj || "",
      chat_date: data.chat_date || "", stage: stage, notes: data.notes || "", converted_po_id: "",
      created_by: data.created_by || "SYSTEM", created_at: now, updated_at: now
    };
    DatabaseHelper.insertRow("PROSPEK_PO", row);
    return { success: true, prospect_id: row.prospect_id };
  }

  function listProspects() {
    let rows = [];
    try { rows = DatabaseHelper.getAllRows("PROSPEK_PO"); } catch (e) { rows = []; }
    const order = { BELUM_BAYAR: 0, TANYA: 1, JADI_PO: 2, BATAL: 3 };
    rows.sort((a, b) => (order[a.stage] - order[b.stage]) || (new Date(b.chat_date || 0).getTime() - new Date(a.chat_date || 0).getTime()));
    return { success: true, count: rows.length, prospects: rows };
  }

  function updateProspectStage(prospectId, stage, notes, updatedBy, convertedPoId) {
    const st = String(stage || "").toUpperCase();
    if (PROSPECT_STAGES.indexOf(st) === -1) throw new Error("Tahap prospek tidak valid: " + stage);
    const row = DatabaseHelper.getRowByPk("PROSPEK_PO", "prospect_id", prospectId);
    if (!row) throw new Error("Prospek " + prospectId + " tidak ditemukan.");
    DatabaseHelper.updateRowByPk("PROSPEK_PO", "prospect_id", prospectId, {
      stage: st, notes: notes !== undefined && notes !== null ? String(notes) : row.notes,
      converted_po_id: convertedPoId || row.converted_po_id || "", updated_at: new Date()
    });
    DatabaseHelper.logActivity(updatedBy || "SYSTEM", "UPDATE_PROSPECT", "PRE_ORDER", prospectId, "Prospek " + row.customer_name + " → " + st);
    return { success: true, prospect_id: prospectId, stage: st };
  }

  function getPOList(filters, callerToken) {
    filters = filters || {};
    const allPOs = DatabaseHelper.getAllRows("PRE_ORDER");
    const allVariants = DatabaseHelper.getAllRows("VARIAN_PRODUK");
    const allProducts = DatabaseHelper.getAllRows("MASTER_PRODUK");
    const allPayments = DatabaseHelper.getAllRows("PEMBAYARAN_PO");

    const variantMap = {};
    allVariants.forEach(v => { variantMap[v.variant_id] = v; });

    const productMap = {};
    allProducts.forEach(p => { productMap[p.product_id] = p; });

    const paymentByPo = {};
    allPayments.forEach(p => {
      if (!paymentByPo[p.po_id]) paymentByPo[p.po_id] = [];
      paymentByPo[p.po_id].push(p);
    });

    const filtered = allPOs.filter(po => {
      if (!po.po_id) return false;

      // Filter Tanggal
      if (filters.startDate) {
        const start = new Date(filters.startDate);
        const oDate = new Date(po.order_date);
        if (oDate < start) return false;
      }
      if (filters.endDate) {
        const end = new Date(filters.endDate);
        end.setHours(23, 59, 59, 999);
        const oDate = new Date(po.order_date);
        if (oDate > end) return false;
      }

      // Filter Status
      if (filters.payment_status && filters.payment_status !== "ALL") {
        if (String(po.payment_status).toUpperCase() !== String(filters.payment_status).toUpperCase()) return false;
      }
      if (filters.procurement_status && filters.procurement_status !== "ALL") {
        if (String(po.procurement_status).toUpperCase() !== String(filters.procurement_status).toUpperCase()) return false;
      }
      if (filters.fulfillment_status && filters.fulfillment_status !== "ALL") {
        if (String(po.fulfillment_status).toUpperCase() !== String(filters.fulfillment_status).toUpperCase()) return false;
      }

      // Filter Search
      if (filters.search) {
        const q = String(filters.search).toLowerCase();
        const v = variantMap[po.variant_id] || {};
        const p = productMap[v.product_id] || {};
        const matchId = String(po.po_id).toLowerCase().includes(q);
        const matchCust = String(po.customer_name).toLowerCase().includes(q);
        const matchPhone = String(po.customer_contact).toLowerCase().includes(q);
        const matchProd = String(p.product_name).toLowerCase().includes(q);
        const matchSku = String(v.sku).toLowerCase().includes(q);
        if (!matchId && !matchCust && !matchPhone && !matchProd && !matchSku) return false;
      }

      return true;
    });

    // Urutkan berdasarkan tanggal pemesanan menurun
    filtered.sort((a, b) => new Date(b.order_date) - new Date(a.order_date));

    // Petakan dengan informasi varian dan pembayaran
    const resultList = filtered.map(po => {
      const v = variantMap[po.variant_id] || {};
      const p = productMap[v.product_id] || {};
      const payments = paymentByPo[po.po_id] || [];

      let totalPaid = 0;
      let totalRefund = 0;
      payments.forEach(pay => {
        const amt = Number(pay.amount) || 0;
        if (amt > 0) totalPaid += amt;
        else if (amt < 0) totalRefund += Math.abs(amt);
      });

      const netPaid = Math.max(0, totalPaid - totalRefund);
      const totalOrder = Number(po.total_order) || 0;
      const remainingBalance = Math.max(0, totalOrder - netPaid);

      return {
        po_id: po.po_id,
        order_date: po.order_date,
        customer_name: po.customer_name,
        customer_contact: po.customer_contact,
        variant_id: po.variant_id,
        sku: v.sku || "-",
        product_name: p.product_name || "Produk PO",
        model: p.model || "",
        color: v.color || "-",
        size: v.size || "-",
        quantity: Number(po.quantity) || 1,
        selling_price: Number(po.selling_price) || 0,
        total_order: totalOrder,
        total_amount: totalOrder,
        reserved_qty: getReservedQty(po).qty,
        fulfillment_date: po.fulfillment_date || "",
        allocated_hpp: DatabaseHelper.num(po.allocated_hpp),
        hpp_status: po.hpp_status || "",
        supplier: po.supplier || "-",
        estimated_arrival: po.estimated_arrival,
        payment_status: po.payment_status,
        procurement_status: po.procurement_status,
        fulfillment_status: po.fulfillment_status,
        settlement_date: po.settlement_date,
        total_paid: netPaid,
        gross_paid: totalPaid,
        total_refund: totalRefund,
        remaining_balance: remainingBalance,
        notes: po.notes || "",
        created_by: po.created_by || "SYSTEM"
      };
    });

    return {
      success: true,
      count: resultList.length,
      pre_orders: resultList
    };
  }

  /**
   * Omzet PO yang diakui pada bulan tertentu.
   * Diakui HANYA bila PO LUNAS (PAID) dan SUDAH DISERAHKAN (DELIVERED),
   * pada tanggal = yang terakhir di antara tanggal pelunasan dan tanggal penyerahan.
   * HPP = HPP FIFO aktual saat penyerahan.
   * Juga menghitung pendapatan lain dari dana PO batal yang tidak direfund (DP hangus).
   */
  function getRecognizedMonthlyPO(month, year) {
    let targetMonth, targetYear;
    if (typeof month === 'string' && month.includes('-') && (!year || isNaN(year))) {
      const parts = month.split('-');
      targetYear = parseInt(parts[0], 10);
      targetMonth = parseInt(parts[1], 10);
    } else {
      targetMonth = parseInt(month, 10);
      targetYear = parseInt(year, 10);
    }
    const num = DatabaseHelper.num;
    const targetKey = targetYear * 12 + (targetMonth - 1);
    const keyOf = function(v) {
      if (v === "" || v === null || v === undefined) return null;
      const d = v instanceof Date ? v : new Date(v);
      if (isNaN(d.getTime())) return null;
      return d.getFullYear() * 12 + d.getMonth();
    };
    const toTime = function(v) {
      if (v === "" || v === null || v === undefined) return null;
      const d = v instanceof Date ? v : new Date(v);
      return isNaN(d.getTime()) ? null : d.getTime();
    };

    const modeRow = DatabaseHelper.getRowByPk("PENGATURAN", "setting_key", "PO_REVENUE_RECOGNITION");
    const mode = modeRow && String(modeRow.setting_value).trim().toUpperCase() === "SETTLEMENT" ? "SETTLEMENT" : "DELIVERY";

    const allPOs = DatabaseHelper.getAllRows("PRE_ORDER");
    const paymentsByPo = {};
    DatabaseHelper.getAllRows("PEMBAYARAN_PO").forEach(p => {
      (paymentsByPo[p.po_id] = paymentsByPo[p.po_id] || []).push(p);
    });

    const recognized = [];
    const pendingHppPOs = [];
    let totalRecognizedOmzet = 0;
    let totalRecognizedHpp = 0;
    let forfeitedIncome = 0;
    const forfeitedRecords = [];

    let estimatedHppUsed = 0;
    let hppTrueUp = 0;
    const estimatedRecords = [];
    const trueUpRecords = [];

    allPOs.forEach(po => {
      const recognizable = mode === "SETTLEMENT"
        ? (po.payment_status === "PAID" && po.fulfillment_status !== "CANCELLED")
        : (po.payment_status === "PAID" && po.fulfillment_status === "DELIVERED");
      if (recognizable) {
        const sTime = toTime(po.settlement_date);
        const fTime = toTime(po.fulfillment_date);
        let recTime;
        if (mode === "SETTLEMENT") recTime = sTime;
        else recTime = (sTime === null && fTime === null) ? null : Math.max(sTime || 0, fTime || 0);
        const recKey = recTime === null ? null : keyOf(new Date(recTime));
        const hppKnown = po.fulfillment_status === "DELIVERED" &&
          (String(po.hpp_status).toUpperCase() === "RECOGNIZED" || num(po.allocated_hpp) > 0);
        const fKey = keyOf(po.fulfillment_date);
        const estimated = num(po.estimated_hpp);
        // Mode SETTLEMENT (cara sheet): omzet diakui di bulan lunas. Bila barang belum diserahkan
        // sampai akhir bulan itu, HPP memakai perkiraan modal; selisih dengan HPP FIFO sebenarnya
        // dibukukan di bulan barang diserahkan (tidak mengubah bulan yang sudah ditutup).
        const usesEstimate = mode === "SETTLEMENT" && estimated > 0 && recKey !== null &&
          !(hppKnown && fKey !== null && fKey <= recKey);

        if (usesEstimate && hppKnown && fKey === targetKey && recKey < targetKey) {
          const diff = num(po.allocated_hpp) - estimated;
          if (diff !== 0) {
            hppTrueUp += diff;
            trueUpRecords.push({ po_id: po.po_id, estimated_hpp: estimated, actual_hpp: num(po.allocated_hpp), difference: diff });
          }
        }

        if (recKey === null || recKey !== targetKey) return;
        totalRecognizedOmzet += num(po.total_order);
        if (usesEstimate) {
          totalRecognizedHpp += estimated;
          estimatedHppUsed += estimated;
          estimatedRecords.push(po);
        } else if (hppKnown) {
          totalRecognizedHpp += num(po.allocated_hpp);
        } else {
          pendingHppPOs.push(po);
        }
        recognized.push(po);
        return;
      }

      if (po.fulfillment_status === "CANCELLED") {
        const cancelKey = keyOf(po.cancelled_at);
        if (cancelKey === null || targetKey < cancelKey) return;
        const pmts = paymentsByPo[po.po_id] || [];
        let amount = 0;
        if (targetKey === cancelKey) {
          pmts.forEach(p => {
            const amt = num(p.amount);
            const k = keyOf(p.payment_date);
            if (amt > 0) amount += amt;
            else if (amt < 0 && k !== null && k <= cancelKey) amount += amt;
          });
        } else {
          pmts.forEach(p => {
            const amt = num(p.amount);
            if (amt < 0 && keyOf(p.payment_date) === targetKey) amount += amt;
          });
        }
        if (amount !== 0) {
          forfeitedIncome += amount;
          forfeitedRecords.push({ po_id: po.po_id, amount: amount });
        }
      }
    });

    return {
      month: targetMonth,
      year: targetYear,
      recognition_mode: mode,
      count: recognized.length,
      totalOmzet: totalRecognizedOmzet,
      totalHpp: totalRecognizedHpp + hppTrueUp,
      estimatedHppUsed: estimatedHppUsed,
      estimatedHppCount: estimatedRecords.length,
      hppTrueUp: hppTrueUp,
      trueUpRecords: trueUpRecords,
      pendingHppCount: pendingHppPOs.length,
      pendingHppRecords: pendingHppPOs,
      forfeitedIncome: forfeitedIncome,
      forfeitedRecords: forfeitedRecords,
      records: recognized
    };
  }

  return {
    createPreOrder: createPreOrder,
    recordPayment: recordPayment,
    getPOById: getPOById,
    getPOList: getPOList,
    updateProcurementStatus: updateProcurementStatus,
    allocateStockForPO: allocateStockForPO,
    fulfillPO: fulfillPO,
    cancelPO: cancelPO,
    getRecognizedMonthlyPO: getRecognizedMonthlyPO,
    addProspect: addProspect,
    listProspects: listProspects,
    updateProspectStage: updateProspectStage
  };
})();
