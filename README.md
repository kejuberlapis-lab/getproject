# GetProject

Aplikasi web administrasi untuk mencatat:
- **Project Masuk** — status project selalu **aktif** dan tidak bisa diubah (dipaksa di server, tidak ada pilihan status di form). Berbasis **berkas penawaran**: upload PDF/DOCX/TXT → sistem membaca isi surat dan mengisi otomatis nomor PO/penawaran, tanggal penawaran, perihal, klien, nilai; semua bisa dikoreksi manual. Ada field **Penanggung Jawab Project (PIC)** yang dipakai sebagai peminjam kas bon.
- **Nomor Registrasi Project** — kode utama project (dipakai di ringkasan, dropdown project, dan export). Urutan pengisian:
  1. kalau surat memuat "Nomor Registrasi", nilai itu yang dipakai;
  2. kalau dikosongkan, server membuat otomatis `REG-YYYY-NNN` (urut per tahun);
  3. bisa juga diisi manual — wajib unik antar project.
- **Uang Keluar** — pengeluaran per project, kategori (Biaya Jasa, Operasional, Material, Transport, Lainnya), keterangan, jumlah
- **Pembelian Barang** — barang, qty, harga satuan, total otomatis, supplier, project, **foto bukti** (thumbnail bisa diklik untuk lihat foto besar)
- **Kas Bon** — punya tombol **Detail** per baris (info project, PIC, rincian realisasi operasional/pembelian + foto), **foto bukti** kas bon. Uang muka dari finance untuk operasional & pembelian barang project, ditautkan ke **project** dan **penanggung jawab project (PIC)**. Saat memilih project di form kas bon, nama peminjam otomatis mengikuti PIC project (masih bisa diubah). Realisasi = pengeluaran (Biaya Operasional) dan Pembelian Barang yang ditandai "Dari Kas Bon". `Sisa Kas Bon = Jumlah Diminta − Realisasi`; status Lunas bila sisa ≤ 0 (tidak ada setor tunai)
- **Biaya Jasa** — modul sendiri: nama jasa, penerima/vendor, project, tanggal, nilai, status bayar (Belum Bayar / Lunas)
- **Ringkasan Laba & Rasio** — Uang Masuk (total nilai PO/penawaran), Pembelian Barang, Biaya Jasa, Biaya Operasional, Total Uang Keluar, Laba Bersih, **Margin %**, piutang kas bon, biaya jasa belum dibayar; plus tabel laba & margin per project

Rumus: `Total Uang Keluar = Pembelian Barang + Biaya Jasa + Biaya Operasional` · `Laba = Nilai PO − Total Uang Keluar` · `Margin = Laba / Nilai PO × 100%`. Kas bon tidak dihitung biaya (uang muka karyawan = piutang); realisasinya baru dihitung biaya saat dicatat sebagai Biaya Operasional / Pembelian Barang ber-`kasbon_id`.
- **Pengaturan** (admin) — profil perusahaan untuk kop faktur: nama, tagline, alamat, telepon, email, NPWP, bank/rekening, PPN %, ketentuan pembayaran
- **Pengguna** (admin) — role `admin`, `staff`, `viewer`
- **Filter & pencarian** di setiap tabel: dropdown (status, project, kategori, kas bon, PIC) + rentang tanggal + tombol Reset filter
- **Faktur per project** — tombol **Faktur** di tiap baris Project Masuk membuka dokumen faktur A4 siap cetak/simpan PDF (kop perusahaan, No. Faktur `INV/YYYY/NNNN`, klien, ref. PO, rincian, subtotal/PPN/total, terbilang, instruksi pembayaran, tanda tangan). Identitas perusahaan & rekening diatur dari tab **Pengaturan** (admin) atau env (fallback): `COMPANY_NAME`, `COMPANY_TAGLINE`, `COMPANY_ADDRESS`, `COMPANY_PHONE`, `COMPANY_EMAIL`, `COMPANY_NPWP`, `BANK_NAME`, `BANK_ACCOUNT`, `BANK_HOLDER`, `TAX_PERCENT` (default 0), `PAYMENT_TERMS`
- **Export CSV** untuk setiap modul

## Ringkasan role

