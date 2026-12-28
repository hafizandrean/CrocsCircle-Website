# Audit Sheet Perusahaan & Migrasi ke Program — Desember 2026

Sumber: Google Sheet operasional CrocsCircle.ID (tab Dashboard, Stok, CRM Pre Order, Pemasukan, Pengeluaran,
Balancing, BARANG DZAKI, Oktober, November, Desember), dicek silang dengan chat grup owner 17/10–27/12/2026 (catatan R&D
pemesanan & harga modal). Dokumen ini **tidak memuat nama / nomor pelanggan**;
rincian per baris ada di `data/import/clean/corrections.json` (lokal, tidak ikut git).

## 1. Ringkasan

Program sekarang mengikuti susunan sheet: **Laba Rugi bulanan** (penjualan bulan itu − HPP modal − biaya operasional rutin
→ dasar gaji 20% / 20% dan dana darurat 10% dari sisa) dan **Balancing** (semua uang masuk & keluar, tanpa pembagian laba).

| | Sheet | Program (hasil replay) |
|---|---|---|
| Omzet offline Nov / Des | 7.020.000 / 4.742.000 | **sama persis** |
| Biaya operasional Okt / Nov / Des | 61.000 / 722.260 / 130.000 | 61.000 / 722.260 **sama persis** / 150.000 (+ transport Harits 15/12 20.000, konfirmasi owner) |
| Laba bersih Okt | 105.000 | 105.075 (selisih 75: Gbits modal asli) |
| Omzet PO Okt / Nov / Des | 290.000 / 5.110.000 / 1.990.000 | 290.000 / 5.110.000 **sama persis** / 2.370.000 (+ NBA 240.000 & Navy 82.857 (harga modal) kerabat owner yang di sheet belum berharga; PO 8/12 Mcqueen lunas — bagian 4) |
| Laba bersih Nov | 5.265.569 | 5.316.948 (HPP sheet salah ketik / modal asli) |
| Laba bersih Des (berjalan) | 2.861.200 | 2.540.304 (PO kerabat owner masuk + salah ketik HPP − transport 20.000 − titipan Jaki pakai komisi 10.000/pasang, bukan selisih modal: −290.000) |
| Uang di rekening 28 Des | saldo buku 4.631.056 / sheet "rekening" 4.371.056 | **4.578.318 = bank** (kantong utama 4.375.757 + kantong Dana Darurat 202.561), selisih **Rp0** |
| Stok sepatu tersisa (pasang) | 34 "In Stock" | 32 (28 milik sendiri + 4 titipan Jaki) = 34 − 1 Mcqueen untuk PO 8/12 − #66 (baris dobel ITC); #3 & #40 dihapus sebagai kerugian stok (bagian 5) |
| Hutang ke supplier | tidak dicatat | **3.935.000 — hanya Dzaki** = faktur 3.155.000 (termasuk P4 + DZ-X 1.290.000 yang belum dibayar dan sisa insentif per pasang terjual 100.000) + hak Jaki atas 2 titipan yang dijual toko 780.000 (harga laku − komisi toko 10.000/pasang) (vendor lain lunas, konfirmasi owner 28/12); rincian bagian 2c |
| Cek FIFO per vendor | — | **semua cocok**: tiap penjualan/PO memakai batch faktur vendor baris Stok-nya |
| Gbits (pcs) | 300 dibeli | 177 pcs tersisa menurut catatan (300 − 123 terjual) — **perlu hitung fisik** |
| Pre-Order | tab CRM | 24 pesanan (28 item) dengan WA/batch/PJ dari CRM; 19 calon pembeli yang belum bayar disimpan terpisah sebagai **Prospek** |

Semua selisih dijelaskan sampai rupiah terakhir (bagian 4).

## 2. Temuan di sheet

### Rumus & struktur
1. **"TOTAL OMSET" Dashboard/Pemasukan (22.077.386) ikut menjumlah modal owner 3.000.000 dan bunga bank 5.386.**
   Penjualan murni = 19.072.000. Modal bukan omzet.
2. **Insentif Dzaki & ongkir pembelian tidak masuk HPP bulanan** — sengaja: dibayar lewat arus kas (Balancing). Program mengikuti
   (pengaturan "Dasar HPP = Modal saja"). Total insentif 500.000, baru dibayar 260.000. HPP bulanan kadang tetap memasukkan
   insentif 10.000 (mis. Classic Dzaki 120.000 ditulis 130.000) — tidak konsisten.
3. **Omzet PO diakui saat lunas walau barang belum ada** (4 PO November berstatus Diproses/Dipesan; sepatu 2 PO baru datang 6/12,
   jadi HPP-nya di November masih perkiraan).
