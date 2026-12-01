// Rich-text editor (contentEditable) with font color, highlight, underline styles, font, size, lists,
// inline checkboxes, date/time stamps, images, embedded handwriting, voice dictation.
import { h, sanitizeHTML, fmtDate, toast } from './util.js';
import { popMenu } from './ui.js';
import { renderMath } from './recognize.js';
import { readClipboard } from './platform.js';

export const TEXT_COLORS = ['#111827', '#6b7280', '#dc2626', '#ea580c', '#ca8a04', '#16a34a', '#0891b2', '#2563eb', '#7c3aed', '#db2777', '#ffffff'];
export const HILITE_COLORS = ['#fef08a', '#bbf7d0', '#bae6fd', '#fbcfe8', '#fed7aa', '#ddd6fe', '#e5e7eb', 'transparent'];
const FONTS = [['기본', 'inherit'], ['고딕', "'Noto Sans KR', sans-serif"], ['명조', "'Nanum Myeongjo', serif"], ['손글씨', "'Nanum Pen Script', cursive"], ['둥근', "'Gowun Dodum', sans-serif"], ['코드', 'ui-monospace, monospace']];

export function createRichEditor(host, html, { onChange, onPickImage, onSketch, onImageOpen, onEditSketch, onMath, onImageOCR, onHandInput, placeholder = '내용을 입력하세요…' }) {
  const area = h('div', { class: 'rich-area', contenteditable: 'true', spellcheck: 'true', 'data-placeholder': placeholder, role: 'textbox', 'aria-multiline': 'true' });
  area.innerHTML = sanitizeHTML(html || '');
  let savedRange = null;
  const saveSel = () => { const s = getSelection(); if (s.rangeCount && area.contains(s.anchorNode)) savedRange = s.getRangeAt(0).cloneRange(); };
  const restoreSel = () => {
    area.focus({ preventScroll: true }); const s = getSelection();
    if (savedRange && area.contains(savedRange.startContainer)) { s.removeAllRanges(); s.addRange(savedRange); }
    else { const r = document.createRange(); r.selectNodeContents(area); r.collapse(false); s.removeAllRanges(); s.addRange(r); }
  };
  document.addEventListener('selectionchange', saveSel);
  const changed = () => { updateState(); onChange?.(); };
  const exec = (cmd, val = null) => { restoreSel(); document.execCommand('styleWithCSS', false, cmd !== 'fontSize' && cmd !== 'fontName'); document.execCommand(cmd, false, val); saveSel(); changed(); };

  function wrapSelection(style) {
    restoreSel(); const s = getSelection(); if (!s.rangeCount || s.isCollapsed) { toast('먼저 글자를 선택하세요'); return; }
    const r = s.getRangeAt(0); const span = document.createElement('span'); Object.assign(span.style, style);
    span.append(r.extractContents()); r.insertNode(span);
    s.removeAllRanges(); const nr = document.createRange(); nr.selectNodeContents(span); s.addRange(nr); saveSel(); changed();
  }
  function insertHTML(htmlStr) { restoreSel(); document.execCommand('insertHTML', false, htmlStr); saveSel(); changed(); if (htmlStr.includes('math-tex')) renderAllMath(); }
  const escTex = (t) => t.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  function insertMath(tex) {
    if (!tex) return;
    insertHTML(`<span class="math-tex" contenteditable="false" data-tex="${escTex(tex)}">$${escTex(tex)}$</span>&nbsp;`);
    renderAllMath();
  }
  function renderAllMath() { area.querySelectorAll('.math-tex').forEach((el) => { if (!el.dataset.rendered) { el.dataset.rendered = '1'; renderMath(el, el.dataset.tex).catch(() => { el.textContent = `$${el.dataset.tex}$`; }); } }); }

  // ---- toolbar ----
  const B = (icon, title, fn, cls = '') => h('button', { type: 'button', class: `tb-btn ${cls}`, title, 'aria-label': title, onmousedown: (e) => e.preventDefault(), onclick: fn }, icon);
  const swatches = (colors, fn, extra, close = true) => h('div', { class: 'swatch-grid' }, colors.map((c) => h('button', { class: `swatch ${c === 'transparent' ? 'none' : ''}`, style: { background: c === 'currentColor' ? 'var(--text)' : c }, title: c === 'transparent' ? '없음' : c, onclick: (ev) => { if (close) document.querySelector('.pop-menu')?.remove(); else { ev.currentTarget.parentNode.querySelectorAll('.swatch').forEach((b) => b.classList.remove('sel')); ev.currentTarget.classList.add('sel'); } fn(c); } })), extra);
  const customColor = (fn) => { const i = h('input', { type: 'color', class: 'color-input', title: '사용자 색', onchange: () => { document.querySelector('.pop-menu')?.remove(); fn(i.value); } }); return i; };

  const fontColorBtn = B(h('span', { class: 'fc-ico' }, 'A'), '글씨 색', (e) => popMenu(e.currentTarget, [{ el: h('div', { class: 'pop-pad' }, h('div', { class: 'pop-title' }, '글씨 색'), swatches(TEXT_COLORS, (c) => { exec('foreColor', c); fontColorBtn.style.setProperty('--fc', c); }, customColor((c) => exec('foreColor', c)))) }]));
  const hiliteBtn = B(h('span', { class: 'hl-ico' }, '🖍'), '형광펜 강조', (e) => popMenu(e.currentTarget, [{ el: h('div', { class: 'pop-pad' }, h('div', { class: 'pop-title' }, '강조(형광펜)'), swatches(HILITE_COLORS, (c) => exec('hiliteColor', c), customColor((c) => exec('hiliteColor', c)))) }]));
  const underlineMenu = (e) => {
    const styles = [['실선', 'solid'], ['이중선', 'double'], ['물결', 'wavy'], ['점선', 'dotted'], ['파선', 'dashed']];
    let color = 'currentColor';
    popMenu(e.currentTarget, [
      { el: h('div', { class: 'pop-pad' }, h('div', { class: 'pop-title' }, '밑줄 색'), swatches(['currentColor', '#dc2626', '#2563eb', '#16a34a', '#ca8a04', '#7c3aed'], (c) => { color = c; }, null, false)) },
      ...styles.map(([l, st]) => ({ label: l, icon: h('span', { style: { textDecoration: `underline ${st}`, textUnderlineOffset: '3px' } }, 'Ab'), onClick: () => wrapSelection({ textDecorationLine: 'underline', textDecorationStyle: st, textDecorationColor: color, textUnderlineOffset: '3px' }) })),
      { label: '굵은 강조 밑줄', icon: '▁', onClick: () => wrapSelection({ textDecorationLine: 'underline', textDecorationThickness: '0.35em', textDecorationColor: '#fde04788', textUnderlineOffset: '-0.15em' }) },
      { sep: true }, { label: '밑줄 제거', icon: '⌫', onClick: () => wrapSelection({ textDecorationLine: 'none' }) },
    ]);
  };
  const sizeMenu = (e) => popMenu(e.currentTarget, [['아주 작게', 1], ['작게', 2], ['보통', 3], ['크게', 4], ['더 크게', 5], ['제목급', 6], ['최대', 7]].map(([l, v]) => ({ label: l, onClick: () => exec('fontSize', v) })));
  const fontMenu = (e) => popMenu(e.currentTarget, FONTS.map(([l, f]) => ({ label: h('span', { style: { fontFamily: f } }, l), onClick: () => exec('fontName', f) })));
  const blockMenu = (e) => popMenu(e.currentTarget, [
    { label: '본문', onClick: () => exec('formatBlock', 'div') }, { label: '제목 1', onClick: () => exec('formatBlock', 'h1') },
    { label: '제목 2', onClick: () => exec('formatBlock', 'h2') }, { label: '제목 3', onClick: () => exec('formatBlock', 'h3') },
    { label: '인용', onClick: () => exec('formatBlock', 'blockquote') }, { label: '코드', onClick: () => exec('formatBlock', 'pre') },
  ]);
  const alignMenu = (e) => popMenu(e.currentTarget, [['왼쪽', 'justifyLeft', '⇤'], ['가운데', 'justifyCenter', '↔'], ['오른쪽', 'justifyRight', '⇥'], ['양쪽', 'justifyFull', '☰']].map(([l, c, i]) => ({ label: l, icon: i, onClick: () => exec(c) })));
  const insertMenu = (e) => popMenu(e.currentTarget, [
    { label: '현재 날짜', icon: '📅', onClick: () => insertHTML(`${fmtDate(Date.now(), false)}&nbsp;`) },
    { label: '현재 날짜+시간', icon: '🕒', onClick: () => insertHTML(`${fmtDate(Date.now())}&nbsp;`) },
    { label: '체크박스', icon: '☑', onClick: () => insertHTML('<div><input type="checkbox">&nbsp;</div>') },
    { label: '구분선', icon: '―', onClick: () => insertHTML('<hr><div><br></div>') },
    { label: '표 (3×3)', icon: '▦', onClick: () => insertHTML(`<table class="note-table"><tbody>${'<tr>' + '<td><br></td>'.repeat(3) + '</tr>'}${('<tr>' + '<td><br></td>'.repeat(3) + '</tr>').repeat(2)}</tbody></table><div><br></div>`) },
    { label: '링크', icon: '🔗', onClick: () => { const u = prompt('링크 주소 (https://…)'); if (u && /^https?:\/\//.test(u)) exec('createLink', u); } },
  ]);

  let recog = null;
  const micBtn = B('🎙', '음성 입력', () => {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) { toast('이 브라우저는 음성 입력을 지원하지 않습니다'); return; }
    if (recog) { recog.stop(); return; }
    recog = new SR(); recog.lang = 'ko-KR'; recog.interimResults = false; recog.continuous = true;
    recog.onresult = (ev) => { for (let i = ev.resultIndex; i < ev.results.length; i++) if (ev.results[i].isFinal) insertHTML(ev.results[i][0].transcript.replace(/[<>&]/g, '') + ' '); };
    recog.onend = () => { recog = null; micBtn.classList.remove('on'); };
    recog.start(); micBtn.classList.add('on'); toast('듣는 중… 다시 누르면 종료');
  });

  const stateBtns = { bold: B(h('b', {}, 'B'), '굵게 (Ctrl+B)', () => exec('bold')), italic: B(h('i', {}, 'I'), '기울임 (Ctrl+I)', () => exec('italic')), underline: B(h('u', {}, 'U'), '밑줄 (Ctrl+U)', () => exec('underline')), strikeThrough: B(h('s', {}, 'S'), '취소선', () => exec('strikeThrough')) };
  const toolbar = h('div', { class: 'toolbar rich-toolbar', role: 'toolbar', 'aria-label': '서식' },
    B('↶', '실행 취소', () => exec('undo')), B('↷', '다시 실행', () => exec('redo')), B('📋', '붙여넣기 (클립보드)', () => { saveSel(); pasteButton(); }), h('span', { class: 'tb-sep' }),
    B('¶', '문단 스타일', blockMenu), B('가', '글꼴', fontMenu), B(h('span', { class: 'size-ico' }, 'T↕'), '글자 크기', sizeMenu), h('span', { class: 'tb-sep' }),
    Object.values(stateBtns), B(h('span', { class: 'ul-ico' }, 'U〰'), '밑줄 종류', underlineMenu), fontColorBtn, hiliteBtn,
    B('x²', '위 첨자', () => exec('superscript')), B('x₂', '아래 첨자', () => exec('subscript')), h('span', { class: 'tb-sep' }),
    B('•', '글머리 목록', () => exec('insertUnorderedList')), B('1.', '번호 목록', () => exec('insertOrderedList')), B('☑', '체크박스', () => insertHTML('<div><input type="checkbox">&nbsp;</div>')),
    B('⇥', '들여쓰기', () => exec('indent')), B('⇤', '내어쓰기', () => exec('outdent')), B('≡', '정렬', alignMenu), h('span', { class: 'tb-sep' }),
    B('🖼', '사진 삽입', () => { saveSel(); onPickImage?.((src) => insertHTML(`<img src="${src}" class="note-img" data-w="100"><div><br></div>`)); }),
    B('✍', '손글씨 삽입', () => { saveSel(); onSketch?.(null, (src, id) => insertHTML(`<img src="${src}" class="note-img sketch-img" data-sketch="${id}" data-w="60"><div><br></div>`)); }),
    B(h('span', { class: 'hand-ico' }, '✍가'), '손글씨로 입력 (쓰면 글자로 바뀜)', () => { saveSel(); onHandInput?.(); }),
    B('∑', '수식 (손글씨/LaTeX)', () => { saveSel(); onMath?.(null, (tex) => insertMath(tex)); }),
    B('＋', '삽입', insertMenu), micBtn, B('⌫', '서식 지우기', () => { exec('removeFormat'); exec('unlink'); }));

  function updateState() { for (const [cmd, btn] of Object.entries(stateBtns)) { try { btn.classList.toggle('on', document.queryCommandState(cmd)); } catch { } } }
  document.addEventListener('selectionchange', updateState);

  area.addEventListener('input', changed);
  // Paste handling shared by the paste event, keyboard clipboard panels (beforeinput insertFromPaste)
  // and drag & drop: images become note images, HTML is sanitised, plain text keeps its line breaks.
  const textHTML = (t) => t.replace(/\r\n?/g, '\n').split('\n').map((l) => escTex(l)).join('<br>');
  function insertTransfer(dt) {
    if (!dt) return false;
    const file = [...(dt.files || [])].find((f) => f.type.startsWith('image/'))
      || [...(dt.items || [])].filter((it) => it.kind === 'file' && it.type.startsWith('image/')).map((it) => it.getAsFile()).find(Boolean);
    if (file) { onPickImage?.((src) => insertHTML(`<img src="${src}" class="note-img" data-w="100"><div><br></div>`), file); return true; }
    const html = dt.getData?.('text/html');
    if (html && sanitizeHTML(html).trim()) { insertHTML(sanitizeHTML(html)); return true; }
    const text = dt.getData?.('text/plain') || dt.getData?.('text');
    if (text) { insertHTML(textHTML(text)); return true; }
    return false;
  }
  area.addEventListener('paste', (e) => { saveSel(); if (insertTransfer(e.clipboardData)) e.preventDefault(); });
  area.addEventListener('beforeinput', (e) => {
    if ((e.inputType === 'insertFromPaste' || e.inputType === 'insertFromDrop' || e.inputType === 'insertFromYank') && e.dataTransfer) {
      saveSel(); if (insertTransfer(e.dataTransfer)) e.preventDefault();
    }
  });
  area.addEventListener('drop', (e) => { if ([...(e.dataTransfer?.files || [])].some((f) => f.type.startsWith('image/'))) { e.preventDefault(); insertTransfer(e.dataTransfer); } });
  async function pasteButton() {
    try {
      const c = await readClipboard();
      if (!c) { toast('클립보드가 비어 있습니다'); return; }
      if (c.image) { const blob = await (await fetch(c.image)).blob(); onPickImage?.((src) => insertHTML(`<img src="${src}" class="note-img" data-w="100"><div><br></div>`), new File([blob], 'clip.png', { type: blob.type || 'image/png' })); return; }
      if (c.html && sanitizeHTML(c.html).trim()) { insertHTML(sanitizeHTML(c.html)); return; }
      if (c.text) insertHTML(textHTML(c.text)); else toast('붙여넣을 내용이 없습니다');
    } catch (err) { toast('클립보드를 읽지 못했습니다: ' + (err?.message || err)); }
  }
  area.addEventListener('click', (e) => {
    const t = e.target;
    if (t.matches('input[type=checkbox]')) { t.toggleAttribute('checked', t.checked); changed(); }
    const mathEl = t.closest?.('.math-tex');
    if (mathEl && area.contains(mathEl)) {
      popMenu(mathEl, [{ label: '수식 편집', icon: '∑', onClick: () => onMath?.(mathEl.dataset.tex, (tex) => { if (!tex) return; mathEl.dataset.tex = tex; delete mathEl.dataset.rendered; renderAllMath(); changed(); }) },
        { label: 'LaTeX 복사', icon: '⧉', onClick: () => navigator.clipboard?.writeText(mathEl.dataset.tex) },
        { label: '삭제', icon: '🗑', danger: true, onClick: () => { mathEl.remove(); changed(); } }]);
      return;
    }
    if (t.matches('img.note-img')) imageMenu(t);
  });
  area.addEventListener('dblclick', (e) => { if (e.target.matches('img.note-img')) onImageOpen?.(e.target.src); });
  function imageMenu(t, ocrFirst = false) {
    const sizeItems = [25, 50, 75, 100].map((w) => ({ label: `크기 ${w}%`, checked: t.dataset.w == w, onClick: () => { t.dataset.w = w; t.style.width = w + '%'; changed(); } }));
    const ocr = { label: '텍스트 가져오기 (표·수식 유지)', icon: '🔤', onClick: () => onImageOCR?.(t.src, (html) => { const div = document.createElement('div'); div.innerHTML = html; t.after(div); renderAllMath(); changed(); }) };
    const items = [{ label: '확대해서 보기', icon: '🔍', onClick: () => onImageOpen?.(t.src) },
      t.dataset.sketch ? { label: '손글씨 편집', icon: '✍', onClick: () => onEditSketch?.(t.dataset.sketch, (src) => { t.src = src; changed(); }) } : null,
      { sep: true }, ...sizeItems, { sep: true }, { label: '삭제', icon: '🗑', danger: true, onClick: () => { t.remove(); changed(); } }];
    popMenu(t, ocrFirst ? [ocr, ...items] : [items[0], ocr, ...items.slice(1)]);
  }
  // Long-press (touch / pen / mouse hold) or right-click on an image -> menu with "텍스트 가져오기" first
  let pressTimer = null, pressXY = null, skipClickUntil = 0;
  area.addEventListener('pointerdown', (e) => {
    if (!e.target.matches('img.note-img')) return;
    pressXY = [e.clientX, e.clientY]; const t = e.target;
    pressTimer = setTimeout(() => { pressTimer = null; skipClickUntil = Date.now() + 800; navigator.vibrate?.(30); imageMenu(t, true); }, 550);
  });
  const cancelPress = (e) => { if (pressTimer && (!pressXY || e.type !== 'pointermove' || Math.hypot(e.clientX - pressXY[0], e.clientY - pressXY[1]) > 10)) { clearTimeout(pressTimer); pressTimer = null; } };
  ['pointerup', 'pointercancel', 'pointermove', 'pointerleave'].forEach((ev) => area.addEventListener(ev, cancelPress));
  area.addEventListener('contextmenu', (e) => {
    if (!e.target.matches('img.note-img')) return;
    e.preventDefault(); clearTimeout(pressTimer); pressTimer = null;
    if (Date.now() > skipClickUntil) { skipClickUntil = Date.now() + 800; imageMenu(e.target, true); }
  });
  area.addEventListener('click', (e) => { if (e.target.matches?.('img.note-img') && Date.now() < skipClickUntil) e.stopImmediatePropagation(); }, true);
  area.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd') { e.preventDefault(); insertHTML(`${fmtDate(Date.now())}&nbsp;`); }
    if (e.key === 'Tab') { e.preventDefault(); exec(e.shiftKey ? 'outdent' : 'indent'); }
    if (e.key === ' ' && !e.isComposing) markdownShortcut(e);
  });
  // Markdown-style shortcuts typed at the start of a line: "- " "* " "1. " "[] " "# " "## " "> " "---"
  function markdownShortcut(e) {
    const s = getSelection(); if (!s.rangeCount || !s.isCollapsed) return;
    const node = s.anchorNode; if (node?.nodeType !== 3 || !area.contains(node)) return;
    const before = node.textContent.slice(0, s.anchorOffset);
    const block = node.parentElement?.closest('div, p, li, h1, h2, h3, blockquote') || area;
    if (block !== area && block.firstChild !== node && !(block.firstChild?.nodeType === 1 && block.firstChild.contains(node))) return;
    const map = { '-': 'insertUnorderedList', '*': 'insertUnorderedList', '1.': 'insertOrderedList', '#': 'h1', '##': 'h2', '###': 'h3', '>': 'blockquote', '[]': 'check', '---': 'hr' };
    const cmd = map[before.trim()]; if (!cmd || before !== before.trimStart()) return;
    if (block.closest('li') && cmd.startsWith('insert')) return;
    e.preventDefault();
    const r = document.createRange(); r.setStart(node, 0); r.setEnd(node, s.anchorOffset); s.removeAllRanges(); s.addRange(r); document.execCommand('delete');
    if (cmd === 'check') document.execCommand('insertHTML', false, '<input type="checkbox">&nbsp;');
    else if (cmd === 'hr') document.execCommand('insertHTML', false, '<hr><div><br></div>');
    else if (cmd.startsWith('insert')) document.execCommand(cmd);
    else document.execCommand('formatBlock', false, cmd);
    saveSel(); changed();
  }
  // apply stored image widths, render formulas
  area.querySelectorAll('img.note-img').forEach((img) => { img.style.width = (img.dataset.w || 100) + '%'; });
  renderAllMath();

  host.append(toolbar, area);
  return {
    area, toolbar,
    getHTML: () => {
      area.querySelectorAll('input[type=checkbox]').forEach((c) => c.toggleAttribute('checked', c.checked));
      // store formulas as $tex$ text (searchable/exportable); KaTeX markup is re-rendered on load
      const clone = area.cloneNode(true);
      clone.querySelectorAll('.math-tex').forEach((el) => { el.textContent = `$${el.dataset.tex}$`; el.removeAttribute('data-rendered'); });
      return sanitizeHTML(clone.innerHTML);
    },
    insertMath, insertHTML, saveSel, restoreSel, focus: () => restoreSel(),
    destroy: () => { document.removeEventListener('selectionchange', saveSel); document.removeEventListener('selectionchange', updateState); recog?.stop(); },
  };
}
