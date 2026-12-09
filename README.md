# Pasarku (prototipe marketplace)

Prototipe yang bisa dijalankan dari wireframe: pembeli, penjual, dan admin.
Tanpa dependensi. Butuh Node 22.13 atau lebih baru (database SQLite bawaan Node).

```
npm start      # http://localhost:3000
npm test       # uji alur utama (database sementara)
```

Menaruhnya online: lihat [DEPLOY.md](DEPLOY.md).

## Akun demo (dibuat otomatis di database baru)
| Peran | Email | Kata sandi |
| --- | --- | --- |
| Pembeli | buyer@pasarku.test | buyer123 |
| Penjual | seller@pasarku.test | seller123 |
| Admin | admin@pasarku.test | admin123 |

Hapus `pasarku.db` (dan `pasarku.db-wal`, `pasarku.db-shm`) untuk mengembalikan data awal.

## Yang sudah ada
- **Pembeli:** katalog dengan foto, cari + filter, detail produk, keranjang, checkout, voucher, bayar, lacak pesanan, konfirmasi terima, komplain, retur (7 hari), ulasan, alamat, chat dengan penjual, notifikasi.
- **Penjual:** ajukan toko, tambah produk dengan foto, proses dan kirim pesanan, setujui/tolak retur, saldo dan penarikan, chat dengan pembeli.
- **Admin:** verifikasi toko, sengketa (refund penuh / sebagian / lepas dana), moderasi produk, buat dan matikan voucher.
- **Dana ditahan (escrow):** dana ditahan sejak status Dibayar dan baru masuk saldo penjual setelah pembeli konfirmasi (komisi 3% dipotong). Retur yang disetujui membalik saldo penjual dan komisinya. Semua perubahan saldo tercatat di ledger.
- **Otomatis:** pesanan belum dibayar dibatalkan setelah 24 jam; pesanan dikirim dikonfirmasi otomatis setelah 7 hari.
- **Keamanan dasar:** kata sandi di-hash (scrypt), pembatas percobaan login, sesi 30 hari, header keamanan + CSP, validasi unggahan foto.

## Yang masih simulasi / belum ada
- **Pembayaran:** Midtrans Snap sudah terpasang dan aktif bila `MIDTRANS_SERVER_KEY` + `MIDTRANS_CLIENT_KEY` diisi (lihat DEPLOY.md). Tanpa kunci, tombol Bayar hanya simulasi dan ditolak di produksi. Sudah diuji terhadap Midtrans tiruan, belum terhadap sandbox Midtrans sungguhan. Refund ke pembeli dan penarikan saldo ke bank masih manual/simulasi.
- **Ongkir:** tarif kurir dari Biteship (per kode pos, berat produk dalam gram) aktif bila `BITESHIP_API_KEY` diisi (lihat DEPLOY.md). Tanpa kunci, tarif simulasi dan ditolak di produksi. Diuji terhadap Biteship tiruan, belum terhadap Biteship sungguhan.
- **Resi dan pelacakan:** belum otomatis. Dengan Biteship aktif, penjual memasukkan nomor resi asli; tanpa Biteship resi dibuat acak untuk demo.
- **Login Google:** tombol ada tetapi belum aktif (butuh Client ID dari Google Cloud).
- **OTP HP:** verifikasi nomor (wajib untuk membuka toko) dan konfirmasi tiap penarikan dana lewat Twilio Verify, aktif bila kunci Twilio diisi (lihat DEPLOY.md). Tanpa kunci: mode uji di luar produksi (kode tampil di layar), ditolak di produksi. Diuji terhadap Twilio tiruan, belum terhadap Twilio sungguhan.
- **Unggah foto KTP:** belum ada (kolom KTP/rekening hanya teks demo).
- **Voucher** didanai platform (penjual tetap menerima nilai barang penuh).
- **Skala:** SQLite satu file, satu instance. Untuk lebih besar pindah ke PostgreSQL (lihat DEPLOY.md).
