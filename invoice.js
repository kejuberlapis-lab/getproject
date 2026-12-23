'use strict';
// Dokumen faktur per project (HTML A4 siap cetak / simpan PDF).
// Data perusahaan diambil dari environment agar bisa dipakai tanpa ubah kode.

function escHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// Angka -> terbilang bahasa Indonesia (mis. 5000000 -> "Lima juta rupiah")
function terbilang(n) {
  const satuan = ['', 'satu', 'dua', 'tiga', 'empat', 'lima', 'enam', 'tujuh', 'delapan', 'sembilan', 'sepuluh', 'sebelas'];
  function toWords(x) {
    x = Math.floor(Math.abs(x));
    if (x < 12) return satuan[x];
    if (x < 20) return toWords(x - 10) + ' belas';
    if (x < 100) return toWords(Math.floor(x / 10)) + ' puluh ' + toWords(x % 10);
    if (x < 200) return 'seratus ' + toWords(x - 100);
    if (x < 1000) return toWords(Math.floor(x / 100)) + ' ratus ' + toWords(x % 100);
    if (x < 2000) return 'seribu ' + toWords(x - 1000);
    if (x < 1000000) return toWords(Math.floor(x / 1000)) + ' ribu ' + toWords(x % 1000);
    if (x < 1000000000) return toWords(Math.floor(x / 1000000)) + ' juta ' + toWords(x % 1000000);
    if (x < 1000000000000) return toWords(Math.floor(x / 1000000000)) + ' miliar ' + toWords(x % 1000000000);
    if (x < 1000000000000000) return toWords(Math.floor(x / 1000000000000)) + ' triliun ' + toWords(x % 1000000000000);
    return String(x);
  }
  const words = toWords(n).replace(/\s+/g, ' ').trim();
  return (words ? words.charAt(0).toUpperCase() + words.slice(1) : 'Nol') + ' rupiah';
}