| Role | Lihat data | Tambah/Edit data | Hapus data | Disposisi | Kelola pengguna & pengaturan |
|---|---|---|---|---|---|
| admin | ya | ya | ya | beri/cabut | ya |
| manager | ya | ya | tidak | beri/cabut | tidak |
| staff | ya | ya | tidak | tidak | tidak |
| teknisi | ya | hanya kas bon miliknya, setelah ada disposisi aktif | tidak | tidak | tidak |
| viewer | ya | tidak | tidak | tidak | tidak |

### Matriks permission (ditegakkan server)

Endpoint login (`POST /api/auth/login`) dan `GET /api/auth/me` mengembalikan `user.permissions` yang dipakai frontend untuk menyembunyikan menu/tombol. Server tetap memeriksa ulang setiap request:

| Permission | admin | manager | staff | teknisi | viewer |
|---|---|---|---|---|---|
| `projects.write`, `expenses.write`, `purchases.write`, `services.write` | ya | ya | ya | tidak | tidak |
| `kasbon.write` | ya | ya | ya | hanya dengan disposisi aktif | tidak |
| `data.delete` | ya | tidak | tidak | tidak | tidak |
| `disposition.manage` | ya | ya | tidak | tidak | tidak |
| `disposition.delete` | ya | tidak | tidak | tidak | tidak |
| `users.manage` | ya | tidak | tidak | tidak | tidak |
| `settings.manage` | ya | tidak | tidak | tidak | tidak |

### Disposisi kas bon untuk teknisi

User dengan role **teknisi** tidak bisa input kas bon sampai **manager** (atau admin) memberikan **disposisi** lewat tab **Disposisi**:
- Disposisi menunjuk ke satu user teknisi, berisi **plafon** (0 = tanpa batas), rentang tanggal berlaku (opsional), catatan, dan status (Aktif / Dicabut).
- Teknisi hanya bisa input/edit kas bon miliknya sendiri dan hanya selama disposisinya aktif + masih dalam plafon.
- Manager bisa membuat, mengubah, dan mencabut disposisi; admin bisa menghapus disposisi. Satu teknisi maksimal memiliki satu disposisi berstatus aktif.
- Server menolak input kas bon teknisi tanpa disposisi aktif (HTTP 403) dan menolak jumlah kas bon yang melebihi sisa plafon (HTTP 400), walaupun UI dilewati.

Pengguna baru hanya bisa dibuat oleh **admin** lewat tab **Pengguna**. Non-admin tidak bisa menambah, mengubah, atau menghapus data di luar haknya — dicek di server (bukan hanya tombol di UI).

## Teknologi

- Node.js >= 22.5 (memakai `node:sqlite` bawaan)
- Dependensi: `pdf-parse` (membaca teks PDF); DOCX dibaca dengan unzip bawaan `node:zlib`
- SQLite satu file (`data.db`) + folder berkas penawaran (`uploads/` di sebelah DB)
- Frontend HTML + JS vanilla di `public/index.html`

## Menjalankan lokal

```bash
npm install
ADMIN_PASSWORD=rahasia123 npm start
# buka http://localhost:3000
```

Jika `ADMIN_PASSWORD` tidak diisi, password admin di-generate acak dan dicetak di log saat start.

Environment variable:

| Variabel | Default | Keterangan |
|---|---|---|
| `PORT` | `3000` | Port HTTP |
| `DB_PATH` | `./data.db` | Lokasi file SQLite |
| `UPLOAD_DIR` | `<folder DB>/uploads` | Lokasi berkas penawaran |
| `ADMIN_PASSWORD` | acak | Password admin awal saat DB kosong |
| `COOKIE_SECURE` | `0` | Set `1` jika diakses via HTTPS |

## Test & data dummy

```bash
npm test            # self-check end-to-end (DB sementara, tidak menyentuh data asli)
node seed.js        # isi data dummy demo (hanya jalan jika tabel projects kosong)
```

Data dummy: 5 project (PO/penawaran), 6 biaya jasa, 7 pembelian barang, 7 biaya operasional, 3 kas bon (dengan realisasi).
User demo: `manager1 / manager123` (manager), `staff1 / staff123` (staff), `teknisi1 / teknisi123` (teknisi), `viewer1 / viewer123` (viewer).

## Deploy

### VPS / Docker

```bash
docker build -t getproject .
docker run -d --name administrasi -p 3000:3000 -v $(pwd)/data:/data \
  -e ADMIN_PASSWORD=ganti-password-ini \
  -e COOKIE_SECURE=1 \
  getproject
```

