# Panduan menaruh Pasarku online

Pasarku adalah satu proses Node dengan database SQLite (satu file). Itu cukup untuk uji coba dan toko kecil.
**Jangan buka untuk transaksi uang sungguhan** sebelum daftar periksa di bagian akhir selesai.

## Cepat: demo publik di Render atau Railway
Cara paling singkat supaya orang lain bisa mencoba lewat link. Ini **mode demo**: pembayaran, ongkir, dan OTP hanya simulasi, jadi tidak ada uang sungguhan. Akun demo (termasuk admin) terlihat publik dan data direset saat aplikasi restart atau di-deploy ulang. Jangan masukkan data pribadi.

**1. Unggah ke GitHub** (sekali saja). Buat repositori kosong di GitHub, lalu di PowerShell:
```
cd "D:\konten dot\MILKOW (PEMENANG EMAS & MOTOR)-20261209T115235Z-1-001\MILKOW\pasarku"
git init
git add .
git commit -m "Pasarku demo"
git branch -M main
git remote add origin https://github.com/NAMA-ANDA/pasarku.git
git push -u origin main
```
Database dan rahasia tidak ikut terunggah (`.gitignore` sudah mengaturnya). Git belum terpasang di komputer ini. Alternatifnya: pasang **GitHub Desktop**, atau di halaman repositori GitHub pilih **Add file → Upload files** lalu seret isi folder `pasarku` (jangan ikutkan file `.db`). Pastikan `Dockerfile`, `render.yaml`, `package.json`, `server.js`, dan folder `public` ikut terunggah.

**2a. Render**
1. Di dashboard Render pilih **New → Blueprint**, hubungkan repositori tadi. Render membaca `render.yaml` dan menyiapkan semuanya (pilihan paket bisa Anda ubah).
2. Tunggu build selesai. Alamat aplikasi muncul di halaman service.
3. Paket gratis biasanya "tidur" saat sepi, jadi buka pertama kali bisa lambat.

**2b. Railway**
1. **New Project → Deploy from GitHub repo**, pilih repositori. Railway memakai `Dockerfile` otomatis.
2. Di tab **Variables** tambahkan `DEMO_MODE` = `1` dan `SEED_DEMO` = `1`.
3. Di **Settings → Networking** pilih **Generate Domain** untuk mendapat alamat.

**3. Cek.** Buka alamatnya: harus ada pita oranye "MODE DEMO" di atas. Masuk dengan `buyer@pasarku.test` / `buyer123`, coba belanja sampai bayar. Alamat `/api/health` harus menjawab `{"ok":true}`.

Untuk toko sungguhan, ikuti bagian di bawah: hapus `DEMO_MODE` dan `SEED_DEMO`, isi `ADMIN_EMAIL` dan `ADMIN_PASSWORD`, pasang disk persisten di `/data`, dan isi kunci Midtrans, Biteship, dan Twilio.

