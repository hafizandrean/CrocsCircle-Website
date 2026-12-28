/**
 * CROCSCIRCLE.ID — MONTHLY CLOSING & PROFIT DISTRIBUTION ENGINE
 * Version: 1.2.0
 * 
 * Modul Tutup Buku Bulanan, Pembagian Keuntungan 4 Pos & Penguncian Transaksi:
 * 1. PREVIEW & SIMULASI:
 *    - Preview Laporan Keuangan Bulanan & simulasi pembagian laba.
 *    - Formula resmi: Owner 1 (20%), Owner 2 (20%), Dana Darurat (10%), Laba Ditahan (50%).
 *    - Pembulatan konsisten: Plug selisih pembulatan ke Laba Ditahan, menjamin total 100% presisi = Laba Bersih.
 *    - Jika laba bersih <= 0, semua alokasi keuntungan bernilai 0.
 *    - Loss carryforward (LOSS_CARRYFORWARD=TRUE): laba dipakai dulu menutup rugi bulan sebelumnya.
 * 2. CLOSE PERIOD:
 *    - Hanya dapat dijalankan oleh OWNER.
 *    - Snapshot angka laporan, persentase & nominal alokasi laba.
 *    - Mengubah status periode menjadi CLOSED dan mengunci transaksi.
 *    - Mencegah closing ganda pada periode yang sama.
 *    - Menambahkan mutasi ke SALDO_DANA (tipe ALLOCATION).
 * 3. REOPEN PERIOD:
 *    - Hanya dapat dijalankan oleh OWNER dengan alasan wajib (audit trail).
 *    - Menyimpan alasan, waktu, actor, dan menaikkan closing_version.
 *    - Membalik saldo alokasi di SALDO_DANA agar saldo dana tetap akurat.
 * 4. ASSERT PERIOD OPEN:
 *    - Menolak pencatatan/pengubahan transaksi pada periode yang berstatus CLOSED.
 * 5. SALDO DANA:
 *    - Memantau saldo kumulatif Owner 1, Owner 2, Dana Darurat, Laba Ditahan.
 *    - Memisahkan alokasi laba akuntansi dari penarikan kas aktual (WITHDRAWAL).
 */

