// Shared helpers
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') for (const [sk, sv] of Object.entries(v)) { if (sk.startsWith('--')) el.style.setProperty(sk, sv); else el.style[sk] = sv; }
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'html') el.innerHTML = v;
    else if (k in el && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

export const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
export const escapeHTML = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const pad2 = (n) => String(n).padStart(2, '0');
export const ymd = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
export const parseYmd = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const WD = ['일', '월', '화', '수', '목', '금', '토'];
export function fmtDate(ts, withTime = true) {
  if (!ts) return '';
  const d = new Date(ts);
  const s = `${d.getFullYear()}.${pad2(d.getMonth() + 1)}.${pad2(d.getDate())}(${WD[d.getDay()]})`;
  return withTime ? `${s} ${pad2(d.getHours())}:${pad2(d.getMinutes())}` : s;
}
export function fmtRelative(ts) {
  const diff = Date.now() - ts;
  if (diff < 60e3) return '방금';
  if (diff < 3600e3) return `${Math.floor(diff / 60e3)}분 전`;
  if (diff < 86400e3) return `${Math.floor(diff / 3600e3)}시간 전`;
  if (diff < 7 * 86400e3) return `${Math.floor(diff / 86400e3)}일 전`;
  return fmtDate(ts, false);
}
export const weekdayKo = (d) => WD[d.getDay()];

export function debounce(fn, ms) {
  let t = null; const f = (...a) => { clearTimeout(t); t = setTimeout(() => { t = null; fn(...a); }, ms); };
  f.flush = (...a) => { clearTimeout(t); t = null; return fn(...a); };
  f.cancel = () => { clearTimeout(t); t = null; };
  f.pending = () => t != null;
  return f;
}

export const b64 = {
  enc(bytes) { let s = ''; const b = new Uint8Array(bytes); for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000)); return btoa(s); },
  dec(str) { const s = atob(str); const b = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i); return b; },
};

// --- HTML sanitizer (allowlist). Everything rendered from storage/sync/paste goes through this.
const ALLOWED_TAGS = new Set(['B', 'STRONG', 'I', 'EM', 'U', 'S', 'STRIKE', 'DEL', 'SUB', 'SUP', 'MARK', 'SPAN', 'FONT', 'P', 'DIV', 'BR', 'HR',
  'H1', 'H2', 'H3', 'H4', 'UL', 'OL', 'LI', 'BLOCKQUOTE', 'PRE', 'CODE', 'A', 'IMG', 'TABLE', 'THEAD', 'TBODY', 'TR', 'TD', 'TH', 'LABEL', 'INPUT', 'FIGURE', 'FIGCAPTION']);
const ALLOWED_ATTR = new Set(['style', 'href', 'src', 'alt', 'color', 'size', 'face', 'class', 'data-sketch', 'data-w', 'data-tex', 'type', 'checked', 'colspan', 'rowspan', 'contenteditable', 'title']);
const SAFE_STYLE = /^(color|background-color|background|text-decoration(-line|-style|-color|-thickness)?|text-underline-offset|font-(weight|style|size|family)|text-align|width|max-width|margin-left|padding-left|line-height|letter-spacing|border-radius)$/i;
export function sanitizeHTML(html) {
  const doc = new DOMParser().parseFromString(`<body>${html || ''}</body>`, 'text/html');
  const walk = (node) => {
    for (const child of [...node.childNodes]) {
      if (child.nodeType === 8) { child.remove(); continue; }
      if (child.nodeType !== 1) continue;
      if (!ALLOWED_TAGS.has(child.tagName)) {
        if (['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'SVG', 'MATH', 'TEMPLATE', 'LINK', 'META'].includes(child.tagName)) { child.remove(); continue; }
        walk(child); child.replaceWith(...child.childNodes); continue;
      }
      for (const a of [...child.attributes]) {
        const n = a.name.toLowerCase();
        if (!ALLOWED_ATTR.has(n)) { child.removeAttribute(a.name); continue; }
        if ((n === 'href' || n === 'src')) {
          const v = a.value.trim();
          const ok = n === 'src' ? /^(data:image\/(png|jpe?g|gif|webp);|blob:|https:)/i.test(v) : /^(https?:|mailto:|tel:|#)/i.test(v);
          if (!ok) child.removeAttribute(a.name);
        }
        if (n === 'style') {
          const kept = a.value.split(';').map((d) => d.trim()).filter((d) => {
            const [p, ...rest] = d.split(':'); const val = rest.join(':');
            return p && SAFE_STYLE.test(p.trim()) && !/url\(|expression|javascript:/i.test(val);
          });
          if (kept.length) child.setAttribute('style', kept.join('; ')); else child.removeAttribute('style');
        }
      }
      if (child.tagName === 'INPUT' && child.getAttribute('type') !== 'checkbox') { child.remove(); continue; }
      if (child.tagName === 'A') { child.setAttribute('target', '_blank'); child.setAttribute('rel', 'noopener noreferrer'); }
      walk(child);
    }
  };
  walk(doc.body);
  return doc.body.innerHTML;
}

export function htmlToText(html) {
  const d = new DOMParser().parseFromString(`<body>${(html || '').replace(/<(br|\/p|\/div|\/li|\/h\d)>/gi, '$&\n')}</body>`, 'text/html');
  return (d.body.textContent || '').replace(/\n{3,}/g, '\n\n').trim();
}
export const textToHTML = (t) => escapeHTML(t || '').split('\n').map((l) => `<div>${l || '<br>'}</div>`).join('');

export function readFileAs(file, how = 'dataURL') {
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(r.result); r.onerror = () => rej(r.error);
    if (how === 'dataURL') r.readAsDataURL(file); else if (how === 'text') r.readAsText(file); else r.readAsArrayBuffer(file);
  });
}

// Downscale large photos before storing (keeps sync payloads reasonable)
export async function compressImage(file, maxSide = 2000, quality = 0.85) {
  const url = await readFileAs(file);
  if (/gif|svg/i.test(file.type)) return url;
  const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
  const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
  if (scale === 1 && file.size < 900_000) return url;
  const c = document.createElement('canvas');
  c.width = Math.round(img.naturalWidth * scale); c.height = Math.round(img.naturalHeight * scale);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return c.toDataURL(file.type === 'image/png' ? 'image/png' : 'image/jpeg', quality);
}

export async function download(name, data, type = 'application/octet-stream') {
  const blob = data instanceof Blob ? data : new Blob([data], { type });
  const { saveFile } = await import('./platform.js');
  try { await saveFile(name, blob); } catch (e) { if (!/cancel/i.test(String(e?.message))) toast('저장 실패: ' + (e?.message || e)); }
}

let toastTimer;
export function toast(msg, ms = 2200, action = null) {
  let t = $('#toast');
  if (!t) { t = h('div', { id: 'toast', role: 'status' }); document.body.append(t); }
  t.textContent = msg; t.classList.add('show'); t.classList.toggle('has-action', !!action);
  if (action) t.append(h('button', { class: 'toast-act', onclick: () => { t.classList.remove('show'); action.onClick(); } }, action.label));
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), action ? Math.max(ms, 5000) : ms);
}
