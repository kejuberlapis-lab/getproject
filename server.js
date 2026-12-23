'use strict';
// GetProject — aplikasi administrasi project: zero dependencies (Node stdlib + node:sqlite).
const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const letter = require('./letter');
const { renderInvoice } = require('./invoice');

const PORT = Number(process.env.PORT || 3000);
const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'data.db');
const PUBLIC_DIR = path.join(__dirname, 'public');
const UPLOADS_DIR = process.env.UPLOAD_DIR || path.join(path.dirname(DB_PATH), 'uploads');
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
const MAX_BODY_BYTES = 16 * 1024 * 1024; // JSON base64 (berkas 10MB -> ~13.3MB)
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const SECURE_COOKIE = process.env.COOKIE_SECURE === '1';

fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
fs.mkdirSync(UPLOADS_DIR, { recursive: true });
const db = new DatabaseSync(DB_PATH);
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    name TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('admin', 'manager', 'staff', 'teknisi', 'viewer')),
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL DEFAULT ''
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS dispositions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    amount_limit REAL NOT NULL DEFAULT 0,
    date_from TEXT NOT NULL DEFAULT '',
    date_to TEXT NOT NULL DEFAULT '',
    note TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'aktif' CHECK (status IN ('aktif','dicabut')),
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS projects (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    reg_no TEXT NOT NULL DEFAULT '',
    po_no TEXT NOT NULL DEFAULT '',
    letter_date TEXT NOT NULL DEFAULT '',
    name TEXT NOT NULL,
    client TEXT NOT NULL DEFAULT '',
    pic TEXT NOT NULL DEFAULT '',
    value REAL NOT NULL DEFAULT 0,
    start_date TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'aktif' CHECK (status IN ('prospek','aktif','selesai','batal')),
    notes TEXT NOT NULL DEFAULT '',
    file_name TEXT NOT NULL DEFAULT '',
    original_name TEXT NOT NULL DEFAULT '',
    created_by INTEGER REFERENCES users(id),
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS expenses (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    date TEXT NOT NULL DEFAULT '',
    project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
    kasbon_id INTEGER REFERENCES kasbon(id) ON DELETE SET NULL,
    category TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '',
    amount REAL NOT NULL DEFAULT 0,
    created_by INTEGER REFERENCES users(id),
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS purchases (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    date TEXT NOT NULL DEFAULT '',
    project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
    kasbon_id INTEGER REFERENCES kasbon(id) ON DELETE SET NULL,
    photo TEXT NOT NULL DEFAULT '',
    photo_name TEXT NOT NULL DEFAULT '',
    item TEXT NOT NULL DEFAULT '',
    qty REAL NOT NULL DEFAULT 1,
    unit_price REAL NOT NULL DEFAULT 0,
    supplier TEXT NOT NULL DEFAULT '',
    notes TEXT NOT NULL DEFAULT '',
    created_by INTEGER REFERENCES users(id),
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS services (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    date TEXT NOT NULL DEFAULT '',
    project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
    service TEXT NOT NULL DEFAULT '',
    vendor TEXT NOT NULL DEFAULT '',
    amount REAL NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'belum' CHECK (status IN ('belum','lunas')),
    notes TEXT NOT NULL DEFAULT '',
    created_by INTEGER REFERENCES users(id),
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS kasbon (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    date TEXT NOT NULL DEFAULT '',
    project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
    disposition_id INTEGER REFERENCES dispositions(id) ON DELETE SET NULL,
    photo TEXT NOT NULL DEFAULT '',
    photo_name TEXT NOT NULL DEFAULT '',
    person TEXT NOT NULL DEFAULT '',
    amount REAL NOT NULL DEFAULT 0,
    repaid REAL NOT NULL DEFAULT 0,
    notes TEXT NOT NULL DEFAULT '',
    created_by INTEGER REFERENCES users(id),
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);

// Migrasi skema lama (DB dari versi sebelumnya) tanpa menghapus data.
function migrate() {
  // Tabel users lama punya CHECK role hanya admin/staff/viewer -> rebuild agar manager & teknisi bisa dipakai.
  const usersRow = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'users'").get();
  if (usersRow && !/teknisi/.test(usersRow.sql)) {
    db.exec('PRAGMA foreign_keys = OFF;');
    try {
      db.exec(`
        BEGIN;
        CREATE TABLE users_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          username TEXT NOT NULL UNIQUE,
          password_hash TEXT NOT NULL,
          name TEXT NOT NULL,
          role TEXT NOT NULL CHECK (role IN ('admin', 'manager', 'staff', 'teknisi', 'viewer')),
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        INSERT INTO users_new (id, username, password_hash, name, role, created_at)
          SELECT id, username, password_hash, name, role, created_at FROM users;
        DROP TABLE users;
        ALTER TABLE users_new RENAME TO users;
        COMMIT;
      `);
    } catch (err) {
      try { db.exec('ROLLBACK;'); } catch { /* ignore */ }
      db.exec('PRAGMA foreign_keys = ON;');
      throw err;
    }
    db.exec('PRAGMA foreign_keys = ON;');
  }
  const projectCols = () => db.prepare('PRAGMA table_info(projects)').all().map((c) => c.name);
  let cols = projectCols();
  if (cols.includes('code') && !cols.includes('reg_no')) {
    db.exec('ALTER TABLE projects RENAME COLUMN code TO reg_no');
    cols = projectCols();
  }
  if (!cols.includes('po_no')) {
    db.exec("ALTER TABLE projects ADD COLUMN po_no TEXT NOT NULL DEFAULT ''");
    if (cols.includes('letter_no')) db.exec("UPDATE projects SET po_no = letter_no WHERE po_no = '' AND letter_no <> ''");
  }
  const additions = [
    ['reg_no', "TEXT NOT NULL DEFAULT ''"],
    ['letter_date', "TEXT NOT NULL DEFAULT ''"],
    ['file_name', "TEXT NOT NULL DEFAULT ''"],
    ['original_name', "TEXT NOT NULL DEFAULT ''"],
    ['pic', "TEXT NOT NULL DEFAULT ''"],
  ];
  for (const [col, def] of additions) {
    if (!cols.includes(col)) db.exec(`ALTER TABLE projects ADD COLUMN ${col} ${def}`);
  }
  for (const table of ['expenses', 'purchases']) {
    const tcols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
    if (!tcols.includes('kasbon_id')) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN kasbon_id INTEGER REFERENCES kasbon(id) ON DELETE SET NULL`);
    }
  }
  const kasbonCols = db.prepare('PRAGMA table_info(kasbon)').all().map((c) => c.name);
  if (!kasbonCols.includes('project_id')) {
    db.exec('ALTER TABLE kasbon ADD COLUMN project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL');
  }
  if (!kasbonCols.includes('disposition_id')) {
    db.exec('ALTER TABLE kasbon ADD COLUMN disposition_id INTEGER REFERENCES dispositions(id) ON DELETE SET NULL');
  }
  for (const table of ['purchases', 'kasbon']) {
    const cols2 = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
    if (!cols2.includes('photo')) db.exec(`ALTER TABLE ${table} ADD COLUMN photo TEXT NOT NULL DEFAULT ''`);
    if (!cols2.includes('photo_name')) db.exec(`ALTER TABLE ${table} ADD COLUMN photo_name TEXT NOT NULL DEFAULT ''`);
  }
  // Status project selalu 'aktif' (tidak bisa diubah)
  db.exec("UPDATE projects SET status = 'aktif' WHERE status <> 'aktif'");
}
migrate();

function nextRegNo() {
  const prefix = `REG-${new Date().getFullYear()}-`;
  let max = 0;
  for (const r of db.prepare('SELECT reg_no FROM projects WHERE reg_no LIKE ?').all(prefix + '%')) {
    const m = /^REG-\d{4}-(\d+)$/.exec(r.reg_no);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return prefix + String(max + 1).padStart(3, '0');
}

// ---------- helpers ----------
function today() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function json(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
  });
  res.end(payload);
}

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY_BYTES) {
        reject(new HttpError(413, 'Body terlalu besar'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!size) return resolve({});
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          return reject(new HttpError(400, 'Body harus object JSON'));
        }
        resolve(parsed);
      } catch {
        reject(new HttpError(400, 'JSON tidak valid'));
      }
    });
    req.on('error', reject);
  });
}

// ---------- auth ----------
function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

function verifyPassword(password, stored) {
  const parts = String(stored).split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const salt = Buffer.from(parts[1], 'hex');
  const expected = Buffer.from(parts[2], 'hex');
  const actual = crypto.scryptSync(password, salt, expected.length);
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

function createSession(userId) {
  const token = crypto.randomBytes(32).toString('hex');
  db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(Date.now());
  db.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)').run(
    token,
    userId,
    Date.now() + SESSION_TTL_MS
  );
  return token;
}

function getSessionUser(req) {
  const m = (req.headers.cookie || '').match(/(?:^|;\s*)sid=([a-f0-9]{64})/);
  if (!m) return null;
  const row = db
    .prepare(
      `SELECT u.id, u.username, u.name, u.role
       FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token = ? AND s.expires_at > ?`
    )
    .get(m[1], Date.now());
  return row ? { ...row, token: m[1] } : null;
}

function setCookie(res, value, maxAge) {
  res.setHeader(
    'Set-Cookie',
    `sid=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${SECURE_COOKIE ? '; Secure' : ''}`
  );
}

function canWrite(user) {
  return user.role === 'admin' || user.role === 'manager' || user.role === 'staff';
}

function canDelete(user) {
  return user.role === 'admin';
}

function isManager(user) {
  return user.role === 'admin' || user.role === 'manager';
}

// Matriks hak akses per role (dipakai server & dikirim ke frontend lewat /api/auth/me & login)
const ROLE_PERMISSIONS = {
  admin: {
    'projects.write': true, 'expenses.write': true, 'purchases.write': true, 'services.write': true, 'kasbon.write': true,
    'data.delete': true, 'disposition.manage': true, 'disposition.delete': true, 'users.manage': true, 'settings.manage': true,
  },
  manager: {
    'projects.write': true, 'expenses.write': true, 'purchases.write': true, 'services.write': true, 'kasbon.write': true,
    'data.delete': false, 'disposition.manage': true, 'disposition.delete': false, 'users.manage': false, 'settings.manage': false,
  },
  staff: {
    'projects.write': true, 'expenses.write': true, 'purchases.write': true, 'services.write': true, 'kasbon.write': true,
    'data.delete': false, 'disposition.manage': false, 'disposition.delete': false, 'users.manage': false, 'settings.manage': false,
  },
  teknisi: {
    'projects.write': false, 'expenses.write': false, 'purchases.write': false, 'services.write': false, 'kasbon.write': 'disposisi',
    'data.delete': false, 'disposition.manage': false, 'disposition.delete': false, 'users.manage': false, 'settings.manage': false,
  },
  viewer: {
    'projects.write': false, 'expenses.write': false, 'purchases.write': false, 'services.write': false, 'kasbon.write': false,
    'data.delete': false, 'disposition.manage': false, 'disposition.delete': false, 'users.manage': false, 'settings.manage': false,
  },
};
function permissionsFor(user) {
  if (!user) return {};
  return { ...(ROLE_PERMISSIONS[user.role] || {}) };
}
function publicUser(user) {
  return { id: user.id, username: user.username, name: user.name, role: user.role, permissions: permissionsFor(user) };
}

function dispositionEffectiveStatus(row, todayStr = today()) {
  if (!row) return '';
  if (row.status === 'dicabut') return 'dicabut';
  if (row.date_from && todayStr < row.date_from) return 'belum berlaku';
  if (row.date_to && todayStr > row.date_to) return 'kadaluarsa';
  return 'aktif';
}

function getActiveDisposition(userId) {
  const t = today();
  return db
    .prepare(
      `SELECT * FROM dispositions
       WHERE user_id = ? AND status = 'aktif'
         AND (date_from = '' OR date_from <= ?)
         AND (date_to = '' OR date_to >= ?)
       ORDER BY id DESC LIMIT 1`
    )
    .get(userId, t, t) || null;
}

function dispositionUsed(dispositionId, excludeKasbonId = 0) {
  const row = db
    .prepare('SELECT COALESCE(SUM(amount), 0) AS total FROM kasbon WHERE disposition_id = ? AND id <> ?')
    .get(dispositionId, excludeKasbonId);
  return Number(row.total) || 0;
}

function listDispositions(user) {
  const rows = isManager(user)
    ? db
        .prepare(
          `SELECT d.*, u.name AS user_name, u.username
           FROM dispositions d JOIN users u ON u.id = d.user_id
           ORDER BY d.id DESC`
        )
        .all()
    : db
        .prepare(
          `SELECT d.*, u.name AS user_name, u.username
           FROM dispositions d JOIN users u ON u.id = d.user_id
           WHERE d.user_id = ?
           ORDER BY d.id DESC`
        )
        .all(user.id);
  const t = today();
  return rows.map((d) => {
    const used = dispositionUsed(d.id);
    const limit = Number(d.amount_limit) || 0;
    const effective_status = dispositionEffectiveStatus(d, t);
    return {
      ...d,
      used,
      remaining: limit > 0 ? Math.max(0, limit - used) : null,
      effective_status,
      is_active: effective_status === 'aktif',
    };
  });
}

const FILE_NAME_RE = /^[a-f0-9]{16}-[A-Za-z0-9._-]+$/;

const SETTING_KEYS = [
  'company_name', 'company_tagline', 'company_address', 'company_phone', 'company_email', 'company_npwp',
  'bank_name', 'bank_account', 'bank_holder', 'tax_percent', 'payment_terms',
];

function getSettings() {
  const out = Object.fromEntries(SETTING_KEYS.map((k) => [k, '']));
  for (const row of db.prepare('SELECT key, value FROM settings').all()) {
    if (Object.prototype.hasOwnProperty.call(out, row.key)) out[row.key] = row.value;
  }
  return out;
}

// ---------- resource specs ----------
const RESOURCES = {
  projects: {
    fields: {
      reg_no: { type: 'str', max: 100 },
      po_no: { type: 'str', required: true, max: 100 },
      letter_date: { type: 'date' },
      name: { type: 'str', required: true, max: 200 },
      client: { type: 'str', max: 200 },
      pic: { type: 'str', max: 200 },
      value: { type: 'num', min: 0 },
      start_date: { type: 'date' },
      notes: { type: 'str', max: 2000 },
      file_name: { type: 'file' },
      original_name: { type: 'str', max: 255 },
    },
    order: 'letter_date DESC, id DESC',
  },
  expenses: {
    fields: {
      date: { type: 'date' },
      project_id: { type: 'ref', table: 'projects' },
      kasbon_id: { type: 'ref', table: 'kasbon' },
      category: { type: 'str', max: 100, default: 'Lainnya' },
      description: { type: 'str', required: true, max: 500 },
      amount: { type: 'num', required: true, min: 0 },
    },
    order: 'date DESC, id DESC',
  },
  purchases: {
    fields: {
      date: { type: 'date' },
      project_id: { type: 'ref', table: 'projects' },
      kasbon_id: { type: 'ref', table: 'kasbon' },
      photo: { type: 'file' },
      photo_name: { type: 'str', max: 255 },
      item: { type: 'str', required: true, max: 200 },
      qty: { type: 'num', required: true, min: 1 },
      unit_price: { type: 'num', required: true, min: 0 },
      supplier: { type: 'str', max: 200 },
      notes: { type: 'str', max: 2000 },
    },
    order: 'date DESC, id DESC',
  },
  services: {
    fields: {
      date: { type: 'date' },
      project_id: { type: 'ref', table: 'projects' },
      service: { type: 'str', required: true, max: 200 },
      vendor: { type: 'str', max: 200 },
      amount: { type: 'num', required: true, min: 0 },
      status: { type: 'enum', values: ['belum', 'lunas'], default: 'belum' },
      notes: { type: 'str', max: 2000 },
    },
    order: 'date DESC, id DESC',
  },
  kasbon: {
    fields: {
      date: { type: 'date' },
      project_id: { type: 'ref', table: 'projects' },
      photo: { type: 'file' },
      photo_name: { type: 'str', max: 255 },
      person: { type: 'str', required: true, max: 200 },
      amount: { type: 'num', required: true, min: 0 },
      notes: { type: 'str', max: 2000 },
    },
    order: 'date DESC, id DESC',
  },
};

function validateFields(fields, body) {
  const out = {};
  const errors = [];
  for (const [key, f] of Object.entries(fields)) {
    const raw = body[key];
    const empty = raw === undefined || raw === null || raw === '';
    if (empty) {
      if (f.required) {
        errors.push(`${key} wajib diisi`);
        continue;
      }
      if (f.default !== undefined) {
        out[key] = f.default;
        continue;
      }
      out[key] = f.type === 'ref' ? null : f.type === 'num' ? 0 : '';
      continue;
    }
    if (f.type === 'str') {
      const v = String(raw).trim();
      if (!v && f.required) errors.push(`${key} wajib diisi`);
      else if (f.max && v.length > f.max) errors.push(`${key} maksimal ${f.max} karakter`);
      out[key] = v;
    } else if (f.type === 'num') {
      const v = Number(raw);
      if (!Number.isFinite(v)) errors.push(`${key} harus berupa angka`);
      else if (f.min !== undefined && v < f.min) errors.push(`${key} minimal ${f.min}`);
      else if (f.max !== undefined && v > f.max) errors.push(`${key} maksimal ${f.max}`);
      out[key] = v;
    } else if (f.type === 'date') {
      const v = String(raw);
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
      if (!m) {
        errors.push(`${key} harus tanggal YYYY-MM-DD`);
        out[key] = '';
      } else {
        const [y, mo, da] = [Number(m[1]), Number(m[2]), Number(m[3])];
        const daysInMonth = new Date(Date.UTC(y, mo, 0)).getUTCDate();
        if (mo < 1 || mo > 12 || da < 1 || da > daysInMonth) errors.push(`${key} bukan tanggal yang valid`);
        out[key] = v;
      }
    } else if (f.type === 'enum') {
      const v = String(raw);
      if (!f.values.includes(v)) errors.push(`${key} harus salah satu dari: ${f.values.join(', ')}`);
      out[key] = v;
    } else if (f.type === 'ref') {
      const v = Number(raw);
      if (!Number.isInteger(v) || v <= 0 || !db.prepare(`SELECT 1 FROM ${f.table} WHERE id = ?`).get(v)) {
        errors.push(`${key} tidak ditemukan`);
      }
      out[key] = v;
    } else if (f.type === 'file') {
      const v = String(raw).trim();
      if (v && !FILE_NAME_RE.test(v)) errors.push(`${key} tidak valid`);
      else if (v && !fs.existsSync(path.join(UPLOADS_DIR, v))) errors.push(`${key} berkas tidak ditemukan, upload ulang`);
      out[key] = v;
    }
  }
  return { out, errors };
}

function handleResource(req, res, name, id, user) {
  const spec = RESOURCES[name];
  const idNum = id ? Number(id) : null;
  if (req.method === 'GET') {
    if (idNum) {
      const row = db.prepare(`SELECT * FROM ${name} WHERE id = ?`).get(idNum);
      if (!row) return json(res, 404, { error: 'Data tidak ditemukan' });
      return json(res, 200, row);
    }
    return json(res, 200, db.prepare(`SELECT * FROM ${name} ORDER BY ${spec.order}`).all());
  }
  if (req.method !== 'POST' && req.method !== 'PUT' && req.method !== 'DELETE') {
    return json(res, 405, { error: 'Method tidak diizinkan' });
  }
  const isTeknisi = user.role === 'teknisi';
  const isKasbon = name === 'kasbon';
  if (!canWrite(user)) {
    if (!(isTeknisi && isKasbon && (req.method === 'POST' || req.method === 'PUT'))) {
      return json(res, 403, { error: 'Akses ditolak' });
    }
  }
  if (req.method === 'DELETE') {
    if (!canDelete(user)) return json(res, 403, { error: 'Hanya admin yang dapat menghapus data' });
    if (!idNum) return json(res, 400, { error: 'ID wajib' });
    const info = db.prepare(`DELETE FROM ${name} WHERE id = ?`).run(idNum);
    if (!info.changes) return json(res, 404, { error: 'Data tidak ditemukan' });
    return json(res, 200, { ok: true });
  }
  let teknisiDisp = null;
  if (isTeknisi && isKasbon) {
    teknisiDisp = getActiveDisposition(user.id);
    if (!teknisiDisp) {
      return json(res, 403, { error: 'Teknisi belum mendapat disposisi aktif dari manager' });
    }
    if (req.method === 'PUT' && idNum) {
      const existingKasbon = db.prepare('SELECT id, created_by, disposition_id FROM kasbon WHERE id = ?').get(idNum);
      if (existingKasbon) {
        if (existingKasbon.created_by !== user.id) {
          return json(res, 403, { error: 'Teknisi hanya dapat mengubah kas bon miliknya sendiri' });
        }
        if (existingKasbon.disposition_id !== teknisiDisp.id) {
          return json(res, 403, { error: 'Kas bon ini tidak termasuk disposisi yang aktif' });
        }
      }
    }
  }
  return readBody(req).then((body) => {
    if (isTeknisi && isKasbon) body.person = user.name;
    const { out, errors } = validateFields(spec.fields, body);
    if (isTeknisi && isKasbon) {
      out.person = user.name;
      out.disposition_id = teknisiDisp.id;
      const limit = Number(teknisiDisp.amount_limit) || 0;
      if (limit > 0) {
        const used = dispositionUsed(teknisiDisp.id, req.method === 'PUT' ? idNum : 0);
        const newAmt = Number(out.amount) || 0;
        if (used + newAmt > limit) {
          errors.push(`Jumlah kas bon melebihi sisa plafon disposisi (sisa Rp ${(limit - used).toLocaleString('id-ID')})`);
        }
      }
    }
    if ('date' in out && !out.date) out.date = today();
    if (name === 'projects') {
      out.status = 'aktif';
      if (!out.reg_no) {
        // Saat edit: kosong = pakai nomor registrasi lama (jangan generate baru)
        const existing = req.method === 'PUT' && idNum ? db.prepare('SELECT reg_no FROM projects WHERE id = ?').get(idNum) : null;
        out.reg_no = existing && existing.reg_no ? existing.reg_no : nextRegNo();
      }
      const dup = db.prepare('SELECT 1 FROM projects WHERE reg_no = ? AND id <> ?').get(out.reg_no, idNum || 0);
      if (dup) errors.push('Nomor registrasi sudah dipakai project lain');
    }
    if (errors.length) return json(res, 400, { error: errors.join('; ') });
    const cols = Object.keys(out);
    if (req.method === 'POST') {
      const info = db
        .prepare(
          `INSERT INTO ${name} (${cols.join(', ')}, created_by) VALUES (${cols.map(() => '?').join(', ')}, ?)`
        )
        .run(...cols.map((c) => out[c]), user.id);
      return json(res, 201, db.prepare(`SELECT * FROM ${name} WHERE id = ?`).get(info.lastInsertRowid));
    }
    if (!idNum) return json(res, 400, { error: 'ID wajib' });
    if (!db.prepare(`SELECT 1 FROM ${name} WHERE id = ?`).get(idNum)) {
      return json(res, 404, { error: 'Data tidak ditemukan' });
    }
    db.prepare(`UPDATE ${name} SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`).run(
      ...cols.map((c) => out[c]),
      idNum
    );
    return json(res, 200, db.prepare(`SELECT * FROM ${name} WHERE id = ?`).get(idNum));
  });
}

// ---------- users ----------
function validateUser(body, partial) {
  const out = {};
  const errors = [];
  const username = body.username === undefined ? undefined : String(body.username).trim();
  const name = body.name === undefined ? undefined : String(body.name).trim();
  const role = body.role === undefined ? undefined : String(body.role);
  const password = body.password === undefined ? undefined : String(body.password);
  if (!partial) {
    if (!username) errors.push('username wajib diisi');
    else if (!/^[A-Za-z0-9._-]{3,50}$/.test(username)) errors.push('username 3-50 karakter: huruf, angka, . _ -');
    else if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) errors.push('username sudah dipakai');
    if (!name) errors.push('name wajib diisi');
    else if (name.length > 200) errors.push('name maksimal 200 karakter');
    if (!['admin', 'manager', 'staff', 'teknisi', 'viewer'].includes(role)) errors.push('role harus admin, manager, staff, teknisi, atau viewer');
    if (!password || password.length < 6) errors.push('password minimal 6 karakter');
    if (!errors.length) Object.assign(out, { username, name, role, password });
    return { out, errors };
  }
  if (name !== undefined) {
    if (!name) errors.push('name wajib diisi');
    else if (name.length > 200) errors.push('name maksimal 200 karakter');
    else out.name = name;
  }
  if (role !== undefined) {
    if (!['admin', 'manager', 'staff', 'teknisi', 'viewer'].includes(role)) errors.push('role harus admin, manager, staff, teknisi, atau viewer');
    else out.role = role;
  }
  if (password !== undefined && password !== '') {
    if (password.length < 6) errors.push('password minimal 6 karakter');
    else out.password = password;
  }
  return { out, errors };
}

function validateDisposition(body, existing) {
  const src = existing ? { ...existing, ...body } : body;
  const out = {};
  const errors = [];
  const userId = Number(src.user_id);
  if (!Number.isInteger(userId) || userId <= 0) {
    errors.push('user_id wajib diisi');
  } else {
    const target = db.prepare('SELECT id, role FROM users WHERE id = ?').get(userId);
    if (!target) errors.push('User teknisi tidak ditemukan');
    else if (target.role !== 'teknisi') errors.push('Disposisi hanya bisa diberikan kepada user dengan role teknisi');
    else out.user_id = userId;
  }
  const limit = src.amount_limit === '' || src.amount_limit === undefined || src.amount_limit === null ? 0 : Number(src.amount_limit);
  if (!Number.isFinite(limit) || limit < 0) errors.push('Plafon harus angka 0 atau lebih');
  else out.amount_limit = limit;
  for (const key of ['date_from', 'date_to']) {
    const v = String(src[key] ?? '').trim();
    if (!v) { out[key] = ''; continue; }
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
    if (!m) { errors.push(`${key} harus tanggal YYYY-MM-DD`); continue; }
    const y = Number(m[1]), mo = Number(m[2]), da = Number(m[3]);
    const dim = new Date(Date.UTC(y, mo, 0)).getUTCDate();
    if (mo < 1 || mo > 12 || da < 1 || da > dim) errors.push(`${key} bukan tanggal yang valid`);
    else out[key] = v;
  }
  if (out.date_from && out.date_to && out.date_from > out.date_to) errors.push('Tanggal mulai tidak boleh setelah tanggal selesai');
  const status = String(src.status ?? 'aktif');
  if (!['aktif', 'dicabut'].includes(status)) errors.push('status harus aktif atau dicabut');
  else out.status = status;
  out.note = String(src.note ?? '').trim().slice(0, 1000);
  if (out.user_id && out.status === 'aktif') {
    const dup = db
      .prepare('SELECT id FROM dispositions WHERE user_id = ? AND status = ? AND id <> ?')
      .get(out.user_id, 'aktif', existing ? existing.id : 0);
    if (dup) errors.push('Teknisi ini masih memiliki disposisi aktif. Cabut atau ubah disposisi yang ada terlebih dahulu.');
  }
  return { out, errors };
}

function handleDispositions(req, res, p, user) {
  if (p === '/api/dispositions') {
    if (req.method === 'GET') return json(res, 200, listDispositions(user));
    if (req.method !== 'POST') return json(res, 405, { error: 'Method tidak diizinkan' });
    if (!isManager(user)) return json(res, 403, { error: 'Hanya admin atau manager yang dapat memberikan disposisi' });
    return readBody(req).then((body) => {
      const { out, errors } = validateDisposition(body, null);
      if (errors.length) return json(res, 400, { error: errors.join('; ') });
      const info = db
        .prepare(
          `INSERT INTO dispositions (user_id, amount_limit, date_from, date_to, note, status, created_by)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        .run(out.user_id, out.amount_limit, out.date_from, out.date_to, out.note, out.status, user.id);
      const row = db.prepare('SELECT * FROM dispositions WHERE id = ?').get(info.lastInsertRowid);
      return json(res, 201, { ...row, is_active: out.status === 'aktif' });
    });
  }
  const m = p.match(/^\/api\/dispositions\/(\d+)$/);
  if (!m) return json(res, 404, { error: 'Endpoint tidak ditemukan' });
  const id = Number(m[1]);
  const target = db.prepare('SELECT * FROM dispositions WHERE id = ?').get(id);
  if (!target) return json(res, 404, { error: 'Disposisi tidak ditemukan' });
  if (req.method === 'GET') {
    if (!isManager(user) && target.user_id !== user.id) return json(res, 403, { error: 'Akses ditolak' });
    return json(res, 200, listDispositions(user).find((d) => d.id === id) || target);
  }
  if (!isManager(user)) return json(res, 403, { error: 'Hanya admin atau manager yang dapat mengelola disposisi' });
  if (req.method === 'DELETE') {
    if (!canDelete(user)) return json(res, 403, { error: 'Hanya admin yang dapat menghapus disposisi' });
    db.prepare('DELETE FROM dispositions WHERE id = ?').run(id);
    return json(res, 200, { ok: true });
  }
  if (req.method !== 'PUT') return json(res, 405, { error: 'Method tidak diizinkan' });
  return readBody(req).then((body) => {
    const { out, errors } = validateDisposition(body, target);
    if (errors.length) return json(res, 400, { error: errors.join('; ') });
    db.prepare('UPDATE dispositions SET user_id = ?, amount_limit = ?, date_from = ?, date_to = ?, note = ?, status = ? WHERE id = ?')
      .run(out.user_id, out.amount_limit, out.date_from, out.date_to, out.note, out.status, id);
    return json(res, 200, db.prepare('SELECT * FROM dispositions WHERE id = ?').get(id));
  });
}

function handleUsers(req, res, p, user) {
  if (p === '/api/users' && req.method === 'GET') {
    if (!isManager(user)) return json(res, 403, { error: 'Hanya admin atau manager yang dapat melihat daftar pengguna' });
    return json(res, 200, db.prepare('SELECT id, username, name, role, created_at FROM users ORDER BY id').all());
  }
  if (!permissionsFor(user)['users.manage']) return json(res, 403, { error: 'Hanya admin yang dapat mengelola pengguna' });
  if (p === '/api/users') {
    if (req.method !== 'POST') return json(res, 405, { error: 'Method tidak diizinkan' });
    return readBody(req).then((body) => {
      const { out, errors } = validateUser(body, false);
      if (errors.length) return json(res, 400, { error: errors.join('; ') });
      const info = db
        .prepare('INSERT INTO users (username, password_hash, name, role) VALUES (?, ?, ?, ?)')
        .run(out.username, hashPassword(out.password), out.name, out.role);
      return json(res, 201, db.prepare('SELECT id, username, name, role, created_at FROM users WHERE id = ?').get(info.lastInsertRowid));
    });
  }
  const idm = p.match(/^\/api\/users\/(\d+)$/);
  if (!idm) return json(res, 404, { error: 'Endpoint tidak ditemukan' });
  const id = Number(idm[1]);
  const target = db.prepare('SELECT id, username, name, role FROM users WHERE id = ?').get(id);
  if (!target) return json(res, 404, { error: 'User tidak ditemukan' });
  if (req.method === 'DELETE') {
    if (id === user.id) return json(res, 400, { error: 'Tidak bisa menghapus akun sendiri' });
    if (target.role === 'admin' && db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin'").get().n <= 1) {
      return json(res, 400, { error: 'Minimal harus ada satu admin' });
    }
    db.prepare('DELETE FROM users WHERE id = ?').run(id);
    return json(res, 200, { ok: true });
  }
  if (req.method !== 'PUT') return json(res, 405, { error: 'Method tidak diizinkan' });
  return readBody(req).then((body) => {
    const { out, errors } = validateUser(body, true);
    if (errors.length) return json(res, 400, { error: errors.join('; ') });
    if (id === user.id && out.role && out.role !== 'admin') {
      return json(res, 400, { error: 'Tidak bisa mengubah role akun sendiri' });
    }
    if (target.role === 'admin' && out.role && out.role !== 'admin' && db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin'").get().n <= 1) {
      return json(res, 400, { error: 'Minimal harus ada satu admin' });
    }
    db.prepare('UPDATE users SET name = ?, role = ? WHERE id = ?').run(out.name ?? target.name, out.role ?? target.role, id);
    if (out.password) db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(out.password), id);
    return json(res, 200, db.prepare('SELECT id, username, name, role, created_at FROM users WHERE id = ?').get(id));
  });
}

// ---------- summary & export ----------
function getSummary() {
  const totals = db
    .prepare(
      `SELECT
        (SELECT COALESCE(SUM(value), 0) FROM projects WHERE status <> 'batal') AS project_value,
        (SELECT COALESCE(SUM(amount), 0) FROM expenses) AS expenses_total,
        (SELECT COALESCE(SUM(qty * unit_price), 0) FROM purchases) AS purchases_total,
        (SELECT COALESCE(SUM(amount), 0) FROM services) AS services_total,
        (SELECT COALESCE(SUM(amount), 0) FROM services WHERE status = 'belum') AS services_unpaid,
        (SELECT COALESCE(SUM(amount), 0) FROM kasbon) AS kasbon_total,
        (SELECT COALESCE(SUM(amount), 0) FROM expenses WHERE kasbon_id IS NOT NULL) AS kasbon_spent_expenses,
        (SELECT COALESCE(SUM(qty * unit_price), 0) FROM purchases WHERE kasbon_id IS NOT NULL) AS kasbon_spent_purchases`
    )
    .get();
  const kasbon_spent = totals.kasbon_spent_expenses + totals.kasbon_spent_purchases;
  const kasbon_outstanding = Math.max(0, totals.kasbon_total - kasbon_spent);
  const total_out = totals.expenses_total + totals.purchases_total + totals.services_total;
  const net = totals.project_value - total_out;
  const margin = totals.project_value > 0 ? Math.round((net / totals.project_value) * 10000) / 100 : 0;
  const perProject = db
    .prepare(
      `SELECT p.id, p.reg_no, p.po_no, p.name, p.client, p.value, p.start_date, p.status,
        (SELECT COALESCE(SUM(amount), 0) FROM expenses WHERE project_id = p.id) AS expenses,
        (SELECT COALESCE(SUM(qty * unit_price), 0) FROM purchases WHERE project_id = p.id) AS purchases,
        (SELECT COALESCE(SUM(amount), 0) FROM services WHERE project_id = p.id) AS services
       FROM projects p
       WHERE p.status <> 'batal'
       ORDER BY p.letter_date DESC, p.id DESC`
    )
    .all()
    .map((r) => {
      const ppOut = r.expenses + r.purchases + r.services;
      const ppNet = r.value - ppOut;
      return { ...r, total_out: ppOut, net: ppNet, margin: r.value > 0 ? Math.round((ppNet / r.value) * 10000) / 100 : 0 };
    });
  const byCategory = db
    .prepare(`SELECT category, SUM(amount) AS total FROM expenses GROUP BY category ORDER BY total DESC`)
    .all();
  return { totals: { ...totals, kasbon_spent, kasbon_outstanding, total_out, net, margin }, perProject, byCategory };
}

function csvEscape(v) {
  const s = v === null || v === undefined ? '' : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function handleExport(res, name) {
  const spec = RESOURCES[name];
  const rows = db.prepare(`SELECT * FROM ${name} ORDER BY ${spec.order}`).all();
  const cols = ['id', ...Object.keys(spec.fields), 'created_at'];
  const lines = [cols.join(',')];
  for (const r of rows) lines.push(cols.map((c) => csvEscape(r[c])).join(','));
  const csv = '\uFEFF' + lines.join('\r\n') + '\r\n';
  res.writeHead(200, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="${name}-${today()}.csv"`,
    'Content-Length': Buffer.byteLength(csv),
  });
  res.end(csv);
}

// ---------- realisasi per project (laporan terpisah dari kas bon) ----------
function getRealisasiGroups() {
  const projects = db.prepare(
    `SELECT id, reg_no, po_no, name, client, value, letter_date, start_date, status, pic
     FROM projects ORDER BY letter_date DESC, id DESC`
  ).all();
  const kasbon = db.prepare('SELECT * FROM kasbon ORDER BY date, id').all();
  const purchases = db.prepare('SELECT * FROM purchases ORDER BY date, id').all();
  const expenses = db.prepare('SELECT * FROM expenses ORDER BY date, id').all();
  const services = db.prepare('SELECT * FROM services ORDER BY date, id').all();
  const projected = new Set(projects.map((p) => p.id));
  const sum = (rows, f) => rows.reduce((a, r) => a + (Number(f(r)) || 0), 0);

  const build = (p) => {
    const pid = p ? p.id : null;
    const mine = (rows) => rows.filter((r) => (r.project_id ?? null) === pid);
    // detail kas bon: realisasi operasional vs pembelian, plus selisih kurang/lebih
    const krows = mine(kasbon).map((k) => {
      const spentOps = sum(expenses.filter((e) => e.kasbon_id === k.id), (e) => e.amount);
      const spentPurch = sum(purchases.filter((x) => x.kasbon_id === k.id), (x) => (Number(x.qty) || 0) * (Number(x.unit_price) || 0));
      const spent = spentOps + spentPurch;
      const diff = (Number(k.amount) || 0) - spent; // >0 kurang (sisa dikembalikan), <0 lebih (perlu reimburse)
      const status = diff > 0 ? 'Kurang / Sisa' : diff < 0 ? 'Lebih (Reimburse)' : 'Pas / Lunas';
      return { ...k, spentOps, spentPurch, spent, diff, status };
    });
    const prows = mine(purchases).map((r) => ({
      ...r,
      total: (Number(r.qty) || 0) * (Number(r.unit_price) || 0),
      from_kasbon: Boolean(r.kasbon_id),
    }));
    const erows = mine(expenses).map((e) => ({ ...e, from_kasbon: Boolean(e.kasbon_id) }));
    const srows = mine(services);
    const value = p ? Number(p.value) || 0 : 0;
    const g = {
      key: p ? String(p.id) : 'none',
      project: p,
      value,
      purchases: sum(prows, (r) => r.total),
      expenses: sum(erows, (r) => r.amount),
      services: sum(srows, (r) => r.amount),
      kasbon: sum(krows, (r) => r.amount),
      kasbon_spent: sum(krows, (r) => r.spent),
      kasbon_spent_ops: sum(krows, (r) => r.spentOps),
      kasbon_spent_purch: sum(krows, (r) => r.spentPurch),
      kasbon_short: sum(krows, (r) => Math.max(0, r.diff)),
      kasbon_over: sum(krows, (r) => Math.max(0, -r.diff)),
      expenses_from_kasbon: sum(erows.filter((e) => e.from_kasbon), (e) => e.amount),
      expenses_other: sum(erows.filter((e) => !e.from_kasbon), (e) => e.amount),
      purchases_from_kasbon: sum(prows.filter((x) => x.from_kasbon), (x) => x.total),
      purchases_other: sum(prows.filter((x) => !x.from_kasbon), (x) => x.total),
      krows, prows, erows, srows,
    };
    g.total_out = g.purchases + g.expenses + g.services;
    g.net = g.value - g.total_out;
    g.margin = g.value > 0 ? Math.round((g.net / g.value) * 10000) / 100 : 0;
    return g;
  };

  const groups = projects.map(build);
  const rest = [...kasbon, ...purchases, ...expenses, ...services].filter((r) => r.project_id === null || r.project_id === undefined || !projected.has(r.project_id));
  if (rest.length) groups.push(build(null));
  return groups;
}

function escHtml(v) {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function rupiah(v) {
  const n = Math.round(Number(v) || 0);
  return 'Rp ' + Math.abs(n).toLocaleString('id-ID').replace(/,/g, '.');
}

function filterRealisasiGroups(groups, projectParam) {
  if (!projectParam) return groups;
  return groups.filter((g) => g.key === String(projectParam));
}

function handleRealisasiExport(res, projectParam) {
  const groups = filterRealisasiGroups(getRealisasiGroups(), projectParam);
  const lines = [];
  const row = (arr) => lines.push(arr.map(csvEscape).join(','));
  row(['RINCIAN REALISASI PER PROJECT']);
  row(['No Registrasi', 'Project', 'No. PO', 'Klien', 'Jenis', 'Tanggal', 'Uraian', 'Keterangan', 'Jumlah']);
  for (const g of groups) {
    const p = g.project;
    const base = [p ? p.reg_no || '' : '', p ? p.name : 'Tanpa Project', p ? p.po_no || '' : '', p ? p.client || '' : ''];
    for (const k of g.krows) row([...base, 'Kas Bon', k.date || '', `Kas Bon - ${k.person}`, `Diminta ${k.amount} · Realisasi Ops ${k.spentOps} + Pembelian ${k.spentPurch} · ${k.status}${k.diff !== 0 ? ' ' + Math.abs(k.diff) : ''}`, k.spent]);
    for (const x of g.prows) row([...base, 'Pembelian Barang', x.date || '', `${x.item} ${x.qty} x ${x.unit_price}`, [x.supplier, x.from_kasbon ? 'Dari Kas Bon' : 'Non Kas Bon', x.notes].filter(Boolean).join(' · '), x.total]);
    for (const e of g.erows) row([...base, 'Biaya Operasional', e.date || '', e.description || '', [e.category, e.from_kasbon ? 'Dari Kas Bon' : 'Non Kas Bon'].filter(Boolean).join(' · '), e.amount]);
    for (const v of g.srows) row([...base, 'Biaya Jasa', v.date || '', v.service || '', [v.vendor, v.status].filter(Boolean).join(' · '), v.amount]);
  }
  lines.push('');
  row(['RINGKASAN PER PROJECT']);
  row(['No Registrasi', 'Project', 'No. PO', 'Klien', 'Uang Masuk', 'Total Keluar', 'Laba', 'Margin %', 'Pembelian', 'Pembelian dari Kas Bon', 'Pembelian Non Kas Bon', 'Biaya Operasional', 'Operasional dari Kas Bon', 'Operasional Non Kas Bon', 'Biaya Jasa', 'Kas Bon Diminta', 'Realisasi Kas Bon (Operasional)', 'Realisasi Kas Bon (Pembelian)', 'Total Realisasi Kas Bon', 'Sisa Kas Bon (Kurang)', 'Kelebihan Realisasi (Reimburse)']);
  for (const g of groups) {
    const p = g.project;
    row([p ? p.reg_no || '' : '', p ? p.name : 'Tanpa Project', p ? p.po_no || '' : '', p ? p.client || '' : '', g.value, g.total_out, g.net, g.margin, g.purchases, g.purchases_from_kasbon, g.purchases_other, g.expenses, g.expenses_from_kasbon, g.expenses_other, g.services, g.kasbon, g.kasbon_spent_ops, g.kasbon_spent_purch, g.kasbon_spent, g.kasbon_short, g.kasbon_over]);
  }
  const csv = '\uFEFF' + lines.join('\r\n') + '\r\n';
  const one = groups.length === 1 && groups[0].project;
  const label = one ? (groups[0].project.reg_no || `project-${groups[0].project.id}`).replace(/[^A-Za-z0-9._-]+/g, '-') : 'semua';
  res.writeHead(200, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="realisasi-${label}-${today()}.csv"`,
    'Content-Length': Buffer.byteLength(csv),
  });
  res.end(csv);
}

function renderRealisasiPrint(groups, opts = {}) {
  const fmtDate = (iso) => {
    if (!iso) return '-';
    const d = new Date(iso + 'T00:00:00');
    if (Number.isNaN(d.getTime())) return escHtml(iso);
    const bln = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
    return `${d.getDate()} ${bln[d.getMonth()]} ${d.getFullYear()}`;
  };
  const rp = (v) => (Number(v) < 0 ? '− ' : '') + rupiah(v);
  const company = (opts.settings || {}).company_name || process.env.COMPANY_NAME || 'MVP';
  const one = groups.length === 1 && groups[0].project ? groups[0].project : null;
  const totals = groups.reduce((a, g) => {
    a.value += g.value; a.purchases += g.purchases; a.expenses += g.expenses; a.services += g.services;
    a.kasbon += g.kasbon; a.kasbon_spent += g.kasbon_spent; a.kasbon_short += g.kasbon_short; a.kasbon_over += g.kasbon_over;
    a.expenses_from_kasbon += g.expenses_from_kasbon; a.purchases_from_kasbon += g.purchases_from_kasbon;
    return a;
  }, { value: 0, purchases: 0, expenses: 0, services: 0, kasbon: 0, kasbon_spent: 0, kasbon_short: 0, kasbon_over: 0, expenses_from_kasbon: 0, purchases_from_kasbon: 0 });
  const totalOut = totals.purchases + totals.expenses + totals.services;
  const net = totals.value - totalOut;
  const margin = totals.value > 0 ? Math.round((net / totals.value) * 10000) / 100 : 0;
  // Safari/WebKit tidak mendukung @page size dengan benar dan bisa menghasilkan PDF kosong.
  const pageRule = opts.safari ? '' : '  @page { size:A4 landscape; margin:10mm; }\n';

  const secTable = (title, cols, rows) => {
    if (!rows.length) return `<div class="sec"><div class="sec-t">${escHtml(title)} <span class="cnt">(0)</span></div><div class="none">Tidak ada transaksi</div></div>`;
    const totalW = cols.reduce((a, c) => a + (c.w || 1), 0);
    let h = `<div class="sec"><div class="sec-t">${escHtml(title)} <span class="cnt">(${rows.length})</span></div>
      <table><thead><tr>${cols.map((c) => `<th${c.r ? ' class="r"' : ''} style="width:${((c.w || 1) / totalW * 100).toFixed(1)}%">${escHtml(c.t)}</th>`).join('')}</tr></thead><tbody>`;
    for (const row of rows) h += `<tr>${row.map((v, i) => `<td${cols[i].r ? ' class="r"' : ''}>${v}</td>`).join('')}</tr>`;
    h += '</tbody></table></div>';
    return h;
  };

  let html = '';
  for (const g of groups) {
    const p = g.project;
    const title = p ? `${escHtml(p.reg_no || '')}${p.reg_no ? ' · ' : ''}${escHtml(p.name)}` : 'Tanpa Project';
    html += `<section class="grp">
      <div class="grp-head">
        <div><div class="grp-title">${title}</div>
          <div class="grp-sub">${p ? [p.po_no ? 'No. PO: ' + escHtml(p.po_no) : '', p.client ? 'Klien: ' + escHtml(p.client) : '', p.pic ? 'PIC: ' + escHtml(p.pic) : '', p.letter_date ? 'Tgl PO: ' + fmtDate(p.letter_date) : ''].filter(Boolean).join(' · ') : 'Transaksi tanpa project'}</div></div>
        <div class="grp-tot">
          <span><i>Uang Masuk</i><b>${rp(g.value)}</b></span>
          <span><i>Total Keluar</i><b>${rp(g.total_out)}</b></span>
          <span><i>Laba</i><b class="${g.net < 0 ? 'neg' : 'pos'}">${rp(g.net)}</b></span>
          <span><i>Margin</i><b>${Number(g.margin || 0).toLocaleString('id-ID')}%</b></span>
        </div>
      </div>
      ${secTable('Kas Bon', [
        { t: 'Tanggal', w: 0.9 }, { t: 'Peminjam', w: 1.3 }, { t: 'Diminta', r: 1, w: 1.15 }, { t: 'Realisasi Operasional', r: 1, w: 1.25 }, { t: 'Realisasi Pembelian', r: 1, w: 1.25 },
        { t: 'Total Realisasi', r: 1, w: 1.15 }, { t: 'Sisa (Kurang)', r: 1, w: 1.1 }, { t: 'Kelebihan', r: 1, w: 0.95 }, { t: 'Status', w: 1.1 },
      ], g.krows.map((k) => [
        fmtDate(k.date), escHtml(k.person), rp(k.amount), rp(k.spentOps), rp(k.spentPurch), rp(k.spent),
        k.diff > 0 ? rp(k.diff) : '-', k.diff < 0 ? rp(-k.diff) : '-',
        `<span class="${k.diff > 0 ? '' : k.diff < 0 ? 'neg' : 'pos'}">${escHtml(k.status)}</span>`,
      ]))}
      ${secTable('Pembelian Barang', [{ t: 'Tanggal', w: 0.9 }, { t: 'Barang', w: 1.8 }, { t: 'Qty', r: 1, w: 0.5 }, { t: 'Harga', r: 1, w: 1.1 }, { t: 'Total', r: 1, w: 1.2 }, { t: 'Supplier', w: 1.3 }, { t: 'Dari Kas Bon', w: 0.9 }], g.prows.map((x) => [fmtDate(x.date), escHtml(x.item), String(Number(x.qty) || 0), rp(x.unit_price), rp(x.total), escHtml(x.supplier || '-'), escHtml(x.kasbon_person || '-')]))}
      ${secTable('Biaya Operasional', [{ t: 'Tanggal', w: 0.9 }, { t: 'Kategori', w: 1.1 }, { t: 'Keterangan', w: 3.2 }, { t: 'Dari Kas Bon', w: 1.1 }, { t: 'Jumlah', r: 1, w: 1.1 }], g.erows.map((e) => [fmtDate(e.date), escHtml(e.category || '-'), escHtml(e.description || '-'), escHtml(e.kasbon_person || '-'), rp(e.amount)]))}
      ${secTable('Biaya Jasa', [{ t: 'Tanggal', w: 0.9 }, { t: 'Nama Jasa', w: 2.4 }, { t: 'Vendor', w: 1.8 }, { t: 'Status Bayar', w: 0.9 }, { t: 'Nilai', r: 1, w: 1.1 }], g.srows.map((v) => [fmtDate(v.date), escHtml(v.service || '-'), escHtml(v.vendor || '-'), escHtml(v.status || '-'), rp(v.amount)]))}
      <div class="grp-sum">
        Kas Bon Diminta <b>${rp(g.kasbon)}</b> · Total Realisasi Kas Bon <b>${rp(g.kasbon_spent)}</b> (Operasional ${rp(g.kasbon_spent_ops)} + Pembelian ${rp(g.kasbon_spent_purch)}) ·
        Sisa (dikembalikan ke finance) <b>${rp(g.kasbon_short)}</b> · Kelebihan realisasi (reimburse) <b class="${g.kasbon_over > 0 ? 'neg' : ''}">${rp(g.kasbon_over)}</b><br>
        Biaya Operasional ${rp(g.expenses)} (dari Kas Bon ${rp(g.expenses_from_kasbon)} · non Kas Bon ${rp(g.expenses_other)}) ·
        Pembelian Barang ${rp(g.purchases)} (dari Kas Bon ${rp(g.purchases_from_kasbon)} · non Kas Bon ${rp(g.purchases_other)})
      </div>
    </section>`;
  }

  return `<!doctype html>
<html lang="id"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Laporan Realisasi per Project</title>
<style>
  :root { --ink:#0f172a; --muted:#64748b; --line:#e2e8f0; --accent:#1d4ed8; }
  * { box-sizing:border-box; }
  body { margin:0; background:#e5e7eb; color:var(--ink); font:12px/1.45 "Helvetica Neue",Arial,system-ui,sans-serif; -webkit-print-color-adjust:exact; print-color-adjust:exact; }
  .topbar { position:fixed; top:14px; right:16px; display:flex; gap:8px; z-index:5; }
  .topbar button { font:inherit; padding:8px 14px; border:0; border-radius:8px; background:var(--accent); color:#fff; cursor:pointer; }
  .topbar button.ghost { background:#fff; color:var(--ink); border:1px solid var(--line); }
${pageRule}  .page { width:297mm; max-width:100%; margin:24px auto; background:#fff; padding:10mm; box-shadow:0 10px 30px rgba(15,23,42,.18); }
  .head { display:flex; justify-content:space-between; align-items:flex-end; border-bottom:3px solid var(--ink); padding-bottom:10px; margin-bottom:12px; }
  .head h1 { margin:0; font-size:20px; letter-spacing:.2px; }
  .head .sub { color:var(--muted); font-size:11.5px; margin-top:2px; }
  .head .meta { text-align:right; color:var(--muted); font-size:11px; }
  .big { display:grid; grid-template-columns:repeat(4,1fr); gap:8px; margin-bottom:14px; }
  .big div { border:1px solid var(--line); border-radius:6px; padding:7px 9px; background:#f8fafc; }
  .big i { display:block; font-style:normal; color:var(--muted); font-size:10px; text-transform:uppercase; letter-spacing:.6px; }
  .big b { font-size:13.5px; font-variant-numeric:tabular-nums; }
  .grp { border:1px solid var(--line); border-radius:8px; margin-bottom:12px; padding:10px 12px; }
  .grp-head { display:flex; justify-content:space-between; gap:12px; align-items:flex-start; margin-bottom:6px; flex-wrap:wrap; }
  .grp-head > div:first-child { min-width:0; flex:1 1 240px; }
  .grp-title { font-weight:800; font-size:13px; }
  .grp-sub { color:var(--muted); font-size:10.5px; margin-top:1px; }
  .grp-tot { display:flex; gap:12px; text-align:right; flex:0 1 auto; flex-wrap:wrap; justify-content:flex-end; }
  .grp-tot i { display:block; font-style:normal; color:var(--muted); font-size:9px; text-transform:uppercase; letter-spacing:.5px; }
  .grp-tot b { font-size:11.5px; font-variant-numeric:tabular-nums; }
  .neg { color:#b91c1c; } .pos { color:#15803d; }
  .sec { margin-top:7px; }
  .sec-t { font-size:10.5px; font-weight:700; text-transform:uppercase; letter-spacing:.6px; color:var(--muted); margin-bottom:2px; }
  .cnt { color:var(--muted); font-weight:400; }
  table { width:100%; border-collapse:collapse; table-layout:fixed; }
  th { text-align:left; font-size:9px; text-transform:uppercase; letter-spacing:.3px; color:var(--muted); border-bottom:1px solid var(--ink); padding:3px 4px; white-space:normal; overflow-wrap:anywhere; line-height:1.25; }
  td { padding:3px 4px; border-bottom:1px solid var(--line); font-size:10px; vertical-align:top; overflow-wrap:anywhere; word-break:break-word; }
  th.r, td.r { text-align:right; font-variant-numeric:tabular-nums; white-space:normal; overflow-wrap:normal; word-break:normal; }
  .none { color:var(--muted); font-size:10.5px; padding:2px 0; }
  .grp-sum { margin-top:6px; font-size:10.5px; color:var(--muted); line-height:1.6; }
  .grp-sum b { color:var(--ink); }
  .pagefoot { margin-top:14px; padding-top:8px; border-top:1px solid var(--line); display:flex; justify-content:space-between; color:var(--muted); font-size:10px; }
  @media screen and (max-width:640px) {
    .topbar { position:static; justify-content:flex-end; padding:10px 10px 0; }
    .page { margin:10px auto; padding:12px; }
    .big { grid-template-columns:repeat(2,1fr); }
    .grp-head { flex-direction:column; }
    .grp-tot { justify-content:flex-start; text-align:left; }
  }
  @media print { body { background:#fff; } .topbar { display:none; } .page { margin:0; width:100%; max-width:none; padding:0; box-shadow:none; } }
</style></head>
<body>
<div class="topbar"><button type="button" onclick="window.print()">Cetak / Simpan PDF</button><button type="button" class="ghost" onclick="window.close()">Tutup</button></div>
<div class="page">
  <div class="head">
    <div><h1>Laporan Realisasi Project</h1><div class="sub">${escHtml(company)} · ${one ? escHtml((one.reg_no ? one.reg_no + ' · ' : '') + one.name + (one.po_no ? ' · No. PO ' + one.po_no : '')) : 'ringkasan per nomor registrasi project (kas bon, pembelian, operasional, biaya jasa)'}</div></div>
    <div class="meta">Dicetak: ${new Date().toLocaleDateString('id-ID', { day: '2-digit', month: 'long', year: 'numeric' })}<br>${groups.length} project</div>
  </div>
  <div class="big">
    <div><i>Uang Masuk</i><b>${rp(totals.value)}</b></div>
    <div><i>Pembelian + Operasional + Jasa</i><b>${rp(totalOut)}</b></div>
    <div><i>Laba Bersih</i><b class="${net < 0 ? 'neg' : 'pos'}">${rp(net)}</b></div>
    <div><i>Margin</i><b>${Number(margin || 0).toLocaleString('id-ID')}%</b></div>
    <div><i>Kas Bon Diminta</i><b>${rp(totals.kasbon)}</b></div>
    <div><i>Realisasi Kas Bon (Ops ${rp(totals.expenses_from_kasbon)} + Beli ${rp(totals.purchases_from_kasbon)})</i><b>${rp(totals.kasbon_spent)}</b></div>
    <div><i>Sisa Kas Bon (Kurang)</i><b>${rp(totals.kasbon_short)}</b></div>
    <div><i>Kelebihan Realisasi (Reimburse)</i><b class="${totals.kasbon_over > 0 ? 'neg' : ''}">${rp(totals.kasbon_over)}</b></div>
  </div>
  ${html || '<div class="none">Belum ada data</div>'}
  <div class="pagefoot"><span>Laporan Realisasi — ${escHtml(company)}</span><span>${escHtml(today())}</span></div>
</div>
</body></html>`;
}

// ---------- login ----------
const loginAttempts = new Map();
const MAX_LOGIN_FAILS = 5;
const LOGIN_LOCK_MS = 5 * 60 * 1000;

async function handleLogin(req, res) {
  const body = await readBody(req);
  const username = String(body.username || '').trim();
  const password = String(body.password || '');
  const key = `${req.socket.remoteAddress}|${username}`;
  const now = Date.now();
  let rec = loginAttempts.get(key);
  if (rec && rec.until > now) {
    return json(res, 429, { error: 'Terlalu banyak percobaan login. Coba lagi beberapa menit.' });
  }
  if (rec && rec.until && rec.until <= now) {
    loginAttempts.delete(key);
    rec = undefined;
  }
  const row = db
    .prepare('SELECT id, username, name, role, password_hash FROM users WHERE username = ?')
    .get(username);
  if (!row || !verifyPassword(password, row.password_hash)) {
    const count = (rec ? rec.count : 0) + 1;
    loginAttempts.set(key, { count, until: count >= MAX_LOGIN_FAILS ? now + LOGIN_LOCK_MS : 0 });
    return json(res, 401, { error: 'Username atau password salah' });
  }
  loginAttempts.delete(key);
  const token = createSession(row.id);
  setCookie(res, token, Math.floor(SESSION_TTL_MS / 1000));
  return json(res, 200, { user: publicUser(row) });
}

// ---------- berkas penawaran ----------
const LETTER_MIME = {
  '.pdf': 'application/pdf',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};
const PHOTO_EXTS = ['.jpg', '.jpeg', '.png', '.webp', '.gif'];
const MAX_PHOTO_BYTES = 5 * 1024 * 1024;

async function handleLetterParse(req, res) {
  const body = await readBody(req);
  const originalName = path.basename(String(body.filename || '').trim());
  if (!originalName) return json(res, 400, { error: 'Nama berkas wajib diisi' });
  const ext = path.extname(originalName).toLowerCase();
  if (!letter.SUPPORTED_EXTS.includes(ext)) {
    return json(res, 400, { error: `Format ${ext || '(tanpa ekstensi)'} tidak didukung. Gunakan PDF, DOCX, TXT, MD, atau CSV.` });
  }
  const b64 = String(body.content_base64 || '').replace(/\s+/g, '');
  if (!b64 || !/^[A-Za-z0-9+/]+=*$/.test(b64)) return json(res, 400, { error: 'Isi berkas tidak valid' });
  const buffer = Buffer.from(b64, 'base64');
  if (!buffer.length) return json(res, 400, { error: 'Isi berkas kosong' });
  if (buffer.length > MAX_UPLOAD_BYTES) return json(res, 413, { error: 'Ukuran berkas maksimal 10 MB' });
  let text;
  try {
    text = await letter.extractText(originalName, buffer);
  } catch (err) {
    return json(res, 400, { error: 'Gagal membaca isi surat: ' + err.message });
  }
  const extracted = letter.parseLetterFields(text);
  const safeName = originalName.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 80) || 'berkas' + ext;
  const fileName = crypto.randomBytes(8).toString('hex') + '-' + safeName;
  fs.writeFileSync(path.join(UPLOADS_DIR, fileName), buffer);
  const textPreview = text
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .slice(0, 15)
    .join('\n')
    .slice(0, 2000);
  return json(res, 200, {
    file_name: fileName,
    original_name: originalName,
    extracted,
    text_preview: textPreview,
  });
}

