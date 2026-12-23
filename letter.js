'use strict';
// Pembaca berkas surat penawaran: ekstrak teks (PDF/DOCX/TXT/MD/CSV) lalu ambil field penting.
const zlib = require('node:zlib');
const path = require('node:path');

const SUPPORTED_EXTS = ['.pdf', '.docx', '.txt', '.md', '.csv'];

async function extractText(filename, buffer) {
  const ext = path.extname(String(filename || '')).toLowerCase();
  if (!SUPPORTED_EXTS.includes(ext)) {
    throw new Error(`Format ${ext || '(tanpa ekstensi)'} tidak didukung. Gunakan PDF, DOCX, TXT, MD, atau CSV.`);
  }
  if (ext === '.pdf') {
    const pdfParse = require('pdf-parse');
    const data = await pdfParse(buffer);
    return data.text || '';
  }
  if (ext === '.docx') return extractDocxText(buffer);
  return buffer.toString('utf8');
}

function unzipEntry(buffer, wantedName) {
  const EOCD = 0x06054b50;
  let eocd = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 65557); i--) {
    if (buffer.readUInt32LE(i) === EOCD) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('Berkas DOCX tidak valid');
  const cdCount = buffer.readUInt16LE(eocd + 10);
  let off = buffer.readUInt32LE(eocd + 16);
  for (let i = 0; i < cdCount; i++) {
    if (off + 46 > buffer.length || buffer.readUInt32LE(off) !== 0x02014b50) break;
    const method = buffer.readUInt16LE(off + 10);
    const compSize = buffer.readUInt32LE(off + 20);
    const nameLen = buffer.readUInt16LE(off + 28);
    const extraLen = buffer.readUInt16LE(off + 30);
    const commentLen = buffer.readUInt16LE(off + 32);
    const localOffset = buffer.readUInt32LE(off + 42);
    const name = buffer.toString('utf8', off + 46, off + 46 + nameLen);
    if (name === wantedName) {
      const lnameLen = buffer.readUInt16LE(localOffset + 26);
      const lextraLen = buffer.readUInt16LE(localOffset + 28);
      const start = localOffset + 30 + lnameLen + lextraLen;
      const comp = buffer.subarray(start, start + compSize);
      if (method === 0) return comp;
      if (method === 8) return zlib.inflateRawSync(comp);
      throw new Error('Metode kompresi DOCX tidak didukung');
    }
    off += 46 + nameLen + extraLen + commentLen;
  }
  return null;
}

function extractDocxText(buffer) {
  const xml = unzipEntry(buffer, 'word/document.xml');
  if (!xml) throw new Error('Isi dokumen DOCX tidak ditemukan');
  let text = xml.toString('utf8');
  text = text
    .replace(/<w:tab\/>/g, '\t')
    .replace(/<w:br[^>]*\/>/g, '\n')
    .replace(/<\/w:p>/g, '\n')
    .replace(/<[^>]+>/g, '');
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

const BULAN = ['jan', 'feb', 'mar', 'apr', 'mei', 'jun', 'jul', 'agu', 'sep', 'okt', 'nov', 'des'];

function parseIndonesianDate(raw) {
  const s = String(raw || '').toLowerCase().replace(/\s+/g, ' ').trim();
  const pad = (n) => String(n).padStart(2, '0');
  let m = s.match(/(\d{1,2})\s+([a-z]+)\s+(\d{4})/);
  if (m) {
    const idx = BULAN.findIndex((b) => m[2].startsWith(b) || (b === 'agu' && m[2].startsWith('ags')) || (b === 'okt' && m[2].startsWith('oct')) || (b === 'des' && m[2].startsWith('dec')));
    if (idx >= 0) return `${m[3]}-${pad(idx + 1)}-${pad(Number(m[1]))}`;
  }
  m = s.match(/(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (m) return `${m[1]}-${pad(Number(m[2]))}-${pad(Number(m[3]))}`;
  m = s.match(/(\d{1,2})[-/](\d{1,2})[-/](\d{4})/);
  if (m) return `${m[3]}-${pad(Number(m[2]))}-${pad(Number(m[1]))}`;
  return '';
}

function parseMoney(raw) {
  const s = String(raw || '').replace(/rp\.?/i, '').trim();
  const m = s.match(/\d[\d.,]*/);
  if (!m) return null;
  let num = m[0].replace(/[.,]+$/, '');
  if (num.includes(',')) num = num.replace(/\./g, '').replace(',', '.');
  else if (/^\d{1,3}(\.\d{3})+$/.test(num)) num = num.replace(/\./g, '');
  const n = Number(num);
  return Number.isFinite(n) ? n : null;
}

function parseLetterFields(text) {
  const lines = String(text || '')
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean);

  const find = (re) => {
    for (const line of lines) {
      const m = line.match(re);
      if (m && m[1] && m[1].trim()) return m[1].trim();
    }
    return '';
  };

  const out = { reg_no: '', nomor: '', tanggal: '', perihal: '', klien: '', nilai: null };

  out.reg_no = find(/^(?:nomor|no\.?|kode)\s*registrasi(?:\s*project)?\s*[:.]\s*(.+)$/i);

  out.nomor = find(/^(?:nomor|no\.?)\s*(?:po|penawaran|surat penawaran)\s*[:.]\s*(.+)$/i)
    || find(/^(?:nomor|no\.?|nomor surat|no\.?\s*surat|ref(?:erensi)?)\s*[:.]\s*(.+)$/i)
    || find(/^(?:nomor|no\.?|nomor surat)\s+(.+)$/i);
  if (!out.nomor) {
    const m = lines.join('\n').match(/\b\d{1,4}\s*\/\s*[A-Za-z0-9.\-]+\s*\/\s*[A-Za-z0-9.\-\/]+/);
    if (m) out.nomor = m[0].replace(/\s+/g, '');
  }

  out.tanggal = parseIndonesianDate(
    find(/^(?:tanggal|tgl\.?|tanggal surat)\s*[:.]\s*(.+)$/i) || find(/^(?:tanggal|tgl\.?)\s+(.+)$/i)
  );

  out.perihal = find(/^(?:perihal|hal)\s*[:.]\s*(.+)$/i) || find(/^(?:perihal|hal)\s+(.+)$/i);

  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (!/^(kepada|yth\.?|kepada yth\.?)/i.test(l)) continue;
    const rest = l.replace(/^(kepada\s*yth\.?|kepada|yth\.?)\s*[:.]?\s*/i, '').trim();
    if (rest) {
      out.klien = rest;
      break;
    }
    const next = lines[i + 1];
    if (next && !/^(di\s|di$|kepada|yth)/i.test(next)) {
      out.klien = next;
      break;
    }
  }

  const rpLine = lines.find((l) => /total/i.test(l) && /rp\.?\s*\d/i.test(l)) || lines.find((l) => /rp\.?\s*\d/i.test(l));
  if (rpLine) {
    const m = rpLine.match(/rp\.?\s*[\d.,]+/i);
    out.nilai = parseMoney(m ? m[0] : rpLine);
  }

  return out;
}

module.exports = { SUPPORTED_EXTS, extractText, parseLetterFields, parseIndonesianDate, parseMoney };