function renderInvoice(project, opts = {}) {
  const now = opts.now instanceof Date ? opts.now : new Date();
  const fmt = (v) => 'Rp ' + Math.round(Number(v) || 0).toLocaleString('id-ID').replace(/,/g, '.');
  const fmtDate = (iso) => {
    const d = iso ? new Date(iso + 'T00:00:00') : now;
    if (Number.isNaN(d.getTime())) return '-';
    const bulan = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
    return `${d.getDate()} ${bulan[d.getMonth()]} ${d.getFullYear()}`;
  };
  const year = String(project.letter_date || '').slice(0, 4) || String(now.getFullYear());
  const invoiceNo = `INV/${year}/${String(project.id).padStart(4, '0')}`;
  const subtotal = Number(project.value) || 0;
  // pengaturan dari aplikasi (menu Pengaturan) diutamakan, lalu env, lalu default
  const st = opts.settings || {};
  const pick = (key, envKey, fallback = '') => {
    if (st[key] !== undefined && st[key] !== null && String(st[key]).trim() !== '') return String(st[key]).trim();
    return process.env[envKey] || fallback;
  };
  const taxPercent = Number(pick('tax_percent', 'TAX_PERCENT', '0')) || 0;
  const tax = Math.round((subtotal * taxPercent) / 100);
  const total = subtotal + tax;

  const company = {
    name: pick('company_name', 'COMPANY_NAME', 'MVP'),
    tagline: pick('company_tagline', 'COMPANY_TAGLINE', 'Professional Services'),
    address: pick('company_address', 'COMPANY_ADDRESS'),
    phone: pick('company_phone', 'COMPANY_PHONE'),
    email: pick('company_email', 'COMPANY_EMAIL'),
    npwp: pick('company_npwp', 'COMPANY_NPWP'),
  };
  const bank = {
    name: pick('bank_name', 'BANK_NAME'),
    account: pick('bank_account', 'BANK_ACCOUNT'),
    holder: pick('bank_holder', 'BANK_HOLDER'),
  };
  const terms = pick('payment_terms', 'PAYMENT_TERMS', 'Pembayaran paling lambat 14 hari setelah faktur diterima.');

  const contactLine = [company.phone, company.email].filter(Boolean).join(' · ');
  const bankHtml = (bank.name || bank.account || bank.holder)
    ? `<div><div class="lbl">Pembayaran ke rekening</div>
        <div class="bank">${[bank.name, bank.account].filter(Boolean).map(escHtml).join(' · ')}</div>
        ${bank.holder ? `<div class="small">a.n. ${escHtml(bank.holder)}</div>` : ''}</div>`
    : '<div><div class="lbl">Pembayaran</div><div class="small">Hubungi kami untuk instruksi pembayaran.</div></div>';

  return `<!doctype html>
<html lang="id">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Faktur ${escHtml(invoiceNo)} — ${escHtml(project.name)}</title>
<style>
  :root { --ink:#0f172a; --muted:#64748b; --line:#e2e8f0; --accent:#1d4ed8; }
  * { box-sizing:border-box; }
  html,body { margin:0; padding:0; }
  body { background:#e5e7eb; color:var(--ink); font:13px/1.5 "Helvetica Neue",Arial,system-ui,sans-serif; -webkit-print-color-adjust:exact; print-color-adjust:exact; }
  .sheet { width:210mm; max-width:100%; min-height:297mm; margin:24px auto; background:#fff; padding:18mm 16mm 14mm; box-shadow:0 10px 30px rgba(15,23,42,.18); display:flex; flex-direction:column; }
  .topbar { position:fixed; top:14px; right:16px; display:flex; gap:8px; z-index:5; }
  .topbar button { font:inherit; padding:8px 14px; border:0; border-radius:8px; background:var(--accent); color:#fff; cursor:pointer; }
  .topbar button.ghost { background:#fff; color:var(--ink); border:1px solid var(--line); }
  header { display:flex; justify-content:space-between; gap:24px; align-items:flex-start; padding-bottom:16px; border-bottom:3px solid var(--ink); }
  .brand { display:flex; gap:12px; align-items:flex-start; }
  .logo { width:48px; height:48px; border-radius:10px; background:var(--ink); color:#fff; display:flex; align-items:center; justify-content:center; font-weight:800; font-size:18px; letter-spacing:.5px; flex:none; }
  .brand h1 { margin:0; font-size:21px; letter-spacing:.2px; }
  .brand .tag { color:var(--muted); font-size:12px; margin-top:1px; }
  .brand .meta { color:var(--muted); font-size:11.5px; margin-top:6px; line-height:1.55; }
  .doc { text-align:right; flex:none; }
  .doc .kind { color:var(--muted); font-size:11px; letter-spacing:2px; text-transform:uppercase; }
  .doc .title { font-size:30px; font-weight:800; letter-spacing:6px; margin:0 0 2px; }
  .doc .no { margin-top:8px; font-weight:700; font-size:13px; }
  .parties { display:flex; justify-content:space-between; gap:24px; margin:18px 0 14px; }
  .lbl { font-size:10px; text-transform:uppercase; letter-spacing:1.2px; color:var(--muted); margin-bottom:3px; }
  .billto .name { font-size:15px; font-weight:700; }
  .billto .sub { color:var(--muted); font-size:12px; }
  .facts { display:grid; grid-template-columns:auto auto; gap:3px 18px; font-size:12px; }
  .facts .k { color:var(--muted); }
  .facts .v { font-weight:600; text-align:right; }
  table.items { width:100%; border-collapse:collapse; margin-top:10px; }
  table.items th { background:var(--ink); color:#fff; text-align:left; font-size:10.5px; text-transform:uppercase; letter-spacing:.8px; padding:8px 10px; }
  table.items th.r, table.items td.r { text-align:right; }
  table.items th.c, table.items td.c { text-align:center; }
  table.items td { padding:11px 10px; border-bottom:1px solid var(--line); vertical-align:top; }
  .item-title { font-weight:700; }
  .item-sub { color:var(--muted); font-size:11.5px; margin-top:2px; }
  .sum { display:flex; justify-content:flex-end; margin-top:12px; }
  .sum table { border-collapse:collapse; min-width:260px; }
  .sum td { padding:6px 4px 6px 24px; }
  .sum td.r { text-align:right; font-weight:600; white-space:nowrap; }
  .sum .grand td { border-top:2px solid var(--ink); padding-top:10px; font-size:15px; font-weight:800; }
  .words { margin-top:12px; padding:9px 12px; background:#f8fafc; border:1px solid var(--line); border-radius:6px; font-style:italic; font-size:12.5px; }
  .words b { font-style:normal; }
  .foot { display:flex; justify-content:space-between; gap:24px; margin-top:22px; }
  .foot .terms { max-width:55%; font-size:11.5px; color:var(--muted); }
  .foot .bank { font-weight:700; font-size:13px; }
  .sign { text-align:center; min-width:190px; }
  .sign .space { height:56px; }
  .sign .line { border-top:1px solid var(--ink); padding-top:5px; font-weight:700; }
  .sign .role { color:var(--muted); font-size:11px; }
  .small { font-size:11.5px; color:var(--muted); }
  .pagefoot { margin-top:auto; padding-top:14px; border-top:1px solid var(--line); display:flex; justify-content:space-between; color:var(--muted); font-size:10.5px; }
  @media screen and (max-width:640px) {
    .sheet { margin:0 auto; padding:14px; min-height:0; }
    .topbar { position:static; justify-content:flex-end; padding:10px 12px 0; }
    .parties, .foot { flex-direction:column; gap:14px; }
    .facts { grid-template-columns:auto minmax(0,1fr); }
    .foot .terms { max-width:100%; }
    .sum table { min-width:0; width:100%; }
  }
  @media print {
    body { background:#fff; }
    .sheet { margin:0; box-shadow:none; width:auto; min-height:0; padding:14mm 13mm 10mm; }
    .topbar { display:none; }
    @page { size:A4; margin:0; }
  }
</style>
</head>
<body>
<div class="topbar">
  <button type="button" onclick="window.print()">Cetak / Simpan PDF</button>
  <button type="button" class="ghost" onclick="window.close()">Tutup</button>
</div>
<div class="sheet">
  <header>
    <div class="brand">
      <div class="logo">${escHtml(company.name.slice(0, 3).toUpperCase())}</div>
      <div>
        <h1>${escHtml(company.name)}</h1>
        <div class="tag">${escHtml(company.tagline)}</div>
        <div class="meta">
          ${company.address ? escHtml(company.address) + '<br>' : ''}
          ${contactLine ? escHtml(contactLine) + '<br>' : ''}
          ${company.npwp ? 'NPWP: ' + escHtml(company.npwp) : ''}
        </div>
      </div>
    </div>
    <div class="doc">
      <div class="kind">Dokumen Tagihan</div>
      <div class="title">FAKTUR</div>
      <div class="no">${escHtml(invoiceNo)}</div>
    </div>
  </header>

  <div class="parties">
    <div class="billto">
      <div class="lbl">Ditagihkan kepada</div>
      <div class="name">${escHtml(project.client || 'Pelanggan')}</div>
      <div class="sub">${escHtml(project.name)}</div>
    </div>
    <div class="facts">
      <div class="k">Tanggal Faktur</div><div class="v">${fmtDate()}</div>
      <div class="k">No. PO / Penawaran</div><div class="v">${escHtml(project.po_no || '-')}</div>
      <div class="k">Tanggal PO</div><div class="v">${project.letter_date ? fmtDate(project.letter_date) : '-'}</div>
      <div class="k">No. Registrasi</div><div class="v">${escHtml(project.reg_no || '-')}</div>
    </div>
  </div>

  <table class="items">
    <thead>
      <tr><th class="c" style="width:34px">No</th><th>Deskripsi</th><th class="c" style="width:56px">Qty</th><th class="r" style="width:120px">Harga Satuan</th><th class="r" style="width:120px">Jumlah</th></tr>
    </thead>
    <tbody>
      <tr>
        <td class="c">1</td>
        <td>
          <div class="item-title">Jasa ${escHtml(project.name)}</div>
          <div class="item-sub">Sesuai penawaran ${escHtml(project.po_no || project.reg_no || '')}</div>
        </td>
        <td class="c">1</td>
        <td class="r">${fmt(subtotal)}</td>
        <td class="r">${fmt(subtotal)}</td>
      </tr>
    </tbody>
  </table>

  <div class="sum">
    <table>
      <tr><td>Subtotal</td><td class="r">${fmt(subtotal)}</td></tr>
      ${taxPercent > 0 ? `<tr><td>PPN ${taxPercent}%</td><td class="r">${fmt(tax)}</td></tr>` : ''}
      <tr class="grand"><td>Total Tagihan</td><td class="r">${fmt(total)}</td></tr>
    </table>
  </div>

  <div class="words">Terbilang: <b>${escHtml(terbilang(total))}</b></div>

  <div class="foot">
    <div class="terms">
      ${bankHtml}
      <div style="margin-top:8px"><div class="lbl">Ketentuan</div>${escHtml(terms)}</div>
    </div>
    <div class="sign">
      <div>Hormat kami,</div>
      <div class="space"></div>
      <div class="line">${escHtml(company.name)}</div>
      <div class="role">Bagian Keuangan</div>
    </div>
  </div>

  <div class="pagefoot">
    <span>Terima kasih atas kepercayaan Anda.</span>
    <span>${escHtml(invoiceNo)} · ${escHtml(project.reg_no || '')}</span>
  </div>
</div>
</body>
</html>`;
}

module.exports = { renderInvoice, terbilang };