async function handlePhotoUpload(req, res) {
  const body = await readBody(req);
  const originalName = path.basename(String(body.filename || '').trim());
  const ext = path.extname(originalName).toLowerCase();
  if (!PHOTO_EXTS.includes(ext)) {
    return json(res, 400, { error: 'Format foto harus JPG, PNG, WEBP, atau GIF' });
  }
  const b64 = String(body.content_base64 || '').replace(/\s+/g, '');
  if (!b64 || !/^[A-Za-z0-9+/]+=*$/.test(b64)) return json(res, 400, { error: 'Isi berkas tidak valid' });
  const buffer = Buffer.from(b64, 'base64');
  if (!buffer.length) return json(res, 400, { error: 'Isi berkas kosong' });
  if (buffer.length > MAX_PHOTO_BYTES) return json(res, 413, { error: 'Ukuran foto maksimal 5 MB' });
  const isJpg = buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  const isPng = buffer.length > 8 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47;
  const isGif = buffer.length > 6 && buffer.toString('latin1', 0, 4) === 'GIF8';
  const isWebp = buffer.length > 12 && buffer.toString('latin1', 0, 4) === 'RIFF' && buffer.toString('latin1', 8, 12) === 'WEBP';
  if (!isJpg && !isPng && !isGif && !isWebp) {
    return json(res, 400, { error: 'Isi berkas bukan gambar JPG/PNG/WEBP/GIF yang valid' });
  }
  const safeName = originalName.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 80) || 'foto' + ext;
  const fileName = crypto.randomBytes(8).toString('hex') + '-' + safeName;
  fs.writeFileSync(path.join(UPLOADS_DIR, fileName), buffer);
  return json(res, 201, { file_name: fileName, original_name: originalName });
}

