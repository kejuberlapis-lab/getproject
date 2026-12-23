'use strict';
// Self-check end-to-end: spawn server dengan DB sementara, uji auth, RBAC, CRUD, summary, export, baca surat penawaran.
const { spawn } = require('node:child_process');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { terbilang } = require('./invoice');

const PORT = 43000 + Math.floor(Math.random() * 1000);
const base = `http://127.0.0.1:${PORT}`;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'admin-test-'));
const DB = path.join(TMP, 'test.db');

const child = spawn(process.execPath, ['server.js'], {
  cwd: __dirname,
  env: { ...process.env, PORT: String(PORT), DB_PATH: DB, ADMIN_PASSWORD: 'rahasia123' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let serverErr = '';
child.stderr.on('data', (d) => { serverErr += d; });

let cookie = '';
async function req(method, url, body) {
  const res = await fetch(base + url, {
    method,
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const sc = res.headers.get('set-cookie');
  if (sc) cookie = sc.split(';')[0];
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data, headers: res.headers };
}
async function login(username, password) {
  cookie = '';
  const r = await req('POST', '/api/auth/login', { username, password });
  assert.strictEqual(r.status, 200, `login ${username} gagal: ${JSON.stringify(r.data)}`);
  return r;
}

// Minimal ZIP (store) untuk DOCX
function buildZip(entries) {
  const parts = [];
  const central = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name);
    const crc = zlib.crc32(data) >>> 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    parts.push(local, nameBuf, data);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(data.length, 20);
    cd.writeUInt32LE(data.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(offset, 42);
    central.push(cd, nameBuf);
    offset += 30 + nameBuf.length + data.length;
  }
  const cdBuf = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cdBuf, eocd]);
}

// terbilang: cek beberapa nilai
{
  const t = (n, exp) => assert.strictEqual(terbilang(n), exp, `terbilang(${n})`);
  t(0, 'Nol rupiah');
  t(1000, 'Seribu rupiah');
  t(5000000, 'Lima juta rupiah');
  t(12500000, 'Dua belas juta lima ratus ribu rupiah');
  t(43500000, 'Empat puluh tiga juta lima ratus ribu rupiah');
  t(1000000000, 'Satu miliar rupiah');
}

// PNG 1x1 valid untuk uji upload foto
function buildPng() {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(1, 0); ihdr.writeUInt32BE(1, 4); ihdr[8] = 8; ihdr[9] = 2;
  const idat = zlib.deflateSync(Buffer.from([0, 200, 0, 0]));
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))]);
}

