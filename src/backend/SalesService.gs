/**
 * CROCSCIRCLE.ID — SALES TRANSACTION ENGINE
 * Version: 1.2.0
 * 
 * Modul Transaksi Penjualan Multi-Item, Multi-Channel & Fleksibilitas Harga:
 * 1. Penjualan Offline, Bazar, Event, WhatsApp, dan Channel Lainnya.
 * 2. Transaksi Multi-Item & Multi-Varian dalam 1 Faktur Penjualan.
 * 3. Harga Jual Fleksibel: Menggunakan harga aktual hasil kesepakatan/tawar-menawar.
 * 4. Integrasi FIFO Otomatis untuk Stok OWNED (pemecahan detail baris split-batch).
 * 5. Integrasi Stok CONSIGNMENT: HPP = 0, mencatat hak vendor & insentif CrocsCircle.
 * 6. Pemisahan Akuntansi: Omzet Sendiri vs Nilai Bruto Konsinyasi vs Kas Diterima.
 * 7. Perlindungan Idempotency, Concurrency (LockService), dan Atomic Rollback jika ada item gagal.
 * 8. Retur Penjualan: Mengembalikan stok OWNED ke batch asal dan membalik kewajiban vendor.
 */

const SalesService = (function() {

  /**
   * Mencatat transaksi penjualan baru (Multi-Item)
   * 
   * @param {Object} saleData
   *   - transaction_date: Date|string (default: now)
   *   - sales_channel: string ('OFFLINE_EVENT', 'WEEKLY_MARKET', 'WHATSAPP', 'OTHER')
   *   - sales_type: string ('READY_STOCK', 'PO_SETTLEMENT')
   *   - customer_name: string (opsional)
   *   - payment_method: string ('QRIS', 'CASH', 'TRANSFER', 'OTHER')
   *   - idempotency_key: string (UUID unik dari client untuk anti-double submission)
   *   - notes: string (lokasi bazar, catatan event)
   *   - created_by: string (User ID admin/kasir)
   *   - items: Array of objects
   *       [
   *         {
   *           variant_id: "VAR-CLS-BLK-M8",
   *           item_ownership: "OWNED" | "CONSIGNMENT",
   *           vendor_id: "VND-DZAKI" (wajib jika CONSIGNMENT),
   *           quantity: 1,
   *           actual_price: 270000 (harga jual aktual yang disepakati)
   *         }
   *       ]
   */
  function createSale(saleData) {
    if (!saleData) throw new Error("Data transaksi penjualan wajib diisi.");
    if (!saleData.items || !Array.isArray(saleData.items) || saleData.items.length === 0) {
      throw new Error("Transaksi harus memiliki minimal 1 item produk.");
    }

    return DatabaseHelper.withLock(30000, function() {
      const now = new Date();
      const idempotencyKey = saleData.idempotency_key || "";

      // 1. Cek Idempotency: Jika key sudah pernah diproses, kembalikan transaksi eksisting
      if (idempotencyKey) {
        const existingSales = DatabaseHelper.getAllRows("PENJUALAN", s => String(s.idempotency_key) === String(idempotencyKey));
        if (existingSales.length > 0) {
          const existing = existingSales[0];
          const details = DatabaseHelper.getAllRows("DETAIL_PENJUALAN", d => String(d.sales_id) === String(existing.sales_id));
          return {
            success: true,
            idempotentReplay: true,
            message: "Transaksi telah tercatat sebelumnya (Idempotency matched).",
            salesId: existing.sales_id,
            sales_id: existing.sales_id,
            sale: existing,
            header: existing,
            details: details
          };
        }
      }

      const salesId = DatabaseHelper.newId("SLS", now);
      const txDate = saleData.transaction_date ? new Date(saleData.transaction_date) : now;
      if (isNaN(txDate.getTime())) throw new Error("Tanggal transaksi tidak valid.");
      const createdBy = saleData.created_by || "SYSTEM";

      if (typeof ClosingService !== "undefined" && ClosingService.assertPeriodOpenForTransaction) {
        ClosingService.assertPeriodOpenForTransaction(txDate);
      }

      // Otorisasi harga di bawah batas minimum titip jual: WAJIB token Owner yang sah.
      const wantsOverride = saleData.owner_override_approval === true || saleData.allow_below_min_price === true ||
        saleData.items.some(it => it && it.owner_override_approval === true);
      let allowBelowMinPrice = false;
      if (wantsOverride) {
        if (!saleData.caller_token || typeof AuthService === "undefined" || !AuthService.requireOwner) {
          throw new Error("Otorisasi harga di bawah batas minimum ditolak: Fitur ini hanya dapat disetujui oleh Owner.");
        }
        AuthService.requireOwner(saleData.caller_token);
        allowBelowMinPrice = true;
      }

      // Penjualan titipan yang UANGNYA DITERIMA LANGSUNG OLEH VENDOR (mis. vendor menjual sendiri di lapak toko):
      // tidak ada kas masuk ke toko, hak vendor langsung lunas, bagian toko menjadi piutang (KLAIM_VENDOR).
      const collectedByVendor = saleData.collected_by_vendor === true || String(saleData.collected_by_vendor).toUpperCase() === "TRUE" ||
        String(saleData.payment_method || "").toUpperCase() === "DITERIMA_VENDOR";
      if (collectedByVendor) {
        const vendorsInSale = {};
        saleData.items.forEach((it, idx) => {
          if (String(it.item_ownership || "").toUpperCase() !== "CONSIGNMENT") {
            throw new Error("Penjualan dengan uang diterima vendor hanya untuk barang titipan (item ke-" + (idx + 1) + " bukan titipan).");
          }
          vendorsInSale[it.vendor_id] = true;
        });
        if (Object.keys(vendorsInSale).length !== 1) throw new Error("Penjualan dengan uang diterima vendor harus untuk satu vendor saja.");
        if (DatabaseHelper.num(saleData.discount || saleData.cashier_discount) > 0 || DatabaseHelper.num(saleData.shipping_charge) > 0) {
          throw new Error("Penjualan dengan uang diterima vendor tidak boleh memakai diskon kasir atau titipan ongkir.");
        }
      }

      let productSubtotal = 0;
      let ownedSalesAmount = 0;
      let vendorIncentiveAmount = 0;
      let totalVendorPayable = 0;
      let totalHpp = 0;

      const detailRecordsToInsert = [];
      const executedDepletions = [];
      let headerInserted = false;
      let claimId = null;
      const insertedDetailIds = [];

      try {
        for (let i = 0; i < saleData.items.length; i++) {
          const item = saleData.items[i];
          const variantId = item.variant_id;
          const qty = Number(item.quantity);
          const ownership = (item.item_ownership || "OWNED").toUpperCase();
          const actualPrice = Number(item.actual_price);

          if (!variantId) throw new Error("Item ke-" + (i + 1) + " tidak memiliki variant_id.");
          if (!Number.isInteger(qty) || qty <= 0) throw new Error("Kuantitas item ke-" + (i + 1) + " harus bilangan bulat lebih dari 0.");
          if (!isFinite(actualPrice) || actualPrice < 0) throw new Error("Harga aktual item ke-" + (i + 1) + " tidak valid.");
          if (Math.round(actualPrice) !== actualPrice) throw new Error("Harga aktual item ke-" + (i + 1) + " harus dalam rupiah bulat.");

          if (ownership === "OWNED") {
            const fifoRes = InventoryService.depleteOwnedStockFIFO(salesId, variantId, qty, actualPrice, createdBy,
              idempotencyKey ? (idempotencyKey + "_item_" + i) : "", item.batch_id || item.source_batch_id || "");
            if (fifoRes.idempotentReplay) {
              throw new Error("Kunci transaksi " + idempotencyKey + " sudah dipakai oleh pemotongan stok sebelumnya. Muat ulang halaman kasir lalu coba lagi.");
            }
            executedDepletions.push({ ownership: "OWNED", variant_id: variantId, allocations: fifoRes.allocations });

            fifoRes.allocations.forEach(alloc => {
              detailRecordsToInsert.push({
                sales_detail_id: DatabaseHelper.newId("SLSD", now),
                sales_id: salesId,
                variant_id: variantId,
                item_ownership: "OWNED",
                vendor_id: "",
                batch_id: alloc.batch_id,
                quantity: alloc.quantity,
                selling_price: alloc.selling_price,
                hpp_unit: alloc.hpp_unit,
                vendor_payable_unit: 0,
                crocs_incentive_unit: 0,
                subtotal: alloc.subtotal,
                total_hpp: alloc.total_hpp,
                total_vendor_payable: 0,
                total_crocs_incentive: 0,
                vendor_paid_amount: 0,
                vendor_remaining_payable: 0,
                settlement_status: "NOT_APPLICABLE",
                line_discount: 0
              });
              productSubtotal += alloc.subtotal;
              ownedSalesAmount += alloc.subtotal;
              totalHpp += alloc.total_hpp;
            });

          } else if (ownership === "CONSIGNMENT") {
            const vendorId = item.vendor_id;
            if (!vendorId) throw new Error("Item titipan vendor ke-" + (i + 1) + " wajib menyertakan vendor_id.");

            const consRes = InventoryService.depleteConsignmentStock(salesId, variantId, vendorId, qty, actualPrice, createdBy,
              idempotencyKey ? (idempotencyKey + "_item_" + i) : "", allowBelowMinPrice);
            executedDepletions.push({ ownership: "CONSIGNMENT", variant_id: variantId, vendor_id: vendorId, quantity: qty, allocations: consRes.allocations });

            consRes.allocations.forEach(alloc => {
              detailRecordsToInsert.push({
                sales_detail_id: DatabaseHelper.newId("SLSD", now),
                sales_id: salesId,
                variant_id: variantId,
                item_ownership: "CONSIGNMENT",
                vendor_id: alloc.vendor_id,
                batch_id: alloc.batch_id,
                quantity: alloc.quantity,
                selling_price: alloc.selling_price,
                hpp_unit: 0,
                vendor_payable_unit: alloc.vendor_payable_unit,
                crocs_incentive_unit: alloc.crocs_incentive_unit,
                subtotal: alloc.subtotal,
                total_hpp: 0,
                total_vendor_payable: alloc.total_vendor_payable,
                total_crocs_incentive: alloc.total_crocs_incentive,
                vendor_paid_amount: 0,
                vendor_remaining_payable: alloc.total_vendor_payable,
                settlement_status: "UNPAID",
                line_discount: 0
              });
              productSubtotal += alloc.subtotal;
              vendorIncentiveAmount += alloc.total_crocs_incentive;
              totalVendorPayable += alloc.total_vendor_payable;
            });

          } else {
            throw new Error("item_ownership tidak dikenal: " + ownership);
          }
        }

        // 3. DISKON KASIR: Ditanggung PENUH oleh CrocsCircle, tidak pernah mengurangi hak vendor.
        //    Diskon dialokasikan proporsional terhadap pendapatan toko per baris
        //    (stok sendiri: subtotal, titip jual: insentif toko) dengan pembulatan rupiah exact.
        const rawDiscount = saleData.discount !== undefined && saleData.discount !== "" ? saleData.discount : saleData.cashier_discount;
        const discount = Math.round(DatabaseHelper.num(rawDiscount));
        const shippingCharge = Math.round(DatabaseHelper.num(saleData.shipping_charge));
        if (discount < 0) throw new Error("Diskon tidak boleh negatif.");
        if (shippingCharge < 0) throw new Error("Titipan ongkir tidak boleh negatif.");

        const storeGrossRevenue = ownedSalesAmount + vendorIncentiveAmount;
        if (discount > storeGrossRevenue) {
          throw new Error("Diskon ditolak: Diskon kasir (Rp" + discount.toLocaleString("id-ID") + ") melebihi pendapatan toko dari transaksi ini (Rp" +
            storeGrossRevenue.toLocaleString("id-ID") + "). Diskon tidak boleh memotong hak vendor titip jual (Rp" + totalVendorPayable.toLocaleString("id-ID") +
            "). Untuk harga lebih rendah pada barang titipan, gunakan negosiasi harga per item dengan otorisasi Owner.");
        }
        if (discount > 0) {
          const weights = detailRecordsToInsert.map(d => d.item_ownership === "OWNED" ? d.subtotal : d.total_crocs_incentive);
          const shares = DatabaseHelper.allocateProportional(discount, weights);
          detailRecordsToInsert.forEach((d, idx) => { d.line_discount = shares[idx]; });
        }

        const netOperationalRevenue = storeGrossRevenue - discount;
        const grossProfit = netOperationalRevenue - totalHpp;
        const totalCashCollected = collectedByVendor ? 0 : productSubtotal - discount + shippingCharge;
        if (collectedByVendor) {
          detailRecordsToInsert.forEach(d => {
            d.vendor_paid_amount = d.total_vendor_payable;
            d.vendor_remaining_payable = 0;
            d.settlement_status = "COLLECTED_BY_VENDOR";
          });
        }

        const notesDetail = (saleData.notes || "") +
          (discount > 0 ? " | Diskon: Rp" + discount.toLocaleString("id-ID") : "") +
          (shippingCharge > 0 ? " | Titipan Ongkir: Rp" + shippingCharge.toLocaleString("id-ID") : "");

        const saleHeader = {
          sales_id: salesId,
          transaction_date: txDate,
          sales_channel: saleData.sales_channel || "OFFLINE_EVENT",
          sales_type: saleData.sales_type || "READY_STOCK",
          customer_name: saleData.customer_name || "Pelanggan Langsung",
          payment_method: collectedByVendor ? "DITERIMA_VENDOR" : (saleData.payment_method || "CASH"),
          payment_status: "LUNAS",
          gross_customer_payment: totalCashCollected,
          owned_sales_amount: ownedSalesAmount,
          vendor_incentive_amount: vendorIncentiveAmount,
          net_operational_revenue: netOperationalRevenue,
          total_hpp: totalHpp,
          gross_profit: grossProfit,
          idempotency_key: idempotencyKey,
          notes: notesDetail,
          created_by: createdBy,
          created_at: now,
          product_subtotal: productSubtotal,
          discount_amount: discount,
          shipping_charge: shippingCharge,
          collected_by_vendor: collectedByVendor ? "TRUE" : ""
        };
        DatabaseHelper.insertRow("PENJUALAN", saleHeader);
        headerInserted = true;

        detailRecordsToInsert.forEach(d => {
          DatabaseHelper.insertRow("DETAIL_PENJUALAN", d);
          insertedDetailIds.push(d.sales_detail_id);
        });

        // Insentif vendor per pasang terjual (barang beli putus, mis. Dzaki) -> hutang ke vendor, bukan pengurang laba.
        if (typeof VendorService !== "undefined" && VendorService.recordSaleIncentives) detailRecordsToInsert.forEach(d => {
          if (d.item_ownership !== "OWNED" || !d.batch_id) return;
          VendorService.recordSaleIncentives("SALE", salesId, txDate, d.variant_id,
            [{ batch_id: d.batch_id, quantity: d.quantity, source_detail_id: d.sales_detail_id }], createdBy);
        });

        if (collectedByVendor && vendorIncentiveAmount > 0) {
          const vendorId = saleData.items[0].vendor_id;
          claimId = DatabaseHelper.newId("CLM", now);
          DatabaseHelper.insertRow("KLAIM_VENDOR", {
            claim_id: claimId,
            claim_date: txDate,
            vendor_id: vendorId,
            source_sales_detail_id: "",
            source_sales_id: salesId,
            claim_amount: vendorIncentiveAmount,
            compensated_amount: 0,
            remaining_claim: vendorIncentiveAmount,
            claim_status: "ACTIVE",
            notes: "Komisi toko atas penjualan titipan yang uangnya diterima langsung oleh vendor (" + salesId + ")",
            created_by: createdBy,
            created_at: now
          });
        }

        DatabaseHelper.logActivity(createdBy, "CREATE_SALE", "SALES", salesId,
          "Penjualan " + salesId + " (" + detailRecordsToInsert.length + " baris). Kas: " + totalCashCollected + ", Net Rev: " + netOperationalRevenue + ", Laba Kotor: " + grossProfit);

        return {
          success: true,
          salesId: salesId,
          sales_id: salesId,
          header: saleHeader,
          sale: saleHeader,
          details: detailRecordsToInsert,
          financial_breakdown: {
            product_subtotal: productSubtotal,
            discount: discount,
            shipping_charge: shippingCharge,
            grand_total: totalCashCollected,
            vendor_payable: totalVendorPayable,
            net_operational_revenue: netOperationalRevenue,
            total_hpp: totalHpp,
            gross_profit: grossProfit
          }
        };

      } catch (err) {
        // ROLLBACK (lapisan kedua; server Node juga membatalkan seluruh transaksi database)
        executedDepletions.forEach(dep => {
          try {
            if (dep.ownership === "OWNED") {
              dep.allocations.forEach(alloc => {
                InventoryService.returnOwnedStockToBatch(salesId, dep.variant_id, alloc.batch_id, alloc.quantity, "Rollback error transaksi penjualan", createdBy, alloc.total_hpp);
              });
            } else if (dep.ownership === "CONSIGNMENT") {
              dep.allocations.forEach(alloc => {
                InventoryService.returnConsignmentStock(salesId, dep.variant_id, dep.vendor_id, alloc.quantity, "Rollback error transaksi penjualan", createdBy, alloc.batch_id);
              });
            }
          } catch (rbErr) {
            Logger.log("Gagal rollback stok penjualan: " + rbErr.message);
          }
        });
        // Bebaskan kunci idempotensi pemotongan stok agar transaksi bisa dicoba ulang dengan kunci yang sama
        if (executedDepletions.length > 0) {
          try {
            const keyPrefix = idempotencyKey ? idempotencyKey + "_item_" : null;
            DatabaseHelper.getAllRows("MUTASI_STOK", m =>
              (m.movement_type === "SALES_DISPATCH" || m.movement_type === "CONSIGNMENT_SALE") &&
              (String(m.reference_id) === String(salesId) || (keyPrefix && String(m.reference_id).indexOf(keyPrefix) === 0))
            ).forEach(m => {
              DatabaseHelper.updateRowByPk("MUTASI_STOK", "movement_id", m.movement_id, {
                movement_type: m.movement_type + "_ROLLED_BACK",
                reference_id: String(m.reference_id) + "#RB-" + salesId
              });
            });
          } catch (e) {
            Logger.log("Gagal menandai mutasi rollback: " + e.message);
          }
        }
        insertedDetailIds.forEach(id => {
          try { DatabaseHelper.deleteRowByPk("DETAIL_PENJUALAN", "sales_detail_id", id); } catch (e) {}
        });
        if (claimId) {
          try { DatabaseHelper.deleteRowByPk("KLAIM_VENDOR", "claim_id", claimId); } catch (e) {}
        }
        if (headerInserted) {
          try { DatabaseHelper.deleteRowByPk("PENJUALAN", "sales_id", salesId); } catch (e) {}
        }
        throw new Error("Transaksi penjualan gagal dan telah dibatalkan secara utuh: " + err.message);
      }
    });
  }

  /**
   * Mengambil data transaksi penjualan beserta detail barisnya
   */
  function getSaleById(salesId) {
    if (!salesId) throw new Error("salesId wajib diisi.");
    const header = DatabaseHelper.getRowByPk("PENJUALAN", "sales_id", salesId);
    if (!header) return null;
    const details = DatabaseHelper.getAllRows("DETAIL_PENJUALAN", d => String(d.sales_id) === String(salesId));
    return {
      header: header,
      details: details
    };
  }

  /**
   * Retur Item Penjualan
   * Mengembalikan stok ke batch asal (OWNED) atau ke vendor (CONSIGNMENT)
   * dan membalik kewajiban finansial.
   */
  /**
   * Retur Item Penjualan
   * Mengembalikan stok ke batch asal (OWNED) atau ke vendor (CONSIGNMENT)
   * dan mencatat penyesuaian finansial pada periode retur (RETUR_PENJUALAN).
   * 
   * @param {string} salesId
   * @param {string} salesDetailId
   * @param {number} quantityToReturn
   * @param {string} reason
   * @param {string} createdBy
   * @param {Date|string} [returnDateInput] Tanggal transaksi retur (default: now)
   * @param {string} [idempotencyKey] Kunci idempotensi opsional untuk mencegah retur ganda
   */
  function returnSaleItem(salesId, salesDetailId, quantityToReturn, reason, createdBy, returnDateInput, idempotencyKey) {
    return DatabaseHelper.withLock(30000, function() {
      if (idempotencyKey) {
        const existingReturn = DatabaseHelper.getAllRows("RETUR_PENJUALAN", r => String(r.reference_id) === String(idempotencyKey));
        if (existingReturn.length > 0) {
          return {
            success: true,
            idempotentReplay: true,
            message: "Permintaan retur telah diproses sebelumnya (Idempotency matched).",
            return_id: existingReturn[0].return_id
          };
        }
      }

      const qtyRet = Number(quantityToReturn);
      if (!Number.isInteger(qtyRet) || qtyRet <= 0) throw new Error("Kuantitas retur harus bilangan bulat positif.");
      if (!reason || String(reason).trim().length < 5) throw new Error("Alasan retur wajib diisi minimal 5 karakter.");

      const detail = DatabaseHelper.getRowByPk("DETAIL_PENJUALAN", "sales_detail_id", salesDetailId);
      if (!detail) throw new Error("Detail penjualan " + salesDetailId + " tidak ditemukan.");
      if (String(detail.settlement_status).toUpperCase() === "COLLECTED_BY_VENDOR") {
        throw new Error("Retur untuk penjualan yang uangnya diterima langsung oleh vendor diselesaikan langsung dengan vendor (stok & uang tidak melalui kas toko).");
      }
      if (String(detail.sales_id) !== String(salesId)) {
        throw new Error("Detail penjualan tidak sesuai dengan salesId.");
      }

      const now = new Date();
      const returnDate = returnDateInput ? new Date(returnDateInput) : now;
      if (isNaN(returnDate.getTime())) throw new Error("Tanggal retur tidak valid.");

      // Retur atas penjualan bulan lalu yang sudah CLOSED tetap diizinkan selama periode tanggal RETUR masih OPEN.
      if (typeof ClosingService !== "undefined" && ClosingService.assertPeriodOpenForTransaction) {
        ClosingService.assertPeriodOpenForTransaction(returnDate);
      }

      const existingReturns = DatabaseHelper.getAllRows("RETUR_PENJUALAN", r => String(r.sales_detail_id) === String(salesDetailId));
      const sumPrev = field => existingReturns.reduce((sum, r) => sum + DatabaseHelper.num(r[field]), 0);
      const alreadyReturnedQty = sumPrev("quantity");
      const detailQty = DatabaseHelper.num(detail.quantity);
      const unreturnedQty = detailQty - alreadyReturnedQty;

      if (unreturnedQty <= 0) {
        throw new Error("Seluruh kuantitas pada item penjualan ini (" + detailQty + " unit) sudah pernah diretur sebelumnya.");
      }
      if (qtyRet > unreturnedQty) {
        throw new Error("Kuantitas retur (" + qtyRet + ") melebihi sisa kuantitas yang dapat diretur (" + unreturnedQty + " dari " + detailQty + " terjual).");
      }

      // Pro-rata exact: retur terakhir mengambil seluruh sisa nilai sehingga total retur = nilai baris asli.
      const isFinalReturn = qtyRet === unreturnedQty;
      const prorate = (total, field) => isFinalReturn
        ? Math.round(total - sumPrev(field))
        : Math.round(total * qtyRet / detailQty);

      const ownership = detail.item_ownership;
      const variantId = detail.variant_id;
      const lineSubtotal = DatabaseHelper.num(detail.subtotal) || DatabaseHelper.num(detail.selling_price) * detailQty;
      const lineDiscount = DatabaseHelper.num(detail.line_discount);

      const discountReversal = prorate(lineDiscount, "discount_reversal");
      const grossReversal = isFinalReturn
        ? Math.round(lineSubtotal - (sumPrev("refund_amount") + sumPrev("discount_reversal")))
        : Math.round(lineSubtotal * qtyRet / detailQty);
      const refundAmount = grossReversal - discountReversal; // uang yang benar-benar dikembalikan ke customer

      let hppReversal = 0;
      let crocsIncentiveReversal = 0;
      let vendorPayableReversal = 0;
      let revenueReversal = 0;

      if (ownership === "OWNED") {
        hppReversal = prorate(DatabaseHelper.num(detail.total_hpp), "hpp_reversal");
        revenueReversal = refundAmount;
        InventoryService.returnOwnedStockToBatch(salesId, variantId, detail.batch_id, qtyRet, reason, createdBy, hppReversal);
        if (typeof VendorService !== "undefined" && VendorService.reverseSaleIncentive) {
          VendorService.reverseSaleIncentive(salesDetailId, qtyRet, returnDate, salesId, createdBy);
        }

      } else if (ownership === "CONSIGNMENT") {
        crocsIncentiveReversal = prorate(DatabaseHelper.num(detail.total_crocs_incentive), "crocs_incentive_reversal");
        vendorPayableReversal = qtyRet * DatabaseHelper.num(detail.vendor_payable_unit);
        revenueReversal = crocsIncentiveReversal - discountReversal;

        InventoryService.returnConsignmentStock(salesId, variantId, detail.vendor_id, qtyRet, reason, createdBy, detail.batch_id);

        // Penyesuaian kewajiban vendor. Kelebihan bayar (sudah ditransfer) dipindah ke KLAIM_VENDOR
        // sehingga vendor_remaining_payable tidak pernah negatif dan tidak terhitung dua kali.
        const currentPaid = DatabaseHelper.num(detail.vendor_paid_amount);
        const currentTotalPayable = DatabaseHelper.num(detail.total_vendor_payable);
        const newTotalPayable = Math.max(0, currentTotalPayable - vendorPayableReversal);
        // Hanya bagian pembayaran yang belum "dipindah" ke klaim sebelumnya
        const priorClaims = DatabaseHelper.getAllRows("KLAIM_VENDOR", c => String(c.source_sales_detail_id) === String(salesDetailId))
          .reduce((s, c) => s + DatabaseHelper.num(c.claim_amount), 0);
        const effectivePaid = currentPaid - priorClaims;
        const overpaid = Math.max(0, effectivePaid - newTotalPayable);
        const newRemainingPayable = Math.max(0, newTotalPayable - effectivePaid);

        let newSettlementStatus;
        if (newTotalPayable === 0) newSettlementStatus = "CANCELLED";
        else if (newRemainingPayable === 0) newSettlementStatus = "PAID";
        else if (effectivePaid > 0) newSettlementStatus = "PARTIAL";
        else newSettlementStatus = "UNPAID";

        DatabaseHelper.updateRowByPk("DETAIL_PENJUALAN", "sales_detail_id", salesDetailId, {
          total_vendor_payable: newTotalPayable,
          vendor_remaining_payable: newRemainingPayable,
          settlement_status: newSettlementStatus
        });

        if (overpaid > 0) {
          const claimId = DatabaseHelper.newId("CLM", returnDate);
          DatabaseHelper.insertRow("KLAIM_VENDOR", {
            claim_id: claimId,
            claim_date: returnDate,
            vendor_id: detail.vendor_id,
            source_sales_detail_id: salesDetailId,
            source_sales_id: salesId,
            claim_amount: overpaid,
            compensated_amount: 0,
            remaining_claim: overpaid,
            claim_status: "ACTIVE",
            notes: "Klaim piutang retur dari penjualan " + salesId + " (" + qtyRet + " unit). Alasan: " + reason,
            created_by: createdBy,
            created_at: now
          });
          DatabaseHelper.logActivity(createdBy, "VENDOR_RECEIVABLE_CLAIM", "VENDOR", detail.vendor_id,
            "Retur barang konsinyasi menghasilkan PIUTANG VENDOR sebesar Rp" + overpaid + " (Claim ID: " + claimId + ").");
        }
      } else {
        throw new Error("Jenis kepemilikan item tidak dikenal: " + ownership);
      }

      const returnId = DatabaseHelper.newId("RET", returnDate);
      DatabaseHelper.insertRow("RETUR_PENJUALAN", {
        return_id: returnId,
        return_date: returnDate,
        sales_id: salesId,
        sales_detail_id: salesDetailId,
        variant_id: variantId,
        item_ownership: ownership,
        vendor_id: detail.vendor_id || "",
        batch_id: detail.batch_id || "",
        reference_id: idempotencyKey || returnId,
        quantity: qtyRet,
        refund_amount: refundAmount,
        hpp_reversal: hppReversal,
        crocs_incentive_reversal: crocsIncentiveReversal,
        vendor_payable_reversal: vendorPayableReversal,
        discount_reversal: discountReversal,
        revenue_reversal: revenueReversal,
        reason: reason,
        created_by: createdBy,
        created_at: now
      });

      DatabaseHelper.logActivity(createdBy, "RETURN_SALE_ITEM", "SALES", salesDetailId,
        "Retur " + qtyRet + " unit pada " + salesDetailId + ". Refund: Rp" + refundAmount + ". Alasan: " + reason);

      return {
        success: true,
        return_id: returnId,
        returnId: returnId,
        salesId: salesId,
        salesDetailId: salesDetailId,
        returnedQty: qtyRet,
        ownership: ownership,
        refund_amount: refundAmount,
        hpp_reversal: hppReversal,
        revenue_reversal: revenueReversal
      };
    });
  }

  /**
   * Mengambil Riwayat Transaksi Penjualan Terfilter
   * 
   * @param {Object} [filters] { startDate, endDate, sales_channel, payment_method, search }
   * @param {string} [callerToken] Token otentikasi untuk pengecekan RBAC (Owner vs Admin)
   * @return {Object} { success: boolean, count: number, sales: Array }
   */
  function getSalesList(filters, callerToken) {
    filters = filters || {};
    
    // RBAC Check: Hanya Owner yang dapat melihat kolom HPP dan Gross Profit
    let isOwner = false;
    if (typeof AuthService !== "undefined" && callerToken) {
      try {
        const session = AuthService.validateSession(callerToken);
        if (session.valid && session.user && session.user.role === "OWNER") {
          isOwner = true;
        }
      } catch (e) {}
    }

    const allSales = DatabaseHelper.getAllRows("PENJUALAN");
    const allDetails = DatabaseHelper.getAllRows("DETAIL_PENJUALAN");

    // Map detail count per sales_id
    const detailsMap = {};
    allDetails.forEach(d => {
      if (!detailsMap[d.sales_id]) detailsMap[d.sales_id] = [];
      detailsMap[d.sales_id].push(d);
    });

    const filtered = allSales.filter(s => {
      if (!s.sales_id) return false;

      // Filter Rentang Tanggal
      if (filters.startDate) {
        const start = new Date(filters.startDate).getTime();
        const tx = s.transaction_date ? new Date(s.transaction_date).getTime() : 0;
        if (tx < start) return false;
      }
      if (filters.endDate) {
        const end = new Date(filters.endDate).getTime() + (24 * 3600 * 1000 - 1);
        const tx = s.transaction_date ? new Date(s.transaction_date).getTime() : 0;
        if (tx > end) return false;
      }

      // Filter Sales Channel
      if (filters.sales_channel && filters.sales_channel !== "ALL") {
        if (String(s.sales_channel).toUpperCase() !== String(filters.sales_channel).toUpperCase()) return false;
      }

      // Filter Payment Method
      if (filters.payment_method && filters.payment_method !== "ALL") {
        if (String(s.payment_method).toUpperCase() !== String(filters.payment_method).toUpperCase()) return false;
      }

      // Search Query
      if (filters.search && filters.search.trim() !== "") {
        const q = filters.search.toLowerCase().trim();
        const matchId = String(s.sales_id || "").toLowerCase().includes(q);
        const matchCust = String(s.customer_name || "").toLowerCase().includes(q);
        const matchNotes = String(s.notes || "").toLowerCase().includes(q);
        if (!matchId && !matchCust && !matchNotes) return false;
      }

      return true;
    });

    // Urutkan transaksi terbaru di paling atas
    filtered.sort((a, b) => {
      const dateA = a.transaction_date ? new Date(a.transaction_date).getTime() : 0;
      const dateB = b.transaction_date ? new Date(b.transaction_date).getTime() : 0;
      return dateB - dateA;
    });

    // Sanitasi data jika bukan Owner
    const sanitized = filtered.map(s => {
      const items = detailsMap[s.sales_id] || [];
      const res = {
        sales_id: s.sales_id,
        transaction_date: s.transaction_date,
        sales_channel: s.sales_channel,
        sales_type: s.sales_type,
        customer_name: s.customer_name,
        payment_method: s.payment_method,
        payment_status: s.payment_status,
        gross_customer_payment: Number(s.gross_customer_payment) || 0,
        owned_sales_amount: Number(s.owned_sales_amount) || 0,
        vendor_incentive_amount: Number(s.vendor_incentive_amount) || 0,
        net_operational_revenue: Number(s.net_operational_revenue) || 0,
        notes: s.notes || "",
        created_by: s.created_by,
        item_count: items.length
      };

      if (isOwner) {
        res.total_hpp = Number(s.total_hpp) || 0;
        res.gross_profit = Number(s.gross_profit) || 0;
      } else {
        res.total_hpp = null;
        res.gross_profit = null;
      }

      return res;
    });

    return {
      success: true,
      count: sanitized.length,
      sales: sanitized
    };
  }

  return {
    createSale: createSale,
    recordSalesTransaction: createSale,
    getSaleById: getSaleById,
    returnSaleItem: returnSaleItem,
    getSalesList: getSalesList
  };
})();