function handleServeFile(req, res, fileName) {
  const file = path.join(UPLOADS_DIR, fileName);
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return json(res, 404, { error: 'Berkas tidak ditemukan' });
  const proj = db.prepare('SELECT original_name FROM projects WHERE file_name = ?').get(fileName);
  const downloadName = ((proj && proj.original_name) || fileName.replace(/^[a-f0-9]{16}-/, '')).replace(/[^\x20-\x7e]|["\\]/g, '_');
  const type = LETTER_MIME[path.extname(fileName).toLowerCase()] || 'application/octet-stream';
  const data = fs.readFileSync(file);
  res.writeHead(200, {
    'Content-Type': type,
    'Content-Length': data.length,
    'Content-Disposition': `inline; filename="${downloadName}"`,
    'Cache-Control': 'no-store',
  });
  res.end(req.method === 'HEAD' ? undefined : data);
}

// ---------- static ----------
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
};

function serveStatic(req, res, p) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { error: 'Method tidak diizinkan' });
  let rel;
  try {
    rel = decodeURIComponent(p);
  } catch {
    return json(res, 400, { error: 'URL tidak valid' });
  }
  if (rel === '/') rel = '/index.html';
  const file = path.resolve(PUBLIC_DIR, '.' + rel);
  if (!file.startsWith(PUBLIC_DIR + path.sep)) return json(res, 403, { error: 'Forbidden' });
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return json(res, 404, { error: 'File tidak ditemukan' });
  const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
  const data = fs.readFileSync(file);
  res.writeHead(200, { 'Content-Type': type, 'Content-Length': data.length, 'Cache-Control': 'no-cache' });
  res.end(req.method === 'HEAD' ? undefined : data);
}