Arahkan domain/reverse proxy (nginx/Caddy) ke port 3000 dengan HTTPS.
Data tersimpan di volume `/data` (`data.db` + `uploads/`) — backup cukup copy folder tersebut.

### Tanpa Docker

Upload `server.js`, `letter.js`, `package.json`, `package-lock.json`, folder `public/` ke server (Node 22+),
lalu `npm ci --omit=dev` dan jalankan dengan pm2/systemd:

```bash
ADMIN_PASSWORD=ganti-password-ini PORT=3000 node server.js
```

## Membaca surat penawaran

`POST /api/letters/parse` menerima `{ filename, content_base64 }` (maks 10 MB, ekstensi `.pdf`, `.docx`, `.txt`, `.md`, `.csv`).
Server mengekstrak teks lalu mengambil field:

| Field hasil | Contoh di surat |
|---|---|
| `reg_no` | `Nomor Registrasi: MVP-REG-2026-099` / `No. Registrasi Project: ...` |
| `nomor` | `Nomor: 045/PNW/MVP/I/2026` / `No. PO: 777/PO/MVP/2026` / `Nomor Penawaran: ...` |
| `tanggal` | `Tanggal: 10 Januari 2026` (juga `2026-01-10`, `10/01/2026`) |
| `perihal` | `Perihal: Penawaran Jasa ...` |
| `klien` | baris setelah `Kepada Yth.` / `Kepada` / `Yth.` |
| `nilai` | baris berisi `Rp 5.000.000` (prioritas baris berisi "total") |

Field yang tidak terbaca dikembalikan kosong dan diisi manual di form. Berkas asli disimpan dan bisa diunduh dari daftar project.
PDF hasil scan (gambar) tidak terbaca teksnya — isi manual.

## API (JSON, auth via cookie `sid`)

| Method | Endpoint | Keterangan |
|---|---|---|
| POST | `/api/auth/login` | `{username, password}` |
| POST | `/api/auth/logout` | hapus sesi |
| GET | `/api/auth/me` | user aktif |
| POST | `/api/letters/parse` | baca berkas penawaran → `{file_name, original_name, extracted, text_preview}` |
| POST | `/api/files` | upload foto bukti (JPG/PNG/WEBP/GIF, maks 5 MB) → `{file_name, original_name}` |
| GET | `/api/files/:file_name` | unduh/tampilkan berkas penawaran |
| GET | `/api/projects/:id/invoice` | dokumen faktur HTML A4 (butuh login) |
| GET | `/api/settings` | pengaturan perusahaan (semua user login) |
| PUT | `/api/settings` | ubah pengaturan perusahaan (admin) |
| GET/POST | `/api/projects` | list / tambah project (`po_no` wajib; `reg_no` kosong → auto `REG-YYYY-NNN`) |
| GET/PUT/DELETE | `/api/projects/:id` | detail / ubah / hapus |
| GET/POST | `/api/expenses` | list / tambah biaya operasional |
| GET/PUT/DELETE | `/api/expenses/:id` | detail / ubah / hapus |
| GET/POST | `/api/purchases` | list / tambah pembelian |
| GET/PUT/DELETE | `/api/purchases/:id` | detail / ubah / hapus |
| GET/POST | `/api/services` | list / tambah biaya jasa |
| GET/PUT/DELETE | `/api/services/:id` | detail / ubah / hapus |
| GET/POST | `/api/kasbon` | list / tambah kas bon |
| GET/PUT/DELETE | `/api/kasbon/:id` | detail / ubah / hapus |
| GET | `/api/summary` | total & ringkasan per project |
| GET | `/api/export/:modul` | CSV (`projects`, `expenses`, `purchases`, `services`, `kasbon`) |
| GET/POST | `/api/dispositions` | list disposisi (admin/manager: semua; lainnya: milik sendiri) / beri disposisi kas bon ke user teknisi (admin/manager) |
| GET/PUT/DELETE | `/api/dispositions/:id` | detail / ubah (termasuk `status: 'dicabut'`) / hapus disposisi (hapus hanya admin) |
| GET/POST | `/api/users` | list (admin/manager) / tambah pengguna (admin) |
| PUT/DELETE | `/api/users/:id` | ubah / hapus pengguna (admin) |
