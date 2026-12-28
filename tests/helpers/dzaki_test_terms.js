/**
 * FIXTURE TEST (bukan aturan produksi): kesepakatan contoh vendor VND-DZAKI yang dipakai test lama
 * (hak vendor Rp270.000/psg, harga minimum Rp280.000, komisi toko Rp10.000, insentif beli Rp10.000).
 * Di produksi syarat vendor TIDAK punya nilai default — diatur Owner per kesepakatan.
 */
module.exports = function applyDzakiTestTerms(DatabaseHelper) {
  const DH = DatabaseHelper || global.DatabaseHelper;
  const row = DH.getRowByPk("VENDORS", "vendor_id", "VND-DZAKI");
  if (!row) return;
  DH.updateRowByPk("VENDORS", "vendor_id", "VND-DZAKI", {
    consignment_fee_type: "FIXED_PER_UNIT",
    default_consignment_fee: 10000,
    purchase_incentive_default: 10000,
    fixed_vendor_share: 270000,
    min_selling_price: 280000
  });
};
