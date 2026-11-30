// ColorNote backup importer.
// Format reference (reverse-engineered, community tool olejorgenb/ColorNote-backup-decryptor):
//   cipher  = BouncyCastle "PBEWITHMD5AND128BITAES-CBC-OPENSSL", salt = "ColorNote Fixed Salt", default password "0000"
//             -> OpenSSL EVP_BytesToKey(MD5) key(16)+IV(16), AES-128-CBC/PKCS7.
//   offset  = 0 (old format) or 28 (newer format) bytes of header before the ciphertext.
//   payload = JSON note records glued together with small binary length/separator bytes.
// Because the format is undocumented we try every plausible variant and then scan for JSON objects,
// instead of relying on fixed separator positions.
import { md5 } from './md5.js';
import { uid, textToHTML } from './util.js';

const SALT = new TextEncoder().encode('ColorNote Fixed Salt');

function evpBytesToKey(password, count) {
  const pw = new Uint8Array([...password].map((c) => c.charCodeAt(0) & 0xff)); // PKCS5 (8-bit) password bytes, as BC does
  const out = new Uint8Array(32); let prev = new Uint8Array(0), filled = 0;
  while (filled < 32) {
    let d = md5(new Uint8Array([...prev, ...pw, ...SALT]));
    for (let i = 1; i < count; i++) d = md5(d);
    out.set(d.subarray(0, Math.min(16, 32 - filled)), filled); filled += 16; prev = d;
  }
  return { key: out.slice(0, 16), iv: out.slice(16, 32) };
}

async function aesCbc(keyBytes, iv, data) {
  const key = await crypto.subtle.importKey('raw', keyBytes, 'AES-CBC', false, ['decrypt']);
  return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-CBC', iv }, key, data));
}

// Scan text for top-level {...} objects (string/escape aware) and JSON.parse each.
export function extractJsonObjects(text) {
  const out = [];
  let i = 0;
  while ((i = text.indexOf('{', i)) !== -1) {
    let depth = 0, inStr = false, esc = false, j = i, end = -1;
    for (; j < text.length; j++) {
      const c = text[j];
      if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; continue; }
      if (c === '"') inStr = true;
      else if (c === '{') depth++;
      else if (c === '}') { if (--depth === 0) { end = j; break; } }
    }
    if (end < 0) break;
    try { out.push(JSON.parse(text.slice(i, end + 1))); i = end + 1; } catch { i++; }
  }
  return out;
}

const isNoteRecord = (o) => o && typeof o === 'object' && ('note' in o || 'title' in o) && ('_id' in o || 'created_date' in o || 'modified_date' in o);

export async function decryptColorNoteBackup(buffer, password = '0000') {
  const bytes = new Uint8Array(buffer);
  const offsets = [28, 0, ...Array.from({ length: 65 }, (_, k) => k).filter((k) => k !== 0 && k !== 28)];
  const errors = [];
  for (const count of [1, 20]) {
    const { key, iv } = evpBytesToKey(password, count);
    for (const off of offsets) {
      if ((bytes.length - off) <= 0 || (bytes.length - off) % 16) continue;
      try {
        const pt = await aesCbc(key, iv, bytes.subarray(off));
        const text = new TextDecoder('utf-8', { fatal: false }).decode(pt);
        const recs = extractJsonObjects(text).filter(isNoteRecord);
        if (recs.length) return { records: recs, variant: { offset: off, kdfCount: count } };
      } catch (e) { errors.push(e.message); }
    }
  }
  throw new Error('복호화 실패: 비밀번호가 틀렸거나 지원하지 않는 백업 형식입니다. (기본 비밀번호는 0000)');
}

// ColorNote palette order (assumption based on the app UI order): red, orange, yellow, green, blue, purple, black, gray, white.
// WARPS palette indices are identical by design, so color_index maps 1:1 (clamped).
export function mapRecord(r) {
  const created = Number(r.created_date) || Date.now();
  const modified = Number(r.modified_date) || created;
  const type = Number(r.note_type ?? r.type ?? 0);
  const encrypted = Number(r.encryption ?? r.encrypted ?? 0) > 0;
  const raw = String(r.note ?? '');
  const note = {
    id: uid(), title: String(r.title ?? '').trim(), color: Math.max(0, Math.min(8, Number(r.color_index ?? 2) || 0)),
    createdAt: created, updatedAt: modified, pinned: false, tags: ['ColorNote'], folderId: null,
    archived: Number(r.active_state ?? 0) !== 0, trashedAt: null, source: { app: 'colornote', id: r._id ?? null },
  };
  const rem = Number(r.reminder_date || 0);
  if (rem > 0) note.reminder = { at: rem, allDay: Number(r.reminder_type) === 16, repeat: 'none', done: rem < Date.now() };
  if (encrypted) {
    note.type = 'text';
    note.html = textToHTML('[ColorNote에서 잠긴 노트입니다. ColorNote에서 잠금을 해제한 후 다시 백업/가져오기 하세요.]');
    note.tags.push('잠김-원본');
  } else if (type === 16 || /^\s*\[( |V|v|x|X)\]/m.test(raw) && type !== 0) {
    note.type = 'checklist';
    note.items = raw.split('\n').filter((l) => l.trim()).map((l) => {
      const m = l.match(/^\s*\[( |V|v|x|X)\]\s?(.*)$/);
      return { id: uid(), text: m ? m[2] : l, done: m ? m[1] !== ' ' : false };
    });
  } else {
    note.type = 'text'; note.html = textToHTML(raw);
  }
  if (!note.title) note.title = (raw.split('\n')[0] || '제목 없음').replace(/^\[.\]\s?/, '').slice(0, 60);
  return note;
}

// Plain JSON (output of the community decryptor) or .txt also accepted.
export async function importColorNoteFile(file, password) {
  const buf = await file.arrayBuffer();
  const asText = new TextDecoder('utf-8', { fatal: false }).decode(buf);
  let records = extractJsonObjects(asText).filter(isNoteRecord), variant = { plain: true };
  if (!records.length) ({ records, variant } = await decryptColorNoteBackup(buf, password || '0000'));
  // De-duplicate by ColorNote _id (keep latest modification)
  const byId = new Map();
  for (const r of records) {
    const k = r._id ?? `${r.created_date}-${r.title}`;
    const prev = byId.get(k);
    if (!prev || Number(r.modified_date) > Number(prev.modified_date)) byId.set(k, r);
  }
  return { notes: [...byId.values()].map(mapRecord), variant };
}
