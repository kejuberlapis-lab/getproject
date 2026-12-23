'use strict';
// Isi data dummy untuk demo ke staf. Jalankan: node seed.js
// Tidak jalan jika DB sudah ada data (menghindari duplikasi).
const crypto = require('node:crypto');
const { db } = require('./server');

const count = db.prepare('SELECT COUNT(*) AS n FROM projects').get().n;
if (count > 0) {
  console.log(`Seed dibatalkan: sudah ada ${count} project di database. Kosongkan DB dulu jika ingin seed ulang.`);
  process.exit(0);
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

const adminId = db.prepare("SELECT id FROM users WHERE role = 'admin' ORDER BY id LIMIT 1").get().id;

// --- user dummy (hanya jika belum ada) ---
const mkUser = db.prepare('INSERT INTO users (username, password_hash, name, role) VALUES (?, ?, ?, ?)');
if (!db.prepare("SELECT 1 FROM users WHERE username = 'staff1'").get()) {
  mkUser.run('staff1', hashPassword('staff123'), 'Siti Rahma', 'staff');
}
if (!db.prepare("SELECT 1 FROM users WHERE username = 'viewer1'").get()) {
  mkUser.run('viewer1', hashPassword('viewer123'), 'Budi Santoso', 'viewer');
}
if (!db.prepare("SELECT 1 FROM users WHERE username = 'manager1'").get()) {
  mkUser.run('manager1', hashPassword('manager123'), 'Dewi Lestari', 'manager');
}
if (!db.prepare("SELECT 1 FROM users WHERE username = 'teknisi1'").get()) {
  mkUser.run('teknisi1', hashPassword('teknisi123'), 'Joko Susilo', 'teknisi');
}
const teknisiRow = db.prepare("SELECT id FROM users WHERE username = 'teknisi1'").get();
if (teknisiRow && !db.prepare('SELECT 1 FROM dispositions').get()) {
  db.prepare('INSERT INTO dispositions (user_id, amount_limit, date_from, date_to, note, status, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(teknisiRow.id, 2500000, '', '', 'Disposisi kas bon operasional project', 'aktif', adminId);
}

// --- projects (dari berkas penawaran) ---
const insProject = db.prepare(`
  INSERT INTO projects (reg_no, po_no, letter_date, name, client, pic, value, start_date, status, notes, created_by)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
const P = {};
const projects = [
  ['REG-2026-001', '045/PNW/MVP/I/2026', '2026-01-10', 'Website Company Profile', 'PT Maju Bersama', 'Siti Rahma', 5000000, '2026-01-15', 'aktif', 'Termin 2x'],
  ['REG-2026-002', '052/PNW/MVP/II/2026', '2026-02-05', 'Event Musik Akhir Tahun', 'SMA Harapan Bangsa', 'Andi Pratama', 12000000, '2026-02-10', 'aktif', 'Termin 3x'],
  ['REG-2026-003', '061/PNW/MVP/III/2026', '2026-03-12', 'Kursus Musik 3 Bulan', 'Yayasan Nusantara', 'Siti Rahma', 7500000, '2026-03-15', 'aktif', 'Termin 2x'],
  ['REG-2026-004', '070/PNW/MVP/IV/2026', '2026-04-02', 'Sound System & Panggung', 'PT Contoh Sejahtera', 'Rina Dewi', 15000000, '2026-04-05', 'aktif', 'Termin 3x'],
  ['REG-2026-005', '081/PNW/MVP/V/2026', '2026-05-20', 'Jingle & Rekaman', 'Koperasi Sejahtera', 'Andi Pratama', 4000000, '', 'aktif', 'Menunggu keputusan klien'],
];
for (const p of projects) P[p[0]] = Number(insProject.run(...p, adminId).lastInsertRowid);

// --- kas bon (uang muka operasional & pembelian, ditautkan ke project & PIC-nya) ---
const insKasbon = db.prepare('INSERT INTO kasbon (date, project_id, person, amount, notes, created_by) VALUES (?, ?, ?, ?, ?, ?)');
const K = {};
const kasbons = [
  ['2026-02-08', P['REG-2026-002'], 'Andi Pratama', 3000000, 'Operasional event & belanja barang', 'K-01'],
  ['2026-03-14', P['REG-2026-003'], 'Siti Rahma', 1200000, 'Konsumsi & transport kursus', 'K-02'],
  ['2026-04-04', P['REG-2026-004'], 'Rina Dewi', 2000000, 'Sewa alat sound', 'K-03'],
];
for (const k of kasbons) K[k[5]] = Number(insKasbon.run(...k.slice(0, 5), adminId).lastInsertRowid);

// --- biaya jasa ---
const insService = db.prepare('INSERT INTO services (date, project_id, service, vendor, amount, status, notes, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
const services = [
  ['2026-01-20', P['REG-2026-001'], 'Jasa desain UI/UX', 'CV Kreatif Studio', 1200000, 'lunas', ''],
  ['2026-02-15', P['REG-2026-002'], 'Fotografer & videografer', 'Rama Production', 2500000, 'belum', 'Bayar setelah event'],
  ['2026-02-20', P['REG-2026-002'], 'Sound engineer', 'Audio Partner', 1500000, 'lunas', ''],
  ['2026-03-20', P['REG-2026-003'], 'Pengajar tamu (2 bulan)', 'Pak Hendra', 1800000, 'belum', ''],
  ['2026-04-10', P['REG-2026-004'], 'Sewa sound system 2 hari', 'Rina Dewi', 4000000, 'belum', 'Dicairkan via kas bon (lihat realisasi)'],
  ['2026-04-18', P['REG-2026-004'], 'Teknisi panggung', 'Tim Teknis Mandiri', 2200000, 'lunas', ''],
];
for (const s of services) insService.run(...s, adminId);

// --- pembelian barang ---
const insPurchase = db.prepare('INSERT INTO purchases (date, project_id, kasbon_id, item, qty, unit_price, supplier, notes, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
const purchases = [
  ['2026-01-18', P['REG-2026-001'], null, 'Hosting 1 tahun', 1, 450000, 'Niagahoster', ''],
  ['2026-02-10', P['REG-2026-002'], K['K-01'], 'Kabel XLR 10m', 6, 85000, 'Toko Elektronik Jaya', ''],
  ['2026-02-10', P['REG-2026-002'], K['K-01'], 'Stand mikrofon', 4, 150000, 'Toko Elektronik Jaya', ''],
  ['2026-02-12', P['REG-2026-002'], null, 'Cetak spanduk & banner', 3, 120000, 'Percetakan Sakti', ''],
  ['2026-03-16', P['REG-2026-003'], K['K-02'], 'Buku panduan musik', 20, 35000, 'Percetakan Sakti', ''],
  ['2026-04-06', P['REG-2026-004'], K['K-03'], 'Lampu stage LED', 8, 175000, 'Cahaya Mandiri', ''],
  ['2026-04-06', P['REG-2026-004'], null, 'Kabel power roll', 4, 90000, 'Toko Elektronik Jaya', ''],
];
for (const p of purchases) insPurchase.run(...p, adminId);

// --- biaya operasional ---
const insExpense = db.prepare('INSERT INTO expenses (date, project_id, kasbon_id, category, description, amount, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)');
const expenses = [
  ['2026-01-22', P['REG-2026-001'], null, 'Lainnya', 'Domain .com 1 tahun', 180000],
  ['2026-02-11', P['REG-2026-002'], K['K-01'], 'Transport', 'Sewa mobil angkut alat', 600000],
  ['2026-02-18', P['REG-2026-002'], null, 'Operasional', 'Konsumsi panitia event', 400000],
  ['2026-03-18', P['REG-2026-003'], K['K-02'], 'Transport', 'BBM & tol survei lokasi', 500000],
  ['2026-03-25', P['REG-2026-003'], null, 'Utilitas', 'Listrik & internet studio', 350000],
  ['2026-04-08', P['REG-2026-004'], null, 'Sewa', 'Sewa gedung gladi resik', 1500000],
  ['2026-04-12', P['REG-2026-004'], K['K-03'], 'Transport', 'Sewa pickup angkut lampu', 250000],
];
for (const e of expenses) insExpense.run(...e, adminId);

const s = db.prepare(`
  SELECT
    (SELECT COUNT(*) FROM projects) AS projects,
    (SELECT COUNT(*) FROM services) AS services,
    (SELECT COUNT(*) FROM purchases) AS purchases,
    (SELECT COUNT(*) FROM expenses) AS expenses,
    (SELECT COUNT(*) FROM kasbon) AS kasbon`).get();
console.log('Seed selesai:', s);
console.log('User demo: manager1/manager123 (manager), staff1/staff123 (staff), teknisi1/teknisi123 (teknisi), viewer1/viewer123 (viewer), admin tetap pakai password awal.');
process.exit(0);
