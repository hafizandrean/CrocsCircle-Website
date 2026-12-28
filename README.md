# CrocsCircle-Website

Portal manajemen (POS, stok FIFO, konsinyasi vendor, pre-order, keuangan, tutup buku) dan storefront CrocsCircle.ID.

## Arsitektur

| Lapisan | Teknologi |
|---|---|
| Frontend | HTML + JS statis (`src/frontend`) |
| Server/API | Node.js ≥ 18 (`server.js`), satu fungsi serverless di Vercel (`api/index.js`) |
| Logika bisnis | `src/backend/*.gs` (tetap kompatibel Google Apps Script, dijalankan di Node) |
| Database | **PostgreSQL** (Neon / Supabase) lewat `lib/persistence.js` |

Setiap request API dijalankan sebagai **satu transaksi database**:
lock global (`pg_advisory_xact_lock`) → data dimuat ulang bila ada perubahan dari instance lain →
logika bisnis → hanya baris yang berubah disimpan → `COMMIT`.
Jika terjadi error, validasi gagal, atau respons `success:false`, **semua perubahan dibatalkan (ROLLBACK)**,
sehingga tidak ada stok/kas yang tersimpan setengah jalan.

Mode penyimpanan (otomatis):

- `DATABASE_URL` terisi → PostgreSQL (wajib di produksi/Vercel; tanpa ini API menolak dengan 503, tidak diam-diam memakai memori).
- Lokal tanpa `DATABASE_URL` → **PGlite** (PostgreSQL tertanam) di `./data/pglite`; data tetap ada setelah server dimatikan.
- `STORAGE=memory` → hanya untuk test/demo (data hilang).

## Menjalankan secara lokal

```bash
npm install
cp .env.example .env     # opsional untuk lokal
npm start                # http://localhost:3000
```

Di luar produksi, bila tabel USERS kosong dan password tidak diatur lewat env, akun awal dibuat dengan password bawaan pengembangan.
**Jangan pakai password bawaan itu di data asli.**

## Deploy ke Vercel