// ---------- router ----------
async function handleRequest(req, res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  const p = new URL(req.url, 'http://localhost').pathname;
  if (!p.startsWith('/api/')) return serveStatic(req, res, p);

  if (p === '/api/auth/login') {
    if (req.method !== 'POST') return json(res, 405, { error: 'Method tidak diizinkan' });
    return handleLogin(req, res);
  }
  const user = getSessionUser(req);
  if (!user) return json(res, 401, { error: 'Silakan login terlebih dahulu' });

  if (p === '/api/auth/me') {
    if (req.method !== 'GET') return json(res, 405, { error: 'Method tidak diizinkan' });
    return json(res, 200, { user: publicUser(user) });
  }
  if (p === '/api/auth/logout') {
    if (req.method !== 'POST') return json(res, 405, { error: 'Method tidak diizinkan' });
    db.prepare('DELETE FROM sessions WHERE token = ?').run(user.token);
    setCookie(res, '', 0);
    return json(res, 200, { ok: true });
  }
  if (p === '/api/summary') {
    if (req.method !== 'GET') return json(res, 405, { error: 'Method tidak diizinkan' });
    return json(res, 200, getSummary());
  }
  if (p === '/api/dispositions' || p.startsWith('/api/dispositions/')) return handleDispositions(req, res, p, user);
  if (p === '/api/users' || p.startsWith('/api/users/')) return handleUsers(req, res, p, user);
  if (p === '/api/files') {
    if (req.method !== 'POST') return json(res, 405, { error: 'Method tidak diizinkan' });
    const teknisiBolehFoto = user.role === 'teknisi' && Boolean(getActiveDisposition(user.id));
    if (!canWrite(user) && !teknisiBolehFoto) return json(res, 403, { error: 'Akses ditolak' });
    return handlePhotoUpload(req, res);
  }
  if (p === '/api/letters/parse') {
    if (req.method !== 'POST') return json(res, 405, { error: 'Method tidak diizinkan' });
    if (!canWrite(user)) return json(res, 403, { error: 'Akses ditolak' });
    return handleLetterParse(req, res);
  }
  const fm = p.match(/^\/api\/files\/([a-f0-9]{16}-[A-Za-z0-9._-]+)$/);
  if (fm) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { error: 'Method tidak diizinkan' });
    return handleServeFile(req, res, fm[1]);
  }
  if (p === '/api/settings') {
    if (req.method === 'GET') return json(res, 200, getSettings());
    if (req.method !== 'PUT') return json(res, 405, { error: 'Method tidak diizinkan' });
    if (user.role !== 'admin') return json(res, 403, { error: 'Hanya admin yang dapat mengubah pengaturan' });
    return readBody(req).then((body) => {
      const errors = [];
      for (const [key, val] of Object.entries(body)) {
        if (!SETTING_KEYS.includes(key)) { errors.push(`Pengaturan tidak dikenal: ${key}`); continue; }
        if (key === 'tax_percent') {
          const n = Number(val);
          if (!Number.isFinite(n) || n < 0 || n > 100) errors.push('PPN harus angka 0-100');
        }
      }
      if (errors.length) return json(res, 400, { error: errors.join('; ') });
      const stmt = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
      for (const key of SETTING_KEYS) {
        if (body[key] === undefined || body[key] === null) continue;
        stmt.run(key, String(body[key]).trim().slice(0, 500));
      }
      return json(res, 200, getSettings());
    });
  }
  if (p === '/api/realisasi/print') {
    if (req.method !== 'GET') return json(res, 405, { error: 'Method tidak diizinkan' });
    const q = new URL(req.url, 'http://localhost').searchParams;
    const ua = req.headers['user-agent'] || '';
    const safari = /Safari\//.test(ua) && !/Chrome|Chromium|CriOS|FxiOS|EdgiOS|Android/.test(ua);
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(renderRealisasiPrint(filterRealisasiGroups(getRealisasiGroups(), q.get('project')), { settings: getSettings(), safari }));
    return;
  }
  if (p === '/api/export/realisasi') {
    if (req.method !== 'GET') return json(res, 405, { error: 'Method tidak diizinkan' });
    const q = new URL(req.url, 'http://localhost').searchParams;
    return handleRealisasiExport(res, q.get('project'));
  }
  const inv = p.match(/^\/api\/projects\/(\d+)\/invoice$/);
  if (inv) {
    if (req.method !== 'GET') return json(res, 405, { error: 'Method tidak diizinkan' });
    const proj = db.prepare('SELECT * FROM projects WHERE id = ?').get(Number(inv[1]));
    if (!proj) return json(res, 404, { error: 'Project tidak ditemukan' });
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(renderInvoice(proj, { settings: getSettings() }));
    return;
  }
  const exp = p.match(/^\/api\/export\/(projects|expenses|purchases|services|kasbon)$/);
  if (exp) {
    if (req.method !== 'GET') return json(res, 405, { error: 'Method tidak diizinkan' });
    return handleExport(res, exp[1]);
  }
  const m = p.match(/^\/api\/(projects|expenses|purchases|services|kasbon)(?:\/(\d+))?$/);
  if (m) return handleResource(req, res, m[1], m[2], user);
  return json(res, 404, { error: 'Endpoint tidak ditemukan' });
}

// ---------- startup ----------
function initAdmin() {
  if (db.prepare('SELECT COUNT(*) AS n FROM users').get().n > 0) return;
  const fromEnv = Boolean(process.env.ADMIN_PASSWORD);
  const password = process.env.ADMIN_PASSWORD || crypto.randomBytes(9).toString('base64url');
  db.prepare('INSERT INTO users (username, password_hash, name, role) VALUES (?, ?, ?, ?)').run(
    'admin',
    hashPassword(password),
    'Administrator',
    'admin'
  );
  console.log(`[init] User admin dibuat. username=admin password=${fromEnv ? '(dari ADMIN_PASSWORD)' : password}`);
}

initAdmin();

const server = http.createServer((req, res) => {
  handleRequest(req, res).catch((err) => {
    if (err instanceof HttpError) {
      if (!res.headersSent) json(res, err.status, { error: err.message });
      return;
    }
    console.error(err);
    if (!res.headersSent) json(res, 500, { error: 'Terjadi kesalahan server' });
  });
});

if (require.main === module) {
  server.listen(PORT, () => console.log(`Server berjalan di http://localhost:${PORT}`));
}

module.exports = { server, db };