(async () => {
  try {
    let ready = false;
    for (let i = 0; i < 60 && !ready; i++) {
      try {
        const r = await fetch(base + '/api/auth/me');
        if (r.status === 401) ready = true;
      } catch { /* belum siap */ }
      if (!ready) await new Promise((r) => setTimeout(r, 100));
    }
    assert.ok(ready, 'server tidak siap: ' + serverErr);

    // 1. tanpa login -> 401
    assert.strictEqual((await req('GET', '/api/projects')).status, 401);

    // 2. password salah -> 401
    cookie = '';
    assert.strictEqual((await req('POST', '/api/auth/login', { username: 'admin', password: 'salah' })).status, 401);

    // 3. login admin
    await login('admin', 'rahasia123');
    assert.strictEqual((await req('GET', '/api/auth/me')).data.user.permissions['users.manage'], true, 'admin punya users.manage');
    let r = await req('GET', '/api/auth/me');
    assert.strictEqual(r.data.user.role, 'admin');

    // 4. membaca berkas penawaran: TXT
    const txt = 'MVP MUSIC SCHOOL\nNomor: 045/PNW/MVP/I/2026\nTanggal: 10 Januari 2026\nPerihal: Penawaran Jasa Website\nKepada Yth.\nPT Maju Bersama\ndi Tempat\nNilai Total: Rp 5.000.000\n';
    r = await req('POST', '/api/letters/parse', { filename: 'penawaran.txt', content_base64: Buffer.from(txt).toString('base64') });
    assert.strictEqual(r.status, 200, JSON.stringify(r.data));
    assert.deepStrictEqual(r.data.extracted, {
      reg_no: '',
      nomor: '045/PNW/MVP/I/2026',
      tanggal: '2026-01-10',
      perihal: 'Penawaran Jasa Website',
      klien: 'PT Maju Bersama',
      nilai: 5000000,
    });
    assert.match(r.data.file_name, /^[a-f0-9]{16}-penawaran\.txt$/);
    const txtFileName = r.data.file_name;

    // 5. PDF (fixture surat penawaran nyata: MVP MUSIC SCHOOL, 045/PNW/MVP/I/2026, 10 Januari 2026, PT Maju Bersama, Rp 5.000.000)
    const pdf = fs.readFileSync(path.join(__dirname, 'tests', 'fixture-penawaran.pdf'));
    r = await req('POST', '/api/letters/parse', { filename: 'penawaran.pdf', content_base64: pdf.toString('base64') });
    assert.strictEqual(r.status, 200, JSON.stringify(r.data));
    assert.strictEqual(r.data.extracted.nomor, '045/PNW/MVP/I/2026');
    assert.strictEqual(r.data.extracted.tanggal, '2026-01-10');
    assert.strictEqual(r.data.extracted.perihal, 'Penawaran Jasa Pembuatan Website');
    assert.strictEqual(r.data.extracted.klien, 'PT Maju Bersama');
    assert.strictEqual(r.data.extracted.nilai, 5000000);
    assert.ok(r.data.text_preview.includes('MVP MUSIC SCHOOL'));

    // 6. DOCX
    const docxXml = '<?xml version="1.0"?><w:document><w:body>' +
      '<w:p><w:r><w:t>Nomor: 088/PNW/MVP/III/2026</w:t></w:r></w:p>' +
      '<w:p><w:r><w:t>Tanggal: 12 Juni 2026</w:t></w:r></w:p>' +
      '<w:p><w:r><w:t>Perihal: Penawaran Konser</w:t></w:r></w:p>' +
      '<w:p><w:r><w:t>Kepada Yth.</w:t></w:r></w:p>' +
      '<w:p><w:r><w:t>Yayasan Musik Nusantara</w:t></w:r></w:p>' +
      '<w:p><w:r><w:t>Total: Rp 12.000.000</w:t></w:r></w:p>' +
      '</w:body></w:document>';
    const docx = buildZip([{ name: 'word/document.xml', data: Buffer.from(docxXml) }]);
    r = await req('POST', '/api/letters/parse', { filename: 'penawaran.docx', content_base64: docx.toString('base64') });
    assert.strictEqual(r.status, 200, JSON.stringify(r.data));
    assert.strictEqual(r.data.extracted.nomor, '088/PNW/MVP/III/2026');
    assert.strictEqual(r.data.extracted.tanggal, '2026-06-12');
    assert.strictEqual(r.data.extracted.klien, 'Yayasan Musik Nusantara');
    assert.strictEqual(r.data.extracted.nilai, 12000000);

    // 6b. surat dengan nomor registrasi + no PO eksplisit
    const txtReg = 'Nomor Registrasi: MVP-REG-2026-099\nNo. PO: 777/PO/MVP/2026\nTanggal: 2026-03-01\nPerihal: Penawaran X\n';
    r = await req('POST', '/api/letters/parse', { filename: 'reg.txt', content_base64: Buffer.from(txtReg).toString('base64') });
    assert.strictEqual(r.status, 200, JSON.stringify(r.data));
    assert.strictEqual(r.data.extracted.reg_no, 'MVP-REG-2026-099');
    assert.strictEqual(r.data.extracted.nomor, '777/PO/MVP/2026');
    assert.strictEqual(r.data.extracted.tanggal, '2026-03-01');

    // 7. berkas tidak didukung / isi tidak valid
    r = await req('POST', '/api/letters/parse', { filename: 'surat.exe', content_base64: Buffer.from('x').toString('base64') });
    assert.strictEqual(r.status, 400);
    r = await req('POST', '/api/letters/parse', { filename: 'surat.txt', content_base64: '!!!bukan base64!!!' });
    assert.strictEqual(r.status, 400);

    // 7b. upload foto bukti (pembelian & kasbon)
    const pngB64 = buildPng().toString('base64');
    r = await req('POST', '/api/files', { filename: 'nota.png', content_base64: pngB64 });
    assert.strictEqual(r.status, 201, JSON.stringify(r.data));
    assert.match(r.data.file_name, /^[a-f0-9]{16}-nota\.png$/);
    assert.strictEqual(r.data.original_name, 'nota.png');
    const photoName = r.data.file_name;
    r = await req('GET', `/api/files/${photoName}`);
    assert.strictEqual(r.status, 200);
    assert.ok(r.headers.get('content-type').includes('image/png'));
    r = await req('POST', '/api/files', { filename: 'virus.exe', content_base64: pngB64 });
    assert.strictEqual(r.status, 400, 'ekstensi non-gambar ditolak');
    r = await req('POST', '/api/files', { filename: 'palsu.png', content_base64: Buffer.from('bukan gambar').toString('base64') });
    assert.strictEqual(r.status, 400, 'isi bukan gambar ditolak');
    r = await req('POST', '/api/files', { filename: 'kosong.png', content_base64: '!!!' });
    assert.strictEqual(r.status, 400);

    // 8. validasi input project (po_no wajib)
    r = await req('POST', '/api/projects', { reg_no: '', po_no: '', name: '', value: -5 });
    assert.strictEqual(r.status, 400);
    r = await req('POST', '/api/projects', { po_no: 'X', name: 'Website', value: 'abc' });
    assert.strictEqual(r.status, 400);
    r = await req('POST', '/api/projects', { name: 'Tanpa PO' });
    assert.strictEqual(r.status, 400, 'po_no wajib');

    // 9. CRUD project berbasis penawaran: reg_no auto-generate bila dikosongkan
    const year = new Date().getFullYear();
    r = await req('POST', '/api/projects', {
      po_no: '045/PNW/MVP/I/2026', letter_date: '2026-01-10',
      name: 'Website Company Profile', client: 'PT Maju', pic: 'Siti Rahma', value: 5000000, start_date: '2026-01-15',
      status: 'aktif', file_name: txtFileName, original_name: 'penawaran.txt',
    });
    assert.strictEqual(r.status, 201, JSON.stringify(r.data));
    const projectId = r.data.id;
    assert.strictEqual(r.data.value, 5000000);
    assert.strictEqual(r.data.reg_no, `REG-${year}-001`);
    assert.strictEqual(r.data.po_no, '045/PNW/MVP/I/2026');
    assert.strictEqual(r.data.pic, 'Siti Rahma');
    assert.strictEqual(r.data.file_name, txtFileName);

    // status project selalu aktif walau dikirim lain
    r = await req('POST', '/api/projects', { po_no: '049/PNW/MVP/I/2026', name: 'Status Test', status: 'batal' });
    assert.strictEqual(r.status, 201, JSON.stringify(r.data));
    assert.strictEqual(r.data.status, 'aktif', 'status create dipaksa aktif');
    assert.strictEqual((await req('DELETE', `/api/projects/${r.data.id}`)).status, 200);

    // auto berikutnya -> 002
    r = await req('POST', '/api/projects', { po_no: '046/PNW/MVP/I/2026', name: 'Auto Kedua' });
    assert.strictEqual(r.status, 201, JSON.stringify(r.data));
    assert.strictEqual(r.data.reg_no, `REG-${year}-002`);
    const secondId = r.data.id;

    // reg_no manual
    r = await req('POST', '/api/projects', { reg_no: 'MVP-PRJ-2026-07', po_no: '047/PNW/MVP/I/2026', name: 'Manual' });
    assert.strictEqual(r.status, 201, JSON.stringify(r.data));
    assert.strictEqual(r.data.reg_no, 'MVP-PRJ-2026-07');
    // reg_no duplikat ditolak
    r = await req('POST', '/api/projects', { reg_no: `REG-${year}-001`, po_no: '048/PNW/MVP/I/2026', name: 'Duplikat' });
    assert.strictEqual(r.status, 400, 'reg_no duplikat harus ditolak');
    r = await req('PUT', `/api/projects/${secondId}`, { reg_no: `REG-${year}-001`, po_no: '046/PNW/MVP/I/2026', name: 'Auto Kedua' });
    assert.strictEqual(r.status, 400, 'edit ke reg_no yang sudah dipakai harus ditolak');

    r = await req('POST', '/api/projects', {
      po_no: '050/PNW/MVP/I/2026', name: 'X', value: 1, file_name: 'aaaaaaaaaaaaaaaa-tidakada.txt', original_name: 'x.txt',
    });
    assert.strictEqual(r.status, 400, 'berkas tidak ditemukan harus ditolak');

    r = await req('POST', '/api/projects', {
      po_no: '051/PNW/MVP/I/2026', name: 'Y', value: 1, file_name: '../../etc/passwd', original_name: 'x',
    });
    assert.strictEqual(r.status, 400, 'path traversal harus ditolak');

    // 10. unduh berkas penawaran
    cookie = '';
    assert.strictEqual((await req('GET', `/api/files/${txtFileName}`)).status, 401);
    await login('admin', 'rahasia123');
    r = await req('GET', `/api/files/${txtFileName}`);
    assert.strictEqual(r.status, 200);
    assert.ok(r.headers.get('content-type').includes('text/plain'));
    assert.ok(r.data.includes('045/PNW/MVP/I/2026'));
    assert.strictEqual((await req('GET', '/api/files/aaaaaaaaaaaaaaaa-tidakada.txt')).status, 404);

    // 10b. faktur per project (HTML A4 siap cetak)
    cookie = '';
    assert.strictEqual((await req('GET', `/api/projects/${projectId}/invoice`)).status, 401, 'faktur butuh login');
    await login('admin', 'rahasia123');
    r = await req('GET', `/api/projects/${projectId}/invoice`);
    assert.strictEqual(r.status, 200);
    assert.ok(r.headers.get('content-type').includes('text/html'));
    assert.ok(r.data.includes('<title>Faktur INV/2026/'), 'judul faktur');
    assert.ok(r.data.includes('FAKTUR'));
    assert.ok(r.data.includes('PT Maju'), 'nama klien');
    assert.ok(r.data.includes('045/PNW/MVP/I/2026'), 'no PO');
    assert.ok(r.data.includes('REG-2026-001'), 'no registrasi');
    assert.ok(r.data.includes('Rp 5.000.000'), 'nilai diformat');
    assert.ok(r.data.includes('Lima juta rupiah'), 'terbilang');
    assert.ok(r.data.includes('window.print()'), 'tombol cetak');
    assert.strictEqual((await req('GET', '/api/projects/99999/invoice')).status, 404);
    assert.strictEqual((await req('POST', `/api/projects/${projectId}/invoice`)).status, 405);

    // 10c. pengaturan perusahaan dipakai di faktur
    r = await req('GET', '/api/settings');
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.data.company_name, '');
    assert.strictEqual(r.data.tax_percent, '');

    r = await req('PUT', '/api/settings', { company_name: 'PT MVP Jaya', company_npwp: '01.234.567.8-901.000', bank_name: 'Bank Mandiri', bank_account: '130-00-1234567-8', bank_holder: 'PT MVP Jaya', tax_percent: '11', company_tagline: 'Digital & Event' });
    assert.strictEqual(r.status, 200, JSON.stringify(r.data));
    assert.strictEqual(r.data.company_name, 'PT MVP Jaya');
    assert.strictEqual(r.data.tax_percent, '11');

    r = await req('PUT', '/api/settings', { tax_percent: '150' });
    assert.strictEqual(r.status, 400, 'PPN tidak valid ditolak');
    r = await req('PUT', '/api/settings', { unknown_key: 'x' });
    assert.strictEqual(r.status, 400, 'key tidak dikenal ditolak');

    r = await req('GET', `/api/projects/${projectId}/invoice`);
    assert.strictEqual(r.status, 200);
    assert.ok(r.data.includes('PT MVP Jaya'), 'nama perusahaan dari pengaturan');
    assert.ok(r.data.includes('NPWP: 01.234.567.8-901.000'));
    assert.ok(r.data.includes('Bank Mandiri'));
    assert.ok(r.data.includes('PPN 11%'));
    assert.ok(r.data.includes('Rp 5.550.000'), 'total termasuk PPN');
    assert.ok(r.data.includes('Lima juta lima ratus lima puluh ribu rupiah'), 'terbilang total PPN');

    // kembalikan pengaturan ke default untuk assertion lain
    r = await req('PUT', '/api/settings', { company_name: '', company_npwp: '', bank_name: '', bank_account: '', bank_holder: '', tax_percent: '0', company_tagline: '' });
    assert.strictEqual(r.status, 200);

    // 11. update project
    r = await req('PUT', `/api/projects/${projectId}`, {
      reg_no: `REG-${year}-001`, po_no: '045/PNW/MVP/I/2026', letter_date: '2026-01-10',
      name: 'Website Company Profile', client: 'PT Maju', value: 5000000, start_date: '2026-01-15',
      status: 'selesai', notes: 'update', file_name: txtFileName, original_name: 'penawaran.txt',
    });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.data.notes, 'update');
    assert.strictEqual(r.data.status, 'aktif', 'status update dipaksa aktif');
    // edit tanpa reg_no -> tetap pakai nomor registrasi lama, tidak generate baru
    r = await req('PUT', `/api/projects/${projectId}`, {
      po_no: '045/PNW/MVP/I/2026', letter_date: '2026-01-10',
      name: 'Website Company Profile', client: 'PT Maju', value: 5000000, start_date: '2026-01-15',
      notes: 'update', file_name: txtFileName, original_name: 'penawaran.txt',
    });
    assert.strictEqual(r.status, 200, JSON.stringify(r.data));
    assert.strictEqual(r.data.reg_no, `REG-${year}-001`, 'reg_no lama dipertahankan saat edit');

    // 12. project_id tidak valid -> 400
    r = await req('POST', '/api/expenses', { project_id: 99999, description: 'x', amount: 10 });
    assert.strictEqual(r.status, 400);

    // 13. uang keluar (termasuk biaya jasa), pembelian, kas bon
    r = await req('POST', '/api/expenses', { project_id: projectId, category: 'Operasional', description: 'Transport & listrik', amount: 1000000 });
    assert.strictEqual(r.status, 201, JSON.stringify(r.data));
    assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(r.data.date), 'tanggal default terisi');

    r = await req('POST', '/api/purchases', { project_id: projectId, item: 'Hosting', qty: 2, unit_price: 150000 });
    assert.strictEqual(r.status, 201, JSON.stringify(r.data));
    const purchaseId = r.data.id;
    assert.strictEqual(r.data.photo, '');
    r = await req('PUT', `/api/purchases/${purchaseId}`, { project_id: projectId, item: 'Hosting', qty: 2, unit_price: 150000, photo: photoName, photo_name: 'nota.png' });
    assert.strictEqual(r.status, 200, JSON.stringify(r.data));
    assert.strictEqual(r.data.photo, photoName);
    assert.strictEqual(r.data.photo_name, 'nota.png');
    r = await req('PUT', `/api/purchases/${purchaseId}`, { project_id: projectId, item: 'Hosting', qty: 2, unit_price: 150000, photo: 'aaaaaaaaaaaaaaaa-hilang.png', photo_name: 'x.png' });
    assert.strictEqual(r.status, 400, 'foto tidak ada harus ditolak');
    r = await req('PUT', `/api/purchases/${purchaseId}`, { project_id: projectId, item: 'Hosting', qty: 2, unit_price: 150000, photo: photoName, photo_name: 'nota.png' });
    assert.strictEqual(r.status, 200);

    // 13b. biaya jasa (modul terpisah)
    r = await req('POST', '/api/services', { service: '', amount: '' });
    assert.strictEqual(r.status, 400);
    r = await req('POST', '/api/services', { service: 'Jasa desain', amount: 1000, project_id: 99999 });
    assert.strictEqual(r.status, 400, 'project_id tidak valid ditolak');
    r = await req('POST', '/api/services', { service: 'Jasa desain', amount: 1000, status: 'ngawur' });
    assert.strictEqual(r.status, 400, 'status tidak valid ditolak');

    r = await req('POST', '/api/services', { project_id: projectId, service: 'Jasa desain & video', vendor: 'CV Kreatif', amount: 250000, status: 'belum' });
    assert.strictEqual(r.status, 201, JSON.stringify(r.data));
    assert.strictEqual(r.data.status, 'belum');
    const serviceId = r.data.id;
    assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(r.data.date), 'tanggal default terisi');

    r = await req('PUT', `/api/services/${serviceId}`, { project_id: projectId, service: 'Jasa desain & video', vendor: 'CV Kreatif', amount: 250000, status: 'lunas' });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.data.status, 'lunas');
    r = await req('PUT', `/api/services/${serviceId}`, { project_id: projectId, service: 'Jasa desain & video', vendor: 'CV Kreatif', amount: 250000, status: 'belum' });
    assert.strictEqual(r.status, 200);

    r = await req('POST', '/api/kasbon', { project_id: 99999, person: 'Budi', amount: 500000 });
    assert.strictEqual(r.status, 400, 'project_id kasbon tidak valid ditolak');

    // setor tunai (repaid) sudah dihapus: dikirim pun diabaikan, tidak tersimpan
    r = await req('POST', '/api/kasbon', { project_id: projectId, person: 'Siti Rahma', amount: 500000, repaid: 100000 });
    assert.strictEqual(r.status, 201, JSON.stringify(r.data));
    assert.strictEqual(r.data.project_id, projectId);
    assert.strictEqual(r.data.person, 'Siti Rahma');
    assert.strictEqual(r.data.repaid, 0, 'setor tunai diabaikan');
    const kasbonId = r.data.id;
    r = await req('PUT', `/api/kasbon/${kasbonId}`, { project_id: projectId, person: 'Siti Rahma', amount: 500000, repaid: 777, photo: photoName, photo_name: 'nota.png' });
    assert.strictEqual(r.status, 200, JSON.stringify(r.data));
    assert.strictEqual(r.data.photo, photoName);
    assert.strictEqual(r.data.photo_name, 'nota.png');
    assert.strictEqual(r.data.repaid, 0, 'setor tunai diabaikan saat update');

    r = await req('POST', '/api/kasbon', { person: 'Budi', amount: 100000 });
    assert.strictEqual(r.status, 201, JSON.stringify(r.data));
    await req('DELETE', `/api/kasbon/${r.data.id}`);

    // 13c. realisasi kas bon: uang keluar & pembelian yang ditandai kasbon_id mengurangi sisa kas bon
    r = await req('POST', '/api/kasbon', { person: 'Andi', amount: 300000 });
    assert.strictEqual(r.status, 201, JSON.stringify(r.data));
    const kasbon2 = r.data.id;
    r = await req('POST', '/api/expenses', { project_id: projectId, kasbon_id: kasbon2, category: 'Transport', description: 'BBM survei', amount: 120000 });
    assert.strictEqual(r.status, 201, JSON.stringify(r.data));
    assert.strictEqual(r.data.kasbon_id, kasbon2);
    const linkedExpense = r.data.id;
    r = await req('POST', '/api/purchases', { project_id: projectId, kasbon_id: kasbon2, item: 'Kabel', qty: 2, unit_price: 40000 });
    assert.strictEqual(r.status, 201, JSON.stringify(r.data));
    assert.strictEqual(r.data.kasbon_id, kasbon2);
    r = await req('POST', '/api/expenses', { kasbon_id: 99999, description: 'x', amount: 1 });
    assert.strictEqual(r.status, 400, 'kasbon_id tidak valid ditolak');
    r = await req('POST', '/api/purchases', { kasbon_id: 99999, item: 'x', qty: 1, unit_price: 1 });
    assert.strictEqual(r.status, 400, 'kasbon_id tidak valid ditolak');

    r = await req('GET', '/api/summary');
    // kas bon: Siti 500rb; Andi 300rb - 120rb BBM - 80rb kabel = 100rb
    assert.strictEqual(r.data.totals.kasbon_total, 800000);
    assert.strictEqual(r.data.totals.kasbon_spent, 200000);
    assert.strictEqual(r.data.totals.kasbon_outstanding, 600000);
    // realisasi tetap dihitung biaya project: expenses 1.000.000 + 120.000; purchases 300.000 + 80.000
    assert.strictEqual(r.data.totals.expenses_total, 1120000);
    assert.strictEqual(r.data.totals.purchases_total, 380000);
    assert.strictEqual(r.data.totals.total_out, 1750000);
    assert.strictEqual(r.data.totals.net, 3250000);

    // hapus kas bon -> relasi di expense/purchase jadi null, sisa kembali
    r = await req('DELETE', `/api/kasbon/${kasbon2}`);
    assert.strictEqual(r.status, 200);
    r = await req('GET', '/api/expenses');
    assert.ok(r.data.find((e) => e.id === linkedExpense).kasbon_id === null, 'kasbon_id jadi null setelah kasbon dihapus');
    r = await req('GET', '/api/summary');
    assert.strictEqual(r.data.totals.kasbon_outstanding, 500000);

    // kembalikan data seperti semula untuk assertion summary berikutnya
    r = await req('DELETE', `/api/expenses/${linkedExpense}`);
    assert.strictEqual(r.status, 200);
    r = await req('GET', '/api/purchases');
    const kabel = r.data.find((x) => x.item === 'Kabel');
    r = await req('DELETE', `/api/purchases/${kabel.id}`);
    assert.strictEqual(r.status, 200);

    // 14. summary
    r = await req('GET', '/api/summary');
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.data.totals.project_value, 5000000);
    assert.strictEqual(r.data.totals.expenses_total, 1000000);
    assert.strictEqual(r.data.totals.purchases_total, 300000);
    assert.strictEqual(r.data.totals.services_total, 250000);
    assert.strictEqual(r.data.totals.services_unpaid, 250000);
    assert.strictEqual(r.data.totals.kasbon_outstanding, 500000);
    assert.strictEqual(r.data.totals.total_out, 1550000);
    assert.strictEqual(r.data.totals.net, 3450000);
    assert.strictEqual(r.data.totals.margin, 69);
    assert.strictEqual(r.data.perProject[0].services, 250000);
    assert.strictEqual(r.data.perProject[0].total_out, 1550000);
    assert.strictEqual(r.data.perProject[0].net, 3450000);
    assert.strictEqual(r.data.perProject[0].margin, 69);
    assert.strictEqual(r.data.byCategory[0].category, 'Operasional');

    // 15. export CSV
    r = await req('GET', '/api/export/projects');
    assert.strictEqual(r.status, 200);
    assert.ok(r.headers.get('content-type').includes('text/csv'));
    assert.ok(r.data.includes('045/PNW/MVP/I/2026'));
    r = await req('GET', '/api/export/services');
    assert.strictEqual(r.status, 200);
    assert.ok(r.data.includes('Jasa desain & video'));
    assert.ok(r.data.includes('CV Kreatif'));

    // 15b. laporan realisasi per project (Cetak/PDF HTML & Export Excel CSV)
    cookie = '';
    assert.strictEqual((await req('GET', '/api/realisasi/print')).status, 401, 'laporan realisasi butuh login');
    assert.strictEqual((await req('GET', '/api/export/realisasi')).status, 401);
    await login('admin', 'rahasia123');

    r = await req('GET', '/api/realisasi/print');
    assert.strictEqual(r.status, 200);
    assert.ok(r.headers.get('content-type').includes('text/html'));
    assert.ok(r.data.includes('Laporan Realisasi Project'));
    assert.ok(r.data.includes('REG-2026-001'));
    assert.ok(r.data.includes('Website Company Profile'));
    assert.ok(r.data.includes('Rp 5.000.000'));
    assert.ok(r.data.includes('Rp 1.550.000'), 'total keluar per project');
    assert.ok(r.data.includes('Kas Bon'));
    assert.ok(r.data.includes('Pembelian Barang'));
    assert.ok(r.data.includes('Biaya Operasional'));
    assert.ok(r.data.includes('Biaya Jasa'));
    assert.ok(r.data.includes('window.print()'));
    assert.ok(r.data.includes('PT Maju'));
    assert.ok(r.data.includes('Realisasi Operasional'), 'kolom realisasi operasional kas bon');
    assert.ok(r.data.includes('Realisasi Pembelian'), 'kolom realisasi pembelian kas bon');
    assert.ok(r.data.includes('Sisa (Kurang)'), 'kolom sisa/kurang kas bon');
    assert.ok(r.data.includes('Kelebihan'), 'kolom kelebihan realisasi');
    assert.ok(r.data.includes('dikembalikan ke finance'), 'keterangan sisa dikembalikan');
    assert.ok(r.data.includes('non Kas Bon'), 'pemisahan operasional non kas bon');

    r = await req('GET', '/api/export/realisasi');
    assert.strictEqual(r.status, 200);
    assert.ok(r.headers.get('content-type').includes('text/csv'));
    assert.ok(r.data.includes('RINCIAN REALISASI PER PROJECT'));
    assert.ok(r.data.includes('RINGKASAN PER PROJECT'));
    assert.ok(r.data.includes('Kas Bon - Siti Rahma'));
    assert.ok(r.data.includes('Website Company Profile'));
    assert.ok(r.data.includes('Jasa desain & video'));
    const csvLines = r.data.split('\r\n');
    assert.ok(csvLines.some((l) => l.startsWith('REG-2026-001,Website Company Profile')), 'baris rincian per project');
    assert.ok(r.data.includes('Realisasi Kas Bon (Operasional)'));
    assert.ok(r.data.includes('Realisasi Kas Bon (Pembelian)'));
    assert.ok(r.data.includes('Sisa Kas Bon (Kurang)'));
    assert.ok(r.data.includes('Kelebihan Realisasi (Reimburse)'));
    assert.ok(r.data.includes('Operasional dari Kas Bon'));
    assert.ok(r.data.includes('Operasional Non Kas Bon'));
    assert.ok(r.data.includes('Diminta 500000 · Realisasi Ops'), 'rincian kas bon di CSV');

    // export & cetak per project (dari tombol di sudut kanan tiap project)
    const projKey = String(projectId);
    r = await req('GET', `/api/export/realisasi?project=${projKey}`);
    assert.strictEqual(r.status, 200);
    assert.ok(r.headers.get('content-disposition').includes('realisasi-REG-2026-001-'), 'nama file per project');
    assert.ok(r.data.includes('REG-2026-001'));
    assert.ok(!r.data.includes('REG-2026-002'), 'hanya project terpilih');
    r = await req('GET', `/api/realisasi/print?project=${projKey}`);
    assert.strictEqual(r.status, 200);
    assert.ok(r.data.includes('Website Company Profile'));
    assert.ok(!r.data.includes('Event Musik Akhir Tahun'), 'cetak hanya project terpilih');
    r = await req('GET', '/api/realisasi/print?project=99999');
    assert.strictEqual(r.status, 200);
    assert.ok(r.data.includes('Laporan Realisasi Project'));

    // 16. manajemen user + RBAC
    r = await req('POST', '/api/users', { username: 'staff1', password: 'staff123', name: 'Staff', role: 'staff' });
    assert.strictEqual(r.status, 201, JSON.stringify(r.data));
    const staffId = r.data.id;
    r = await req('POST', '/api/users', { username: 'viewer1', password: 'viewer123', name: 'Viewer', role: 'viewer' });
    assert.strictEqual(r.status, 201, JSON.stringify(r.data));
    r = await req('POST', '/api/users', { username: 'staff1', password: 'staff123', name: 'Staff', role: 'staff' });
    assert.strictEqual(r.status, 400, 'username duplikat ditolak');
    r = await req('GET', '/api/auth/me');
    r = await req('DELETE', `/api/users/${r.data.user.id}`);
    assert.strictEqual(r.status, 400, 'tidak bisa hapus akun sendiri');

    // staff: boleh tulis data + upload berkas, tidak boleh kelola user / beri disposisi
    await login('staff1', 'staff123');
    assert.strictEqual((await req('POST', '/api/dispositions', { user_id: 1, amount_limit: 1 })).status, 403, 'staff tidak boleh beri disposisi');
    assert.strictEqual((await req('POST', '/api/expenses', { project_id: projectId, description: 'Listrik', amount: 50000 })).status, 201);
    assert.strictEqual((await req('POST', '/api/letters/parse', { filename: 'p.txt', content_base64: Buffer.from('Nomor: 1/A/B/2026').toString('base64') })).status, 200);
    assert.strictEqual((await req('POST', '/api/users', { username: 'x1', password: 'xxxxxx', name: 'x', role: 'viewer' })).status, 403);
    assert.strictEqual((await req('GET', '/api/settings')).status, 200, 'staff boleh baca pengaturan');
    assert.strictEqual((await req('PUT', '/api/settings', { company_name: 'Hack' })).status, 403, 'staff tidak boleh ubah pengaturan');
    r = await req('POST', '/api/expenses', { project_id: projectId, description: 'Tes hapus staff', amount: 1000 });
    assert.strictEqual(r.status, 201);
    const staffExpenseId = r.data.id;
    assert.strictEqual((await req('DELETE', `/api/expenses/${staffExpenseId}`)).status, 403, 'staff tidak boleh hapus data');

    // viewer: read-only
    await login('viewer1', 'viewer123');
    assert.strictEqual((await req('GET', '/api/projects')).status, 200);
    assert.strictEqual((await req('GET', `/api/projects/${projectId}/invoice`)).status, 200, 'viewer boleh lihat faktur');
    assert.strictEqual((await req('GET', '/api/realisasi/print')).status, 200, 'viewer boleh lihat laporan realisasi');
    assert.strictEqual((await req('GET', '/api/export/realisasi')).status, 200, 'viewer boleh export laporan realisasi');
    assert.strictEqual((await req('POST', '/api/projects', { reg_no: 'P002', name: 'X' })).status, 403);
    assert.strictEqual((await req('POST', '/api/letters/parse', { filename: 'p.txt', content_base64: Buffer.from('Nomor: 1/A/B/2026').toString('base64') })).status, 403);
    assert.strictEqual((await req('PUT', `/api/kasbon/${kasbonId}`, { person: 'Siti Rahma', amount: 1 })).status, 403);
    assert.strictEqual((await req('DELETE', `/api/kasbon/${kasbonId}`)).status, 403);
    assert.strictEqual((await req('POST', '/api/services', { service: 'X', amount: 1 })).status, 403);
    assert.strictEqual((await req('POST', '/api/files', { filename: 'nota.png', content_base64: pngB64 })).status, 403);

    // 17. role manager, teknisi, disposisi kas bon, dan pembatasan input
    await login('admin', 'rahasia123');
    r = await req('POST', '/api/users', { username: 'manager1', password: 'manager123', name: 'Manager', role: 'manager' });
    assert.strictEqual(r.status, 201, JSON.stringify(r.data));
    r = await req('POST', '/api/users', { username: 'teknisi1', password: 'teknisi123', name: 'Teknisi Satu', role: 'teknisi' });
    assert.strictEqual(r.status, 201, JSON.stringify(r.data));
    const teknisiId = r.data.id;

    // teknisi tanpa disposisi: tidak bisa input kasbon maupun modul lain
    await login('teknisi1', 'teknisi123');
    assert.strictEqual((await req('POST', '/api/kasbon', { project_id: projectId, person: 'Teknisi Satu', amount: 100000 })).status, 403, 'teknisi tanpa disposisi tidak boleh input kasbon');
    assert.strictEqual((await req('POST', '/api/expenses', { project_id: projectId, description: 'X', amount: 1000 })).status, 403);
    assert.strictEqual((await req('POST', '/api/projects', { po_no: 'X', name: 'X' })).status, 403);
    assert.strictEqual((await req('POST', '/api/dispositions', { user_id: teknisiId, amount_limit: 100000 })).status, 403);

    // manager: boleh lihat daftar user & memberi disposisi, tidak boleh kelola user
    await login('manager1', 'manager123');
    assert.deepStrictEqual(
      Object.keys((await req('GET', '/api/auth/me')).data.user.permissions).sort(),
      ['data.delete','disposition.delete','disposition.manage','expenses.write','kasbon.write','projects.write','purchases.write','services.write','settings.manage','users.manage'],
      'manager membawa matriks permission'
    );
    assert.strictEqual((await req('GET', '/api/users')).status, 200, 'manager boleh lihat daftar user');
    assert.strictEqual((await req('POST', '/api/users', { username: 'x2', password: 'xxxxxx', name: 'x', role: 'viewer' })).status, 403);
    r = await req('POST', '/api/dispositions', { user_id: staffId, amount_limit: 100000 });
    assert.strictEqual(r.status, 400, 'disposisi hanya untuk teknisi');
    r = await req('POST', '/api/dispositions', { user_id: teknisiId, amount_limit: 500000, date_from: '2000-01-01', date_to: '2999-12-31', note: 'Operasional event' });
    assert.strictEqual(r.status, 201, JSON.stringify(r.data));
    const dispId = r.data.id;
    r = await req('POST', '/api/dispositions', { user_id: teknisiId, amount_limit: 100000 });
    assert.strictEqual(r.status, 400, 'satu teknisi hanya satu disposisi aktif');

    // teknisi dengan disposisi: hanya boleh input kasbon miliknya, dibatasi plafon
    await login('teknisi1', 'teknisi123');
    assert.strictEqual((await req('GET', '/api/auth/me')).data.user.permissions['kasbon.write'], 'disposisi', 'permission kas bon teknisi bergantung disposisi');
    r = await req('GET', '/api/dispositions');
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.data.length, 1);
    assert.strictEqual(r.data[0].is_active, true);
    assert.strictEqual(r.data[0].remaining, 500000);
    r = await req('POST', '/api/kasbon', { project_id: projectId, person: 'Nama Palsu', amount: 300000, date: '2026-01-25', notes: 'Kas bon teknisi' });
    assert.strictEqual(r.status, 201, JSON.stringify(r.data));
    assert.strictEqual(r.data.person, 'Teknisi Satu', 'person dipaksa nama user teknisi');
    assert.strictEqual(r.data.disposition_id, dispId);
    const teknisiKasbonId = r.data.id;
    r = await req('POST', '/api/kasbon', { project_id: projectId, amount: 300000, date: '2026-01-26' });
    assert.strictEqual(r.status, 400, 'melebihi plafon disposisi');
    r = await req('PUT', `/api/kasbon/${kasbonId}`, { project_id: projectId, person: 'Siti Rahma', amount: 1000 });
    assert.strictEqual(r.status, 403, 'teknisi tidak boleh edit kas bon orang lain');
    r = await req('PUT', `/api/kasbon/${teknisiKasbonId}`, { project_id: projectId, person: 'Nama Lain', amount: 450000, date: '2026-01-25' });
    assert.strictEqual(r.status, 200, JSON.stringify(r.data));
    assert.strictEqual(r.data.person, 'Teknisi Satu');
    assert.strictEqual((await req('POST', '/api/purchases', { item: 'X', qty: 1, unit_price: 1 })).status, 403, 'teknisi tidak boleh input modul lain');
    assert.strictEqual((await req('DELETE', `/api/kasbon/${teknisiKasbonId}`)).status, 403);

    // manager cabut disposisi -> teknisi terkunci lagi
    await login('manager1', 'manager123');
    r = await req('PUT', `/api/dispositions/${dispId}`, { status: 'dicabut' });
    assert.strictEqual(r.status, 200, JSON.stringify(r.data));
    assert.strictEqual(r.data.status, 'dicabut');
    await login('teknisi1', 'teknisi123');
    assert.strictEqual((await req('POST', '/api/kasbon', { project_id: projectId, amount: 1000 })).status, 403, 'disposisi dicabut -> teknisi tidak bisa input');
    assert.strictEqual((await req('PUT', `/api/kasbon/${teknisiKasbonId}`, { project_id: projectId, amount: 1000 })).status, 403, 'disposisi dicabut -> teknisi tidak bisa edit');

    // admin hapus disposisi (kasbon tetap ada; disposition_id menjadi NULL)
    await login('admin', 'rahasia123');
    assert.strictEqual((await req('DELETE', `/api/dispositions/${dispId}`)).status, 200);
    r = await req('GET', `/api/kasbon/${teknisiKasbonId}`);
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.data.disposition_id, null, 'hapus disposisi tidak menghapus kas bon');

    // 18. admin hapus project -> project_id di expense jadi null, data tetap ada
    await login('admin', 'rahasia123');
    assert.strictEqual((await req('DELETE', `/api/expenses/${staffExpenseId}`)).status, 200, 'admin boleh hapus data');
    r = await req('DELETE', `/api/projects/${projectId}`);
    assert.strictEqual(r.status, 200);
    r = await req('GET', '/api/expenses');
    assert.ok(r.data.every((e) => e.project_id === null));
    // admin ubah password user lain
    r = await req('PUT', `/api/users/${staffId}`, { name: 'Staff Baru', role: 'staff', password: 'staff456' });
    assert.strictEqual(r.status, 200);
    await login('staff1', 'staff456');

    // 19. logout -> sesi mati
    await login('admin', 'rahasia123');
    assert.strictEqual((await req('POST', '/api/auth/logout')).status, 200);
    assert.strictEqual((await req('GET', '/api/projects')).status, 401);

    // 20. file statis & path traversal
    r = await req('GET', '/index.html');
    assert.strictEqual(r.status, 200);
    r = await req('GET', '/..%2fserver.js');
    assert.notStrictEqual(r.status, 200);

    console.log('SEMUA TEST LULUS (20 grup)');
  } catch (err) {
    console.error('TEST GAGAL:', err);
    console.error('--- server stderr ---\n' + serverErr);
    process.exitCode = 1;
  } finally {
    child.kill();
    fs.rmSync(TMP, { recursive: true, force: true });
    process.exit(process.exitCode || 0);
  }
})();