4. **"Pengeluaran Aset" mencampur** pembelian stok, ongkir, gaji owner (2.148.228), setoran dana darurat (322.234), insentif Dzaki,
   meja+payung, biaya marketing (banner, editor video), dan pajak bunga. Di program dipisah: pembelian → faktur supplier,
   gaji → penarikan pos owner, sisanya → kategori **ASET** / **MODAL**.
5. **Kerugian ditipu vendor (120.000, 7 Nov)** tidak tercatat di mana pun selain daftar dana darurat → di program kategori MODAL.
6. **Bagan "Ringkasan Keuangan" di tab bulanan statis**: angkanya sama di Oktober, November dan Desember (420.000, 280.000, …)
   dan judul tab Desember masih "Oktober". Di program diganti bagan yang dihitung dari data bulan itu.
7. **Balancing**: saldo buku 4.631.056 vs rekening 4.371.056 — selisih 260.000 belum dijelaskan.
8. HPP Gbits dipukul rata Rp800/pcs; modal asli ±786 (batch 100 pcs) lalu ±612 (batch 200 pcs).
9. Total biaya operasional bulanan (913.260) ≠ tab Pengeluaran (883.260): part-time 20/12 Rp50.000 kosong di tab Pengeluaran,
   dan "kembalian" PO 20.000 dicatat sebagai biaya.

### Data
- **Stok**: tahun masuk salah ketik (2023/2024/2025) di #11–#13; format "22//11/2026" di #45–#66; #83 keluar (6/12) sebelum masuk (13/12);
  modal kosong #85 dan #87; 15 barang "Sold Out" dengan tanggal keluar "preorder"; penulisan nama tidak seragam.
- **4 barang "Sold Out" tanpa penjualan di sheet**: #3 Yoda M8, #17 Spiderman BND M9, #40 Classic Hitam M6, #41 Classic Navy M7.
  #17 dan #41 dijelaskan di chat (bagian 2b); #3 dan #40 belum.