## Variabel environment
| Nama | Fungsi |
| --- | --- |
| `PORT` | Port server (bawaan 3000) |
| `DATA_DIR` | Folder tempat `pasarku.db` disimpan. Harus disk yang bertahan (persistent) |
| `SEED_DEMO` | `0` = tanpa akun/produk demo (bawaan di Docker). Kosong = data demo untuk uji coba |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | Wajib saat `SEED_DEMO=0` dan database masih kosong. Kata sandi min. 12 karakter |
| `TRUST_PROXY` | `1` bila di belakang proxy HTTPS, agar pembatas login membaca IP asli |
| `AUTO_CONFIRM_DAYS` | Pesanan dikirim otomatis dikonfirmasi setelah N hari (bawaan 7) |
| `MIDTRANS_SERVER_KEY`, `MIDTRANS_CLIENT_KEY` | Kunci akses Midtrans. Keduanya terisi = pembayaran lewat Midtrans Snap. **Server key rahasia**, jangan masuk Git |
| `MIDTRANS_ENV` | `sandbox` (bawaan) atau `production` |
| `BITESHIP_API_KEY` | Kunci API Biteship. Terisi = ongkir dari kurir sungguhan. Kosong = tarif simulasi (ditolak di produksi) |
| `BITESHIP_COURIERS` | Daftar kurir dipisah koma (bawaan `jne,sicepat,anteraja,jnt`) |
| `TWILIO_VERIFY_SERVICE_SID` | ID Verify Service Twilio (awalan `VA`). Bersama kunci di bawah = OTP lewat Twilio |
| `TWILIO_API_KEY_SID`, `TWILIO_API_KEY_SECRET` | Kunci API Twilio (disarankan). Atau pakai `TWILIO_ACCOUNT_SID` + `TWILIO_AUTH_TOKEN` untuk uji lokal |
| `OTP_CHANNEL` | `sms` (bawaan) atau `whatsapp` |
| `DEMO_MODE` | `1` = demo publik: pembayaran, ongkir, dan OTP simulasi walau di produksi, plus pita "MODE DEMO". Hanya untuk demo |
| `ALLOW_SIMULATED_SHIPPING` | `1` mengizinkan tarif simulasi di produksi. Jangan dipakai untuk pesanan sungguhan |
| `ALLOW_SIMULATED_PAYMENT` | `1` mengizinkan tombol Bayar simulasi di produksi tanpa gateway. Jangan dipakai untuk uang sungguhan |

## OTP nomor HP dengan Twilio Verify
OTP dipakai untuk **memverifikasi nomor HP** (wajib sebelum membuka toko) dan untuk **setiap penarikan dana** (satu OTP berlaku untuk satu penarikan, maksimal 10 menit). Satu nomor terverifikasi hanya bisa dipakai satu akun.

Tanpa Twilio: di luar produksi aplikasi memakai **mode uji** (kode dicetak di log server dan ditampilkan di layar, tidak ada SMS). Di produksi tanpa Twilio, permintaan OTP **ditolak** dan penarikan dana tidak bisa dilakukan.

1. Buat akun Twilio, lalu buat **Verify Service** di konsol Twilio. Atur panjang kode (CodeLength) ke 6. Catat Service SID (awalan `VA`).
2. Buat API key (disarankan), atau untuk uji lokal pakai Account SID dan Auth Token.
3. Jalankan dengan:
   ```
   $env:TWILIO_ACCOUNT_SID='AC...'; $env:TWILIO_API_KEY_SID='SK...'; $env:TWILIO_API_KEY_SECRET='...'; $env:TWILIO_VERIFY_SERVICE_SID='VA...'; npm start
   ```
   Untuk WhatsApp tambahkan `OTP_CHANNEL=whatsapp` (perlu pengaturan pengirim WhatsApp di Twilio).
4. Coba verifikasi dengan nomor Anda sendiri. Pengiriman SMS ke Indonesia bisa dikenai biaya dan ketentuan pengirim dari Twilio, jadi cek di konsol Twilio sebelum dipakai luas.

Cara kerjanya:
- Twilio yang membuat dan memeriksa kode (kode tidak pernah dikirim ke browser atau disimpan di server). Server hanya mencatat permintaan untuk pembatasan.
- Batas dari server, di atas batas Twilio: jeda 30 detik antar permintaan, 5 permintaan per jam per akun, 5 kiriman per jam per nomor (mencegah spam ke nomor orang lain), dan 5 kali salah per kode lalu terkunci. Kode berlaku 10 menit.
- Nomor disimpan dalam format internasional (`+628...`).

## Ongkir kurir dengan Biteship
Tanpa kunci, ongkir memakai tarif simulasi dan di produksi **ditolak**.

1. Daftar di Biteship dan buat API key di dashboard (menu Integrations). Untuk uji, aktifkan "Testing Mode" lalu buat key uji (awalan `biteship_test.`). Key live berawalan `biteship_live.`.
2. Jalankan dengan key itu:
   ```
   $env:BITESHIP_API_KEY='biteship_test....'; npm start
   ```