const ClosingService = (function() {

  function parsePercentSetting(key, fallback) {
    const row = DatabaseHelper.getRowByPk("PENGATURAN", "setting_key", key);
    if (!row || row.setting_value === "" || row.setting_value === null || row.setting_value === undefined) return fallback;
    const v = Number(row.setting_value);
    if (!isFinite(v) || v < 0 || v > 100) {
      throw new Error("Pengaturan " + key + " tidak valid (" + row.setting_value + "). Harus angka 0 - 100.");
    }
    return v;
  }

  /**
   * Mengambil persentase pembagian laba aktif dari pengaturan sistem (0% diperbolehkan)
   */
  function getActiveProfitPercentages() {
    return {
      owner1_percentage: parsePercentSetting("OWNER1_PERCENTAGE", 20),
      owner2_percentage: parsePercentSetting("OWNER2_PERCENTAGE", 20),
      emergency_percentage: parsePercentSetting("EMERGENCY_PERCENTAGE", 10),
      retained_percentage: parsePercentSetting("RETAINED_PERCENTAGE", 50)
    };
  }

  function isLossCarryforwardEnabled() {
    const row = DatabaseHelper.getRowByPk("PENGATURAN", "setting_key", "LOSS_CARRYFORWARD");
    if (!row || row.setting_value === "" || row.setting_value === undefined || row.setting_value === null) return true;
    return String(row.setting_value).trim().toUpperCase() !== "FALSE";
  }

  function periodIdOf(month, year) {
    return "PER-" + year + "-" + (month < 10 ? "0" + month : month);
  }

  function previousPeriodId(month, year) {
    return month === 1 ? periodIdOf(12, year - 1) : periodIdOf(month - 1, year);
  }

  /**
   * Akumulasi rugi periode-periode sebelumnya (CLOSED) yang belum tertutup laba.
   */
  function getUncoveredPriorLoss(month, year) {
    if (!isLossCarryforwardEnabled()) return 0;
    const targetKey = year * 12 + (month - 1);
    const closed = DatabaseHelper.getAllRows("PERIODE_KEUANGAN", p => String(p.period_status).toUpperCase() === "CLOSED")
      .map(p => ({ key: Number(p.year) * 12 + (Number(p.month) - 1), net: DatabaseHelper.num(p.net_profit) }))
      .filter(p => isFinite(p.key) && p.key < targetKey)
      .sort((a, b) => a.key - b.key);
    let carry = 0;
    closed.forEach(p => {
      if (p.net < 0) carry += -p.net;
      else carry = Math.max(0, carry - p.net);
    });
    return carry;
  }

  /**
   * Simulasi Pembagian Keuntungan — total alokasi selalu tepat sama dengan laba yang dibagi
   * (pembulatan largest-remainder, tidak ada pos yang kehilangan / kelebihan Rp1).
   *
   * @param {number} netProfit Laba bersih bulan ini
   * @param {Object} [customPercentages]
   * @param {number} [priorLoss] Rugi bulan-bulan sebelumnya yang belum tertutup (loss carryforward)
   */
  function simulateProfitDistribution(netProfit, customPercentages, priorLoss) {
    const profit = Math.round(Number(netProfit) || 0);
    const p = customPercentages || getActiveProfitPercentages();
    const readPct = function(v, name) {
      const n = Number(v);
      if (v === "" || v === null || v === undefined || !isFinite(n) || n < 0 || n > 100) {
        throw new Error("Persentase " + name + " tidak valid: " + v + " (harus 0 - 100).");
      }
      return n;
    };

    const p1 = readPct(p.owner1_percentage, "Owner 1");
    const p2 = readPct(p.owner2_percentage, "Owner 2");
    const pEm = readPct(p.emergency_percentage, "Dana Darurat");
    const pRet = readPct(p.retained_percentage, "Laba Ditahan");

    const totalPct = p1 + p2 + pEm + pRet;
    if (Math.abs(totalPct - 100) > 0.001) {
      throw new Error("Total persentase pembagian keuntungan harus tepat 100% (saat ini: " + totalPct + "%).");
    }

    const carry = Math.max(0, Math.round(Number(priorLoss) || 0));
    const lossApplied = profit > 0 ? Math.min(carry, profit) : 0;
    const distributable = profit > 0 ? profit - lossApplied : 0;
    const percentages = { owner1: p1, owner2: p2, emergency: pEm, retained: pRet };

    if (distributable <= 0) {
      return {
        net_profit: profit,
        distributable_profit: 0,
        prior_uncovered_loss: carry,
        loss_carryforward_applied: lossApplied,
        is_profitable: profit > 0,
        percentages: percentages,
        allocations: {
          owner1_amount: 0,
          owner2_amount: 0,
          emergency_amount: 0,
          retained_amount: 0,
          total_allocated: 0
        },
        rounding_discrepancy: 0,
        note: profit > 0
          ? "Laba bulan ini (Rp" + profit + ") seluruhnya dipakai menutup rugi bulan-bulan sebelumnya. Tidak ada pembagian."
          : "Laba bersih nol atau negatif. Tidak ada pembagian keuntungan yang dialokasikan."
      };
    }

    const parts = DatabaseHelper.allocateProportional(distributable, [p1, p2, pEm, pRet]);
    return {
      net_profit: profit,
      distributable_profit: distributable,
      prior_uncovered_loss: carry,
      loss_carryforward_applied: lossApplied,
      is_profitable: true,
      percentages: percentages,
      allocations: {
        owner1_amount: parts[0],
        owner2_amount: parts[1],
        emergency_amount: parts[2],
        retained_amount: parts[3],
        total_allocated: parts[0] + parts[1] + parts[2] + parts[3]
      },
      rounding_discrepancy: 0,
      note: (lossApplied > 0 ? "Rp" + lossApplied + " dari laba dipakai menutup rugi sebelumnya. " : "") +
        "Total alokasi tepat 100% sama dengan laba yang dibagi."
    };
  }

  /**
   * Menimpa nominal Owner 1 / Owner 2 / Dana Darurat dengan nominal yang benar-benar dibagikan saat tutup buku.
   * Sisa laba yang dibagi (termasuk koreksi laba sesudah tutup buku) masuk Laba Ditahan. Persentase disimpan sebagai persentase efektif.
   */
  function applyFixedAllocations(profitDist, fixed) {
    const dist = profitDist.distributable_profit;
    const read = function(v, name) {
      const n = Number(v);
      if (!isFinite(n) || n < 0 || !Number.isInteger(n)) throw new Error("Nominal " + name + " tidak valid: " + v + " (rupiah bulat ≥ 0).");
      return n;
    };
    const o1 = read(fixed.owner1_amount, "Owner 1"), o2 = read(fixed.owner2_amount, "Owner 2"), em = read(fixed.emergency_amount, "Dana Darurat");
    if (o1 + o2 + em > dist) {
      throw new Error("Total nominal yang dibagikan (Rp" + (o1 + o2 + em) + ") melebihi laba yang dibagi (Rp" + dist + ").");
    }
    const ret = dist - o1 - o2 - em;
    const pct = function(x) { return dist > 0 ? Math.round(x / dist * 10000) / 100 : 0; };
    profitDist.allocations = { owner1_amount: o1, owner2_amount: o2, emergency_amount: em, retained_amount: ret, total_allocated: dist };
    profitDist.percentages = { owner1: pct(o1), owner2: pct(o2), emergency: pct(em), retained: Math.round((100 - pct(o1) - pct(o2) - pct(em)) * 100) / 100 };
    profitDist.fixed_amounts_applied = true;
    profitDist.note = "Nominal Owner 1 / Owner 2 / Dana Darurat mengikuti yang dibagikan saat tutup buku; sisa Rp" + ret + " masuk Laba Ditahan.";
    return profitDist;
  }

  /**
   * Preview Laporan Bulanan & Simulasi Pembagian Keuntungan sebelum Tutup Buku
   */
  function previewMonthlyReport(month, year, customPercentages) {
    const incomeStatement = FinancialService.calculateMonthlyIncomeStatement(month, year);
    const profitSim = simulateProfitDistribution(incomeStatement.net_profit, customPercentages,
      getUncoveredPriorLoss(incomeStatement.period.month, incomeStatement.period.year));
    const cashFlow = typeof FinancialService.getMonthlyCashFlowStatement === "function"
      ? FinancialService.getMonthlyCashFlowStatement(month, year)
      : null;

    // Ambil status periode saat ini
    const periodId = incomeStatement.period.period_id;
    const periodRow = DatabaseHelper.getRowByPk("PERIODE_KEUANGAN", "period_id", periodId);

    // Tentukan status kesiapan penutupan buku (Closing Readiness Status)
    let closingReadiness = "READY_TO_CLOSE";
    const readinessIssues = [];

    if (periodRow && periodRow.period_status === "CLOSED") {
      closingReadiness = "CLOSED";
    } else if (periodRow && periodRow.period_status === "OPEN" && (Number(periodRow.closing_version) > 1)) {
      closingReadiness = "REOPENED";
    }

    if (closingReadiness !== "CLOSED") {
      if (cashFlow && cashFlow.reconciliation_status === "NEEDS_RECONCILIATION") {
        closingReadiness = "NEEDS_RECONCILIATION";
        readinessIssues.push(cashFlow.verification_message);
      }
      if (incomeStatement.hpp_breakdown && incomeStatement.hpp_breakdown.po_pending_hpp_count > 0) {
        closingReadiness = "NEEDS_RECONCILIATION";
        readinessIssues.push("Terdapat " + incomeStatement.hpp_breakdown.po_pending_hpp_count + " PO lunas dengan HPP belum lengkap (menunggu alokasi).");
      }
      const prevRow = DatabaseHelper.getRowByPk("PERIODE_KEUANGAN", "period_id", previousPeriodId(incomeStatement.period.month, incomeStatement.period.year));
      if (prevRow && String(prevRow.period_status).toUpperCase() !== "CLOSED") {
        closingReadiness = "NEEDS_RECONCILIATION";
        readinessIssues.push("Periode sebelumnya (" + prevRow.period_id + ") belum ditutup. Tutup buku wajib berurutan.");
      }
      if (cashFlow && cashFlow.warnings && cashFlow.warnings.length) {
        cashFlow.warnings.forEach(w => readinessIssues.push(w));
      }
    }

    return {
      period_id: periodId,
      month: incomeStatement.period.month,
      year: incomeStatement.period.year,
      period_status: periodRow ? periodRow.period_status : "OPEN",
      closing_version: periodRow ? (periodRow.closing_version || 1) : 1,
      closing_readiness: closingReadiness,
      readiness_issues: readinessIssues,
      income_statement: incomeStatement,
      profit_distribution: profitSim,
      cash_flow: cashFlow
    };
  }

  /**
   * Eksekusi Tutup Buku Bulanan (Close Period)
   * Wajib otorisasi OWNER
   */
  function closePeriod(month, year, callerToken, closingNotes, customPercentages) {
    const caller = AuthService.requireOwner(callerToken);
    const targetMonth = parseInt(month, 10);
    const targetYear = parseInt(year, 10);
    if (isNaN(targetMonth) || targetMonth < 1 || targetMonth > 12 || isNaN(targetYear)) {
      throw new Error("Bulan/tahun tutup buku tidak valid.");
    }
    const periodId = periodIdOf(targetMonth, targetYear);

    return DatabaseHelper.withLock(30000, function() {
      // 1. Cek keberadaan & status periode
      let periodRow = DatabaseHelper.getRowByPk("PERIODE_KEUANGAN", "period_id", periodId);
      if (!periodRow) {
        // Buat baris periode jika belum ada
        periodRow = {
          period_id: periodId,
          month: targetMonth,
          year: targetYear,
          period_status: "OPEN",
          closing_date: "",
          closed_by: "",
          closing_version: 1,
          total_omzet: 0,
          total_hpp: 0,
          gross_profit: 0,
          operational_expenses: 0,
          net_profit: 0,
          reopen_reason: "",
          reopened_by: "",
          reopened_at: "",
          notes: ""
        };
        DatabaseHelper.insertRow("PERIODE_KEUANGAN", periodRow);
      }

      // 2. Mencegah Closing Ganda
      if (periodRow.period_status === "CLOSED") {
        throw new Error("Periode " + periodId + " sudah ditutup (CLOSED). Mencegah closing ganda.");
      }

      // 2b. Tutup buku wajib berurutan (saldo awal & rugi bawaan bergantung pada periode sebelumnya)
      const prevRow = DatabaseHelper.getRowByPk("PERIODE_KEUANGAN", "period_id", previousPeriodId(targetMonth, targetYear));
      if (prevRow && String(prevRow.period_status).toUpperCase() !== "CLOSED") {
        throw new Error("Tutup buku " + periodId + " ditolak: periode sebelumnya (" + prevRow.period_id + ") belum ditutup. Tutup buku wajib berurutan.");
      }

      // 3. Hitung angka final laporan dan pembagian laba
      const incomeStatement = FinancialService.calculateMonthlyIncomeStatement(targetMonth, targetYear);
      const cashFlow = typeof FinancialService.getMonthlyCashFlowStatement === "function"
        ? FinancialService.getMonthlyCashFlowStatement(targetMonth, targetYear)
        : null;

      // HARD GUARD 1: Penolakan langsung di backend jika terdapat PO lunas dengan HPP PENDING_ALLOCATION
      if (incomeStatement.hpp_breakdown && (Number(incomeStatement.hpp_breakdown.po_pending_hpp_count) || 0) > 0) {
        throw new Error(
          "Tutup buku periode " + periodId + " ditolak: Terdapat " + incomeStatement.hpp_breakdown.po_pending_hpp_count +
          " PO lunas yang belum memiliki alokasi HPP FIFO (PENDING_ALLOCATION). Seluruh HPP PO wajib dialokasikan sebelum penutupan buku."
        );
      }

      // Opsional: nominal yang BENAR-BENAR dibagikan saat tutup buku (mis. gaji yang sudah diambil menurut sheet).
      // customPercentages.fixed_amounts = { owner1_amount, owner2_amount, emergency_amount } → sisanya masuk Laba Ditahan.
      const fixedAmounts = customPercentages && customPercentages.fixed_amounts ? customPercentages.fixed_amounts : null;
      const pctOnly = customPercentages && customPercentages.owner1_percentage !== undefined ? customPercentages : null;
      const profitDist = simulateProfitDistribution(incomeStatement.net_profit, pctOnly, getUncoveredPriorLoss(targetMonth, targetYear));
      if (fixedAmounts) applyFixedAllocations(profitDist, fixedAmounts);

      const now = new Date();
      const currentVersion = Number(periodRow.closing_version) || 1;
      const allocId = "ALC-" + targetYear + (targetMonth < 10 ? "0" + targetMonth : targetMonth) + "-" + DatabaseHelper.randomSuffix(6);
      const closingId = "CLS-" + targetYear + (targetMonth < 10 ? "0" + targetMonth : targetMonth) + "-V" + currentVersion;

      // 4. Simpan Alokasi Keuntungan di PEMBAGIAN_KEUNTUNGAN
      const allocationRecord = {
        allocation_id: allocId,
        period_id: periodId,
        net_profit: profitDist.distributable_profit,
        owner1_percentage: profitDist.percentages.owner1,
        owner1_amount: profitDist.allocations.owner1_amount,
        owner2_percentage: profitDist.percentages.owner2,
        owner2_amount: profitDist.allocations.owner2_amount,
        emergency_percentage: profitDist.percentages.emergency,
        emergency_amount: profitDist.allocations.emergency_amount,
        retained_percentage: profitDist.percentages.retained,
        retained_amount: profitDist.allocations.retained_amount,
        allocation_date: now,
        status: "COMMITTED"
      };
      DatabaseHelper.insertRow("PEMBAGIAN_KEUNTUNGAN", allocationRecord);

      // 5. Catat Mutasi ke SALDO_DANA (hanya jika ada laba yang dialokasikan)
      if (profitDist.allocations.total_allocated > 0) {
        const fundsToRecord = [
          { type: "OWNER_1", amount: profitDist.allocations.owner1_amount },
          { type: "OWNER_2", amount: profitDist.allocations.owner2_amount },
          { type: "DANA_DARURAT", amount: profitDist.allocations.emergency_amount },
          { type: "LABA_DITAHAN", amount: profitDist.allocations.retained_amount }
        ];

        fundsToRecord.forEach(fund => {
          const fundTxId = DatabaseHelper.newId("FTX", now);
          DatabaseHelper.insertRow("SALDO_DANA", {
            fund_transaction_id: fundTxId,
            fund_type: fund.type,
            transaction_date: now,
            period_id: periodId,
            transaction_type: "ALLOCATION",
            amount: fund.amount,
            reference_id: allocId,
            notes: "Alokasi laba bersih periode " + periodId + " (V" + currentVersion + ")",
            created_by: caller.username
          });
        });
      }

      // 6. Simpan Snapshot di CLOSING_BULANAN
      const snapshotPayload = {
        period_id: periodId,
        closing_version: currentVersion,
        closed_by: caller.username,
        closed_at: now,
        income_statement: incomeStatement,
        profit_distribution: profitDist,
        cash_flow: cashFlow,
        user_notes: closingNotes || ""
      };

      DatabaseHelper.insertRow("CLOSING_BULANAN", {
        closing_id: closingId,
        period_id: periodId,
        closing_version: currentVersion,
        closing_date: now,
        closed_by: caller.username,
        total_omzet: incomeStatement.revenue_breakdown.total_omzet,
        total_hpp: incomeStatement.hpp_breakdown.total_hpp,
        gross_profit: incomeStatement.gross_profit,
        operational_expenses: incomeStatement.expenses_breakdown.operational_expenses,
        net_profit: incomeStatement.net_profit,
        owner1_amount: profitDist.allocations.owner1_amount,
        owner2_amount: profitDist.allocations.owner2_amount,
        emergency_amount: profitDist.allocations.emergency_amount,
        retained_amount: profitDist.allocations.retained_amount,
        notes: JSON.stringify(snapshotPayload),
        created_at: now
      });

      // 7. Update Status PERIODE_KEUANGAN menjadi CLOSED
      DatabaseHelper.updateRowByPk("PERIODE_KEUANGAN", "period_id", periodId, {
        period_status: "CLOSED",
        closing_date: now,
        closed_by: caller.username,
        total_omzet: incomeStatement.revenue_breakdown.total_omzet,
        total_hpp: incomeStatement.hpp_breakdown.total_hpp,
        gross_profit: incomeStatement.gross_profit,
        operational_expenses: incomeStatement.expenses_breakdown.operational_expenses,
        net_profit: incomeStatement.net_profit,
        // Saldo akhir hanya disimpan bila terverifikasi; jika tidak, dikosongkan (bukan 0 palsu)
        ending_cash_balance: (cashFlow && cashFlow.is_verified && cashFlow.ending_cash !== null) ? cashFlow.ending_cash : "",
        notes: closingNotes || ("Tutup buku resmi V" + currentVersion)
      });

      DatabaseHelper.logActivity(
        caller.username,
        "CLOSE_PERIOD",
        "FINANCE",
        periodId,
        "Periode " + periodId + " resmi ditutup (V" + currentVersion + "). Laba Bersih: Rp" + incomeStatement.net_profit
      );

      return {
        success: true,
        period_id: periodId,
        closing_version: currentVersion,
        period_status: "CLOSED",
        income_statement: incomeStatement,
        profit_distribution: profitDist
      };
    });
  }

  /**
   * Membuka Kembali Periode yang Sudah Ditutup (Reopen Period)
   * Wajib otorisasi OWNER dengan alasan tertulis
   */
  function reopenPeriod(periodId, callerToken, reason) {
    const caller = AuthService.requireOwner(callerToken);

    if (!reason || reason.trim() === "") {
      throw new Error("Alasan reopen periode wajib diisi untuk jejak audit.");
    }

    return DatabaseHelper.withLock(30000, function() {
      const periodRow = DatabaseHelper.getRowByPk("PERIODE_KEUANGAN", "period_id", periodId);
      if (!periodRow) throw new Error("Periode " + periodId + " tidak ditemukan.");
      if (periodRow.period_status !== "CLOSED") {
        throw new Error("Periode " + periodId + " saat ini tidak dalam status CLOSED (Status: " + periodRow.period_status + ").");
      }
      const pm = Number(periodRow.month), py = Number(periodRow.year);
      const nextId = pm === 12 ? periodIdOf(1, py + 1) : periodIdOf(pm + 1, py);
      const nextRow = DatabaseHelper.getRowByPk("PERIODE_KEUANGAN", "period_id", nextId);
      if (nextRow && String(nextRow.period_status).toUpperCase() === "CLOSED") {
        throw new Error("Periode " + periodId + " tidak dapat dibuka: periode sesudahnya (" + nextId + ") masih CLOSED. Buka kembali periode terbaru terlebih dahulu.");
      }

      const now = new Date();
      const currentVersion = Number(periodRow.closing_version) || 1;
      const nextVersion = currentVersion + 1;

      // 1. Ambil alokasi aktif yang sedang berlaku (status: COMMITTED)
      const activeAllocRows = DatabaseHelper.getAllRows("PEMBAGIAN_KEUNTUNGAN", a => String(a.period_id) === String(periodId) && a.status === "COMMITTED");
      const activeAllocId = activeAllocRows.length > 0 ? activeAllocRows[0].allocation_id : "";

      // 2. Balik saldo dana HANYA untuk alokasi aktif dari closing terakhir (mencegah double reversal jika multi-reopen)
      if (activeAllocId) {
        const activeFundTxs = DatabaseHelper.getAllRows("SALDO_DANA", f => String(f.period_id) === String(periodId) && String(f.reference_id) === String(activeAllocId) && f.transaction_type === "ALLOCATION");
        activeFundTxs.forEach(ftx => {
          const revTxId = DatabaseHelper.newId("FTX-REV", now);
          DatabaseHelper.insertRow("SALDO_DANA", {
            fund_transaction_id: revTxId,
            fund_type: ftx.fund_type,
            transaction_date: now,
            period_id: periodId,
            transaction_type: "ADJUSTMENT",
            amount: -Number(ftx.amount), // Pengurangan saldo pembalik
            reference_id: ftx.fund_transaction_id,
            notes: "Reversal alokasi laba V" + currentVersion + " akibat Reopen Periode " + periodId + " (Alasan: " + reason.trim() + ")",
            created_by: caller.username
          });
        });
      }

      // 3. Tandai alokasi keuntungan lama sebagai REOPENED_SUPERSEDED
      activeAllocRows.forEach(a => {
        DatabaseHelper.updateRowByPk("PEMBAGIAN_KEUNTUNGAN", "allocation_id", a.allocation_id, {
          status: "REOPENED_SUPERSEDED"
        });
      });

      // 3. Update Status PERIODE_KEUANGAN kembali ke OPEN dan naikkan versi
      DatabaseHelper.updateRowByPk("PERIODE_KEUANGAN", "period_id", periodId, {
        period_status: "OPEN",
        closing_version: nextVersion,
        reopen_reason: reason.trim(),
        reopened_by: caller.username,
        reopened_at: now,
        notes: "Dibuka kembali dari V" + currentVersion + " ke V" + nextVersion + ". Alasan: " + reason.trim()
      });

      DatabaseHelper.logActivity(
        caller.username,
        "REOPEN_PERIOD",
        "FINANCE",
        periodId,
        "Periode " + periodId + " dibuka kembali (V" + nextVersion + "). Alasan: " + reason.trim()
      );

      return {
        success: true,
        period_id: periodId,
        period_status: "OPEN",
        previous_version: currentVersion,
        new_version: nextVersion,
        reopen_reason: reason.trim(),
        reopened_by: caller.username,
        reopened_at: now
      };
    });
  }

  /**
   * Memvalidasi bahwa periode untuk tanggal transaksi yang diberikan masih OPEN
   * Menolak jika periode sudah CLOSED
   */
  function assertPeriodOpenForTransaction(transactionDate) {
    if (!transactionDate) return;
    const txDate = new Date(transactionDate);
    if (isNaN(txDate.getTime())) return;

    const m = txDate.getMonth() + 1;
    const y = txDate.getFullYear();
    const periodId = "PER-" + y + "-" + (m < 10 ? "0" + m : m);

    const periodRow = DatabaseHelper.getRowByPk("PERIODE_KEUANGAN", "period_id", periodId);
    if (periodRow && periodRow.period_status === "CLOSED") {
      throw new Error(
        "Transaksi pada tanggal " + Utilities.formatDate(txDate, "Asia/Jakarta", "yyyy-MM-dd") +
        " ditolak karena Periode Buku " + periodId +
        " telah DITUTUP (CLOSED). Pengubahan transaksi pada periode tertutup tidak diizinkan tanpa proses Reopen oleh Owner."
      );
    }
  }

  /**
   * Mengambil Saldo Akumulatif Seluruh Pos Dana dari SALDO_DANA
   */
  function getFundBalances() {
    const allFundTxs = DatabaseHelper.getAllRows("SALDO_DANA");
    const balances = {
      OWNER_1: 0,
      OWNER_2: 0,
      DANA_DARURAT: 0,
      LABA_DITAHAN: 0
    };

    allFundTxs.forEach(tx => {
      const type = String(tx.fund_type).toUpperCase();
      const amt = Number(tx.amount) || 0;
      if (balances.hasOwnProperty(type)) {
        balances[type] += amt;
      }
    });

    const totalFunds = balances.OWNER_1 + balances.OWNER_2 + balances.DANA_DARURAT + balances.LABA_DITAHAN;
    const ownerDeficits = {
      OWNER_1: balances.OWNER_1 < 0 ? Math.abs(balances.OWNER_1) : 0,
      OWNER_2: balances.OWNER_2 < 0 ? Math.abs(balances.OWNER_2) : 0
    };
    const hasDeficit = ownerDeficits.OWNER_1 > 0 || ownerDeficits.OWNER_2 > 0;

    return {
      balances: balances,
      total_funds: totalFunds,
      owner_deficits: ownerDeficits,
      has_overdrawn_owner: hasDeficit,
      deficit_notes: hasDeficit ? "Terdapat saldo penarikan melebihi alokasi laba (piutang modal owner kepada bisnis)." : "Seluruh saldo pos dana dalam kondisi sehat (non-negatif).",
      updated_at: new Date()
    };
  }

  /**
   * Mencatat Penarikan Kas Aktual oleh Owner atau Dana Darurat (WITHDRAWAL)
   * Memisahkan hak akuntansi laba dari uang kas yang ditarik fisik
   */
  /**
   * options.allow_deficit (hanya pos OWNER_1 / OWNER_2): owner mengambil barang / uang perusahaan melebihi saldonya —
   * saldo pos jadi minus (= piutang perusahaan ke owner) dan otomatis tertutup oleh bagian laba owner saat tutup buku berikutnya.
   */
  function recordFundWithdrawal(fundType, amount, callerToken, notes, options) {
    const caller = AuthService.requireOwner(callerToken);
    const opts = options || {};
    const amt = Number(amount);
    const cleanType = String(fundType).toUpperCase();

    if (!isFinite(amt) || amt <= 0 || !Number.isInteger(amt)) {
      throw new Error("Nominal penarikan harus rupiah bulat lebih dari 0.");
    }

    const validTypes = ["OWNER_1", "OWNER_2", "DANA_DARURAT", "LABA_DITAHAN"];
    if (validTypes.indexOf(cleanType) === -1) {
      throw new Error("Jenis pos dana tidak valid: " + fundType);
    }

    return DatabaseHelper.withLock(30000, function() {
      // Cek saldo yang tersedia
      const currentBalances = getFundBalances();
      const currentAvailable = currentBalances.balances[cleanType] || 0;

      const deficitOk = opts.allow_deficit === true && (cleanType === "OWNER_1" || cleanType === "OWNER_2");
      if (amt > currentAvailable && !deficitOk) {
        throw new Error("Saldo pos " + cleanType + " (Rp" + currentAvailable + ") tidak mencukupi untuk penarikan Rp" + amt + ".");
      }

      const now = new Date();
      assertPeriodOpenForTransaction(now);
      const fundTxId = DatabaseHelper.newId("FTX-WDR", now);

      const withdrawalRecord = {
        fund_transaction_id: fundTxId,
        fund_type: cleanType,
        transaction_date: now,
        period_id: "",
        transaction_type: "WITHDRAWAL",
        amount: -amt, // Pengurangan saldo
        reference_id: "",
        notes: notes || ("Penarikan dana fisik oleh " + caller.username),
        created_by: caller.username
      };

      DatabaseHelper.insertRow("SALDO_DANA", withdrawalRecord);

      DatabaseHelper.logActivity(
        caller.username,
        "WITHDRAW_FUND",
        "FINANCE",
        cleanType,
        "Penarikan dana fisik pos " + cleanType + " sebesar Rp" + amt
      );

      return {
        success: true,
        transaction_id: fundTxId,
        fund_type: cleanType,
        amount_withdrawn: amt,
        remaining_balance: currentAvailable - amt
      };
    });
  }

  /**
   * Memakai Dana Darurat untuk membiayai pengeluaran yang SUDAH dicatat (mis. kerugian di Biaya).
   * Hanya mengurangi saldo pos DANA_DARURAT (tipe USAGE) — tidak menambah uang keluar lagi, karena
   * pengeluarannya sendiri sudah tercatat sebagai kas keluar (uangnya keluar dari kantong dana darurat).
   */
  function useEmergencyFund(amount, callerToken, notes, usageDate) {
    const caller = AuthService.requireOwner(callerToken);
    const amt = Number(amount);
    if (!isFinite(amt) || amt <= 0 || !Number.isInteger(amt)) throw new Error("Nominal pemakaian dana darurat harus rupiah bulat lebih dari 0.");
    return DatabaseHelper.withLock(30000, function() {
      const available = getFundBalances().balances.DANA_DARURAT || 0;
      if (amt > available) throw new Error("Saldo Dana Darurat (Rp" + available + ") tidak mencukupi untuk pemakaian Rp" + amt + ".");
      const when = usageDate ? new Date(usageDate) : new Date();
      if (isNaN(when.getTime())) throw new Error("Tanggal pemakaian dana darurat tidak valid.");
      assertPeriodOpenForTransaction(when);
      const id = DatabaseHelper.newId("FTX-USE", when);
      DatabaseHelper.insertRow("SALDO_DANA", {
        fund_transaction_id: id, fund_type: "DANA_DARURAT", transaction_date: when, period_id: "",
        transaction_type: "USAGE", amount: -amt, reference_id: "",
        notes: notes || "Pemakaian dana darurat", created_by: caller.username
      });
      DatabaseHelper.logActivity(caller.username, "USE_EMERGENCY_FUND", "FINANCE", "DANA_DARURAT", "Pemakaian dana darurat Rp" + amt + " — " + (notes || ""));
      return { success: true, transaction_id: id, amount_used: amt, remaining_balance: available - amt };
    });
  }

  /**
   * Talangan owner: owner membayar biaya perusahaan pakai uang pribadi. Pos owner naik (perusahaan berhutang ke owner),
   * dihitung sebagai kas masuk yang menetralkan biaya (kas rekening tidak berubah). Dipanggil dari pencatatan pengeluaran.
   * amount negatif = membatalkan talangan (pengeluaran di-VOID).
   */
  function recordOwnerTalanganInternal(fundType, amount, dateStr, notes, refId, createdBy) {
    const type = String(fundType || "").toUpperCase();
    if (type !== "OWNER_1" && type !== "OWNER_2") throw new Error("Talangan owner hanya untuk OWNER_1 atau OWNER_2.");
    const amt = Number(amount);
    if (!isFinite(amt) || amt === 0 || !Number.isInteger(amt)) throw new Error("Nominal talangan harus rupiah bulat.");
    return DatabaseHelper.withLock(30000, function() {
      const when = dateStr ? new Date(dateStr) : new Date();
      if (isNaN(when.getTime())) throw new Error("Tanggal talangan tidak valid.");
      assertPeriodOpenForTransaction(when);
      const id = DatabaseHelper.newId("FTX-TLG", when);
      DatabaseHelper.insertRow("SALDO_DANA", {
        fund_transaction_id: id, fund_type: type, transaction_date: when, period_id: "",
        transaction_type: "TALANGAN", amount: amt, reference_id: refId || "",
        notes: notes || "Talangan owner", created_by: createdBy || "SYSTEM"
      });
      DatabaseHelper.logActivity(createdBy || "SYSTEM", "OWNER_TALANGAN", "FINANCE", type, "Talangan owner Rp" + amt + " — " + (notes || ""));
      return { success: true, transaction_id: id };
    });
  }

  /**
   * Owner meminjam uang perusahaan (transfer dari rekening ke owner, di luar jatah laba). Kas keluar, pos owner boleh minus.
   * Dilunasi dengan transfer balik (recordOwnerRepayment) atau otomatis terpotong bagian laba saat tutup buku.
   */
  function recordOwnerLoan(fundType, amount, callerToken, notes) {
    const type = String(fundType || "").toUpperCase();
    if (type !== "OWNER_1" && type !== "OWNER_2") throw new Error("Pinjaman hanya untuk OWNER_1 atau OWNER_2.");
    return recordFundWithdrawal(type, amount, callerToken, "Pinjaman uang perusahaan: " + (notes || "-"), { allow_deficit: true });
  }

  /** Sisa talangan owner yang belum diganti perusahaan. */
  function getOwnerTalanganOpen(fundType) {
    let open = 0;
    DatabaseHelper.getAllRows("SALDO_DANA", t => String(t.fund_type).toUpperCase() === fundType).forEach(t => {
      if (t.transaction_type === "TALANGAN" || t.transaction_type === "GANTI_TALANGAN") open += DatabaseHelper.num(t.amount);
    });
    return Math.max(0, open);
  }

  /** Perusahaan mengganti talangan owner (transfer dari rekening ke owner). Kas keluar, pos owner turun. */
  function reimburseOwnerTalangan(fundType, amount, callerToken, notes, dateStr) {
    const caller = AuthService.requireOwner(callerToken);
    const type = String(fundType || "").toUpperCase();
    if (type !== "OWNER_1" && type !== "OWNER_2") throw new Error("Pilih owner yang talangannya diganti.");
    const amt = Number(amount);
    if (!isFinite(amt) || amt <= 0 || !Number.isInteger(amt)) throw new Error("Nominal ganti talangan harus rupiah bulat lebih dari 0.");
    return DatabaseHelper.withLock(30000, function() {
      const open = getOwnerTalanganOpen(type);
      if (amt > open) throw new Error("Ganti talangan Rp" + amt + " melebihi sisa talangan yang belum diganti (Rp" + open + ").");
      const when = dateStr ? new Date(dateStr) : new Date();
      if (isNaN(when.getTime())) throw new Error("Tanggal tidak valid.");
      assertPeriodOpenForTransaction(when);
      const id = DatabaseHelper.newId("FTX-GTL", when);
      DatabaseHelper.insertRow("SALDO_DANA", {
        fund_transaction_id: id, fund_type: type, transaction_date: when, period_id: "",
        transaction_type: "GANTI_TALANGAN", amount: -amt, reference_id: "",
        notes: notes || "Perusahaan mengganti talangan owner", created_by: caller.username
      });
      DatabaseHelper.logActivity(caller.username, "REIMBURSE_TALANGAN", "FINANCE", type, "Ganti talangan owner Rp" + amt + " — " + (notes || ""));
      return { success: true, transaction_id: id, amount: amt, remaining_open: open - amt };
    });
  }

  /**
   * Rincian per owner untuk kartu Tutup Buku / Ringkasan Mudah: saldo pos, talangan yang belum diganti,
   * dan riwayat transaksi pos terbaru (gaji, pegangan, talangan, transfer).
   */
  function getOwnerLedger() {
    const LABEL = { ALLOCATION: "Bagian laba (tutup buku)", WITHDRAWAL: "Diambil / ditransfer ke owner", REPAYMENT: "Transfer balik ke rekening",
      TALANGAN: "Talangan (bayar pakai uang pribadi)", GANTI_TALANGAN: "Talangan diganti perusahaan" };
    const out = {};
    ["OWNER_1", "OWNER_2"].forEach(f => {
      const rows = DatabaseHelper.getAllRows("SALDO_DANA", t => String(t.fund_type).toUpperCase() === f)
        .sort((a, b) => new Date(b.transaction_date).getTime() - new Date(a.transaction_date).getTime());
      const balance = rows.reduce((s, t) => s + DatabaseHelper.num(t.amount), 0);
      out[f] = {
        balance: balance,
        talangan_open: getOwnerTalanganOpen(f),
        recent: rows.slice(0, 8).map(t => ({ date: t.transaction_date, type: t.transaction_type, label: LABEL[t.transaction_type] || t.transaction_type,
          amount: DatabaseHelper.num(t.amount), notes: t.notes || "" }))
      };
    });
    return { success: true, owners: out, people: FinancialService.getPersonOpenBalances() };
  }

  /**
   * Owner mengembalikan uang perusahaan yang dipegangnya (transfer balik ke rekening).
   * Kas masuk + pos OWNER_1/OWNER_2 naik (menutup saldo minus). Tidak menambah omzet/laba.
   */
  function recordOwnerRepayment(fundType, amount, callerToken, notes, repaymentDate) {
    const caller = AuthService.requireOwner(callerToken);
    const type = String(fundType || "").toUpperCase();
    if (type !== "OWNER_1" && type !== "OWNER_2") throw new Error("Pengembalian hanya untuk pos OWNER_1 atau OWNER_2.");
    const amt = Number(amount);
    if (!isFinite(amt) || amt <= 0 || !Number.isInteger(amt)) throw new Error("Nominal pengembalian harus rupiah bulat lebih dari 0.");
    return DatabaseHelper.withLock(30000, function() {
      const owed = Math.max(0, -(getFundBalances().balances[type] || 0));
      if (amt > owed) throw new Error("Pengembalian Rp" + amt + " melebihi minus pos owner (Rp" + owed + ").");
      const when = repaymentDate ? new Date(repaymentDate) : new Date();
      if (isNaN(when.getTime())) throw new Error("Tanggal pengembalian tidak valid.");
      assertPeriodOpenForTransaction(when);
      const id = DatabaseHelper.newId("FTX-RPY", when);
      DatabaseHelper.insertRow("SALDO_DANA", {
        fund_transaction_id: id, fund_type: type, transaction_date: when, period_id: "",
        transaction_type: "REPAYMENT", amount: amt, reference_id: "",
        notes: notes || "Owner mengembalikan uang perusahaan ke rekening", created_by: caller.username
      });
      DatabaseHelper.logActivity(caller.username, "OWNER_REPAYMENT", "FINANCE", type, "Pengembalian owner Rp" + amt + " — " + (notes || ""));
      return { success: true, transaction_id: id, amount: amt, remaining_owed: owed - amt };
    });
  }

  /**
   * Pemasukan yang masuk langsung ke kantong Dana Darurat (mis. bunga bank kantong itu).
   * Menambah saldo pos DANA_DARURAT (tipe INCOME). Kas masuknya dicatat terpisah (Kas Lain-lain), jadi tidak dihitung dua kali.
   */
  function recordEmergencyFundIncome(amount, callerToken, notes, incomeDate) {
    const caller = AuthService.requireOwner(callerToken);
    const amt = Number(amount);
    if (!isFinite(amt) || amt <= 0 || !Number.isInteger(amt)) throw new Error("Nominal pemasukan dana darurat harus rupiah bulat lebih dari 0.");
    return DatabaseHelper.withLock(30000, function() {
      const when = incomeDate ? new Date(incomeDate) : new Date();
      if (isNaN(when.getTime())) throw new Error("Tanggal pemasukan dana darurat tidak valid.");
      assertPeriodOpenForTransaction(when);
      const id = DatabaseHelper.newId("FTX-INC", when);
      DatabaseHelper.insertRow("SALDO_DANA", {
        fund_transaction_id: id, fund_type: "DANA_DARURAT", transaction_date: when, period_id: "",
        transaction_type: "INCOME", amount: amt, reference_id: "",
        notes: notes || "Pemasukan kantong dana darurat", created_by: caller.username
      });
      DatabaseHelper.logActivity(caller.username, "EMERGENCY_FUND_INCOME", "FINANCE", "DANA_DARURAT", "Pemasukan dana darurat Rp" + amt + " — " + (notes || ""));
      return { success: true, transaction_id: id, amount: amt };
    });
  }

  /**
   * Ringkasan keuangan bulanan dengan susunan yang sama seperti tab bulanan di sheet perusahaan:
   * Omzet Offline, Omzet PO, Total Omzet, HPP, Laba Kotor, Pengeluaran Operasional, Laba Bersih,
   * Gaji Owner 1/2 (+ status dibayar), Sisa Keuntungan, Dana Darurat — plus pos non-rutin (aset/modal) sebagai info.
   * Periode yang sudah ditutup memakai alokasi resmi; periode berjalan memakai simulasi persentase aktif.
   */
  function getMonthlySummary(month, year) {
    const prev = previewMonthlyReport(month, year);
    const is = prev.income_statement;
    const rb = is.revenue_breakdown, hb = is.hpp_breakdown, eb = is.expenses_breakdown;
    const periodId = prev.period_id;
    const closed = String(prev.period_status).toUpperCase() === "CLOSED";

    let alloc = prev.profit_distribution.allocations;
    let pct = prev.profit_distribution.percentages;
    if (closed) {
      const row = DatabaseHelper.getAllRows("PEMBAGIAN_KEUNTUNGAN", a => String(a.period_id) === String(periodId) && a.status === "COMMITTED")[0];
      if (row) {
        alloc = { owner1_amount: DatabaseHelper.num(row.owner1_amount), owner2_amount: DatabaseHelper.num(row.owner2_amount),
          emergency_amount: DatabaseHelper.num(row.emergency_amount), retained_amount: DatabaseHelper.num(row.retained_amount) };
        pct = { owner1: DatabaseHelper.num(row.owner1_percentage), owner2: DatabaseHelper.num(row.owner2_percentage),
          emergency: DatabaseHelper.num(row.emergency_percentage), retained: DatabaseHelper.num(row.retained_percentage) };
      }
    }

    // Status bayar gaji: penarikan pos owner melunasi alokasi periode tertua lebih dulu.
    const key = periodKeyOf(month, year);
    const committed = DatabaseHelper.getAllRows("PEMBAGIAN_KEUNTUNGAN", a => a.status === "COMMITTED");
    const fund = DatabaseHelper.getAllRows("SALDO_DANA");
    function payStatus(fundType, amountField, thisAlloc) {
      if (!closed) return { status: "BELUM_TUTUP_BUKU", paid: 0 };
      if (thisAlloc <= 0) return { status: "TIDAK_ADA", paid: 0 };
      let before = 0;
      committed.forEach(a => { if (periodKeyFromId(a.period_id) < key) before += DatabaseHelper.num(a[amountField]); });
      let withdrawn = 0;
      fund.forEach(t => { if (t.fund_type === fundType && t.transaction_type === "WITHDRAWAL") withdrawn += Math.abs(DatabaseHelper.num(t.amount)); });
      const paid = Math.max(0, Math.min(thisAlloc, withdrawn - before));
      return { status: paid >= thisAlloc ? "DIBAYAR" : paid > 0 ? "SEBAGIAN" : "BELUM_DIBAYAR", paid: paid };
    }

    // Pos non-rutin (keluar/masuk kas, tidak mengurangi/menambah laba bulanan)
    let asetExp = 0, modalExp = 0, nonOpIncome = 0;
    DatabaseHelper.getAllRows("PENGELUARAN").forEach(e => {
      if (FinancialService.isVoidExpense && FinancialService.isVoidExpense(e)) return;
      if (!FinancialService.inMonth(e.expense_date, Number(month), Number(year))) return;
      const c = String(e.category || "").toUpperCase();
      if (c === "ASET") asetExp += DatabaseHelper.num(e.amount);
      else if (c === "MODAL") modalExp += DatabaseHelper.num(e.amount);
    });
    FinancialService.getActiveOtherCash().forEach(t => {
      if (String(t.tx_type).toUpperCase() === "PENDAPATAN_NON_OPERASIONAL" && FinancialService.inMonth(t.tx_date, Number(month), Number(year))) nonOpIncome += DatabaseHelper.num(t.amount);
    });

    const o1 = DatabaseHelper.num(alloc.owner1_amount), o2 = DatabaseHelper.num(alloc.owner2_amount);
    const em = DatabaseHelper.num(alloc.emergency_amount), ret = DatabaseHelper.num(alloc.retained_amount);
    return {
      success: true,
      period_id: periodId, month: Number(month), year: Number(year), period_status: prev.period_status, is_closed: closed,
      // Penyajian bruto seperti sheet: barang titipan yang dijual toko masuk omzet dengan harga jual penuh,
      // hak vendornya masuk HPP. Laba kotor / bersih sama persis dengan laporan laba rugi.
      omzet_offline: DatabaseHelper.num(rb.net_owned_sales) + DatabaseHelper.num(rb.consignment_gross_sales),
      omzet_offline_owned: DatabaseHelper.num(rb.net_owned_sales),
      omzet_offline_consignment: DatabaseHelper.num(rb.consignment_gross_sales),
      omzet_po: DatabaseHelper.num(rb.po_recognized_omzet),
      other_income: DatabaseHelper.num(rb.other_income),
      total_omzet: DatabaseHelper.num(rb.total_omzet) + DatabaseHelper.num(rb.consignment_vendor_share),
      total_hpp: DatabaseHelper.num(hb.total_hpp) + DatabaseHelper.num(rb.consignment_vendor_share),
      hpp_owned_and_po: DatabaseHelper.num(hb.total_hpp),
      po_estimated_hpp: DatabaseHelper.num(hb.po_estimated_hpp),
      po_estimated_hpp_count: DatabaseHelper.num(hb.po_estimated_hpp_count),
      po_hpp_true_up: DatabaseHelper.num(hb.po_hpp_true_up),
      hpp_consignment_vendor_share: DatabaseHelper.num(rb.consignment_vendor_share),
      hpp_cost_basis: InventoryService.getHppCostBasis(),
      po_recognition: String((DatabaseHelper.getRowByPk("PENGATURAN", "setting_key", "PO_REVENUE_RECOGNITION") || {}).setting_value || "DELIVERY").toUpperCase(),
      vendor_collected: { sales: DatabaseHelper.num(rb.vendor_collected_sales), commission: DatabaseHelper.num(rb.vendor_collected_commission) },
      gross_profit: DatabaseHelper.num(is.gross_profit),
      operational_expenses: DatabaseHelper.num(eb.operational_expenses),
      net_profit: DatabaseHelper.num(is.net_profit),
      loss_carryforward_applied: DatabaseHelper.num(prev.profit_distribution.loss_carryforward_applied),
      percentages: pct,
      owner1: { name: settingValue("OWNER1_NAME", "Owner 1"), amount: o1, payment: payStatus("OWNER_1", "owner1_amount", o1) },
      owner2: { name: settingValue("OWNER2_NAME", "Owner 2"), amount: o2, payment: payStatus("OWNER_2", "owner2_amount", o2) },
      remaining_profit: em + ret,
      emergency: { amount: em, status: closed ? (em > 0 ? "DISISIHKAN" : "TIDAK_ADA") : "BELUM_TUTUP_BUKU" },
      retained: ret,
      non_routine: { aset_expenses: asetExp, modal_expenses: modalExp, non_operational_income: nonOpIncome },
      note: closed ? "Periode sudah ditutup: angka alokasi resmi." : "Periode berjalan: alokasi masih perkiraan (belum tutup buku)."
    };
  }
  /**
   * Ringkasan keuangan "bahasa awam" untuk owner yang bukan orang keuangan.
   * Satu alur: uang di rekening (2 kantong) → uang masuk & keluar bulan ini → laba bulan ini → bagi hasil →
   * yang masih harus kita bayar (hutang) → yang masih harus kita terima (piutang) → posisi tiap owner.
   * Semua angka diambil dari laporan yang sudah ada (tidak ada hitungan baru), hanya disusun ulang.
   */
  function getFinancialOverview(month, year) {
    const m = Number(month), y = Number(year);
    const sum = getMonthlySummary(m, y);
    const cf = FinancialService.getMonthlyCashFlowStatement(m, y);
    const num = DatabaseHelper.num;

    // Pos dana per akhir bulan (transaksi setelah akhir bulan diabaikan) → isi kantong Dana Darurat saat itu
    const monthEnd = new Date(y, m, 0, 23, 59, 59);
    const fundsAtEnd = { OWNER_1: 0, OWNER_2: 0, DANA_DARURAT: 0, LABA_DITAHAN: 0 };
    DatabaseHelper.getAllRows("SALDO_DANA").forEach(t => {
      const d = new Date(t.transaction_date);
      if (!isNaN(d.getTime()) && d > monthEnd) return;
      const k = String(t.fund_type).toUpperCase();
      if (fundsAtEnd.hasOwnProperty(k)) fundsAtEnd[k] += num(t.amount);
    });
    const endingCash = num(cf.ending_cash);
    const emergencyPocket = Math.max(0, fundsAtEnd.DANA_DARURAT);

    const ci = cf.cash_inflows || {}, co = cf.cash_outflows || {};
    const inflows = [
      { label: "Penjualan langsung (offline/online)", amount: num(ci.customer_sales_cash) },
      { label: "Pembayaran Pre-Order dari pelanggan (DP & pelunasan)", amount: num(ci.po_customer_cash) },
      { label: "Setoran modal owner", amount: num(ci.owner_capital_in) },
      { label: "Pemasukan lain (bunga bank, pembulatan, dll.)", amount: num(ci.other_income_cash) },
      { label: "Owner mengembalikan uang perusahaan", amount: num(ci.owner_repayment_in) },
      { label: "Talangan (biaya dibayar pakai uang pribadi) & setoran uang yang dipegang", amount: num(ci.talangan_in) },
      { label: "Klaim dari vendor", amount: num(ci.vendor_claim_receipts) }
    ].filter(x => x.amount !== 0);
    const outflows = [
      { label: "Bayar faktur barang ke supplier", amount: num(co.supplier_purchases_paid) },
      { label: "Setor hasil titip jual ke vendor", amount: num(co.vendor_settlements_paid) },
      { label: "Biaya operasional (ongkir, packing, part-time, transport)", amount: num(co.operational_expenses_paid) },
      { label: "Pengeluaran non-rutin (aset / modal / lain-lain)", amount: num(co.non_operational_expenses_paid) },
      { label: "Refund ke pelanggan", amount: num(co.customer_refunds_paid) + num(co.po_refunds_paid) },
      { label: "Gaji / bagian laba yang diambil owner", amount: num(co.owner_withdrawals_paid) },
      { label: "Pengembalian modal owner", amount: num(co.owner_capital_withdrawn) },
      { label: "Ganti talangan & uang jualan yang masih dipegang orang", amount: num(co.talangan_out) }
    ].filter(x => x.amount !== 0);

    // Hutang saat ini
    const vendorName = {};
    DatabaseHelper.getAllRows("VENDORS").forEach(v => { vendorName[v.vendor_id] = v.vendor_name; });
    const paidByPurchase = {};
    DatabaseHelper.getAllRows("PEMBAYARAN_PEMBELIAN").forEach(p => { paidByPurchase[p.purchase_id] = (paidByPurchase[p.purchase_id] || 0) + num(p.amount); });
    const debts = [];
    DatabaseHelper.getAllRows("PEMBELIAN_STOK").forEach(r => {
      if (/CANCEL|VOID/i.test(String(r.payment_status || ""))) return;
      const due = num(r.total_purchase) - (paidByPurchase[r.purchase_id] || 0);
      if (due > 0) debts.push({ kind: "FAKTUR", who: vendorName[r.vendor_id] || r.supplier_name || r.vendor_id, ref: r.purchase_id, amount: due, note: "Faktur barang belum lunas" });
    });
    DatabaseHelper.getAllRows("DETAIL_PENJUALAN", d => d.item_ownership === "CONSIGNMENT").forEach(d => {
      const st = String(d.settlement_status || "").toUpperCase();
      if (st === "PAID" || st === "CANCELLED" || st === "COLLECTED_BY_VENDOR") return;
      const due = num(d.vendor_remaining_payable);
      if (due > 0) debts.push({ kind: "TITIPAN", who: vendorName[d.vendor_id] || d.vendor_id || "Vendor titip jual", ref: d.sales_id, amount: due, note: "Barang titipan sudah laku, uangnya belum disetor ke vendor" });
    });

    // Piutang saat ini
    const receivables = [];
    const poPaid = {};
    DatabaseHelper.getAllRows("PEMBAYARAN_PO").forEach(p => { poPaid[p.po_id] = (poPaid[p.po_id] || 0) + num(p.amount); });
    DatabaseHelper.getAllRows("PRE_ORDER").forEach(p => {
      if (String(p.fulfillment_status).toUpperCase() === "CANCELLED") return;
      const due = num(p.total_order) - (poPaid[p.po_id] || 0);
      if (due > 0) receivables.push({ kind: "PO", who: p.customer_name, ref: p.po_id, amount: due,
        note: String(p.fulfillment_status).toUpperCase() === "DELIVERED" ? "Barang sudah diserahkan, uang belum lunas" : "Sisa pembayaran Pre-Order" });
    });
    DatabaseHelper.getAllRows("KLAIM_VENDOR").forEach(c => {
      if (String(c.claim_status).toUpperCase() !== "ACTIVE") return;
      const due = num(c.remaining_claim);
      if (due > 0) receivables.push({ kind: "KLAIM", who: vendorName[c.vendor_id] || c.vendor_id, ref: c.claim_id, amount: due, note: "Klaim ke vendor" });
    });

    const fundsNow = getFundBalances().balances;
    const o1Name = settingValue("OWNER1_NAME", "Owner 1"), o2Name = settingValue("OWNER2_NAME", "Owner 2");
    const owners = [
      { key: "OWNER_1", name: o1Name, balance: num(fundsNow.OWNER_1) },
      { key: "OWNER_2", name: o2Name, balance: num(fundsNow.OWNER_2) }
    ];
    const tot = arr => arr.reduce((a, x) => a + x.amount, 0);

    // Rekap sejak bulan pertama usaha (periode keuangan tertua) sampai bulan yang dipilih
    const keys = DatabaseHelper.getAllRows("PERIODE_KEUANGAN").map(p => periodKeyFromId(p.period_id)).filter(k => k > 0);
    const selKey = periodKeyOf(m, y);
    let startKey = keys.length ? Math.min.apply(null, keys) : selKey;
    if (startKey > selKey) startKey = selKey;
    const history = [];
    for (let k = startKey, guard = 0; k <= selKey && guard < 120; guard++) {
      const hm = k % 100, hy = Math.floor(k / 100);
      const hs = k === selKey ? sum : getMonthlySummary(hm, hy);
      history.push({ month: hm, year: hy, is_closed: hs.is_closed, omzet: num(hs.total_omzet), omzet_offline: num(hs.omzet_offline), omzet_po: num(hs.omzet_po),
        hpp: num(hs.total_hpp), operational: num(hs.operational_expenses), net: num(hs.net_profit),
        owner1: num(hs.owner1.amount), owner2: num(hs.owner2.amount), emergency: num(hs.emergency.amount), retained: num(hs.retained) });
      k = hm === 12 ? (hy + 1) * 100 + 1 : k + 1;
    }
    const sumH = f => history.reduce((acc, h) => acc + h[f], 0);
    const lifetime = { months: history, totals: {} };
    ["omzet", "omzet_offline", "omzet_po", "hpp", "operational", "net", "owner1", "owner2", "emergency", "retained"].forEach(f => { lifetime.totals[f] = sumH(f); });

    return {
      success: true,
      month: m, year: y, period_id: sum.period_id, is_closed: sum.is_closed,
      cash: {
        beginning: num(cf.beginning_cash), total_in: num(ci.total_cash_inflow), total_out: num(co.total_cash_outflow),
        ending: endingCash, main_pocket: endingCash - emergencyPocket, emergency_pocket: emergencyPocket,
        inflows: inflows, outflows: outflows
      },
      profit: {
        omzet: num(sum.total_omzet), hpp: num(sum.total_hpp), gross: num(sum.gross_profit),
        operational: num(sum.operational_expenses), net: num(sum.net_profit),
        omzet_offline: num(sum.omzet_offline), omzet_po: num(sum.omzet_po), other_income: num(sum.other_income)
      },
      split: {
        is_final: sum.is_closed,
        owner1: { name: sum.owner1.name, amount: num(sum.owner1.amount), status: sum.owner1.payment.status },
        owner2: { name: sum.owner2.name, amount: num(sum.owner2.amount), status: sum.owner2.payment.status },
        emergency: num(sum.emergency.amount), retained: num(sum.retained)
      },
      debts: { total: tot(debts), items: debts },
      receivables: { total: tot(receivables), items: receivables },
      owners: owners,
      lifetime: lifetime,
      funds_now: fundsNow,
      note_current_only: "Hutang, piutang, dan posisi owner adalah posisi HARI INI (bukan per akhir bulan yang dipilih)."
    };
  }

  function periodKeyOf(m, y) { return Number(y) * 100 + Number(m); }
  function periodKeyFromId(id) { const mm = String(id).match(/(\d{4})-(\d{2})/); return mm ? Number(mm[1]) * 100 + Number(mm[2]) : 0; }
  function settingValue(k, fallback) {
    const r = DatabaseHelper.getRowByPk("PENGATURAN", "setting_key", k);
    return r && r.setting_value !== "" && r.setting_value !== undefined ? String(r.setting_value) : fallback;
  }

  return {
    getActiveProfitPercentages: getActiveProfitPercentages,
    getUncoveredPriorLoss: getUncoveredPriorLoss,
    simulateProfitDistribution: simulateProfitDistribution,
    previewMonthlyReport: previewMonthlyReport,
    getMonthlySummary: getMonthlySummary,
    closePeriod: closePeriod,
    reopenPeriod: reopenPeriod,
    assertPeriodOpenForTransaction: assertPeriodOpenForTransaction,
    getFundBalances: getFundBalances,
    recordFundWithdrawal: recordFundWithdrawal,
    useEmergencyFund: useEmergencyFund,
    recordOwnerTalanganInternal: recordOwnerTalanganInternal,
    reimburseOwnerTalangan: reimburseOwnerTalangan,
    recordOwnerLoan: recordOwnerLoan,
    getOwnerLedger: getOwnerLedger,
    getFinancialOverview: getFinancialOverview,
    recordOwnerRepayment: recordOwnerRepayment,
    recordEmergencyFundIncome: recordEmergencyFundIncome
  };

})();