- **2 PO November yang barangnya tidak ada di tab Stok** (Classic M8 Taupe & Hitam, HPP 120.000).
- **4 barang Jaki terjual 9/11 (tab BARANG DZAKI) tidak ada di tab Stok.**
- Penjualan bulanan: ukuran salah/kosong di beberapa baris (mis. Loopy "W6" padahal M5/W7, Mcqueen "M3", 6 baris 29/11 tanpa ukuran).
- HPP bulanan beda dengan modal Stok di beberapa baris (Loopy W7 200 vs 210; Spiderman Neo M10 250 vs 240;
  Bape Hitam M7/M9 230/220 vs 210; Neo Merah C13 210 vs 240; "Bape Biru M4" ×2 ternyata #56 dan #32). Harga di chat membenarkan modal tab Stok.
- Pemasukan: nominal 2 item PO tertukar; 1 produk salah tulis; 1 PO DP + pelunasan = 2× harga; 1 baris nominal kosong.
- CRM Pre Order belum diperbarui untuk beberapa pelanggan.
- Pembelian vs pembayaran: lihat bagian 5.

## 2b. Cek silang chat owner (R&D) ↔ tab Stok, pembelian & PO

Harga modal per pesanan di chat dibandingkan dengan modal & vendor di tab Stok serta pembayaran di sheet:

| Pesanan di chat | Hasil |
|---|---|
| IDN 20/11 (9 pasang, 1.680.000) | **cocok** per pasang dengan Stok #49, #52, #55, #57, #59–#62, #65 dan pembayaran PIDN1 (+ ongkir COD 33.000, lunas). Chat vendor IDN 19/11: Classic Hitam M7 yang salah harga (190) diganti **Mcqueen M4 kedua**, inilah arti "pesan jadi 2" di chat owner |
| ITC 20/11 (8 pasang, 1.480.000) | chat vendor ITC: Kitty 160, Loopy C13 170, Bape 3 × 220, Platform Bone 2 × 180, Classic Hitam M7 130 = **1.480.000 + ongkir JNE 45.000** = yang dibayar 22/11 → **lunas**. Hanya **1** Classic Hitam M7 (#53); baris Stok **#66** (Classic Hitam M7 ITC "In Stock") tidak punya pembelian → dianggap **baris dobel**, tidak diimpor (**perlu cek fisik**) |
| IDN 4/12 (8 pasang, 1.500.000) | **cocok** dengan #70–#76, #80 (+ ongkir 33.000, lunas) |
| IDN 27/11 (PIDN2) | Crush 190 + Loopy 200 = 390.000 + ongkir COD 10.500 **cocok** (#67, #69), lunas |
| JuraganSkechers 11/12 (PJS2, 6 pasang) | LSF / Spongebob / Patrick 240, Moana 260, Snoopy 220 + ongkir 36.000 = **1.476.000** = yang dibayar → **cocok**, lunas |
| "Vendor lain" 3–5/12: Neo Hitam M7 250rb + Neo Merah C13 240rb + ongkir 12rb | = pembayaran 5/12 **Rp502.000** berlabel "JuraganSkechers PJS1". Di Stok #77 & #78 tertulis **IDN** → **salah vendor**. Dikoreksi ke JuraganSkechers; akibatnya hutang palsu IDN 490.000 hilang (PIDN3 lunas) |
| JuraganSkechers 9–20/12 (6 pasang) | LSF ×2, Spongebob, Patrick 240rb, **Moana 260rb**, Snoopy 220rb + ongkir 36rb = **1.476.000** = pembayaran PJS2. Ke-6 pasang ada di Stok (#86–#91) → tidak ada barang "belum diterima" (anggapan lama keliru). Modal Moana (kosong di Stok) = 260.000 |
| IDN 9–20/12 (PIDN4) | chat vendor IDN 11/12: Bape M9 210 + **Mcqueen M4 190** + BND J2 185 + Bape biru M7 210 + Classic Pink W7 130 = **925.000** = yang dibayar → lunas. Modal #84 Mcqueen M4 di Stok tertulis 185.000 → **dikoreksi 190.000** (sama dengan HPP tab Desember); modal #85 (kosong) = 130.000. Tidak ada selisih 5.000 lagi |
| Dzaki 19/10 (daftar harga) | cocok kecuali **#1 Mcqueen M8 210.000** — chat, HPP tab Desember dan Mcqueen Dzaki lain = 220.000 → dipakai 220.000 (perlu konfirmasi) |
| Barang keluar tanpa penjualan | **#4 NBA**: chat 24/12 — sudah diambil owner (utang 240.000) → PO owner diserahkan 20/12, belum dibayar. **#17 BND M9**: teman owner ambil 400.000 (chat 18/12), dicicil, belum ada pembayaran tercatat → PO belum lunas. **#41 Classic Navy**: diambil adik owner, harga modal 82.857 (paket Facebook), bukan 140.000 → PO belum lunas. Ketiganya mengurangi stok; omzet diakui saat lunas (aturan sheet) |
| Utang tunai owner 100.000 (24/12) & "100 keselip" (22/11) | belum dicatat di program — kemungkinan bagian dari selisih rekening (bagian 4) |

**FIFO per vendor.** Barang yang sama bisa dibeli dari beberapa vendor dengan modal berbeda (mis. Mcqueen M4: Dzaki 220.000, IDN 190.000).
Program sekarang:
- menampilkan di **Produk → Inventaris** asal stok per vendor (mis. "IDN Crocs 1 · Dzaki 2"), dan di tombol *Batch* antrean FIFO lengkap:
  urutan pemakaian, vendor, tanggal masuk, faktur, sisa/awal, modal (+ insentif/ongkir), HPP per unit, nilai sisa;
- memakai batch **tertua** secara otomatis (FIFO), tetapi kasir dapat memilih **asal barang (vendor/batch)** bila tahu pasangan fisik yang dijual
  berasal dari vendor tertentu — HPP lalu memakai modal vendor itu. Penyerahan PO juga bisa memilih batch (`source_batch_id`);
- impor sheet memakai vendor per baris tab Stok untuk setiap penjualan/PO, lalu memeriksa: tiap transaksi memakai batch faktur baris Stok-nya
  dan sisa tiap batch = baris Stok yang belum keluar. Hasil: **semua cocok**. (Dengan FIFO murni, Mcqueen M4 Dzaki & IDN tertukar antara
  penjualan 29/11 dan PO 22/11 — HPP salah ±30.000 per baris walau totalnya sama.)

## 2c. Vendor Dzaki: cek silang grup chat dengan Dzaki (17/10–26/12)

Owner (28/12): semua vendor **selain Dzaki sudah lunas termasuk ongkir** → Spiderman Shopee 4 pasang modal = yang dibayar
(940.530 / 4, potongan Shopee). Chat vendor IDN, ITC dan JuraganSkechers sudah dicek: semua faktur = yang dibayar (bagian 2b), jadi
**satu-satunya hutang supplier adalah Dzaki**.

| Pesanan Dzaki | Chat | Tab Stok / sheet | Program |
|---|---|---|---|
| Batch 1 (19/10, datang 21/10) | 12 dipesan, 10 datang (Batman M10 & Starwars tidak ada); Classic "bone" datang coklat. Dibayar 1.825.000 = 10 pasang **1.750.000** (Mcqueen 220) **+ tote bag 75.000** | #1–#10 (Mcqueen tertulis 210) | modal Mcqueen 220.000; tote bag 75.000 = biaya lain faktur DZ-01 (bukan stok) |
| Batch 2 (30/10) | Bape 2 + Platform 2 + ongkir 15 = **815.000** | #11–#14, dibayar 815.000 | cocok, lunas |
| P3 (6/11) | Bape M10 **240**, Batman M8 **230**, Loopy W6 ×**2** @210, Mcqueen M6 220. Dzaki menagih "220+230+210+240 = **900**" — Loopy kedua (210.000) **tidak ikut dihitung** | #19–#23 (Bape 230, Batman 240), dibayar 900.000 | total sama; sisa 210.000 Loopy kedua tetap tercatat hutang |
| P4 (13–14/11) | Mcqueen W6, Loopy W6, Loopy W7, Bape M7, Platform Bone W8 (+ Classic Hitam M8 & Classic M8 yang menyusul) + tote bag 2 lusin & box | #24–#28 (milik CrocsCircle, dijual toko lewat QRIS/tunai) = 1.050.000 + DZ-X 2 × 120.000; sheet hanya mencatat ongkir 30.000 | **belum dibayar 1.290.000** (owner 28/12: bukan dari uang pribadi owner) |
| Titipan Jaki (14 pasang) | 4 dijual Jaki 9/11, #29–#37 dititip 14/11, #79 dititip 6/12 | 8 dijual Jaki sendiri; **2 dijual toko** (#32 Bape Biru 240.000, #79 Neo 250.000); 4 masih di toko (#31, #33–#35) | hak Jaki **780.000 belum disetor** (350.000 + 450.000 − komisi 2 × 10.000; tidak ada uang keluar di sheet); HPP #32 di sheet 220.000, modal Jaki 240.000 |
| 22/11 & 29/11 | Snoopy 230, Loopy 210 ×2, Classic Hitam 120, tote bag 75; Classic Hitam 120 = **965.000** belum dibayar (chat 8/12, Dzaki setuju) | #45–#48, #68 | 890.000 sepatu + 75.000 tote bag = 965.000 ✔ |
| 13/12 | Darth Vader **240**, Dinoco **250**, totebag 2 lusin **100** (harga dari Dzaki 26/12) | #92, #93 | 490.000 + totebag 100.000 ✔ |
| Insentif | 20.000/psg sampai "yang kita ketemu" (pertemuan 11/11), sesudahnya 10.000. Chat 8/12: "insentif total **380**" belum dibayar | sheet: dibayar 260.000 (22/11) | **owner 28/12: insentif per pasang TERJUAL** — 20.000 bila terjual s.d. 8 Nov, 10.000 mulai 9 Nov (dulu salah dihitung per tanggal masuk, termasuk barang belum laku = 500.000). Okt 1 × 20.000, Nov 8 × 20.000 + 12 × 10.000, Des 6 × 10.000 = **360.000**; dibayar 260.000 (= 9 × 20.000 + 8 × 10.000 yang terjual s.d. 22/11, cocok persis) → **sisa 100.000** (tagihan INS-DZAKI-202611 40.000 + INS-DZAKI-202612 60.000). Tidak mengurangi laba bulanan |

**Sisa hutang ke Dzaki versi program: 3.935.000** = sepatu 2.880.000 (P3 Loopy kedua 210.000 + P4 1.050.000 + DZ-X 240.000 + 22/11 770.000
+ 29/11 120.000 + 13/12 490.000) + tote bag 175.000 + insentif 100.000 + hak Jaki atas titipan yang dijual toko 780.000.
**Versi chat (8/12 + 26/12): ±1.935.000** = 965.000 + insentif 380.000 + 590.000. Selisih awal 1.360.000:
1. **P4 + DZ-X 1.290.000** (**owner 28/12: bukan dari uang pribadi owner → tetap hutang**): di chat 8/12 dianggap sudah dibayar ("dari sini kita belum bayar"), tetapi tidak ada pembayarannya di sheet. Kalau dibayar dari uang
   perusahaan, saldo rekening seharusnya 1.290.000 lebih kecil dari saldo buku — kenyataannya rekening justru hampir cocok (selisih ±90.000). Jadi: **masih hutang**, atau
   **dibayar uang pribadi owner** (berarti perusahaan berhutang ke owner / setoran modal).
2. **Loopy kedua P3 210.000**: Dzaki salah hitung (900 seharusnya 1.110).
3. **Insentif**: chat 380.000 (= 19 pasang × 20.000) belum dibayar, sheet mencatat 260.000 sudah dibayar 22/11. Kalau 260.000 itu memang insentif,
   sisa seharusnya 240.000; kalau bukan, sisa 500.000.

## 2d. CRM → Pre-Order & tampilan web

- Tiap PO dari sheet kini membawa **nomor WA, batch, dan PJ** dari tab CRM (dicocokkan lewat nama; 18 dari 28 item punya WA —
  sisanya kerabat owner / pembeli tanpa baris CRM).
- Baris CRM tanpa pembayaran **tidak** dijadikan PO (tidak menambah tagihan, kas, atau laba) — disimpan di tabel **PROSPEK_PO**:
  11 "sudah pilih barang, belum bayar" dan 8 "baru tanya". Tombol **Jadikan PO** mengisi form PO otomatis.
- Halaman Pre-Order: alur 5 langkah, tab Selesai / Masih berjalan / Baru DP / Belum bayar / Batal / Calon pembeli, progres per pesanan.
  Sebelumnya daftar PO selalu kosong karena halaman membaca kolom respons yang salah.
- Laporan Keuangan: tab baru **Ringkasan Mudah** (dibuka pertama) — uang di 2 kantong → masuk/keluar → laba → bagi hasil →
  hutang & piutang → posisi tiap owner.
- Dashboard: stok sepatu (pasang) dan Gbits (pcs) dipisah; omzet & HPP memakai penyajian yang sama dengan Ringkasan (titipan bruto).

## 3. Aturan yang diselaraskan (berlaku di program)

| Topik | Sheet | Program |
|---|---|---|
| Laba rugi bulanan | penjualan bulan itu − HPP − biaya operasional | **sama** (Keuangan → Laba Rugi → Ringkasan Keuangan) |
| HPP | modal barang (tab Stok) | **modal saja**, FIFO per varian — pengaturan *Dasar HPP* (bisa diubah ke modal+insentif / +ongkir) |
| Insentif Dzaki & ongkir pembelian | arus kas | **sama**: tagihan & kas keluar ke supplier, tidak masuk HPP |
| Biaya operasional | biaya rutin bulanan | **sama**: hanya biaya rutin (sewa, keamanan, kebersihan, transport, part-time) |
| Meja+payung, banner, editor video | "aset" | kategori **ASET** — keluar kas, tidak mengurangi laba bulanan |
| Kerugian ditipu, pajak bunga | di luar / "aset" | kategori **MODAL** — keluar kas, tidak mengurangi laba bulanan |
| Modal owner | dihitung omzet di Dashboard | **Setoran modal** (Balancing, bukan omzet) |
| Bunga bank | dihitung omzet di Dashboard | **Pendapatan non-operasional** (Balancing, tidak masuk laba bulanan) |
| Bagi hasil | Hafiz 20%, Harits 20%, dana darurat 10% dari sisa | sama (20 / 20 / 6 / 54) |
| Gaji owner & dana darurat | pengeluaran di Balancing | penarikan pos owner (kas keluar); dana darurat disisihkan saat tutup buku, ditampilkan terpisah di Balancing |
| Balancing | semua masuk − semua keluar vs rekening | **sama** (Keuangan → Arus Kas → Balancing) + kolom cek saldo rekening |
| Omzet PO | bulan lunas (tab bulan = bulan pelunasan, status barang tidak berpengaruh) | sama: **bulan lunas**; HPP sementara = HPP/unit sheet sampai barang diserahkan, selisih modal sebenarnya dicatat di bulan serah — bisa diubah di Pengaturan |
| Barang titipan Jaki dijual toko | omzet harga jual penuh, HPP = modal Jaki | **beda (owner 28/12)**: sistem komisi — toko dapat komisi 10.000/pasang sesuai kolom insentif Stok, sisanya hak Jaki |
| Barang titipan dijual Jaki sendiri (tab BARANG DZAKI) | tab terpisah | uang diterima Jaki, **tidak masuk laba rugi bulanan & rekening**; owner 28/12: semua dijual toko → komisi 10.000/pasang (8 × = 80.000) jadi potongan setoran ke Jaki |
| Harga, insentif, komisi, hak vendor | tetap | **tidak dikunci** — harga jual diisi saat transaksi, insentif per item faktur, syarat titip per batch & bisa diubah Owner |

## 4. Rekonsiliasi program ↔ sheet

Omzet offline dan biaya operasional sama persis. Sisa selisih laba:

**Oktober** — +75: HPP Gbits modal asli 785/pcs (sheet pukul rata 800).

**November** — +51.379 HPP sheet yang salah ketik / FIFO (Mcqueen M4 ditulis 220.000 padahal 190.000 ×2; Classic 120.000 ditulis 130.000 ×2;
Gbits 800 vs 785).

**Desember** — −200.896 = −380.000 omzet PO Mcqueen 8/12 (baru dibayar 280.000 dari 380.000, diakui setelah lunas)
+ 190.000 HPP-nya ikut belum diakui + 15.000 koreksi HPP 4 PO November yang diserahkan 6/12 (modal asli 15.000 lebih rendah dari perkiraan sheet)
− 40.000 HPP sheet salah ketik (Neo Merah C13 modal 240.000 ditulis 210.000; Bape Biru M4 = titipan Jaki 240.000 ditulis 220.000;
Loopy 210.000 ditulis 200.000; Bape M9 210.000 ditulis 220.000; Neo M10 240.000 ditulis 250.000)
+ 4.369 Gbits modal asli (612/pcs) + 9.735 Spiderman Shopee modal = yang dibayar (#16, #18).

Daftar lengkap per baris: `data/import/clean/import-report.txt` bagian "Baris dengan HPP program ≠ HPP sheet".

Pos di luar laba bulanan (tetap tercatat di Balancing): Okt pajak bunga 98 / bunga 494; Nov aset 275.000, modal 120.978, bunga 4.892;
Des aset 40.000.

**Kas / Balancing — dicek dengan mutasi rekening (screenshot owner 28/12)**. Rekening punya 2 kantong: kantong utama dan kantong
Dana Darurat; "GoPay Tabungan" = GoPay pribadi Hafiz (tujuan penggantian uang Hafiz; Harits diganti ke rekeningnya sendiri).
Sudah dicatat dari mutasi: tanggal bayar vendor mengikuti bank (Gbits 4/11, ongkir Dzaki 1 28/10, Shopee 9/11, insentif 23/11,
ongkir PIDN4 22.880 11/12 + 20.000 14/12); kerugian Averocs 120.000 dibayar dari kantong Dana Darurat (7/12); bunga Desember dari
selisih saldo 28/12 (kantong utama 4.700, Dana Darurat 322) dan bunga/pajak Dana Darurat November (6/1). Hasil: **pos Dana Darurat
program 202.561 = kantong Dana Darurat 202.561**; arus kas Oktober = mutasi bank.

Lalu semua selisih kantong utama dilebur sesuai arahan owner 28/12 ("kewajiban Hafiz & Harits sudah clear, yang keliru jadikan
lainnya / dianggap sudah"):
- 29/11 Gocar 110.000 & part-time 50.000 dibayar dari uang jualan (dipotong sebelum setor) → tetap **biaya operasional** November.
- 30/11 32.075 + 2/12 77.925 ke GoPay Hafiz → **Lainnya** (MODAL, mungkin Gbits).
- 15/12 transfer 20.000 ke Harits → **penggantian ongkos transportasi** Harits mengantar barang ke pembeli (konfirmasi owner 28/12)
  → biaya TRANSPORTASI Desember (mengurangi laba). Kembalian 20.000 PO 8/12 sudah dipotong dari setoran (dibayar bersih 280.000).
- 30/11 transfer 50.000 ke part-timer → Lainnya;
  20/12 kelebihan transfer GoPay Hafiz 20.000 → Lainnya (part-time 20/12 dianggap sudah dibayar); 27/12 setoran kurang 20.000 → Lainnya.
- 14/11 +10.000 tanpa catatan dan 2/12 pembulatan +1 → pemasukan lain.
- PO kerabat owner (Crocs NBA 240.000, Classic Navy 82.857 = modal) dan sisa PO 8/12 (Mcqueen) 100.000 yang dipegang owner: tidak ada
  uang masuk ke rekening → **dilunasi 28/12 dengan memotong bagian laba Harits** (metode bayar POTONG_BAGIAN_OWNER). Pos Harits jadi
  **−422.857**: yang tidak ditransfer balik otomatis tertutup oleh gaji Harits Desember
  (perkiraan 519.490) saat tutup buku. Kas tetap = rekening.
Hasil akhir: **program 4.578.318 = bank 4.578.318 (selisih 0)**.
Tidak ada transfer untuk P4 Dzaki 1.290.000 maupun hak Jaki 780.000 → keduanya memang belum dibayar.

**Gaji & tutup buku** (aturan owner 28/12: tiap bulan tutup buku, yang dibagi saat itu final): Oktober dan November ditutup dengan nominal
yang dibagi di sheet: Okt Hafiz 21.000 / Harits 21.000 / dana darurat 6.300; Nov 1.053.114 / 1.053.114 / 315.934, semuanya sudah diambil / disetor.
Koreksi laba sesudah tutup buku (Okt +75, Nov +51.379) masuk **Laba Ditahan**, tidak jadi sisa gaji. Saldo pos: Hafiz 0, Harits 0,
Laba Ditahan 2.628.704 (sesudah kerugian stok #3 & #40); Dana Darurat 202.561 (= kantong, sesudah dipakai 120.000 untuk Averocs + bunga); Harits −100.000 (NBA + Navy sudah ditransfer balik 28/12).
Desember belum tutup buku: gaji Hafiz 581.490 / Harits 581.489, dana darurat 174.447 masih perkiraan.
Fitur: tutup buku bisa memakai nominal tetap (`fixed_amounts`), sisanya otomatis ke Laba Ditahan.

## 5. Keputusan akhir (owner 28/12: "dikira-kirakan, clearkan seluruhnya")

Semua hal yang sebelumnya "perlu dikonfirmasi" diputuskan memakai bukti yang paling kuat (chat vendor, transfer bank, tab Stok):

| Hal | Keputusan | Bukti |
|---|---|---|
| P4 Dzaki + DZ-X 1.290.000 | **belum dibayar → hutang** | tidak ada uang keluar di rekening maupun dari owner; barang diterima & sudah terjual |
| DZ-X (2 Classic M8 PO 6/11 & 10/11) | **barang Dzaki** ("Classic Hitam M8 & Classic M8 yang menyusul" di daftar P4) | insentif 260.000 yang dibayar 23/11 hanya pas bila keduanya barang Dzaki |
| DZ-03 Loopy kedua 210.000 | **hutang** | 2 Loopy diterima (#21, #22); Dzaki salah jumlah (900 seharusnya 1.110) |
| DZ-04…DZ-07, insentif 100.000 | **hutang** | chat 8/12 & 26/12 (Dzaki setuju) dan aturan insentif per pasang terjual |
| #1 Mcqueen M8 | **modal 220.000** | daftar harga Dzaki 19/10 + transfer 1.825.000 hanya cocok dengan 220.000 |
| #66 Classic Hitam M7 ITC kedua | **baris dobel, tidak ada** | chat ITC & transfer 1.525.000 hanya untuk 1 pasang |
| #84 Mcqueen M4 | **dipakai PO 8/12** | dibeli di IDN 11/12, 3 hari setelah PO, satu-satunya Mcqueen di faktur itu |
| #3 Yoda Pink M8, #40 Classic Hitam M6 (FB) | **sudah keluar tanpa uang → kerugian stok** (230.000 + 82.857) | tab Stok "Sold Out", tidak ada penjualan, rekening cocok tanpa uangnya. Dicatat November (tanggal keluar / tanggal masuk) → November sudah tutup buku, jadi **mengurangi Laba Ditahan**, gaji tidak berubah. Kalau ternyata ketemu/terjual: stok opname +1 atau catat penjualannya |
| PO BND teman Harits 400.000 | **piutang, belum ada cicilan** | tidak ada di mutasi s.d. 28/12 |
| NBA 240.000 + Navy 82.857 | **sudah ditransfer Harits 28/12 (322.857)** | owner 28/12; kantong utama sekarang seharusnya 4.698.614 |
| Sisa PO 8/12 (Mcqueen) 100.000 | **dipegang Harits** → pos Harits −100.000 | dipotong dari gaji Harits Desember saat tutup buku (atau ditransfer) |

Hasil akhir: stok sepatu **28 milik sendiri + 4 titipan = 32**, Gbits 177; hutang Dzaki 3.155.000 + hak titipan Jaki 780.000 (− komisi 80.000);
Harits −100.000; Laba Ditahan **2.628.704** (2.941.561 − kerugian stok 312.857); laba Desember tetap 2.540.304; selisih bank Rp0.
Harga ukuran anak = dewasa − 30.000; minimal stok 0 (tanpa peringatan stok menipis).

## 6. Cara menjalankan

Lihat README bagian **Impor data dari Google Sheet perusahaan**. Ringkas:

```bash
npm run sheet:fetch -- <SHEET_ID>
npm run sheet:import                               # uji coba, tidak menyimpan
npm run sheet:import -- --target=pglite --reset    # simpan ke database lokal
```

Setelah konfirmasi di bagian 5, perbaiki aturannya di `scripts/sheet-import/normalize.js` / `match.js` lalu jalankan ulang dengan `--reset`,
atau koreksi langsung di aplikasi (bayar faktur, ubah syarat batch titipan, catat pembayaran PO, catat penjualan).


## 8. Audit modal per vendor (28/12, dari chat vendor + rincian pesanan + mutasi bank)

Setiap baris Stok dicocokkan ke chat vendor; total tiap faktur = yang dibayar di rekening.

| Faktur | Cek | Hasil |
|---|---|---|
| Dzaki P1 21/10 (10 psg) | daftar harga Dzaki 19/10: 220+140+230+240+210+120+230+120+120+120 = 1.750.000 + tote 75.000 = 1.825.000 dibayar | cocok (#1 Mcqueen 220.000) |
| Dzaki P2 31/10 (4 psg) | chat 4/11: bape 2 + platform 2 + ongkir 15 = 815.000 | cocok (bape 230, platform 170) |
| Dzaki P3 7/11 (5 psg) | chat Dzaki 9/11: **bape hitam M10 240, batman hitam M8 230**, loopy W6 210 ×2, mcqueen M6 220 | **dikoreksi**: di Stok Bape 230 / Batman 240 tertukar. Dzaki menagih 900.000 (loopy kedua tidak dihitung) → sisa 210.000 tetap tercatat sebagai hutang, perlu dicocokkan |
| IDN via Shopee 5/11 (4 psg) | rincian pesanan: Neo Merah M7 & Neo Hitam M10 @320.000, BND M7 & M9 @299.000; total bayar 940.530 | **dikoreksi**: modal dibagi sebanding harga → Neo 243.110, BND 227.155 (sebelumnya rata 235.133) |
| Facebook 13/11 (7 psg) | 580.000 | 82.857/psg |
| IDN PIDN1 19/11 (9 psg) | 235+215+220+210+115+115+190+190+190 = 1.680.000 | cocok |
| ITC 20/11 (8 psg) | 160+170+220×3+180×2+130 = 1.480.000 + JNE 45.000 | cocok (hanya 1 Classic Hitam M7 → #66 dobel) |
| Dzaki P5 22/11 + 29/11 | chat 8/12: snoopy 230, loopy 210 ×2, classic 120, tote 75; 29/11 classic 120 | cocok (belum dibayar) |
| IDN PIDN2 27/11 | crush 190 + loopy 200 = 390.000 | cocok |
| IDN PIDN3 4/12 (8 psg) | 210+190+130+210+195+210+210+145 = 1.500.000 | cocok |
| JuraganSkechers PJS1 5/12 | Neo Hitam M7 250 + Neo Merah C13 240 + ongkir 12 = 502.000 | cocok |
| IDN PIDN4 11/12 (5 psg) | 210+190+185+210+130 = 925.000 (Mcqueen M4 190, BND J2 185) | cocok |
| JuraganSkechers PJS2 11/12 (6 psg) | 240×4 + Moana 260 + Snoopy 220 + ongkir 36 = 1.476.000 | cocok |
| Dzaki 13/12 | chat 26/12: Darth Vader 240, Dinoco 250, totebag 100 | cocok (belum dibayar) |

Koreksi penjualan dari chat: **Classic Navy adik Harits** diambil dengan harga modal (seperti NBA Harits 240.000 = modal): 82.857, bukan 140.000 (140.000 = perkiraan modal Classic Dzaki 120.000 + insentif 20.000). **BND teman Harits** 400.000 (chat 18/12), bukan 380.000. **PO 6/11** Taupe M8 diganti Light Grey (Abu Terang) M8 (chat 13/11).

Kolom modal barang titipan Jaki (mis. #35 Classic Biru 210.000) tidak dipakai: hak Jaki = harga laku − komisi 10.000.

Stok yang masih perlu dicek fisik (sumber tidak bisa memastikan): **#3 Yoda Pink M8** (Stok: terjual 15/11, tidak ada penjualannya), **#40 Classic Hitam M6 Facebook** (Stok: preorder, tidak ada PO ukuran itu), **#66 Classic Hitam M7 ITC kedua** (chat ITC hanya 1), **#84 Mcqueen M4** (dipakai untuk PO Ka Azmi yang pesan M7 — tidak ada Mcqueen M7 tersisa), **Bape Hitam M9**: penjualan 6/12 tercatat memakai #83 (IDN) padahal #83 baru dipesan 8/12 — bisa jadi yang terjual Bape M9 titipan Jaki (#33).