3. Setiap toko mengisi **kode pos asal** (saat mengajukan toko, atau di dasbor penjual tab Pengaturan). Setiap produk punya **berat** dalam gram (bawaan 500). Pembeli mengisi **kode pos tujuan** di checkout.
4. Di checkout, server memanggil Biteship Rates API (`POST /v1/rates/couriers`, berdasarkan kode pos) per toko, dan pembeli memilih layanan kurir. Harga ongkir **dihitung ulang di server** saat pesanan dibuat. Harga dari browser tidak dipercaya. Tarif disimpan sementara 5 menit.
5. Kode pos hanya akurasi menengah menurut dokumentasi Biteship (satu kode pos bisa mencakup dua kecamatan), jadi tarif bisa sedikit berbeda dari tarif kurir. Untuk akurasi tinggi, pakai Area ID (butuh Maps API Biteship).

**Belum otomatis:** pemesanan kurir (booking jemput) dan nomor resi. Penjual memesan penjemputan lewat Biteship/kurir sendiri, lalu memasukkan **nomor resi asli** saat menekan "Proses dan kirim". Order API Biteship memerlukan pengajuan aktivasi untuk akun live, jadi belum disambungkan. Status pelacakan otomatis juga belum ada.

## Pembayaran dengan Midtrans (Snap)
Tanpa kunci Midtrans, aplikasi memakai pembayaran simulasi, dan di produksi (`NODE_ENV=production`) pembayaran **ditolak** supaya tidak ada pesanan "lunas" palsu.

1. Daftar akun Midtrans dan ambil **Server Key** dan **Client Key** milik **Sandbox** (menu Settings, bagian Access Keys; nama menu bisa berubah).
2. Jalankan dengan kunci itu:
   ```
   $env:MIDTRANS_SERVER_KEY='SB-Mid-server-...'; $env:MIDTRANS_CLIENT_KEY='SB-Mid-client-...'; npm start
   ```
3. Isi **Payment Notification URL** di dashboard Midtrans dengan `https://domain-anda/api/payments/midtrans/notify`. Alamat harus bisa dijangkau dari internet, jadi `localhost` tidak bisa menerima webhook. Untuk uji lokal pakai tombol **Cek status pembayaran** di halaman pesanan, atau tunnel seperti ngrok.
4. Coba beli dengan metode uji sandbox milik Midtrans, lalu periksa pesanan berubah menjadi "Dibayar".
5. Setelah lolos, ajukan akun produksi ke Midtrans, ganti ke kunci produksi, dan set `MIDTRANS_ENV=production`.

Cara kerjanya:
- Tombol **Bayar** membuat transaksi Snap (`order_id` = nomor pesanan + nomor percobaan) dan membuka popup pembayaran.
- Pesanan baru menjadi **Dibayar** hanya setelah Midtrans memastikan: lewat webhook (tanda tangan SHA-512 diperiksa, nominal dicocokkan) atau lewat pengecekan status ke Midtrans. Popup yang ditutup atau callback di browser tidak pernah dianggap lunas.
- Webhook diproses idempoten, jadi kiriman ganda tidak membuat notifikasi atau status ganda. Server juga menanyakan status pesanan yang belum lunas tiap menit sebagai cadangan.
- Pembayaran kedaluwarsa/ditolak membuat percobaan baru saat Bayar ditekan lagi.
- Bila uang masuk setelah pesanan dibatalkan, admin mendapat notifikasi untuk refund manual.

**Belum otomatis:** refund ke pembeli (admin diberi tahu dan melakukannya lewat dashboard Midtrans) dan penarikan saldo penjual ke rekening bank (masih catatan di ledger; transfer sungguhan butuh produk payout terpisah atau transfer manual).

## Opsi A: VPS sendiri (Docker + HTTPS otomatis)
Butuh server Linux (Ubuntu), sebuah domain yang A record-nya mengarah ke IP server, serta Docker.

1. Salin folder `pasarku` ke server, lalu bangun image:
   ```
   docker build -t pasarku .
   ```