1. Buat database PostgreSQL (mis. [Neon](https://neon.tech), region Singapore) dan salin connection string *pooled*.
2. Isi Environment Variables di Vercel (lihat `.env.example`):
   - `DATABASE_URL`, `SESSION_SECRET` (acak, min. 32 karakter) **wajib**
   - `OWNER1_PASSWORD`, `OWNER2_PASSWORD`, `ADMIN1_PASSWORD` (hanya dipakai sekali saat database masih kosong)
   - `IMGBB_API_KEY` (upload foto produk)
3. Deploy. Tabel dibuat otomatis pada request pertama.
4. Login, lalu buka **Pengaturan → Keamanan Akun** untuk mengganti password.

Bila project Vercel memakai `src/frontend` sebagai Root Directory, jalankan `npm run sync` sebelum deploy
(menyalin `server.js`, `lib/`, `src/backend/` dan dependensi ke `src/frontend`).

## Test

```bash
npm test             # seluruh test offline (memory store)
npm run test:audit   # regression test audit perhitungan
```

`tests/test_phase_3e3_live_sandbox.js` **tidak** ikut `npm test` karena menulis ke Google Sheets produksi.

## Aturan perhitungan

Semua nominal dalam **rupiah bulat** (tanpa desimal). Pembagian nominal (diskon, ongkir, laba) memakai
alokasi *largest remainder*, jadi jumlah bagian selalu sama persis dengan totalnya. Zona waktu: `Asia/Jakarta`.

### Penjualan & konsinyasi
- **Stok milik sendiri:** HPP diambil dari batch FIFO (biaya per batch disimpan presisi, termasuk sisa pembulatan).
  Tiap batch = satu baris faktur pembelian, jadi vendor & modalnya terlihat di Inventaris (asal stok per vendor + antrean FIFO). Bawaannya batch tertua dipakai lebih dulu; kasir (`items[].batch_id`) dan penyerahan PO (`source_batch_id`) boleh memilih batch vendor tertentu bila pasangan fisiknya diketahui berasal dari vendor itu. Importer sheet memakai vendor per baris tab Stok dan memeriksa kecocokannya di laporan impor.
- **Konsinyasi dengan hak vendor (share > 0):** harga jual **tidak boleh** di bawah hak vendor. Harga di antara hak vendor dan harga minimum (default share + fee) wajib persetujuan Owner. Vendor menerima share, toko menerima `harga − share`.
- **Konsinyasi berbasis fee (share = 0):** toko menerima fee (nominal tetap / persen), vendor menerima `harga − fee`.
- **Tidak ada syarat titip bawaan.** Vendor boleh tanpa syarat default; syarat diisi per batch saat barang masuk
  (hak vendor tetap, komisi nominal per pasang, atau komisi %), dan bisa diubah Owner kapan saja di
  **Produk → Batch titipan → Ubah syarat**. Perubahan berlaku untuk penjualan berikutnya; penjualan lama tidak berubah.
  Penjualan barang titipan yang syaratnya belum diatur **ditolak**.
- Urutan syarat: syarat per-lot → syarat default vendor. Harga minimum per lot bisa diisi (penjualan di bawahnya butuh persetujuan Owner).
- **Uang diterima langsung oleh vendor** (metode bayar *Diterima vendor* di Kasir): tidak ada kas masuk ke toko,
  hak vendor langsung lunas, dan komisi toko dicatat sebagai **piutang ke vendor**. Saat vendor menyetor komisinya,
  catat di **Keuangan → Kas Masuk/Keluar Lain → Terima komisi dari vendor**.
- **Diskon kasir ditanggung toko**, dialokasikan proporsional ke pendapatan toko tiap baris. Diskon yang melebihi pendapatan toko ditolak (agar bagian vendor tidak ikut terpotong).
- Retur membalik pendapatan, HPP (kembali ke batch asal), dan kewajiban vendor; bila vendor sudah dibayar, timbul klaim ke vendor.

### Pembelian
- Total faktur = Σ qty × (harga pokok + insentif) + ongkir (tagihan supplier & kas keluar).
- **Dasar HPP** (Pengaturan, `HPP_COST_BASIS`): `MODAL` = modal saja, insentif & ongkir hanya di arus kas (cara sheet perusahaan);
  `MODAL_INSENTIF`; `FULL` (bawaan) = modal + insentif + ongkir dialokasikan ke HPP per unit.
- Faktur yang belum dibayar **bukan** kas keluar; kas keluar dicatat saat pembayaran.

### Pre-order
- Omzet PO: `PO_REVENUE_RECOGNITION=SETTLEMENT` (cara sheet, dipakai importer) = diakui di **bulan lunas** walau barang belum diserahkan; HPP sementara = perkiraan modal (`estimated_hpp`, diisi saat membuat PO), selisih dengan modal FIFO sebenarnya dibukukan di bulan barang diserahkan. `DELIVERY` (default sistem kosong) = diakui saat lunas **dan** diserahkan. Bisa diubah di Pengaturan.
- Dana darurat di Pengaturan diisi sebagai **% dari sisa keuntungan** setelah gaji (aturan sheet); server menyimpannya sebagai % dari laba bersih dan laba ditahan dihitung otomatis.
- HPP PO diambil dari FIFO saat penyerahan; PO yang omzetnya diakui tetapi HPP-nya belum tercatat memblokir tutup buku.
- DP PO batal yang tidak dikembalikan menjadi pendapatan lain di bulan pembatalan; refund menjadi kas keluar.
- DP ≤ total, kelebihan bayar ditolak, stok yang dibooking per PO dilepas hanya untuk PO tersebut.

### Kas & tutup buku
- **Hanya biaya rutin bulanan yang mengurangi laba bulanan.** Pengeluaran non-rutin dicatat dengan kategori
  **ASET** (perlengkapan, banner, konten promosi) atau **MODAL** (kerugian luar biasa, pajak bunga): keluar kas, tidak mengurangi laba.
- **Kas lain** (Keuangan → Kas Masuk/Keluar Lain): setoran & penarikan modal owner, bunga bank (pendapatan non-operasional,
  masuk modal), pendapatan lain yang masuk laba, dan penerimaan komisi dari vendor.
- **Balancing** (tab Arus Kas, `GET /api/reports/balancing`): semua uang masuk − semua uang keluar sejak awal pembukuan,
  dana darurat yang sudah disisihkan, dan kolom cek saldo rekening. Tidak ada pembagian laba.
- Penjualan titipan yang uangnya diterima vendor sendiri dicatat terpisah, tidak masuk laba rugi bulanan.
- **Ringkasan Keuangan bulanan** (tab Laba Rugi, `GET /api/reports/monthly-summary`): susunan sama dengan tab bulanan sheet —
  omzet offline (barang titipan yang dijual toko disajikan dengan harga jual penuh, hak vendor masuk HPP), omzet PO, HPP, laba kotor, biaya operasional, laba bersih, gaji owner + status dibayar, sisa keuntungan, dana darurat.
- Saldo awal kas: saldo pembukaan per tanggal **1** bulan tersebut → saldo akhir terverifikasi periode sebelumnya → hasil roll-forward.
- Tutup buku harus berurutan (periode sebelumnya wajib CLOSED); buka kembali ditolak bila periode sesudahnya sudah CLOSED.
- Tutup buku tiap bulan: nominal gaji owner & dana darurat yang dibagi saat tutup buku bersifat final (opsi `fixed_amounts` pada closePeriod, sisanya ke Laba Ditahan). Koreksi laba sesudah tutup buku masuk Laba Ditahan, bukan jadi sisa gaji.
- Persentase bagi hasil 0–100% dan total harus 100%.
- **Kompensasi rugi** (`LOSS_CARRYFORWARD=TRUE`, default): rugi periode sebelumnya yang belum tertutup dikurangkan dulu sebelum laba dibagi.

## Impor data dari Google Sheet perusahaan

Skrip di `scripts/sheet-import/` memindahkan data sheet (Okt–Des 2026) ke program dengan me-*replay* setiap
transaksi lewat service yang sama dengan aplikasi (pembelian, kasir, PO, titip jual, biaya, tutup buku, penarikan gaji).
Data mentah & hasil (berisi data pelanggan) disimpan di `data/import/` yang **tidak ikut git**.

```bash
npm run sheet:fetch -- <SHEET_ID>                    # unduh tab sheet ke data/import/raw (sheet harus "siapa saja yang punya link")
npm run sheet:audit                                  # laporan temuan & anomali sheet
npm run sheet:import                                 # uji coba di memori + bandingkan dengan angka sheet
npm run sheet:import -- --target=pglite --reset      # simpan ke database lokal (data/pglite)
DATABASE_URL=... npm run sheet:import -- --target=postgres --reset   # simpan ke PostgreSQL produksi
```

Matikan dulu `npm start` sebelum impor ke `pglite` (database lokal tidak boleh dibuka dua proses). `--reset` menghapus seluruh data transaksi (akun login tetap). Tanpa `--reset`, impor ditolak bila database sudah berisi transaksi.
Setiap koreksi data tercatat di `data/import/clean/corrections.json`; hasil perbandingan di `data/import/clean/import-report.txt`.
Ringkasan temuan & aturan yang diselaraskan: [docs/audit/AUDIT_SHEET_2026-12.md](docs/audit/AUDIT_SHEET_2026-12.md).

