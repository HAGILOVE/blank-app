// Generic UI: modal dialogs, popover menus, image viewer with pinch/wheel zoom
import { h, $, download } from './util.js';

export function modal({ title, body, buttons = [{ label: '닫기', value: null }], wide = false, full = false, onOpen }) {
  return new Promise((resolve) => {
    const prevFocus = document.activeElement;
    const close = (v) => { wrap.classList.remove('open'); setTimeout(() => wrap.remove(), 160); document.removeEventListener('keydown', onKey); prevFocus?.focus?.(); resolve(v); };
    const onKey = (e) => { if (e.key === 'Escape' && [...document.querySelectorAll('.modal-wrap')].pop() === wrap) { e.stopImmediatePropagation(); close(null); } };
    const foot = h('div', { class: 'modal-foot' }, buttons.map((b) => h('button', {
      class: `btn ${b.primary ? 'primary' : ''} ${b.danger ? 'danger' : ''}`,
      onclick: async () => { if (b.validate && !(await b.validate())) return; close(typeof b.value === 'function' ? b.value() : b.value); },
    }, b.label)));
    const box = h('div', { class: `modal ${wide ? 'wide' : ''} ${full ? 'full' : ''}`, role: 'dialog', 'aria-modal': 'true', 'aria-label': title || '' },
      title ? h('div', { class: 'modal-head' }, h('h2', {}, title), h('button', { class: 'icon-btn', 'aria-label': '닫기', onclick: () => close(null) }, '✕')) : null,
      h('div', { class: 'modal-body' }, body), buttons.length ? foot : null);
    const wrap = h('div', { class: 'modal-wrap', onpointerdown: (e) => { if (e.target === wrap) close(null); } }, box);
    document.body.append(wrap); document.addEventListener('keydown', onKey);
    requestAnimationFrame(() => { wrap.classList.add('open'); (box.querySelector('[autofocus]') || box.querySelector('input,textarea,select'))?.focus(); });
    onOpen?.({ close, box });
  });
}

export async function confirmDialog(msg, { okLabel = '확인', danger = false } = {}) {
  return modal({ title: '확인', body: h('p', {}, msg), buttons: [{ label: '취소', value: false }, { label: okLabel, value: true, primary: !danger, danger }] });
}

export async function passwordDialog({ title = '비밀번호 입력', message = '', confirm = false, hint = '', verify } = {}) {
  const pw = h('input', { type: 'password', class: 'input', autocomplete: 'current-password', placeholder: '비밀번호', autofocus: true });
  const pw2 = confirm ? h('input', { type: 'password', class: 'input', autocomplete: 'new-password', placeholder: '비밀번호 확인' }) : null;
  const hintIn = confirm ? h('input', { class: 'input', placeholder: '비밀번호 힌트 (선택, 노출됨)' }) : null;
  const err = h('div', { class: 'error-text' });
  const body = h('form', { class: 'stack', onsubmit: (e) => { e.preventDefault(); box?.querySelector('.btn.primary')?.click(); } },
    message ? h('p', { class: 'muted' }, message) : null, hint ? h('p', { class: 'muted small' }, `힌트: ${hint}`) : null, pw, pw2, hintIn, err);
  let box;
  return modal({
    title, body, onOpen: ({ box: b }) => { box = b; },
    buttons: [{ label: '취소', value: null }, {
      label: '확인', primary: true,
      validate: async () => {
        if (!pw.value) { err.textContent = '비밀번호를 입력하세요.'; return false; }
        if (confirm && pw.value.length < 4) { err.textContent = '4자 이상 입력하세요.'; return false; }
        if (confirm && pw.value !== pw2.value) { err.textContent = '비밀번호가 일치하지 않습니다.'; return false; }
        if (verify) { err.textContent = '확인 중…'; const ok = await verify(pw.value); if (!ok) { err.textContent = '비밀번호가 올바르지 않습니다.'; pw.select(); return false; } }
        return true;
      },
      value: () => (confirm ? { password: pw.value, hint: hintIn.value } : pw.value),
    }],
  });
}

// Popover menu anchored to a button. items: [{label, icon, onClick, danger, checked, sep}]
export function popMenu(anchor, items) {
  $('.pop-menu')?.remove();
  const menu = h('div', { class: 'pop-menu', role: 'menu' }, items.filter(Boolean).map((it) => it.sep ? h('div', { class: 'sep' }) : it.el ? it.el :
    h('button', { class: `pop-item ${it.danger ? 'danger' : ''}`, role: 'menuitem', onclick: () => { menu.remove(); it.onClick?.(); } },
      h('span', { class: 'pi-icon' }, it.checked ? '✓' : (it.icon || '')), h('span', {}, it.label))));
  document.body.append(menu);
  const r = anchor.getBoundingClientRect(); const mw = menu.offsetWidth, mh = menu.offsetHeight;
  menu.style.left = Math.max(8, Math.min(window.innerWidth - mw - 8, r.right - mw)) + 'px';
  menu.style.top = (r.bottom + mh + 8 > window.innerHeight ? Math.max(8, r.top - mh - 4) : r.bottom + 4) + 'px';
  setTimeout(() => {
    const off = (e) => { if (!menu.contains(e.target)) { menu.remove(); document.removeEventListener('pointerdown', off, true); } };
    document.addEventListener('pointerdown', off, true);
  });
  return menu;
}