2. Jalankan dengan volume agar data tidak hilang:
   ```
   docker run -d --name pasarku --restart unless-stopped -p 127.0.0.1:3000:3000 \
     -v pasarku-data:/data \
     -e ADMIN_EMAIL=anda@domain.com -e ADMIN_PASSWORD='kata-sandi-panjang-dan-unik' \
     pasarku
   ```
3. Pasang Caddy sebagai proxy HTTPS. `Caddyfile`:
   ```
   toko.domainanda.com {
     reverse_proxy 127.0.0.1:3000
   }
   ```
   Caddy mengurus sertifikat HTTPS otomatis.
4. Cek: `https://toko.domainanda.com/api/health` harus menjawab `{"ok":true}`.

## Opsi B: layanan PaaS (Render, Railway, Fly.io, dan sejenisnya)
1. Unggah folder ke repositori Git (`.gitignore` sudah menyingkirkan database dan rahasia).
2. Buat service dari `Dockerfile`.
3. **Pasang persistent disk/volume dan arahkan ke `/data`.** Tanpa ini database hilang setiap deploy ulang.
4. Isi `ADMIN_EMAIL` dan `ADMIN_PASSWORD` di pengaturan environment.
5. Cek `/api/health`. Pasang domain sendiri bila perlu; HTTPS biasanya sudah disediakan layanan.

SQLite menulis ke satu file, jadi jalankan **satu instance saja** (jangan di-scale ke beberapa replika).

## Backup
Salin file `pasarku.db` secara berkala (cukup saat mengambil snapshot volume, atau):
```
docker exec pasarku node -e "const {DatabaseSync}=require('node:sqlite');new DatabaseSync('/data/pasarku.db').exec(\"VACUUM INTO '/data/backup.db'\")"
```
Lalu unduh `backup.db` ke tempat lain. Uji pemulihan sebelum Anda membutuhkannya.

## Naik ke PostgreSQL
Saat pengguna dan pesanan bertambah, atau butuh lebih dari satu server, pindah ke PostgreSQL:
semua akses data lewat tiga fungsi (`all`, `get`, `run`) dan skema ada di awal `server.js`, jadi penggantian terpusat di satu tempat.
Yang perlu disesuaikan: `AUTOINCREMENT` ke `SERIAL`, `?` ke `$1`, dan `INSERT ... ON CONFLICT` (sudah kompatibel).

## Daftar periksa sebelum menerima uang sungguhan
- [x] **Payment gateway:** Midtrans Snap sudah terpasang (lihat bagian di atas). Tinggal diuji di sandbox Midtrans dengan akun Anda, lalu pindah ke produksi. Jangan menyimpan dana sendiri tanpa izin.
- [ ] **Refund dan penarikan dana** ke rekening sungguhan (saat ini manual / simulasi).
- [x] **Ongkir** dari Biteship sudah terpasang (lihat bagian di atas). Tinggal diuji dengan key uji Anda.
- [ ] **Pemesanan kurir otomatis, resi, dan pelacakan** (Biteship Order API + webhook status). Saat ini resi dimasukkan penjual.
- [ ] **Legalitas:** badan usaha, NIB, pendaftaran PSE, ketentuan PMSE, kebijakan privasi sesuai UU PDP. Konfirmasi ke konsultan hukum.
- [ ] **Verifikasi penjual:** unggah foto KTP/selfie tersimpan terenkripsi dan hanya bisa dibuka admin (saat ini hanya kolom teks demo).
- [x] **OTP nomor HP** untuk verifikasi nomor dan penarikan dana sudah terpasang (Twilio Verify). Tinggal diuji dengan akun Twilio Anda.
- [ ] **Login Google** (opsional) setelah Client ID tersedia.
- [ ] **Keamanan:** HTTPS wajib, ganti semua kata sandi demo, batasi pendaftaran dari bot (captcha), pantau log, backup terjadwal.
- [ ] **Kebijakan layanan:** syarat dan ketentuan, aturan retur dan sengketa, daftar barang terlarang.