// Full-screen image viewer: pinch, ctrl/wheel, double-tap, buttons, rotate, download
export function openImageViewer(src, { name = 'image.png', onOCR = null } = {}) {
  let s = 1, x = 0, y = 0, rot = 0; const ptrs = new Map(); let pinch = null, drag = null, lastTap = 0;
  const img = h('img', { src, class: 'iv-img', draggable: false, alt: '' });
  const label = h('span', { class: 'iv-zoom' }, '100%');
  const apply = () => { img.style.transform = `translate(${x}px, ${y}px) scale(${s}) rotate(${rot}deg)`; label.textContent = Math.round(s * 100) + '%'; };
  const zoomAt = (f, cx = 0, cy = 0) => { const s2 = Math.min(12, Math.max(0.2, s * f)); const k = s2 / s; x = cx - (cx - x) * k; y = cy - (cy - y) * k; s = s2; apply(); };
  const stage = h('div', { class: 'iv-stage' }, img);
  const center = (e) => { const r = stage.getBoundingClientRect(); return [e.clientX - r.left - r.width / 2, e.clientY - r.top - r.height / 2]; };
  stage.addEventListener('wheel', (e) => { e.preventDefault(); zoomAt(Math.exp(-e.deltaY * 0.0025), ...center(e)); }, { passive: false });
  stage.addEventListener('pointerdown', (e) => {
    stage.setPointerCapture(e.pointerId); ptrs.set(e.pointerId, [e.clientX, e.clientY]);
    if (ptrs.size === 2) { const [a, b] = [...ptrs.values()]; pinch = { d: Math.hypot(a[0] - b[0], a[1] - b[1]), s, x, y, c: center({ clientX: (a[0] + b[0]) / 2, clientY: (a[1] + b[1]) / 2 }) }; drag = null; }
    else { drag = { sx: e.clientX, sy: e.clientY, x, y }; const now = Date.now(); if (now - lastTap < 300) { if (s > 1.05) { s = 1; x = y = 0; apply(); } else zoomAt(2.5, ...center(e)); } lastTap = now; }
  });
  stage.addEventListener('pointermove', (e) => {
    if (!ptrs.has(e.pointerId)) return; ptrs.set(e.pointerId, [e.clientX, e.clientY]);
    if (pinch && ptrs.size >= 2) { const [a, b] = [...ptrs.values()]; const d = Math.hypot(a[0] - b[0], a[1] - b[1]); const s2 = Math.min(12, Math.max(0.2, pinch.s * d / pinch.d)); const k = s2 / pinch.s; s = s2; x = pinch.c[0] - (pinch.c[0] - pinch.x) * k; y = pinch.c[1] - (pinch.c[1] - pinch.y) * k; apply(); }
    else if (drag) { x = drag.x + e.clientX - drag.sx; y = drag.y + e.clientY - drag.sy; apply(); }
  });
  const end = (e) => { ptrs.delete(e.pointerId); if (ptrs.size < 2) pinch = null; if (!ptrs.size) drag = null; };
  stage.addEventListener('pointerup', end); stage.addEventListener('pointercancel', end);
  const close = () => { wrap.remove(); document.removeEventListener('keydown', key); };
  const key = (e) => { if (e.key === 'Escape') close(); if (e.key === '+' || e.key === '=') zoomAt(1.25); if (e.key === '-') zoomAt(0.8); if (e.key === '0') { s = 1; x = y = 0; apply(); } };
  document.addEventListener('keydown', key);
  const btn = (t, l, f) => h('button', { class: 'icon-btn light', title: l, 'aria-label': l, onclick: f }, t);
  const wrap = h('div', { class: 'image-viewer' }, stage, h('div', { class: 'iv-bar' },
    btn('－', '축소', () => zoomAt(0.8)), label, btn('＋', '확대', () => zoomAt(1.25)), btn('⤢', '맞춤', () => { s = 1; x = y = 0; apply(); }),
    btn('⟳', '회전', () => { rot = (rot + 90) % 360; apply(); }),
    onOCR ? h('button', { class: 'btn small iv-ocr', onclick: () => { close(); onOCR(); } }, '🔤 텍스트 가져오기') : null,
    btn('⬇', '저장', async () => { try { download(name, await (await fetch(src)).blob()); } catch { /* ignore */ } }), btn('✕', '닫기', close)));
  document.body.append(wrap); apply();
}
