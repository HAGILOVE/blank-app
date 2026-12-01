// WARPS Note — main controller
import { $, $$, h, uid, ymd, parseYmd, fmtDate, fmtRelative, weekdayKo, debounce, sanitizeHTML, htmlToText, textToHTML, escapeHTML, compressImage, download, toast, readFileAs, b64 } from './util.js';
import { db } from './db.js';
import { createMaster, verifyMaster, deriveKey, encryptJSON, decryptJSON } from './crypto.js';
import { modal, confirmDialog, passwordDialog, popMenu, openImageViewer } from './ui.js';
import { createRichEditor } from './editor.js';
import { SketchPad, TOOLS } from './sketch.js';
import { renderCalendar, noteDays } from './calendar.js';
import { gdrive, mergeData } from './gdrive.js';
import { importColorNoteFile } from './colornote.js';
import { THEMES, NOTE_COLORS, ACCENTS, FONT_CHOICES, applyTheme } from './themes.js';
import { isNative, isDesktop, desktopGoogleToken, shareText, openExternal, scheduleReminder, cancelReminder, nativeGoogleToken, nativeGoogleLogout, initNative, setStatusBar } from './platform.js';
import { recognizeHandwriting, ocrImage, renderMath, summarizeTitle, CLAUDE_MODELS } from './recognize.js';
import { markdownToHTML } from './markdown.js';

const DEFAULT_SETTINGS = {
  theme: 'auto', accent: null, font: 'system', fontScale: 100, density: 'comfortable', layout: 'grid', sort: 'updated',
  defaultColor: 2, weekStart: 0, autoLockMin: 5, appLock: false, trashDays: 30,
  penSensitivity: 1, fingerDraw: true, penSize: 4, gClientId: '', autoSync: true, showPreview: true,
  gDesktopClientId: '', gDesktopSecret: '',
  claudeKey: '', claudeModel: 'claude-opus-5-5', inkEngine: 'auto', inkLang: 'ko', ocrEngine: 'auto', ocrKeepImage: true, aiTitle: true, handAuto: true,
};
const DEFAULT_PROFILE = { name: '', nickname: '', email: '', phone: '', birthday: '', org: '', title: '', homepage: '', bio: '', avatar: '', signature: '', updatedAt: 0, google: null };

const S = {
  notes: [], settings: { ...DEFAULT_SETTINGS }, profile: { ...DEFAULT_PROFILE }, folders: [], foldersMeta: { list: [], updatedAt: 0 },
  tombstones: {}, master: null, keys: new Map(), unlockedAt: 0,
  view: 'all', folder: null, color: null, q: '', calMonth: null, calSel: ymd(new Date()),
  open: null, // { note, plain, editor, pad }
  sync: { state: 'off', last: 0, fileId: null }, meta: {},
};

// ---------------- persistence ----------------
async function load() {
  S.notes = (await db.allNotes()) || [];
  S.settings = { ...DEFAULT_SETTINGS, ...((await db.get('settings')) || {}) };
  S.profile = { ...DEFAULT_PROFILE, ...((await db.get('profile')) || {}) };
  S.foldersMeta = (await db.get('folders')) || { list: [], updatedAt: 0 };
  S.tombstones = (await db.get('tombstones')) || {};
  S.master = (await db.get('master')) || null;
  S.meta = (await db.get('meta')) || { firstRun: Date.now() };
  S.sync.last = S.meta.lastSync || 0;
  if (!S.meta.firstRun) S.meta.firstRun = Date.now();
  await db.set('meta', S.meta);
}
const saveSettings = () => db.set('settings', S.settings);
const saveProfile = () => { S.profile.updatedAt = Date.now(); scheduleSync(); return db.set('profile', S.profile); };
const saveFolders = () => { S.foldersMeta.updatedAt = Date.now(); scheduleSync(); return db.set('folders', S.foldersMeta); };
async function saveNote(n, { touch = true } = {}) {
  if (touch) n.updatedAt = Date.now();
  const i = S.notes.findIndex((x) => x.id === n.id); if (i < 0) S.notes.push(n); else S.notes[i] = n;
  await db.putNote(n); scheduleSync();
  if (isNative && (n.reminder || n.trashedAt)) scheduleReminder({ ...n, preview: notePlainText(n) }).catch(() => {});
}
async function destroyNote(n) {
  cancelReminder(n.id);
  S.notes = S.notes.filter((x) => x.id !== n.id); S.tombstones[n.id] = Date.now();
  await db.deleteNote(n.id); await db.set('tombstones', S.tombstones); scheduleSync();
}

// ---------------- security ----------------
const sessionValid = () => S.keys.size > 0 && (S.settings.autoLockMin === 0 || Date.now() - S.unlockedAt < S.settings.autoLockMin * 60e3);
function lockSession() { S.keys.clear(); S.unlockedAt = 0; }
async function keyForSalt(salt, password) {
  if (S.keys.has(salt) && password == null) return S.keys.get(salt);
  const k = await deriveKey(password, salt); S.keys.set(salt, k); return k;
}
let sessionPassword = null; // kept in memory only while the session is unlocked
async function ensureMaster() {
  if (S.master) return true;
  const r = await passwordDialog({ title: '마스터 비밀번호 만들기', message: '잠긴 노트와 앱 잠금에 사용됩니다. 비밀번호를 잊으면 잠긴 노트를 복구할 수 없습니다.', confirm: true });
  if (!r) return false;
  const { master, key } = await createMaster(r.password); master.hint = r.hint || '';
  S.master = master; await db.set('master', master); S.keys.set(master.salt, key); sessionPassword = r.password; S.unlockedAt = Date.now();
  toast('마스터 비밀번호가 설정되었습니다'); scheduleSync(); return true;
}
async function unlockSession(reason = '잠긴 노트를 열려면 마스터 비밀번호를 입력하세요.') {
  if (sessionValid() && sessionPassword) { S.unlockedAt = Date.now(); return true; }
  if (!S.master) return ensureMaster();
  let pw = null;
  const ok = await passwordDialog({ title: '잠금 해제', message: reason, hint: S.master.hint, verify: async (p) => { const k = await verifyMaster(S.master, p); if (k) { S.keys.set(S.master.salt, k); pw = p; } return !!k; } });
  if (!ok) return false;
  sessionPassword = pw; S.unlockedAt = Date.now(); return true;
}
async function encryptContent(content) {
  const salt = S.master.salt; const key = await keyForSalt(salt);
  return { salt, iter: S.master.iter, ...(await encryptJSON(key, content)) };
}
async function decryptContent(cipher) {
  let key = S.keys.get(cipher.salt);
  if (!key) key = await keyForSalt(cipher.salt, sessionPassword); // note locked under an older/other-device salt
  return decryptJSON(key, cipher);
}
const contentOf = (n) => ({ html: n.html, items: n.items, sketch: n.sketch, sketches: n.sketches, recognized: n.recognized });
function stripContent(n) { delete n.html; delete n.items; delete n.sketch; delete n.sketches; delete n.history; delete n.recognized; delete n.thumb; delete n.aiTitleSig; }

// ---------------- derived ----------------
function notePlainText(n) {
  if (n.locked) return '';
  if (n.type === 'checklist') return (n.items || []).map((i) => `${i.done ? '☑' : '☐'} ${i.text}`).join('\n');
  if (n.type === 'sketch') return n.recognized || '';
  return htmlToText(n.html || '');
}
function visibleNotes() {
  const q = S.q.trim().toLowerCase();
  let list = S.notes.filter((n) => {
    if (S.view === 'trash') return !!n.trashedAt;
    if (n.trashedAt) return false;
    if (S.view === 'archive') return n.archived;
    if (n.archived) return false;
    if (S.view === 'pinned' && !n.pinned) return false;
    if (S.view === 'reminders' && !n.reminder) return false;
    if (S.view === 'locked' && !n.locked) return false;
    if (S.view === 'sketch' && n.type !== 'sketch') return false;
    if (S.folder && n.folderId !== S.folder) return false;
    if (S.color != null && n.color !== S.color) return false;
    return true;
  });
  if (q) list = list.filter((n) => `${n.title}\n${notePlainText(n)}\n${(n.tags || []).join(' ')}`.toLowerCase().includes(q));
  const sorters = {
    updated: (a, b) => b.updatedAt - a.updatedAt, created: (a, b) => b.createdAt - a.createdAt,
    title: (a, b) => (a.title || '').localeCompare(b.title || '', 'ko'), color: (a, b) => a.color - b.color || b.updatedAt - a.updatedAt,
    reminder: (a, b) => (a.reminder?.at || Infinity) - (b.reminder?.at || Infinity),
  };
  list.sort(sorters[S.settings.sort] || sorters.updated);
  if (S.view !== 'trash') list.sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0));
  return list;
}

// ---------------- rendering: shell ----------------
const VIEWS = [
  ['all', '📒', '모든 노트'], ['calendar', '📅', '캘린더'], ['reminders', '⏰', '리마인더'], ['pinned', '📌', '고정됨'],
  ['sketch', '✍️', '손글씨'], ['locked', '🔒', '잠긴 노트'], ['archive', '🗄️', '보관함'], ['trash', '🗑️', '휴지통'],
];
const PAGE_TITLES = { settings: '설정', profile: '사용자 정보', import: '가져오기 / 백업', help: '사용 설명서' };
function renderShell() {
  const side = $('#sidebar'); side.innerHTML = '';
  const avatar = S.profile.avatar ? h('img', { src: S.profile.avatar, alt: '' }) : h('span', {}, (S.profile.nickname || S.profile.name || 'W').slice(0, 1));
  side.append(
    h('button', { class: 'profile-chip', onclick: () => go('profile') }, h('div', { class: 'avatar' }, avatar),
      h('div', { class: 'pc-text' }, h('b', {}, S.profile.nickname || S.profile.name || '사용자 정보 입력'), h('small', {}, S.profile.google?.email || S.profile.email || '프로필 설정'))),
    h('nav', { class: 'side-nav' }, VIEWS.map(([k, i, l]) => h('button', { class: `nav-item ${S.view === k && !S.folder ? 'active' : ''}`, onclick: () => { S.folder = null; go(k); } },
      h('span', { class: 'ni' }, i), h('span', {}, l), h('span', { class: 'count' }, countFor(k) || '')))),
    h('div', { class: 'side-sec' }, h('span', {}, '폴더'), h('button', { class: 'icon-btn small', title: '폴더 추가', 'aria-label': '폴더 추가', onclick: addFolder }, '＋')),
    h('nav', { class: 'side-nav' }, S.foldersMeta.list.map((f) => h('button', { class: `nav-item ${S.folder === f.id ? 'active' : ''}`, onclick: () => { S.folder = f.id; go('all'); }, oncontextmenu: (e) => { e.preventDefault(); folderMenu(e.currentTarget, f); } },
      h('span', { class: 'ni', style: { color: f.color || 'var(--accent)' } }, '📁'), h('span', {}, f.name),
      h('span', { class: 'count' }, S.notes.filter((n) => n.folderId === f.id && !n.trashedAt).length || ''),
      h('span', { class: 'more', role: 'button', 'aria-label': '폴더 메뉴', onclick: (e) => { e.stopPropagation(); folderMenu(e.currentTarget, f); } }, '⋯')))),
    h('div', { class: 'side-sec' }, h('span', {}, '색상')),
    h('div', { class: 'color-filter' }, NOTE_COLORS.map((c, i) => h('button', { class: `cdot ${S.color === i ? 'sel' : ''}`, style: { background: c.hex }, title: c.name, 'aria-label': `${c.name} 노트만 보기`, onclick: () => { S.color = S.color === i ? null : i; if (['calendar', 'settings', 'profile'].includes(S.view)) S.view = 'all'; render(); } }))),
    h('nav', { class: 'side-nav bottom' },
      h('button', { class: `nav-item ${S.view === 'help' ? 'active' : ''}`, onclick: () => go('help') }, h('span', { class: 'ni' }, '❓'), h('span', {}, '사용 설명서')),
      h('button', { class: `nav-item ${S.view === 'import' ? 'active' : ''}`, onclick: () => go('import') }, h('span', { class: 'ni' }, '📥'), h('span', {}, '가져오기 / 백업')),
      h('button', { class: `nav-item ${S.view === 'settings' ? 'active' : ''}`, onclick: () => go('settings') }, h('span', { class: 'ni' }, '⚙️'), h('span', {}, '설정'))),
  );
  renderSyncBadge();
}
function countFor(k) {
  const live = S.notes.filter((n) => !n.trashedAt && !n.archived);
  return { all: live.length, reminders: live.filter((n) => n.reminder && !n.reminder.done).length, pinned: live.filter((n) => n.pinned).length, archive: S.notes.filter((n) => n.archived && !n.trashedAt).length, trash: S.notes.filter((n) => n.trashedAt).length, locked: live.filter((n) => n.locked).length, sketch: live.filter((n) => n.type === 'sketch').length }[k];
}
function go(view) { S.view = view; document.body.classList.remove('drawer-open'); render(); $('#main').scrollTop = 0; }

function render() {
  renderShell();
  const main = $('#main'); main.innerHTML = '';
  const titles = Object.fromEntries(VIEWS.map(([k, , l]) => [k, l]));
  const folder = S.foldersMeta.list.find((f) => f.id === S.folder);
  $('#view-title').textContent = folder ? `📁 ${folder.name}` : ({ ...titles, ...PAGE_TITLES }[S.view] || '노트');
  $('#search').closest('.search').hidden = ['settings', 'profile', 'import', 'calendar', 'help'].includes(S.view);
  if (S.view === 'calendar') return main.append(viewCalendar());
  if (S.view === 'settings') return main.append(viewSettings());
  if (S.view === 'profile') return main.append(viewProfile());
  if (S.view === 'import') return main.append(viewImport());
  if (S.view === 'help') return main.append(viewHelp());
  main.append(viewList());
}

// ---------------- list ----------------
function viewList() {
  const list = visibleNotes();
  const bar = h('div', { class: 'list-bar' },
    h('span', { class: 'muted' }, `${list.length}개 노트${S.color != null ? ` · ${NOTE_COLORS[S.color].name}` : ''}${S.q ? ` · "${S.q}" 검색` : ''}`),
    h('div', { class: 'grow' }),
    S.view === 'trash' && list.length ? h('button', { class: 'btn small danger', onclick: emptyTrash }, '휴지통 비우기') : null,
    h('button', { class: 'btn small ghost', onclick: (e) => popMenu(e.currentTarget, [['updated', '수정일순'], ['created', '생성일순'], ['title', '제목순'], ['color', '색상순'], ['reminder', '리마인더순']].map(([k, l]) => ({ label: l, checked: S.settings.sort === k, onClick: () => { S.settings.sort = k; saveSettings(); render(); } }))) }, '정렬 ▾'),
    h('button', { class: 'btn small ghost', title: '보기 전환', onclick: () => { S.settings.layout = S.settings.layout === 'grid' ? 'list' : 'grid'; saveSettings(); render(); } }, S.settings.layout === 'grid' ? '☰ 목록' : '▦ 격자'));
  if (!list.length) {
    return h('div', {}, bar, h('div', { class: 'empty' }, h('div', { class: 'empty-ico' }, S.view === 'trash' ? '🗑️' : '📝'),
      h('p', {}, S.q ? '검색 결과가 없습니다.' : S.view === 'trash' ? '휴지통이 비어 있습니다.' : '노트가 없습니다.'),
      S.view === 'all' && !S.q ? h('div', { class: 'row center' }, h('button', { class: 'btn primary', onclick: () => newNote('text') }, '＋ 새 노트'), h('button', { class: 'btn', onclick: () => go('import') }, '다른 노트앱에서 가져오기'), h('button', { class: 'btn ghost', onclick: () => go('help') }, '❓ 사용 방법')) : null));
  }
  return h('div', {}, bar, h('div', { class: `note-${S.settings.layout}` }, list.map(noteCard)));
}
function noteCard(n) {
  const c = NOTE_COLORS[n.color ?? 2];
  let preview;
  if (n.locked) preview = h('div', { class: 'np locked' }, '🔒 잠긴 노트');
  else if (n.type === 'checklist') {
    const items = n.items || []; const done = items.filter((i) => i.done).length;
    preview = h('div', { class: 'np' }, h('div', { class: 'np-progress' }, h('span', { style: { width: `${items.length ? done / items.length * 100 : 0}%` } })),
      items.slice(0, 5).map((i) => h('div', { class: `np-item ${i.done ? 'done' : ''}` }, `${i.done ? '☑' : '☐'} ${i.text}`)), items.length > 5 ? h('div', { class: 'muted small' }, `외 ${items.length - 5}개`) : null);
  } else if (n.type === 'sketch') preview = h('div', { class: 'np sketch' }, n.thumb ? h('img', { src: n.thumb, alt: '손글씨 미리보기', loading: 'lazy' }) : '✍️ 손글씨', n.recognized ? h('div', { class: 'np-text small' }, '🔤 ', n.recognized.slice(0, 120)) : null);
  else {
    const img = /<img[^>]+src="([^"]+)"/.exec(n.html || '')?.[1];
    preview = h('div', { class: 'np' }, img ? h('img', { class: 'np-img', src: img, alt: '', loading: 'lazy' }) : null, h('div', { class: 'np-text' }, notePlainText(n).slice(0, 260)));
  }
  const folder = S.foldersMeta.list.find((f) => f.id === n.folderId);
  return h('article', { class: 'note-card', tabindex: 0, style: { '--nc': c.hex }, onclick: () => openNote(n), onkeydown: (e) => { if (e.key === 'Enter') openNote(n); },
    oncontextmenu: (e) => { e.preventDefault(); noteMenu(e.currentTarget, n); } },
  h('header', {}, h('h3', {}, n.pinned ? '📌 ' : '', displayTitle(n)),
    h('button', { class: 'icon-btn small', 'aria-label': '노트 메뉴', onclick: (e) => { e.stopPropagation(); noteMenu(e.currentTarget, n); } }, '⋮')),
  S.settings.showPreview ? preview : null,
  h('footer', {}, h('span', {}, fmtRelative(n.updatedAt)),
    n.reminder ? h('span', { class: `chip ${n.reminder.done ? 'muted' : ''}` }, '⏰ ', fmtDate(n.reminder.at, !n.reminder.allDay)) : null,
    n.date ? h('span', { class: 'chip' }, '📅 ', n.date.slice(5).replace('-', '/')) : null,
    folder ? h('span', { class: 'chip' }, '📁 ', folder.name) : null,
    (n.tags || []).slice(0, 2).map((t) => h('span', { class: 'chip' }, '#', t))));
}
function noteMenu(anchor, n) {
  if (n.trashedAt) return popMenu(anchor, [
    { label: '복원', icon: '↩', onClick: async () => { n.trashedAt = null; await saveNote(n); render(); } },
    { label: '영구 삭제', icon: '✕', danger: true, onClick: async () => { if (await confirmDialog('이 노트를 영구 삭제할까요? 되돌릴 수 없습니다.', { danger: true, okLabel: '삭제' })) { await destroyNote(n); render(); } } }]);
  popMenu(anchor, [
    { label: n.pinned ? '고정 해제' : '상단 고정', icon: '📌', onClick: async () => { n.pinned = !n.pinned; await saveNote(n, { touch: false }); render(); } },
    { el: h('div', { class: 'pop-pad' }, h('div', { class: 'swatch-grid' }, NOTE_COLORS.map((c, i) => h('button', { class: `swatch ${n.color === i ? 'sel' : ''}`, style: { background: c.hex }, title: c.name, onclick: async () => { $('.pop-menu')?.remove(); n.color = i; await saveNote(n); render(); } })))) },
    { label: '폴더 이동', icon: '📁', onClick: () => moveToFolder(n) },
    { label: '복제', icon: '⧉', onClick: () => duplicateNote(n) },
    { label: n.archived ? '보관 해제' : '보관', icon: '🗄', onClick: async () => { n.archived = !n.archived; await saveNote(n); render(); toast(n.archived ? '보관함으로 이동' : '보관 해제'); } },
    { sep: true }, { label: '휴지통으로', icon: '🗑', danger: true, onClick: () => trashNote(n) },
  ]);
}
async function trashNote(n) {
  n.trashedAt = Date.now(); await saveNote(n, { touch: true }); render();
  toast('휴지통으로 이동했습니다', 5000, { label: '실행 취소', onClick: async () => { n.trashedAt = null; await saveNote(n); render(); toast('복원했습니다'); } });
}
async function emptyTrash() {
  if (!(await confirmDialog('휴지통의 모든 노트를 영구 삭제할까요?', { danger: true, okLabel: '모두 삭제' }))) return;
  for (const n of S.notes.filter((x) => x.trashedAt)) await destroyNote(n);
  render();
}
async function duplicateNote(n) {
  const c = JSON.parse(JSON.stringify(n)); c.id = uid(); c.title = `${displayTitle(n)} (사본)`; c.createdAt = Date.now(); c.pinned = false; delete c.history; delete c.source;
  await saveNote(c); render(); toast('복제했습니다');
}

// ---------------- folders ----------------
async function addFolder() {
  const input = h('input', { class: 'input', placeholder: '폴더 이름', autofocus: true });
  const name = await modal({ title: '새 폴더', body: input, buttons: [{ label: '취소', value: null }, { label: '만들기', primary: true, value: () => input.value.trim() }] });
  if (!name) return null;
  const f = { id: uid(), name, color: ACCENTS[S.foldersMeta.list.length % ACCENTS.length] }; S.foldersMeta.list.push(f); await saveFolders(); render(); return f;
}
function folderMenu(anchor, f) {
  popMenu(anchor, [
    { label: '이름 변경', icon: '✎', onClick: async () => { const i = h('input', { class: 'input', value: f.name }); const v = await modal({ title: '폴더 이름 변경', body: i, buttons: [{ label: '취소' }, { label: '저장', primary: true, value: () => i.value.trim() }] }); if (v) { f.name = v; await saveFolders(); render(); } } },
    { label: '폴더 삭제 (노트는 유지)', icon: '🗑', danger: true, onClick: async () => { if (!(await confirmDialog(`"${f.name}" 폴더를 삭제할까요? 안의 노트는 '모든 노트'에 남습니다.`))) return; S.foldersMeta.list = S.foldersMeta.list.filter((x) => x.id !== f.id); for (const n of S.notes.filter((x) => x.folderId === f.id)) { n.folderId = null; await saveNote(n); } if (S.folder === f.id) S.folder = null; await saveFolders(); render(); } },
  ]);
}
async function moveToFolder(n) {
  const body = h('div', { class: 'stack' },
    h('button', { class: `btn block ${!n.folderId ? 'primary' : ''}`, onclick: () => pick(null) }, '폴더 없음'),
    S.foldersMeta.list.map((f) => h('button', { class: `btn block ${n.folderId === f.id ? 'primary' : ''}`, onclick: () => pick(f.id) }, '📁 ', f.name)),
    h('button', { class: 'btn block ghost', onclick: async () => { const f = await addFolder(); if (f) pick(f.id); } }, '＋ 새 폴더'));
  let closeFn; const pick = async (id) => { n.folderId = id; await saveNote(n); closeFn?.(); if (!S.open) render(); toast('폴더를 변경했습니다'); };
  await modal({ title: '폴더 이동', body, buttons: [], onOpen: ({ close }) => { closeFn = close; } });
}

// ---------------- create / open note ----------------
const TEMPLATES = {
  diary: (d) => ({ title: `${fmtDate(d.getTime(), false)} 일기`, html: `<h2>${fmtDate(d.getTime(), false)}</h2><div><b>날씨</b>: </div><div><b>기분</b>: </div><hr><div><br></div><div><b>오늘 감사한 일</b></div><ol><li><br></li></ol>` }),
  meeting: () => ({ title: `회의록 ${fmtDate(Date.now(), false)}`, html: `<h2>회의록</h2><div><b>일시</b>: ${fmtDate(Date.now())}</div><div><b>참석자</b>: </div><div><b>안건</b></div><ul><li><br></li></ul><div><b>결정 사항</b></div><ul><li><br></li></ul><div><b>할 일</b></div><div><input type="checkbox">&nbsp;</div>` }),
  reading: () => ({ title: '독서 노트', html: '<h2>📚 책 제목</h2><div><b>저자</b>: </div><div><b>읽은 날짜</b>: </div><hr><div><b>인상 깊은 구절</b></div><blockquote><br></blockquote><div><b>내 생각</b></div><div><br></div>' }),
};
async function newNote(type = 'text', opts = {}) {
  const now = Date.now();
  const n = { id: uid(), type, title: '', color: S.settings.defaultColor, createdAt: now, updatedAt: now, pinned: false, archived: false, trashedAt: null, tags: [], folderId: S.folder || null };
  if (type === 'text') n.html = '';
  if (type === 'checklist') n.items = [];
  if (type === 'sketch') n.sketch = { bg: 'lined', strokes: [] };
  if (opts.template) { const t = TEMPLATES[opts.template](opts.date ? parseYmd(opts.date) : new Date()); n.title = t.title; n.html = t.html; }
  if (opts.date) n.date = opts.date;
  if (S.profile.signature && type === 'text' && !opts.template) n.html = `<div><br></div><div style="color: #6b7280">— ${escapeHTML(S.profile.signature)}</div>`;
  await saveNote(n); openNote(n, true);
}
function newNoteMenu(anchor) {
  popMenu(anchor, [
    { label: '텍스트 노트', icon: '📝', onClick: () => newNote('text') },
    { label: '체크리스트', icon: '☑️', onClick: () => newNote('checklist') },
    { label: '손글씨 / 그림', icon: '✍️', onClick: () => newNote('sketch') },
    { label: '캡처·사진 → 텍스트', icon: '📸', onClick: () => pickImagesForOCR() },
    { sep: true },
    { label: '오늘 일기', icon: '📔', onClick: () => newNote('text', { template: 'diary', date: ymd(new Date()) }) },
    { label: '회의록 템플릿', icon: '🗂', onClick: () => newNote('text', { template: 'meeting' }) },
    { label: '독서 노트 템플릿', icon: '📚', onClick: () => newNote('text', { template: 'reading' }) },
  ]);
}

async function openNote(n, isNew = false) {
  if (n.trashedAt) { noteMenu(document.activeElement || document.body, n); return; }
  let plain = null;
  if (n.locked) {
    if (!(await unlockSession())) return;
    try { plain = await decryptContent(n.cipher); } catch { toast('복호화 실패: 비밀번호가 다른 노트입니다'); lockSession(); sessionPassword = null; return; }
  }
  await closeEditor(false);
  const work = { ...n, ...(plain || {}) }; // working copy (plaintext)
  const panel = h('section', { class: 'editor-panel', style: { '--nc': NOTE_COLORS[n.color ?? 2].hex }, role: 'dialog', 'aria-label': '노트 편집' });
  S.open = { note: n, work, panel, dirty: false };
  S.open.titleIn = null;
  const me = S.open;
  const saveNow = debounce(() => persistOpen(me), 600);
  const markDirty = () => { me.dirty = true; saveNow(); updateFooter(); };
  me.saveNow = saveNow; me.markDirty = markDirty;

  const titleIn = h('input', { class: 'title-input', value: work.title || '', placeholder: '제목 (비우면 자동)', 'aria-label': '제목', oninput: () => { work.title = titleIn.value; work.autoTitle = !titleIn.value.trim(); markDirty(); } });
  const colorBtn = h('button', { class: 'icon-btn color-btn', title: '노트 색상', 'aria-label': '노트 색상', style: { background: NOTE_COLORS[work.color ?? 2].hex }, onclick: (e) => popMenu(e.currentTarget, [{ el: h('div', { class: 'pop-pad' }, h('div', { class: 'pop-title' }, '노트 색상'), h('div', { class: 'swatch-grid' }, NOTE_COLORS.map((c, i) => h('button', { class: `swatch ${work.color === i ? 'sel' : ''}`, style: { background: c.hex }, title: c.name, onclick: () => { $('.pop-menu')?.remove(); work.color = i; colorBtn.style.background = c.hex; panel.style.setProperty('--nc', c.hex); markDirty(); } })))) }]) });
  const pinBtn = h('button', { class: `icon-btn ${work.pinned ? 'on' : ''}`, title: '상단 고정', 'aria-label': '상단 고정', onclick: () => { work.pinned = !work.pinned; pinBtn.classList.toggle('on', work.pinned); markDirty(); } }, '📌');
  const remBtn = h('button', { class: `icon-btn ${work.reminder && !work.reminder.done ? 'on' : ''}`, title: '리마인더 / 날짜', 'aria-label': '리마인더', onclick: () => reminderDialog(work, () => { remBtn.classList.toggle('on', !!work.reminder && !work.reminder.done); markDirty(); updateFooter(); }) }, '⏰');
  const lockBtn = h('button', { class: `icon-btn ${work.locked ? 'on' : ''}`, title: work.locked ? '잠금 해제' : '잠그기', 'aria-label': '잠금', onclick: async () => {
    if (!work.locked) { if (!(await ensureMaster()) || !(await unlockSession('노트를 잠그려면 마스터 비밀번호를 확인하세요.'))) return; work.locked = true; }
    else { if (!(await confirmDialog('이 노트의 잠금을 해제할까요? 내용이 암호화되지 않은 상태로 저장됩니다.'))) return; work.locked = false; }
    lockBtn.classList.toggle('on', work.locked); lockBtn.textContent = work.locked ? '🔒' : '🔓'; markDirty(); toast(work.locked ? '노트를 잠갔습니다 (AES-256 암호화)' : '잠금을 해제했습니다');
  } }, work.locked ? '🔒' : '🔓');
  S.open.titleIn = titleIn;
  const head = h('header', { class: 'editor-head' },
    h('button', { class: 'icon-btn', 'aria-label': '뒤로', title: '닫기 (Esc)', onclick: () => closeEditor() }, '←'), titleIn, colorBtn, pinBtn, remBtn, lockBtn,
    h('button', { class: 'icon-btn', 'aria-label': '더보기', onclick: (e) => editorMore(e.currentTarget) }, '⋮'));
  const body = h('div', { class: `editor-body type-${work.type}` });
  const footer = h('footer', { class: 'editor-foot' });
  function updateFooter() {
    const text = work.type === 'text' && S.open?.editor ? htmlToText(S.open.editor.getHTML()) : work.type === 'checklist' ? (work.items || []).map((i) => i.text).join(' ') : '';
    footer.innerHTML = '';
    footer.append(...[h('span', {}, `생성 ${fmtDate(work.createdAt)}`), h('span', {}, `수정 ${fmtDate(work.updatedAt)}`),
      work.type !== 'sketch' ? h('span', {}, `${text.replace(/\s/g, '').length}자`) : h('span', {}, `${work.sketch?.strokes?.length || 0}획`),
      work.date ? h('span', { class: 'chip' }, '📅 ', work.date) : null,
      work.reminder ? h('span', { class: 'chip' }, '⏰ ', fmtDate(work.reminder.at, !work.reminder.allDay), work.reminder.repeat !== 'none' ? ' 🔁' : '') : null,
      h('span', { class: `save-state ${me.saveError ? 'err' : ''}` }, me.saveError ? '⚠ 저장 실패 (다시 시도 중)' : me.dirty ? '저장 중…' : '저장됨 ✓')].filter(Boolean));
  }
  S.open.updateFooter = updateFooter;

  if (work.type === 'text') {
    S.open.editor = createRichEditor(body, work.html, {
      onChange: markDirty,
      onPickImage: (insert, file) => pickImage(insert, file),
      onSketch: (id, insert) => openSketchModal(work, null, insert),
      onEditSketch: (id, replace) => openSketchModal(work, id, replace),
      onImageOpen: (src) => openImageViewer(src, { onOCR: () => ocrToNote(src) }),
      onMath: (tex, done) => mathDialog(tex, done),
      onImageOCR: async (src, insert) => { const r = await runOCR(src); if (r) { const html = await previewOCR(r, src, { forInsert: true }); if (html) insert(html); } },
      onHandInput: () => toggleHandInput(),
    });
  } else if (work.type === 'checklist') buildChecklist(body, work, markDirty);
  else if (work.type === 'sketch') buildSketch(body, work, markDirty);

  panel.append(head, body, footer);
  document.body.append(panel); document.body.classList.add('editing');
  requestAnimationFrame(() => panel.classList.add('open'));
  updateFooter();
  // new notes: start typing in the body right away (the title is created automatically)
  if (isNew && work.type === 'text') me.editor.focus();
  if (isNew && work.type === 'checklist') body.querySelector('input.input')?.focus();
  history.pushState({ editor: n.id }, '');
}

// Saves the open note. Calls are queued one after another (typing, closing and syncing can all ask for a save
// at the same time) and a failure never escapes: the editor must always stay usable and closable.
function persistOpen(o = S.open) {
  if (!o) return Promise.resolve(false);
  o.saving = (o.saving || Promise.resolve()).then(() => persistNow(o)).then(() => { o.saveError = false; return true; }, (err) => {
    console.error('save failed', err); o.saveError = true; o.dirty = true; o.updateFooter?.();
    setTimeout(() => { if (S.open === o && !o.closing && o.saveError) o.saveNow(); }, 5000); // retry while the note stays open
    if (!o.saveToast || Date.now() - o.saveToast > 10000) { o.saveToast = Date.now(); toast('저장하지 못했습니다: ' + (err?.message || err), 4500); }
    return false;
  });
  return o.saving;
}
async function persistNow(o) {
  const { note, work } = o;
  o.saveNow.cancel?.(); o.dirty = false; // changes made while this save runs set it again
  if (o.editor) work.html = o.editor.getHTML();
  if (o.pad) {
    work.sketch = { ...o.pad.data };
    try { work.thumb = await makeThumb(o.pad); } catch (err) { console.warn('thumbnail skipped', err); } // preview only: never block saving
  }
  const autoTitled = !String(work.title || '').trim() || work.autoTitle;
  if (work.locked) { if (autoTitled) { work.title = ''; work.autoTitle = true; } } // never derive a title from encrypted content
  else if (autoTitled && !(work.aiTitleSig && work.title)) { // an AI-made title stays while editing; it is refreshed on close
    const t = deriveTitle(work);
    if (t !== (work.title || '')) { work.title = t; work.autoTitle = true; }
  }
  if (o.titleIn && document.activeElement !== o.titleIn && o.titleIn.value !== (work.title || '')) o.titleIn.value = work.title || '';
  // version history (text/checklist only, unlocked only), max 20, at most one snapshot / 5 min
  if (!work.locked && work.type !== 'sketch') {
    const snap = work.type === 'text' ? work.html : JSON.stringify(work.items);
    const hist = note.history || []; const last = hist[hist.length - 1];
    // snapshots of notes with photos are large: skip those over 1 MB and keep the whole history under 3 MB
    if (snap.length <= 1_000_000 && (!last || (Date.now() - last.t > 5 * 60e3 && last.c !== snap))) hist.push({ t: Date.now(), title: work.title, c: snap });
    while (hist.length > 20 || (hist.length > 1 && hist.reduce((a, v) => a + v.c.length, 0) > 3_000_000)) hist.shift();
    work.history = hist;
  }
  const out = { ...work };
  if (out.locked) {
    if (!S.master || !S.keys.get(S.master.salt)) throw new Error('잠금 세션이 끝났습니다. 다시 잠금 해제 후 저장하세요');
    out.cipher = await encryptContent(contentOf(work)); stripContent(out);
  } else delete out.cipher;
  Object.keys(note).forEach((k) => delete note[k]); Object.assign(note, out);
  await saveNote(note); work.updatedAt = note.updatedAt; o.updateFooter?.();
}
async function makeThumb(pad) {
  if (!pad.data.strokes.length) return null;
  const paper = getComputedStyle(document.documentElement).getPropertyValue('--paper').trim() || '#fff';
  const blob = await pad.toBlob(0.25, paper, true); return blob ? readFileAs(blob) : null;
}
async function closeEditor(rerender = true) {
  const o = S.open; if (!o) return;
  if (o.closing) return o.closing;
  o.closing = (async () => {
    try {
      o.saveNow.cancel?.();
      if (o.dirty || o.saveError) await persistOpen(o); else await o.saving; // a save that is still running finishes first
      const n = o.note;
      if (isEmptyNote(n)) await destroyNote(n);
      else if (n.autoTitle && !n.locked) aiTitle(n);
    } catch (err) { console.error('close failed', err); }
    // whatever happened above, the editor closes
    try { o.editor?.destroy(); o.pad?.destroy(); o.handPad?.destroy(); } catch { /* ignore */ }
    o.panel.classList.remove('open'); setTimeout(() => o.panel.remove(), 180);
    if (S.open === o) { S.open = null; document.body.classList.remove('editing'); }
    if (history.state?.editor) { skipPop = true; setTimeout(() => { skipPop = false; }, 600); history.back(); } // keep the browser/Android back stack in step
    if (rerender) render();
  })();
  return o.closing;
}
let skipPop = false;
// A note the user opened and left without content is removed instead of littering the list
function isEmptyNote(n) {
  if (n.locked || (n.title && !n.autoTitle)) return false;
  if (n.type === 'checklist') return !(n.items || []).some((i) => i.text.trim());
  if (n.type === 'sketch') return !(n.sketch?.strokes || []).length && !(n.recognized || '').trim();
  const text = htmlToText(n.html || '').trim(); const sig = S.profile.signature ? `— ${S.profile.signature}` : null;
  return (!text || text === sig) && !/<(img|table|hr)\b|math-tex|type="checkbox"/.test(n.html || '');
}
function editorMore(anchor) {
  const o = S.open; const { work, note } = o;
  popMenu(anchor, [
    { label: '캘린더 날짜 지정', icon: '📅', onClick: () => reminderDialog(work, () => { o.markDirty(); }, 'date') },
    { label: '폴더 이동', icon: '📁', onClick: async () => { await moveToFolder(note); work.folderId = note.folderId; } },
    { label: '태그 편집', icon: '#', onClick: async () => { const i = h('input', { class: 'input', value: (work.tags || []).join(', '), placeholder: '쉼표로 구분' }); const v = await modal({ title: '태그', body: i, buttons: [{ label: '취소' }, { label: '저장', primary: true, value: () => i.value }] }); if (v != null) { work.tags = v.split(',').map((s) => s.trim()).filter(Boolean); o.markDirty(); } } },
    work.type !== 'sketch' && !work.locked ? { label: '버전 기록', icon: '🕘', onClick: () => showHistory() } : null,
    { sep: true },
    { label: '공유', icon: '📤', onClick: () => shareNote(work) },
    { label: '텍스트(.txt)로 저장', icon: '📄', onClick: () => download(`${safeName(work.title)}.txt`, `${work.title}\n\n${exportText(work)}`, 'text/plain') },
    { label: 'Markdown(.md)로 저장', icon: 'Ⓜ', onClick: () => download(`${safeName(work.title)}.md`, toMarkdown(work), 'text/markdown') },
    work.type === 'sketch' ? { label: 'PNG 이미지로 저장', icon: '🖼', onClick: async () => download(`${safeName(work.title)}.png`, await o.pad.toBlob(1, true)) } : null,
    isNative ? null : { label: '인쇄 / PDF', icon: '🖨', onClick: () => printNote(work) },
    work.reminder || work.date ? { label: 'Google 캘린더에 추가', icon: '🗓', onClick: () => addToGoogleCalendar(work) } : null,
    work.reminder || work.date ? { label: '.ics 일정 파일 저장', icon: '📆', onClick: () => download(`${safeName(work.title)}.ics`, toICS(work), 'text/calendar') } : null,
    { sep: true },
    { label: work.archived ? '보관 해제' : '보관', icon: '🗄', onClick: async () => { work.archived = !work.archived; o.dirty = true; await closeEditor(); toast(work.archived ? '보관함으로 이동' : '보관 해제'); } },
    { label: '복제', icon: '⧉', onClick: async () => { if (await persistOpen(o)) duplicateNote(note); } },
    { label: '휴지통으로', icon: '🗑', danger: true, onClick: async () => {
      work.trashedAt = Date.now(); o.dirty = true; await closeEditor();
      toast('휴지통으로 이동했습니다', 5000, { label: '실행 취소', onClick: async () => { note.trashedAt = null; await saveNote(note); render(); toast('복원했습니다'); } });
    } },
  ]);
}
function showHistory() {
  const o = S.open; const hist = [...(o.note.history || [])].reverse();
  const body = h('div', { class: 'stack' }, hist.length ? hist.map((v) => h('div', { class: 'hist-item' },
    h('div', {}, h('b', {}, fmtDate(v.t)), h('div', { class: 'muted small' }, (o.work.type === 'text' ? htmlToText(v.c) : JSON.parse(v.c).map((i) => i.text).join(', ')).slice(0, 120))),
    h('button', { class: 'btn small', onclick: async () => {
      if (!(await confirmDialog(`${fmtDate(v.t)} 버전으로 되돌릴까요? (현재 내용은 기록에 남습니다)`))) return;
      if (o.work.type === 'text') { o.editor.area.innerHTML = sanitizeHTML(v.c); } else { o.work.items = JSON.parse(v.c); }
      o.dirty = true; const n = o.note; closeHist?.(); await closeEditor(false); openNote(n);
    } }, '복원'))) : h('p', { class: 'muted' }, '아직 저장된 이전 버전이 없습니다. (5분 간격으로 최대 20개 보관)'));
  modal({ title: '버전 기록', body, onOpen: ({ close }) => { closeHist = close; } });
}
let closeHist = null;

// ---------------- checklist ----------------
function buildChecklist(body, work, markDirty) {
  work.items = work.items || [];
  const list = h('div', { class: 'checklist' });
  const progress = h('div', { class: 'cl-progress' });
  const addIn = h('input', { class: 'input', placeholder: '＋ 항목 추가 후 Enter', onkeydown: (e) => { if (e.key === 'Enter' && addIn.value.trim()) { work.items.push({ id: uid(), text: addIn.value.trim(), done: false }); addIn.value = ''; draw(); markDirty(); } } });
  let dragId = null;
  function draw() {
    list.innerHTML = '';
    const done = work.items.filter((i) => i.done).length;
    progress.innerHTML = ''; progress.append(h('div', { class: 'bar' }, h('span', { style: { width: `${work.items.length ? done / work.items.length * 100 : 0}%` } })), h('span', { class: 'muted small' }, `${done}/${work.items.length} 완료`));
    const ordered = [...work.items.filter((i) => !i.done), ...work.items.filter((i) => i.done)];
    for (const it of ordered) {
      const txt = h('input', { class: 'cl-text', value: it.text, 'aria-label': '항목', oninput: () => { it.text = txt.value; markDirty(); },
        onkeydown: (e) => {
          if (e.key === 'Enter') { e.preventDefault(); const idx = work.items.indexOf(it); const ni = { id: uid(), text: '', done: false }; work.items.splice(idx + 1, 0, ni); draw(); markDirty(); list.querySelector(`[data-id="${ni.id}"] .cl-text`)?.focus(); }
          if (e.key === 'Backspace' && !txt.value) { e.preventDefault(); const idx = work.items.indexOf(it); work.items.splice(idx, 1); draw(); markDirty(); list.querySelectorAll('.cl-text')[Math.max(0, idx - 1)]?.focus(); }
        } });
      list.append(h('div', { class: `cl-row ${it.done ? 'done' : ''}`, 'data-id': it.id, draggable: true,
        ondragstart: () => { dragId = it.id; }, ondragover: (e) => e.preventDefault(),
        ondrop: () => { const from = work.items.findIndex((x) => x.id === dragId), to = work.items.indexOf(it); if (from < 0 || from === to) return; const [m] = work.items.splice(from, 1); work.items.splice(to, 0, m); draw(); markDirty(); } },
      h('span', { class: 'drag', title: '끌어서 순서 변경' }, '⋮⋮'),
      h('input', { type: 'checkbox', checked: it.done, 'aria-label': '완료', onchange: (e) => { it.done = e.target.checked; draw(); markDirty(); } }), txt,
      h('button', { class: 'icon-btn small', 'aria-label': '삭제', onclick: () => { work.items.splice(work.items.indexOf(it), 1); draw(); markDirty(); } }, '✕')));
    }
  }
  const tools = h('div', { class: 'row' },
    h('button', { class: 'btn small ghost', onclick: () => { work.items.forEach((i) => { i.done = false; }); draw(); markDirty(); } }, '모두 해제'),
    h('button', { class: 'btn small ghost', onclick: () => { work.items = work.items.filter((i) => !i.done); draw(); markDirty(); } }, '완료 항목 삭제'),
    h('button', { class: 'btn small ghost', onclick: async () => { const ta = h('textarea', { class: 'input', rows: 8, placeholder: '한 줄에 하나씩 붙여넣기' }); const v = await modal({ title: '여러 항목 추가', body: ta, buttons: [{ label: '취소' }, { label: '추가', primary: true, value: () => ta.value }] }); if (v) { v.split('\n').map((s) => s.replace(/^\s*([-*•]|\[.?\])\s*/, '').trim()).filter(Boolean).forEach((t) => work.items.push({ id: uid(), text: t, done: false })); draw(); markDirty(); } } }, '여러 줄 붙여넣기'));
  body.append(progress, addIn, list, tools); draw();
}

// ---------------- sketch ----------------
const PEN_COLORS = ['#1f2937', '#ffffff', '#dc2626', '#ea580c', '#ca8a04', '#16a34a', '#0891b2', '#2563eb', '#7c3aed', '#db2777'];
function buildSketch(body, work, markDirty, { embedded = false } = {}) {
  work.sketch = work.sketch || { bg: 'lined', strokes: [] };
  const host = h('div', { class: 'sketch-wrap' });
  const pad = new SketchPad(host, work.sketch, { onChange: () => { markDirty(); updUndo(); } });
  pad.sensitivity = S.settings.penSensitivity; pad.fingerDraw = S.settings.fingerDraw; pad.size = S.settings.penSize;
  pad.onKeyboardDismiss = keyboardHint;
  pad.color = getComputedStyle(document.documentElement).getPropertyValue('--ink').trim() || '#1f2937';
  if (!embedded) S.open.pad = pad;
  const toolBtns = {};
  const T = (key, icon, label) => (toolBtns[key] = h('button', { class: `tb-btn tool ${pad.tool === key ? 'on' : ''}`, title: label, 'aria-label': label, onclick: (e) => { if (key === 'shape' && pad.tool === 'shape') return shapeMenu(e.currentTarget); setTool(key); if (key === 'shape') shapeMenu(e.currentTarget); } }, icon));
  const setTool = (k) => { pad.tool = k; Object.entries(toolBtns).forEach(([kk, b]) => b.classList.toggle('on', kk === k)); };
  const shapeMenu = (a) => popMenu(a, [['line', '직선', '╱'], ['arrow', '화살표', '↗'], ['rect', '사각형', '▭'], ['ellipse', '원/타원', '◯']].map(([k, l, i]) => ({ label: l, icon: i, checked: pad.shape === k, onClick: () => { pad.shape = k; toolBtns.shape.textContent = i; } })));
  const colorDots = PEN_COLORS.map((c) => h('button', { class: `pen-color ${c === pad.color ? 'sel' : ''}`, style: { background: c }, 'aria-label': `색 ${c}`, onclick: (e) => { pad.color = c; $$('.pen-color', bar).forEach((b) => b.classList.remove('sel')); e.currentTarget.classList.add('sel'); if (['eraser', 'eraserPx', 'hand'].includes(pad.tool)) setTool('pen'); } }));
  const custom = h('input', { type: 'color', class: 'color-input', title: '사용자 색', value: '#1f2937', oninput: () => { pad.color = custom.value; $$('.pen-color', bar).forEach((b) => b.classList.remove('sel')); } });
  const sizeIn = h('input', { type: 'range', min: 1, max: 40, step: 0.5, value: pad.size, 'aria-label': '굵기', oninput: () => { pad.size = +sizeIn.value; sizeLbl.textContent = sizeIn.value; } });
  const sizeLbl = h('span', { class: 'size-lbl' }, String(pad.size));
  const zoomLbl = h('button', { class: 'tb-btn zoom-lbl', title: '100%로', onclick: () => pad.setZoom(1) }, '100%');
  pad.onView = (s) => { zoomLbl.textContent = `${Math.round(s * 100)}%`; };
  const undoB = h('button', { class: 'tb-btn', title: '실행 취소 (Ctrl+Z)', 'aria-label': '실행 취소', onclick: () => pad.undo() }, '↶');
  const redoB = h('button', { class: 'tb-btn', title: '다시 실행 (Ctrl+Y)', 'aria-label': '다시 실행', onclick: () => pad.redo() }, '↷');
  const updUndo = () => { undoB.disabled = !pad.undoStack.length; redoB.disabled = !pad.redoStack.length; };
  const fingerB = h('button', { class: `tb-btn ${pad.fingerDraw ? 'on' : ''}`, title: '손가락으로 그리기 (끄면 손가락은 이동/확대만, 펜 감지 시 자동 손바닥 무시)', onclick: () => { pad.fingerDraw = !pad.fingerDraw; pad.penSeen = false; fingerB.classList.toggle('on', pad.fingerDraw); toast(pad.fingerDraw ? '손가락 그리기 켜짐' : '손가락은 이동/확대 전용'); } }, '☝');
  const bar = h('div', { class: 'toolbar sketch-toolbar', role: 'toolbar' },
    undoB, redoB, h('span', { class: 'tb-sep' }),
    T('pen', '🖊', '펜 (필압)'), T('fountain', '✒️', '만년필 (필압 강함)'), T('pencil', '✏️', '연필'), T('brush', '🖌', '붓'), T('marker', '🖍', '형광펜'),
    T('eraser', h('span', { class: 'tb-lbl' }, '🧽', h('small', {}, '지우개')), '지우개: 닿은 획을 통째로 지움 (S펜 버튼을 누른 채 그어도 지워짐)'),
    T('eraserPx', h('span', { class: 'tb-lbl' }, '◌', h('small', {}, '부분')), '부분 지우개: 문지른 부분만 지움'),
    T('shape', '╱', '도형'), T('hand', '✋', '이동'),
    h('span', { class: 'tb-sep' }), colorDots, custom, h('span', { class: 'tb-sep' }), h('label', { class: 'size-wrap', title: '굵기' }, '굵기', sizeIn, sizeLbl),
    h('span', { class: 'tb-sep' }), h('button', { class: 'tb-btn', 'aria-label': '축소', onclick: () => pad.zoomBy(0.8) }, '－'), zoomLbl, h('button', { class: 'tb-btn', 'aria-label': '확대', onclick: () => pad.zoomBy(1.25) }, '＋'),
    h('button', { class: 'tb-btn', title: '화면 맞춤', onclick: () => pad.fit() }, '⤢'), fingerB,
    h('button', { class: 'tb-btn', title: '배경 / 페이지', onclick: (e) => popMenu(e.currentTarget, [['blank', '무지'], ['lined', '줄 노트'], ['grid', '모눈'], ['dot', '도트']].map(([k, l]) => ({ label: l, checked: pad.data.bg === k, onClick: () => pad.setBg(k) })).concat([{ sep: true }, { label: '페이지 추가', icon: '＋', onClick: () => pad.addPage() }, { label: '전체 지우기', icon: '🗑', danger: true, onClick: async () => { if (await confirmDialog('모든 획을 지울까요? (실행 취소 가능)')) pad.clear(); } }])) }, '📄'),
    h('span', { class: 'tb-sep' }),
    h('button', { class: 'tb-btn rec', title: '손글씨 → 텍스트 변환', onclick: () => recognizeFromPad(pad, 'text', work, embedded) }, '🔤 텍스트'),
    h('button', { class: 'tb-btn rec', title: '손글씨 수식 → 수식(LaTeX) 변환', onclick: () => recognizeFromPad(pad, 'math', work, embedded) }, '∑ 수식'));
  const keys = (e) => {
    if (!host.isConnected) { document.removeEventListener('keydown', keys); return; }
    if (e.target.matches('input, textarea, [contenteditable]')) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? pad.redo() : pad.undo(); }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') { e.preventDefault(); pad.redo(); }
    const map = { p: 'pen', f: 'fountain', b: 'brush', n: 'pencil', h: 'marker', e: 'eraser', s: 'shape', ' ': 'hand' };
    if (!e.ctrlKey && !e.metaKey && map[e.key]) { e.preventDefault(); setTool(map[e.key]); }
  };
  document.addEventListener('keydown', keys);
  body.append(bar, host); updUndo();
  if (!embedded) body.append(sketchTextPanel(work, markDirty));
  return pad;
}
// Handwriting inside a text note: edit in a modal, stored as vectors (note.sketches[id]) + PNG image in the text
async function openSketchModal(work, id, onDone) {
  work.sketches = work.sketches || {};
  const sid = id || uid();
  const data = JSON.parse(JSON.stringify(work.sketches[sid] || { bg: 'blank', strokes: [], h: 900 }));
  const tmp = { sketch: data };
  const body = h('div', { class: 'sketch-modal-body' });
  let pad;
  const res = await modal({ title: '손글씨 삽입', full: true, body, onOpen: () => { pad = buildSketch(body, tmp, () => {}, { embedded: true }); },
    buttons: [{ label: '취소', value: false },
      { label: '🔤 텍스트로 삽입', value: 'text' }, { label: '∑ 수식으로 삽입', value: 'math' },
      { label: '그림으로 삽입', primary: true, value: true }] });
  if (!res || !pad.data.strokes.length) { pad?.destroy(); return; }
  if (res === 'text' || res === 'math') {
    const r = await recognizeWithProgress(pad, res); pad.destroy(); if (!r) return;
    const ed = S.open?.editor;
    if (res === 'math') { const tex = await mathDialog(r.latex); if (tex) ed?.insertMath(tex); }
    else { const t = await resultDialog(r, 'text'); if (t?.text) ed?.insertHTML(textToHTML(t.text)); }
    S.open?.markDirty(); return;
  }
  let src;
  try { src = await readFileAs(await pad.toBlob(1, false, true)); } catch (err) { toast('그림을 만들지 못했습니다: ' + (err?.message || err)); pad.destroy(); return; }
  work.sketches[sid] = pad.data; pad.destroy(); onDone(src, sid); S.open?.markDirty();
}

async function pickImage(insert, file) {
  const handle = async (f) => { if (!f) return; try { insert(await compressImage(f)); } catch { toast('이미지를 불러오지 못했습니다'); } };
  if (file) return handle(file);
  const inp = h('input', { type: 'file', accept: 'image/*', multiple: true });
  inp.onchange = async () => { for (const f of inp.files) await handle(f); };
  inp.click();
}

// ---------------- reminders & dates ----------------
async function reminderDialog(work, done, focus = 'reminder') {
  const r = work.reminder || {};
  const base = r.at ? new Date(r.at) : new Date(Date.now() + 3600e3);
  const dateIn = h('input', { type: 'date', class: 'input', value: ymd(base) });
  const timeIn = h('input', { type: 'time', class: 'input', value: `${String(base.getHours()).padStart(2, '0')}:${String(base.getMinutes()).padStart(2, '0')}` });
  const allDay = h('input', { type: 'checkbox', checked: !!r.allDay, onchange: () => { timeIn.disabled = allDay.checked; } }); timeIn.disabled = !!r.allDay;
  const rep = h('select', { class: 'input' }, [['none', '반복 안 함'], ['daily', '매일'], ['weekly', '매주'], ['monthly', '매월'], ['yearly', '매년']].map(([v, l]) => h('option', { value: v, selected: (r.repeat || 'none') === v }, l)));
  const diary = h('input', { type: 'date', class: 'input', value: work.date || '' });
  const quick = h('div', { class: 'row wrap' }, [['30분 후', 30], ['1시간 후', 60], ['오늘 저녁 9시', 'eve'], ['내일 아침 9시', 'morn']].map(([l, v]) => h('button', { class: 'btn small', onclick: () => {
    let d = new Date(); if (v === 'eve') d.setHours(21, 0, 0, 0); else if (v === 'morn') { d.setDate(d.getDate() + 1); d.setHours(9, 0, 0, 0); } else d = new Date(Date.now() + v * 60e3);
    dateIn.value = ymd(d); timeIn.value = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; allDay.checked = false; timeIn.disabled = false;
  } }, l)));
  const body = h('div', { class: 'stack' },
    h('h3', {}, '⏰ 리마인더 알림'), quick, h('div', { class: 'row' }, dateIn, timeIn), h('label', { class: 'check' }, allDay, ' 하루 종일'), rep,
    h('hr'), h('h3', {}, '📅 캘린더 날짜 (일기 날짜)'), h('p', { class: 'muted small' }, '이 날짜의 캘린더 칸에 노트가 표시됩니다.'), diary,
    h('p', { class: 'muted small' }, '※ 웹앱 알림은 앱(또는 브라우저 탭)이 실행 중일 때 가장 정확합니다. 중요한 일정은 "Google 캘린더에 추가"를 함께 사용하세요.'));
  const v = await modal({ title: '알림 · 날짜', body, onOpen: () => (focus === 'date' ? diary : dateIn).focus(), buttons: [
    { label: '알림 삭제', danger: true, value: 'remove' }, { label: '취소', value: null }, { label: '저장', primary: true, value: 'save' }] });
  if (!v) return;
  work.date = diary.value || null;
  if (v === 'remove') work.reminder = null;
  else if (dateIn.value) {
    const [y, m, d] = dateIn.value.split('-').map(Number); const [hh, mm] = (allDay.checked ? '09:00' : timeIn.value || '09:00').split(':').map(Number);
    work.reminder = { at: new Date(y, m - 1, d, hh, mm).getTime(), allDay: allDay.checked, repeat: rep.value, done: false };
    if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission();
  }
  done();
}
function nextRepeat(at, repeat) {
  const d = new Date(at);
  if (repeat === 'daily') d.setDate(d.getDate() + 1); else if (repeat === 'weekly') d.setDate(d.getDate() + 7);
  else if (repeat === 'monthly') d.setMonth(d.getMonth() + 1); else if (repeat === 'yearly') d.setFullYear(d.getFullYear() + 1);
  return d.getTime();
}
async function checkReminders() {
  const now = Date.now();
  for (const n of S.notes) {
    const r = n.reminder; if (!r || r.done || n.trashedAt || r.at > now) continue;
    const title = displayTitle(n);
    const bodyText = n.locked ? '🔒 잠긴 노트' : notePlainText(n).slice(0, 120);
    try {
      if (!isNative && 'Notification' in window && Notification.permission === 'granted') {
        const reg = await navigator.serviceWorker?.getRegistration().catch(() => null);
        if (reg) reg.showNotification(`⏰ ${title}`, { body: bodyText, tag: n.id, icon: 'icons/icon-192.png', badge: 'icons/icon-192.png', data: { id: n.id } });
        else new Notification(`⏰ ${title}`, { body: bodyText });
      }
    } catch { /* ignore */ }
    toast(`⏰ ${title}`, 5000);
    if (r.repeat && r.repeat !== 'none') { let at = r.at; while (at <= now) at = nextRepeat(at, r.repeat); r.at = at; } else r.done = true;
    await saveNote(n, { touch: false });
  }
}
function gcalDates(work) {
  const f = (d) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const fd = (d) => ymd(d).replace(/-/g, '');
  if (work.reminder && !work.reminder.allDay) { const s = new Date(work.reminder.at); return { s: f(s), e: f(new Date(s.getTime() + 30 * 60e3)), allDay: false }; }
  const d = work.reminder ? new Date(work.reminder.at) : parseYmd(work.date); const e = new Date(d); e.setDate(e.getDate() + 1);
  return { s: fd(d), e: fd(e), allDay: true };
}
function addToGoogleCalendar(work) {
  const { s, e } = gcalDates(work);
  const rr = { daily: 'DAILY', weekly: 'WEEKLY', monthly: 'MONTHLY', yearly: 'YEARLY' }[work.reminder?.repeat];
  const p = new URLSearchParams({ action: 'TEMPLATE', text: work.title || 'WARPS Note', dates: `${s}/${e}`, details: work.locked ? '' : exportText(work).slice(0, 1500) });
  if (rr) p.set('recur', `RRULE:FREQ=${rr}`);
  openExternal(`https://calendar.google.com/calendar/render?${p}`);
}
function toICS(work) {
  const { s, e, allDay } = gcalDates(work); const esc = (t) => String(t).replace(/[\\;,]/g, (m) => '\\' + m).replace(/\n/g, '\\n');
  const rr = { daily: 'DAILY', weekly: 'WEEKLY', monthly: 'MONTHLY', yearly: 'YEARLY' }[work.reminder?.repeat];
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//WARPS Note//KO', 'BEGIN:VEVENT', `UID:${work.id}@warps-note`, `DTSTAMP:${new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')}`,
    allDay ? `DTSTART;VALUE=DATE:${s}` : `DTSTART:${s}`, allDay ? `DTEND;VALUE=DATE:${e}` : `DTEND:${e}`, `SUMMARY:${esc(work.title || 'WARPS Note')}`,
    work.locked ? null : `DESCRIPTION:${esc(exportText(work).slice(0, 1000))}`, rr ? `RRULE:FREQ=${rr}` : null,
    work.reminder ? 'BEGIN:VALARM\r\nACTION:DISPLAY\r\nDESCRIPTION:Reminder\r\nTRIGGER:PT0M\r\nEND:VALARM' : null, 'END:VEVENT', 'END:VCALENDAR'].filter(Boolean).join('\r\n');
}

// ---------------- export helpers ----------------
const safeName = (s) => (s || 'note').replace(/[\\/:*?"<>|]/g, '_').slice(0, 60);
function exportText(n) {
  if (n.type === 'checklist') return (n.items || []).map((i) => `[${i.done ? 'x' : ' '}] ${i.text}`).join('\n');
  if (n.type === 'sketch') return '(손글씨 노트)';
  return htmlToText(n.html || '');
}
function toMarkdown(n) {
  let body;
  if (n.type === 'checklist') body = (n.items || []).map((i) => `- [${i.done ? 'x' : ' '}] ${i.text}`).join('\n');
  else if (n.type === 'sketch') body = '_(손글씨 노트 — PNG로 내보내기 사용)_';
  else {
    const d = new DOMParser().parseFromString(`<body>${n.html || ''}</body>`, 'text/html');
    const md = (el) => [...el.childNodes].map((c) => {
      if (c.nodeType === 3) return c.textContent;
      const inner = md(c); const t = c.tagName;
      if (/^H[1-4]$/.test(t)) return `\n${'#'.repeat(+t[1])} ${inner}\n`;
      if (t === 'B' || t === 'STRONG') return `**${inner}**`; if (t === 'I' || t === 'EM') return `*${inner}*`;
      if (t === 'S' || t === 'STRIKE' || t === 'DEL') return `~~${inner}~~`; if (t === 'MARK') return `==${inner}==`;
      if (t === 'LI') return `\n${c.parentNode.tagName === 'OL' ? '1.' : '-'} ${inner}`;
      if (t === 'BLOCKQUOTE') return `\n> ${inner}\n`; if (t === 'HR') return '\n---\n'; if (t === 'BR') return '\n';
      if (t === 'IMG') return '\n![이미지](embedded)\n'; if (t === 'A') return `[${inner}](${c.getAttribute('href')})`;
      if (t === 'INPUT') return c.hasAttribute('checked') ? '[x] ' : '[ ] ';
      if (t === 'DIV' || t === 'P') return `\n${inner}`;
      return inner;
    }).join('');
    body = md(d.body).replace(/\n{3,}/g, '\n\n').trim();
  }
  return `# ${displayTitle(n)}\n\n${body}\n\n---\n작성: ${fmtDate(n.createdAt)} · 수정: ${fmtDate(n.updatedAt)}\n`;
}
async function shareNote(work) {
  const text = `${work.title}\n\n${exportText(work)}`;
  if (await shareText(work.title, text)) return;
  await navigator.clipboard?.writeText(text); toast('클립보드에 복사했습니다');
}
async function printNote(work) {
  let content;
  if (work.type === 'sketch' && S.open?.pad) content = `<img style="width:100%" src="${await readFileAs(await S.open.pad.toBlob(1, true))}">`;
  else if (work.type === 'checklist') content = `<ul style="list-style:none;padding:0">${(work.items || []).map((i) => `<li>${i.done ? '☑' : '☐'} ${escapeHTML(i.text)}</li>`).join('')}</ul>`;
  else content = sanitizeHTML(S.open?.editor?.getHTML() || work.html || '');
  const w = window.open('', '_blank'); if (!w) return toast('팝업이 차단되었습니다');
  w.document.write(`<!doctype html><meta charset="utf-8"><title>${escapeHTML(work.title)}</title><style>body{font-family:system-ui,'Apple SD Gothic Neo','Malgun Gothic',sans-serif;max-width:800px;margin:32px auto;padding:0 20px;line-height:1.7}img{max-width:100%}table{border-collapse:collapse}td{border:1px solid #ccc;padding:4px 8px}</style><h1>${escapeHTML(work.title || '')}</h1><p style="color:#777">${fmtDate(work.updatedAt)}</p>${content}`);
  w.document.close(); setTimeout(() => w.print(), 400);
}

// ---------------- calendar view ----------------
function viewCalendar() {
  const now = new Date(); if (!S.calMonth) S.calMonth = [now.getFullYear(), now.getMonth()];
  const [y, m] = S.calMonth;
  const live = S.notes.filter((n) => !n.trashedAt && (S.color == null || n.color === S.color));
  const cal = renderCalendar({ year: y, month: m, notes: live, selected: S.calSel, weekStart: S.settings.weekStart,
    onPick: (d) => { S.calSel = d; render(); },
    onNav: (dir) => { if (dir === 0) { S.calMonth = [now.getFullYear(), now.getMonth()]; S.calSel = ymd(now); } else { const d = new Date(y, m + dir, 1); S.calMonth = [d.getFullYear(), d.getMonth()]; } render(); } });
  const day = parseYmd(S.calSel);
  const dayNotes = live.filter((n) => noteDays(n).has(S.calSel)).sort((a, b) => (a.reminder?.at || a.createdAt) - (b.reminder?.at || b.createdAt));
  const side = h('div', { class: 'cal-day' },
    h('div', { class: 'cal-day-head' }, h('h3', {}, `${day.getMonth() + 1}월 ${day.getDate()}일 (${weekdayKo(day)})`),
      h('button', { class: 'btn small primary', onclick: () => newNote('text', { template: 'diary', date: S.calSel }) }, '＋ 일기'),
      h('button', { class: 'btn small', onclick: () => newNote('text', { date: S.calSel }) }, '＋ 노트'),
      h('button', { class: 'btn small', onclick: () => newNote('checklist', { date: S.calSel }) }, '＋ 할 일')),
    dayNotes.length ? h('div', { class: 'note-list' }, dayNotes.map(noteCard)) : h('p', { class: 'muted' }, '이 날의 노트가 없습니다.'));
  // upcoming reminders
  const upcoming = live.filter((n) => n.reminder && !n.reminder.done && n.reminder.at >= Date.now()).sort((a, b) => a.reminder.at - b.reminder.at).slice(0, 6);
  return h('div', { class: 'cal-layout' }, cal, h('div', {}, side, upcoming.length ? h('div', { class: 'upcoming' }, h('h3', {}, '다가오는 알림'), upcoming.map((n) => h('button', { class: 'up-item', onclick: () => openNote(n) }, h('span', { class: 'cdot', style: { background: NOTE_COLORS[n.color].hex } }), h('span', { class: 'grow' }, displayTitle(n)), h('span', { class: 'muted small' }, fmtDate(n.reminder.at, !n.reminder.allDay))))) : null));
}

// ---------------- profile ----------------
function viewProfile() {
  const p = { ...S.profile };
  const F = (key, label, type = 'text', attrs = {}) => h('label', { class: 'field' }, h('span', {}, label),
    type === 'textarea' ? h('textarea', { class: 'input', rows: 3, oninput: (e) => { p[key] = e.target.value; }, ...attrs }, p[key] || '') :
      h('input', { class: 'input', type, value: p[key] || '', oninput: (e) => { p[key] = e.target.value; }, ...attrs }));
  const avatarImg = h('div', { class: 'avatar big' }, p.avatar ? h('img', { src: p.avatar, alt: '프로필 사진' }) : h('span', {}, (p.nickname || p.name || 'W').slice(0, 1)));
  const pickAvatar = () => { const i = h('input', { type: 'file', accept: 'image/*' }); i.onchange = async () => { if (!i.files[0]) return; p.avatar = await compressImage(i.files[0], 400, 0.85); avatarImg.innerHTML = ''; avatarImg.append(h('img', { src: p.avatar, alt: '' })); }; i.click(); };
  const live = S.notes.filter((n) => !n.trashedAt); const items = live.flatMap((n) => n.items || []);
  const stats = [['전체 노트', live.length], ['체크리스트 완료율', items.length ? `${Math.round(items.filter((i) => i.done).length / items.length * 100)}%` : '-'], ['손글씨', live.filter((n) => n.type === 'sketch').length], ['잠긴 노트', live.filter((n) => n.locked).length], ['사용 시작', fmtDate(S.meta.firstRun, false)]];
  const g = S.profile.google;
  return h('div', { class: 'page narrow' },
    h('section', { class: 'card profile-head' }, avatarImg, h('div', { class: 'stack' }, h('h2', {}, p.nickname || p.name || '사용자'), h('div', { class: 'row wrap' },
      h('button', { class: 'btn small', onclick: pickAvatar }, '사진 변경'), p.avatar ? h('button', { class: 'btn small ghost', onclick: () => { p.avatar = ''; avatarImg.innerHTML = '<span>W</span>'; } }, '사진 삭제') : null,
      g?.picture ? h('button', { class: 'btn small ghost', onclick: () => { p.avatar = g.picture; avatarImg.innerHTML = ''; avatarImg.append(h('img', { src: g.picture, alt: '' })); } }, 'Google 사진 사용') : null))),
    h('section', { class: 'card' }, h('h3', {}, '기본 정보'), h('div', { class: 'grid2' },
      F('name', '이름', 'text', { autocomplete: 'name' }), F('nickname', '닉네임 (표시 이름)'), F('email', '이메일', 'email', { autocomplete: 'email' }), F('phone', '전화번호', 'tel', { autocomplete: 'tel' }),
      F('birthday', '생년월일', 'date'), F('org', '소속 / 회사'), F('title', '직책 / 직업'), F('homepage', '홈페이지', 'url', { placeholder: 'https://' })),
    F('bio', '자기소개 / 메모', 'textarea'), F('signature', '노트 서명 (새 텍스트 노트 하단에 자동 삽입)', 'text', { placeholder: '예: 홍길동 드림' }),
    h('div', { class: 'row end' }, h('button', { class: 'btn primary', onclick: async () => { Object.assign(S.profile, p); await saveProfile(); toast('사용자 정보를 저장했습니다'); render(); } }, '저장'))),
    h('section', { class: 'card' }, h('h3', {}, 'Google 계정 연동'),
      g ? h('div', { class: 'row' }, g.picture ? h('img', { class: 'g-pic', src: g.picture, alt: '' }) : null, h('div', { class: 'grow' }, h('b', {}, g.name || ''), h('div', { class: 'muted small' }, g.email)), h('span', { class: `chip ${gdrive.isSignedIn() ? 'ok' : ''}` }, gdrive.isSignedIn() ? '연결됨' : '재연결 필요')) : h('p', { class: 'muted' }, '연결된 Google 계정이 없습니다.'),
      h('div', { class: 'row wrap' }, h('button', { class: 'btn primary', onclick: connectGoogle }, g ? '다시 연결 / 지금 동기화' : 'Google 계정 연결'), g ? h('button', { class: 'btn ghost', onclick: disconnectGoogle }, '연결 해제') : null),
      h('p', { class: 'muted small' }, '노트는 내 Google Drive의 앱 전용 숨김 폴더(appDataFolder)에 저장되어 다른 앱이나 Drive 목록에 보이지 않습니다. 잠긴 노트는 기기에서 암호화된 상태로만 업로드됩니다.')),
    h('section', { class: 'card' }, h('h3', {}, '사용 통계'), h('div', { class: 'stats' }, stats.map(([l, v]) => h('div', { class: 'stat' }, h('b', {}, v), h('span', {}, l))))));
}

// ---------------- settings ----------------
function viewSettings() {
  const st = S.settings;
  const set = async (k, v, rerender = true) => { st[k] = v; await saveSettings(); applyTheme(st); if (rerender) render(); };
  const themeCards = h('div', { class: 'theme-grid' }, [['auto', { name: '시스템 따라가기', v: THEMES.light.v, auto: true }], ...Object.entries(THEMES)].map(([k, t]) => h('button', {
    class: `theme-card ${st.theme === k ? 'sel' : ''}`, onclick: () => set('theme', k), 'aria-label': t.name, 'aria-pressed': st.theme === k,
    style: t.auto ? { background: 'linear-gradient(135deg,#ffffff 50%,#0f1115 50%)' } : { background: t.v.bg, color: t.v.text, borderColor: t.v.border } },
  h('div', { class: 'tc-bar', style: { background: t.auto ? '#4f46e5' : t.v.accent } }), h('div', { class: 'tc-card', style: { background: t.auto ? '#fff8' : t.v.surface } }), h('span', { style: t.auto ? { color: '#4f46e5', fontWeight: 700 } : {} }, t.name))));
  const accent = h('div', { class: 'row wrap' }, h('button', { class: `swatch ${!st.accent ? 'sel' : ''}`, title: '테마 기본', style: { background: 'conic-gradient(red,orange,yellow,green,blue,violet,red)' }, onclick: () => set('accent', null) }),
    ACCENTS.map((c) => h('button', { class: `swatch ${st.accent === c ? 'sel' : ''}`, style: { background: c }, 'aria-label': c, onclick: () => set('accent', c) })),
    h('input', { type: 'color', class: 'color-input', value: st.accent || '#4f46e5', onchange: (e) => set('accent', e.target.value) }));
  const sel = (key, opts, rerender = true) => h('select', { class: 'input', onchange: (e) => set(key, isNaN(+e.target.value) || e.target.value === '' ? e.target.value : +e.target.value, rerender) }, opts.map(([v, l]) => h('option', { value: v, selected: String(st[key]) === String(v) }, l)));
  const toggle = (key, rerender = false) => h('input', { type: 'checkbox', class: 'switch', checked: !!st[key], onchange: (e) => set(key, e.target.checked, rerender) });
  const Row = (label, ctrl, hint) => h('div', { class: 'set-row' }, h('div', {}, h('div', {}, label), hint ? h('div', { class: 'muted small' }, hint) : null), ctrl);
  const clientIn = h('input', { class: 'input', value: st.gClientId, placeholder: 'xxxxxxxx.apps.googleusercontent.com', onchange: (e) => set('gClientId', e.target.value.trim(), false) });
  return h('div', { class: 'page narrow' },
    h('section', { class: 'card' }, h('h3', {}, '🎨 화면 스타일'), themeCards,
      Row('강조 색상', accent), Row('글꼴', sel('font', FONT_CHOICES.map(([k, l]) => [k, l]))),
      Row('글자 크기', h('div', { class: 'row' }, h('input', { type: 'range', min: 80, max: 140, step: 5, value: st.fontScale, oninput: (e) => { st.fontScale = +e.target.value; applyTheme(st); e.target.nextSibling.textContent = `${st.fontScale}%`; }, onchange: () => saveSettings() }), h('span', { class: 'size-lbl' }, `${st.fontScale}%`))),
      Row('화면 밀도', sel('density', [['comfortable', '보통'], ['compact', '촘촘하게'], ['spacious', '넓게']])),
      Row('노트 목록 보기', sel('layout', [['grid', '격자 (카드)'], ['list', '목록']])),
      Row('미리보기 표시', toggle('showPreview', true)),
      Row('새 노트 기본 색상', h('div', { class: 'row wrap' }, NOTE_COLORS.map((c, i) => h('button', { class: `swatch ${st.defaultColor === i ? 'sel' : ''}`, style: { background: c.hex }, title: c.name, onclick: () => set('defaultColor', i) })))),
      Row('주 시작 요일', sel('weekStart', [[0, '일요일'], [1, '월요일']]))),
    h('section', { class: 'card' }, h('h3', {}, '✍️ 손글씨 / 펜'),
      Row('필압 민감도', h('div', { class: 'row' }, h('input', { type: 'range', min: 0, max: 1.5, step: 0.1, value: st.penSensitivity, oninput: (e) => { e.target.nextSibling.textContent = e.target.value; }, onchange: (e) => set('penSensitivity', +e.target.value, false) }), h('span', { class: 'size-lbl' }, st.penSensitivity)), '0 = 필압 무시(균일한 굵기), 1 = 기본, 1.5 = 강하게'),
      Row('손가락으로 그리기', toggle('fingerDraw'), '전자펜이 감지되면 손바닥 오작동 방지를 위해 손가락은 자동으로 이동/확대 전용이 됩니다.'),
      Row('기본 펜 굵기', sel('penSize', [[2, '가늘게'], [4, '보통'], [6, '굵게'], [10, '아주 굵게']], false))),
    viewRecognitionSettings(Row, sel),
    h('section', { class: 'card' }, h('h3', {}, '🔒 보안'),
      Row('마스터 비밀번호', h('div', { class: 'row' }, S.master ? h('button', { class: 'btn small', onclick: changeMaster }, '변경') : h('button', { class: 'btn small primary', onclick: async () => { await ensureMaster(); render(); } }, '설정')), S.master ? '설정됨 · AES-256-GCM / PBKDF2 310,000회' : '잠긴 노트와 앱 잠금에 사용'),
      Row('앱 실행 시 잠금', h('input', { type: 'checkbox', class: 'switch', checked: st.appLock, onchange: async (e) => { if (e.target.checked && !(await ensureMaster())) { e.target.checked = false; return; } set('appLock', e.target.checked, false); } }), '앱을 열 때 마스터 비밀번호 요구'),
      Row('자동 잠금', sel('autoLockMin', [[1, '1분'], [5, '5분'], [15, '15분'], [60, '1시간'], [0, '앱을 닫을 때까지']], false), '잠긴 노트를 연 뒤 다시 잠기는 시간'),
      Row('지금 잠그기', h('button', { class: 'btn small', onclick: () => { lockSession(); sessionPassword = null; toast('잠금 세션을 종료했습니다'); } }, '잠금'))),
    h('section', { class: 'card' }, h('h3', {}, '☁️ Google 동기화'),
      isDesktop ? h('div', { class: 'stack' },
        h('label', { class: 'field' }, h('span', {}, '데스크톱 OAuth 클라이언트 ID (Windows 앱용)'), h('input', { class: 'input', value: st.gDesktopClientId, placeholder: 'xxxx.apps.googleusercontent.com', onchange: (e) => set('gDesktopClientId', e.target.value.trim(), false) })),
        h('label', { class: 'field' }, h('span', {}, '데스크톱 클라이언트 보안 비밀번호'), h('input', { class: 'input', type: 'password', value: st.gDesktopSecret, onchange: (e) => set('gDesktopSecret', e.target.value.trim(), false) })),
        h('p', { class: 'muted small' }, 'Google Cloud Console에서 OAuth 클라이언트 ID 유형을 "데스크톱 앱"으로 만들어 입력하세요. 로그인은 기본 브라우저에서 진행됩니다.'))
        : h('label', { class: 'field' }, h('span', {}, 'Google OAuth Client ID'), clientIn),
      h('details', { class: 'help' }, h('summary', {}, 'Client ID 발급 방법'), h('ol', {},
        h('li', {}, 'Google Cloud Console → 새 프로젝트 생성'), h('li', {}, 'API 및 서비스 → 라이브러리 → "Google Drive API" 사용 설정'),
        h('li', {}, 'OAuth 동의 화면 구성 (외부, 테스트 사용자에 내 Gmail 추가)'), h('li', {}, '사용자 인증 정보 → OAuth 클라이언트 ID → 웹 애플리케이션'),
        h('li', {}, `승인된 JavaScript 원본에 ${location.origin} 추가`), h('li', {}, '발급된 클라이언트 ID를 위에 붙여넣기'))),
      Row('자동 동기화', toggle('autoSync'), '연결된 동안 변경 20초 후 자동 업로드'),
      h('div', { class: 'row wrap' }, h('button', { class: 'btn primary', onclick: connectGoogle }, S.profile.google ? '지금 동기화' : 'Google 계정 연결'),
        S.profile.google ? h('button', { class: 'btn ghost', onclick: disconnectGoogle }, '연결 해제') : null),
      h('p', { class: 'muted small' }, `마지막 동기화: ${S.sync.last ? fmtDate(S.sync.last) : '없음'}`)),
    h('section', { class: 'card' }, h('h3', {}, '🗑 데이터'),
      Row('휴지통 자동 비우기', sel('trashDays', [[7, '7일 후'], [30, '30일 후'], [90, '90일 후'], [0, '사용 안 함']], false)),
      Row('모든 데이터 삭제', h('button', { class: 'btn small danger', onclick: async () => { if (await confirmDialog('이 기기의 모든 노트와 설정을 삭제합니다. 계속할까요?', { danger: true, okLabel: '모두 삭제' })) { await db.clearAll(); location.reload(); } } }, '삭제'), '먼저 백업을 내보내는 것을 권장합니다')),
    h('section', { class: 'card' }, h('h3', {}, 'ℹ️ 정보'), h('p', { class: 'muted small' }, 'WARPS Note v1.3 · 오프라인 지원 · 홈 화면에 추가하면 앱처럼 실행됩니다.'),
      h('p', { class: 'muted small' }, '단축키: Ctrl+K 검색 · Ctrl+Alt+N 새 노트 · Ctrl+D 날짜 삽입 · Esc 닫기 · 손글씨에서 P/F/N/B/H/E/S 도구 전환')));
}
async function changeMaster() {
  if (!(await unlockSession('현재 마스터 비밀번호를 입력하세요.'))) return;
  const r = await passwordDialog({ title: '새 마스터 비밀번호', confirm: true }); if (!r) return;
  const locked = S.notes.filter((n) => n.locked && n.cipher);
  const plain = [];
  for (const n of locked) { try { plain.push([n, await decryptContent(n.cipher)]); } catch { toast(`"${n.title}" 복호화 실패 — 변경을 중단합니다`); return; } }
  const { master, key } = await createMaster(r.password); master.hint = r.hint || '';
  S.master = master; S.keys.clear(); S.keys.set(master.salt, key); sessionPassword = r.password; S.unlockedAt = Date.now();
  for (const [n, c] of plain) { n.cipher = await encryptContent(c); await saveNote(n); }
  await db.set('master', master); toast(`마스터 비밀번호를 변경했습니다 (${locked.length}개 노트 재암호화)`);
}

// ---------------- import / backup ----------------
function viewImport() {
  const fileIn = h('input', { type: 'file', class: 'input', accept: '.doc,.dat,.backup,.json,.txt,*/*' });
  const pwIn = h('input', { type: 'text', class: 'input', value: '0000', placeholder: '백업 비밀번호 (기본 0000)' });
  const out = h('div', { class: 'stack' });
  const runColorNote = async () => {
    const f = fileIn.files[0]; if (!f) return toast('노트앱 백업 파일을 선택하세요');
    out.innerHTML = ''; out.append(h('p', { class: 'muted' }, '분석 중…'));
    try {
      const { notes, variant } = await importColorNoteFile(f, pwIn.value);
      const existing = new Set(S.notes.map((n) => n.source?.app === 'colornote' ? `${n.source.id}-${n.createdAt}` : null).filter(Boolean));
      const fresh = notes.filter((n) => !existing.has(`${n.source.id}-${n.createdAt}`));
      const cnt = (fn) => notes.filter(fn).length;
      const inclArchived = h('input', { type: 'checkbox', checked: true });
      out.innerHTML = '';
      out.append(h('div', { class: 'card inset' }, h('b', {}, `${notes.length}개 노트를 찾았습니다`), h('div', { class: 'muted small' }, variant.plain ? '형식: 복호화된 JSON' : `형식: 암호화 백업 (offset ${variant.offset})`),
        h('ul', { class: 'muted small' }, h('li', {}, `텍스트 ${cnt((n) => n.type === 'text')}개 · 체크리스트 ${cnt((n) => n.type === 'checklist')}개`), h('li', {}, `보관/비활성 ${cnt((n) => n.archived)}개 · 리마인더 ${cnt((n) => n.reminder)}개`),
          cnt((n) => n.tags.includes('잠김-원본')) ? h('li', {}, `⚠ 원래 앱에서 잠긴 노트 ${cnt((n) => n.tags.includes('잠김-원본'))}개는 내용이 암호화되어 있어 제목만 가져옵니다.`) : null,
          notes.length - fresh.length ? h('li', {}, `이미 가져온 노트 ${notes.length - fresh.length}개는 건너뜁니다.`) : null),
        h('label', { class: 'check' }, inclArchived, ' 보관/비활성 노트도 가져오기'),
        h('div', { class: 'row' }, h('button', { class: 'btn primary', onclick: async () => {
          let f2 = S.foldersMeta.list.find((x) => x.name === '가져온 노트'); if (!f2) { f2 = { id: uid(), name: '가져온 노트', color: '#f59e0b' }; S.foldersMeta.list.push(f2); await saveFolders(); }
          const sel = fresh.filter((n) => inclArchived.checked || !n.archived); sel.forEach((n) => { n.folderId = f2.id; });
          S.notes.push(...sel); await db.putNotes(sel); scheduleSync(); toast(`${sel.length}개 노트를 가져왔습니다`); S.folder = f2.id; go('all');
        } }, `${fresh.length}개 가져오기`))));
    } catch (e) { out.innerHTML = ''; out.append(h('p', { class: 'error-text' }, e.message)); }
  };
  const txtIn = h('input', { type: 'file', class: 'input', multiple: true, accept: '.txt,.md,text/plain' });
  const backupIn = h('input', { type: 'file', class: 'input', accept: '.json,.warps' });
  return h('div', { class: 'page narrow' },
    h('section', { class: 'card' }, h('h3', {}, '📥 다른 노트앱에서 가져오기'),
      h('ol', { class: 'muted small' },
        h('li', {}, '사용하던 노트앱 → 설정 → 백업에서 "기기 저장소에 백업"을 실행합니다. 백업 비밀번호를 바꾸지 않았다면 보통 0000 입니다.'),
        h('li', {}, '파일 관리자에서 그 앱의 백업 폴더를 열어 가장 최근 백업 파일(.doc / .dat / .backup)을 이 기기로 옮깁니다.'),
        h('li', {}, '아래에서 파일을 선택하고 "분석"을 누릅니다. 텍스트·체크리스트·색상·생성/수정일·리마인더·보관 상태를 가져옵니다.')),
      h('label', { class: 'field' }, h('span', {}, '백업 파일 (.doc / .dat / .backup / 복호화된 .json)'), fileIn),
      h('label', { class: 'field' }, h('span', {}, '백업 비밀번호'), pwIn),
      h('div', { class: 'row' }, h('button', { class: 'btn primary', onclick: runColorNote }, '분석')), out,
      h('p', { class: 'muted small' }, '※ 노트앱 백업 형식은 공개 문서가 없는 비공식 형식이라 앱 버전에 따라 인식되지 않을 수 있습니다. 이 경우 원래 앱에서 노트를 "텍스트로 공유/내보내기" 한 뒤 아래 텍스트 파일 가져오기를 사용하세요.')),
    h('section', { class: 'card' }, h('h3', {}, '📸 캡처·사진에서 텍스트 추출'),
      h('p', { class: 'muted small' }, isNative ? '갤러리의 스크린샷/사진을 고르거나, 다른 앱의 "공유 → WARPS Note"로 보내면 화면의 텍스트만 깔끔하게 정리해 노트로 저장합니다.' : '스크린샷/사진을 고르면 화면의 텍스트만 깔끔하게 정리해 노트로 저장합니다. (웹에서는 Claude API 키 필요)'),
      h('div', { class: 'row' }, h('button', { class: 'btn primary', onclick: () => pickImagesForOCR() }, '이미지 선택'))),
    h('section', { class: 'card' }, h('h3', {}, '📄 텍스트 파일 가져오기'), h('p', { class: 'muted small' }, '.txt / .md 파일 각각을 하나의 노트로 만듭니다. 첫 줄이 제목이 됩니다.'), txtIn,
      h('div', { class: 'row' }, h('button', { class: 'btn', onclick: async () => {
        const arr = [];
        for (const f of txtIn.files) { const t = await readFileAs(f, 'text'); const [first, ...rest] = t.split('\n'); arr.push({ id: uid(), type: 'text', title: first.replace(/^#\s*/, '').slice(0, 80) || f.name, html: textToHTML(rest.join('\n').trim()), color: S.settings.defaultColor, createdAt: f.lastModified || Date.now(), updatedAt: f.lastModified || Date.now(), tags: [], pinned: false, archived: false, trashedAt: null, folderId: null }); }
        S.notes.push(...arr); await db.putNotes(arr); scheduleSync(); toast(`${arr.length}개 노트를 가져왔습니다`); go('all');
      } }, '가져오기'))),
    h('section', { class: 'card' }, h('h3', {}, '💾 WARPS 백업'),
      h('div', { class: 'row wrap' }, h('button', { class: 'btn primary', onclick: () => exportBackup(false) }, '백업 내보내기'), h('button', { class: 'btn', onclick: () => exportBackup(true) }, '암호화 백업 내보내기'),
        h('button', { class: 'btn', onclick: () => download(`warps-notes-${ymd(new Date())}.md`, S.notes.filter((n) => !n.trashedAt && !n.locked).map(toMarkdown).join('\n\n'), 'text/markdown') }, '전체 Markdown')),
      h('label', { class: 'field' }, h('span', {}, '백업 복원 (기존 노트와 병합, 최신 수정본 유지)'), backupIn),
      h('div', { class: 'row' }, h('button', { class: 'btn', onclick: () => backupIn.files[0] && importBackup(backupIn.files[0]) }, '복원'))));
}
function snapshot() { return { app: 'warps-note', version: 1, exportedAt: Date.now(), notes: S.notes, tombstones: S.tombstones, profile: S.profile, foldersMeta: S.foldersMeta, master: S.master }; }
async function exportBackup(encrypted) {
  let data = snapshot();
  if (encrypted) {
    const r = await passwordDialog({ title: '백업 비밀번호', message: '복원할 때 이 비밀번호가 필요합니다.', confirm: true }); if (!r) return;
    const salt = b64.enc(crypto.getRandomValues(new Uint8Array(16))); const key = await deriveKey(r.password, salt);
    data = { app: 'warps-note', encrypted: true, salt, ...(await encryptJSON(key, data)) };
  }
  download(`warps-note-backup-${ymd(new Date())}.json`, JSON.stringify(data), 'application/json'); toast('백업 파일을 저장했습니다');
}
async function importBackup(file) {
  try {
    let data = JSON.parse(await readFileAs(file, 'text'));
    if (data.encrypted) { const pw = await passwordDialog({ title: '백업 비밀번호' }); if (!pw) return; const key = await deriveKey(pw, data.salt); data = await decryptJSON(key, data); }
    if (data.app !== 'warps-note') throw new Error('WARPS 백업 파일이 아닙니다');
    await applyMerged(mergeData(snapshot(), data)); toast(`복원 완료 (${S.notes.length}개 노트)`); go('all');
  } catch (e) { toast('복원 실패: ' + (e.message || '비밀번호 오류')); }
}
async function applyMerged(m) {
  S.notes = m.notes.map((n) => ({ ...n, html: n.html != null ? sanitizeHTML(n.html) : n.html }));
  S.tombstones = m.tombstones; if (m.profile) S.profile = { ...DEFAULT_PROFILE, ...m.profile }; if (m.foldersMeta) S.foldersMeta = m.foldersMeta;
  if (!S.master && m.master) { S.master = m.master; await db.set('master', S.master); }
  const keep = new Set(S.notes.map((n) => n.id));
  for (const n of await db.allNotes()) if (!keep.has(n.id)) await db.deleteNote(n.id);
  await db.putNotes(S.notes); await db.set('tombstones', S.tombstones); await db.set('profile', S.profile); await db.set('folders', S.foldersMeta);
}

// ---------------- Google sync ----------------
function renderSyncBadge() {
  const b = $('#sync-btn'); if (!b) return;
  const st = S.sync.state; b.dataset.state = st;
  b.title = { off: 'Google 동기화 꺼짐 — 눌러서 연결', idle: `동기화됨 ${S.sync.last ? fmtRelative(S.sync.last) : ''}`, busy: '동기화 중…', error: '동기화 오류 — 눌러서 재시도', pending: '변경 사항 업로드 대기' }[st];
}
async function connectGoogle() {
  try {
    if (!S.settings.gClientId && !isDesktop) { go('settings'); toast('먼저 Google OAuth Client ID를 입력하세요', 4000); return; }
    if (!gdrive.isSignedIn()) {
      if (isNative) { const t = await nativeGoogleToken(S.settings.gClientId, ['https://www.googleapis.com/auth/drive.appdata']); gdrive.setToken(t.token, t.expiresIn); }
      else if (isDesktop) {
        if (!S.settings.gDesktopClientId) { go('settings'); toast('설정 > Google 동기화에 데스크톱 OAuth 클라이언트 ID를 입력하세요', 4500); return; }
        toast('브라우저에서 Google 로그인을 완료하세요', 4000);
        const t = await desktopGoogleToken(S.settings.gDesktopClientId, S.settings.gDesktopSecret, ['https://www.googleapis.com/auth/drive.appdata', 'openid', 'email', 'profile']);
        gdrive.setToken(t.token, t.expiresIn);
      }
      else await gdrive.signIn(S.settings.gClientId, { prompt: S.profile.google ? '' : 'consent' });
    }
    const info = await gdrive.userInfo();
    S.profile.google = { email: info.email, name: info.name, picture: info.picture, sub: info.sub };
    if (!S.profile.email) S.profile.email = info.email; if (!S.profile.name) S.profile.name = info.name || ''; if (!S.profile.avatar && info.picture) S.profile.avatar = info.picture;
    await db.set('profile', S.profile);
    await syncNow(); render();
  } catch (e) { S.sync.state = 'error'; renderSyncBadge(); toast(e.message, 4000); }
}
async function disconnectGoogle() {
  if (!(await confirmDialog('Google 계정 연결을 해제할까요? 이 기기의 노트는 그대로 유지됩니다.'))) return;
  gdrive.signOut(); if (isNative) nativeGoogleLogout(); S.profile.google = null; S.sync.state = 'off'; await db.set('profile', S.profile); render();
}
let syncing = false;
async function syncNow() {
  if (syncing || !gdrive.isSignedIn()) return; syncing = true; S.sync.state = 'busy'; renderSyncBadge();
  try {
    if (S.open?.dirty) await persistOpen();
    const file = await gdrive.findFile();
    if (file) { const remote = await gdrive.download(file.id); await applyMerged(mergeData(snapshot(), remote)); }
    await gdrive.upload(snapshot(), file?.id);
    S.sync.last = Date.now(); S.meta.lastSync = S.sync.last; await db.set('meta', S.meta); S.sync.state = 'idle';
    if (!S.open) render();
  } catch (e) { S.sync.state = e.code === 'auth' ? 'off' : 'error'; toast('동기화 실패: ' + e.message, 4000); }
  finally { syncing = false; renderSyncBadge(); }
}
const autoSync = debounce(() => { if (S.settings.autoSync && gdrive.isSignedIn()) syncNow(); }, 20000);
function scheduleSync() { if (gdrive.isSignedIn()) { S.sync.state = 'pending'; renderSyncBadge(); autoSync(); } }

// ---------------- app lock ----------------
async function appLockGate() {
  if (!S.settings.appLock || !S.master) return;
  const gate = h('div', { class: 'lock-screen' }, h('div', { class: 'lock-box' }, h('img', { src: 'icons/icon.svg', alt: '', width: 72, height: 72 }), h('h1', {}, 'WARPS Note'), h('p', { class: 'muted' }, '잠겨 있습니다')));
  document.body.append(gate);
  const form = h('form', { class: 'stack' }); const pw = h('input', { type: 'password', class: 'input', placeholder: '마스터 비밀번호', autocomplete: 'current-password' }); const err = h('div', { class: 'error-text' });
  form.append(pw, h('button', { class: 'btn primary block' }, '잠금 해제'), S.master.hint ? h('p', { class: 'muted small' }, `힌트: ${S.master.hint}`) : null, err);
  gate.firstChild.append(form); pw.focus();
  await new Promise((res) => {
    form.onsubmit = async (e) => { e.preventDefault(); err.textContent = '확인 중…'; const k = await verifyMaster(S.master, pw.value); if (k) { S.keys.set(S.master.salt, k); sessionPassword = pw.value; S.unlockedAt = Date.now(); gate.remove(); res(); } else { err.textContent = '비밀번호가 올바르지 않습니다'; pw.select(); } };
  });
}

// ---------------- boot ----------------
async function purgeTrash() {
  const days = S.settings.trashDays; if (!days) return;
  for (const n of S.notes.filter((x) => x.trashedAt && Date.now() - x.trashedAt > days * 86400e3)) await destroyNote(n);
}
function bindGlobal() {
  $('#menu-btn').onclick = () => document.body.classList.toggle('drawer-open');
  $('#scrim').onclick = () => document.body.classList.remove('drawer-open');
  $('#fab').onclick = (e) => newNoteMenu(e.currentTarget);
  $('#fab').oncontextmenu = (e) => { e.preventDefault(); newNote('text'); };
  $('#sync-btn').onclick = () => (gdrive.isSignedIn() ? syncNow() : connectGoogle());
  $('#help-btn').onclick = () => go('help');
  $('#theme-btn').onclick = (e) => popMenu(e.currentTarget, [['auto', '시스템'], ...Object.entries(THEMES).map(([k, t]) => [k, t.name])].map(([k, l]) => ({ label: l, checked: S.settings.theme === k, onClick: async () => { S.settings.theme = k; await saveSettings(); applyTheme(S.settings); render(); } })));
  const search = $('#search');
  search.oninput = debounce(() => { S.q = search.value; if (['calendar', 'settings', 'profile', 'import'].includes(S.view)) S.view = 'all'; render(); }, 150);
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); search.focus(); }
    if ((e.ctrlKey || e.metaKey) && e.altKey && e.key.toLowerCase() === 'n') { e.preventDefault(); newNote('text'); }
    if (e.key === 'Escape' && S.open && !$('.modal-wrap') && !$('.image-viewer') && !$('.pop-menu')) closeEditor();
  });
  window.addEventListener('popstate', () => { if (skipPop) { skipPop = false; return; } if (S.open) closeEditor(); });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { if (S.open?.dirty) persistOpen(); S.hiddenAt = Date.now(); }
    else if (S.hiddenAt && S.settings.autoLockMin && Date.now() - S.hiddenAt > S.settings.autoLockMin * 60e3) {
      (async () => {
        if (S.open?.work.locked) { await closeEditor(); toast('자동 잠금되었습니다'); } // save with the key first, then forget it
        lockSession(); sessionPassword = null;
        if (S.settings.appLock) appLockGate();
      })();
    }
  });
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { applyTheme(S.settings); setStatusBar(themeBar()); });
  new MutationObserver(() => setStatusBar(themeBar())).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'style'] });
  window.addEventListener('beforeunload', () => { if (S.open?.dirty) persistOpen(); });
  // nothing fails silently: unexpected errors are shown once instead of leaving the screen half-working
  let lastErr = 0;
  const report = (err) => { console.error(err); if (Date.now() - lastErr > 8000) { lastErr = Date.now(); toast('문제가 발생했습니다: ' + String(err?.message || err).slice(0, 120), 5000); } };
  window.addEventListener('error', (e) => { if (e.error) report(e.error); });
  window.addEventListener('unhandledrejection', (e) => report(e.reason));
  // auto-lock open locked note
  setInterval(async () => { if (S.open?.work.locked && !sessionValid()) { await closeEditor(); lockSession(); sessionPassword = null; toast('자동 잠금되었습니다'); } }, 15000);
  setInterval(checkReminders, 30000);
  navigator.serviceWorker?.addEventListener('message', (e) => { if (e.data?.openNote) { const n = S.notes.find((x) => x.id === e.data.openNote); if (n) openNote(n); } });
}

// ---------------- recognition: handwriting -> text / math, screenshot -> text ----------------
function busy(msg) {
  const el = h('div', { class: 'busy-overlay', role: 'status' }, h('div', { class: 'busy-box' }, h('div', { class: 'spinner' }), h('div', {}, msg)));
  document.body.append(el); return () => el.remove();
}
async function recognizeWithProgress(pad, mode, { quiet = false } = {}) {
  if (!pad.data.strokes.length) { if (!quiet) toast('먼저 손글씨를 쓰세요'); return null; }
  if ((mode === 'math' || !isNative || S.settings.inkEngine === 'claude') && !S.settings.claudeKey) { needKey(mode === 'math' ? '손글씨 수식 인식' : '손글씨 인식'); return null; }
  const done = quiet ? () => {} : busy(mode === 'math' ? '수식을 인식하는 중…' : '손글씨를 인식하는 중…');
  try {
    const strokes = pad.inkStrokes(); // taken together with the picture, before anything is awaited
    const blob = await pad.toBlob(1, '#ffffff', true, '#111111');
    return await recognizeHandwriting({ mode, strokes, pngDataURL: await readFileAs(blob), settings: S.settings });
  } catch (e) { toast('인식 실패: ' + (e.message || e), 4500); return null; } finally { done(); }
}
function needKey(feature) {
  modal({ title: 'AI 인식 설정 필요', body: h('div', { class: 'stack' }, h('p', {}, `${feature}에는 Anthropic(Claude) API 키가 필요합니다.`),
    isNative ? h('p', { class: 'muted small' }, '손글씨 → 텍스트와 캡처 → 텍스트는 Android 기기 내 인식(키 불필요)으로도 동작합니다. 수식 인식만 키가 필요합니다.') : h('p', { class: 'muted small' }, 'Android 앱에서는 손글씨·캡처 텍스트 인식이 기기 안에서(키 없이) 동작합니다.')),
  buttons: [{ label: '닫기' }, { label: '설정으로 이동', primary: true, value: () => { closeEditor(); go('settings'); } }] });
}
async function recognizeFromPad(pad, mode, work, embedded) {
  const r = await recognizeWithProgress(pad, mode); if (!r) return;
  if (mode === 'math') {
    const tex = await mathDialog(r.latex, null, { engine: r.engine, actions: !embedded });
    if (tex && !embedded) await mathToNote(tex, work);
    return;
  }
  const out = await resultDialog(r, 'text', { allowSave: !embedded });
  if (!out) return;
  if (out.action === 'save') { work.recognized = [work.recognized, out.text].filter(Boolean).join('\n'); const ta = S.open?.panel.querySelector('.sketch-text textarea'); if (ta) { ta.value = work.recognized; ta.closest('.sketch-text').classList.remove('collapsed'); } S.open?.markDirty(); toast('아래 입력란에 텍스트를 넣었습니다'); }
  if (out.action === 'newnote') await createTextNote(work.title ? `${work.title} (텍스트)` : '손글씨 변환', textToHTML(out.text));
}
async function mathToNote(tex, work) {
  const html = `<div><span class="math-tex" contenteditable="false" data-tex="${escapeHTML(tex)}">$${escapeHTML(tex)}$</span></div>`;
  await createTextNote(work?.title ? `${work.title} (수식)` : '수식', html);
}
async function createTextNote(title, html, extra = {}) {
  const now = Date.now();
  const n = { id: uid(), type: 'text', title, html, color: S.settings.defaultColor, createdAt: now, updatedAt: now, pinned: false, archived: false, trashedAt: null, tags: [], folderId: S.folder || null, ...extra };
  await saveNote(n); await closeEditor(false); render(); await openNote(n); return n;
}
// Editable result dialog. Returns {action, text}
function resultDialog(r, kind, { allowSave = false } = {}) {
  const ta = h('textarea', { class: 'input mono-ish', rows: 8 }, r.text || '');
  const alts = (r.alternatives || []).length ? h('div', { class: 'row wrap' }, h('span', { class: 'muted small' }, '다른 후보:'), r.alternatives.map((a) => h('button', { class: 'btn small ghost', onclick: () => { ta.value = a; } }, a))) : null;
  return modal({ title: '인식 결과', body: h('div', { class: 'stack' }, h('div', { class: 'muted small' }, `엔진: ${r.engine} · 필요하면 직접 고친 뒤 사용하세요`), ta, alts), buttons: [
    { label: '복사', validate: () => { navigator.clipboard?.writeText(ta.value); toast('복사했습니다'); return false; } },
    allowSave ? { label: '아래 입력란에 넣기', value: () => ({ action: 'save', text: ta.value }) } : null,
    { label: allowSave ? '새 텍스트 노트로' : '삽입', primary: true, value: () => ({ action: allowSave ? 'newnote' : 'insert', text: ta.value }) },
  ].filter(Boolean) });
}
// Formula dialog: LaTeX textarea + live KaTeX preview + "write by hand"
async function mathDialog(tex = '', done = null, { engine = '', actions = false } = {}) {
  const ta = h('textarea', { class: 'input mono', rows: 3, placeholder: '예: \\frac{-b \\pm \\sqrt{b^2-4ac}}{2a}' }, tex || '');
  const preview = h('div', { class: 'math-preview' });
  const upd = debounce(() => { if (ta.value.trim()) renderMath(preview, ta.value, true).catch(() => { preview.textContent = '수식 오류'; }); else preview.textContent = '미리보기'; }, 200);
  ta.addEventListener('input', upd); upd();
  const snippets = [['분수', '\\frac{a}{b}'], ['루트', '\\sqrt{x}'], ['제곱', 'x^{2}'], ['아래첨자', 'x_{i}'], ['합', '\\sum_{i=1}^{n}'], ['적분', '\\int_{a}^{b} f(x)\\,dx'], ['극한', '\\lim_{x \\to 0}'], ['행렬', '\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}'], ['±', '\\pm'], ['≤', '\\le'], ['≠', '\\neq'], ['π', '\\pi'], ['θ', '\\theta'], ['∞', '\\infty']];
  const snip = h('div', { class: 'row wrap' }, snippets.map(([l, s]) => h('button', { class: 'btn small ghost', type: 'button', onclick: () => { const p = ta.selectionStart ?? ta.value.length; ta.value = ta.value.slice(0, p) + s + ta.value.slice(ta.selectionEnd ?? p); ta.focus(); upd(); } }, l)));
  const handBtn = h('button', { class: 'btn', type: 'button', onclick: async () => {
    const data = { sketch: { bg: 'grid', strokes: [], h: 700 } }; const body = h('div', { class: 'sketch-modal-body' }); let pad;
    const ok = await modal({ title: '수식을 손으로 쓰세요', full: true, body, onOpen: () => { pad = buildSketch(body, data, () => {}, { embedded: true }); }, buttons: [{ label: '취소', value: false }, { label: '인식', primary: true, value: true }] });
    if (ok) { const r = await recognizeWithProgress(pad, 'math'); if (r) { ta.value = r.latex; upd(); } }
    pad?.destroy();
  } }, '✍ 손으로 쓰기');
  const v = await modal({ title: '수식', wide: true, body: h('div', { class: 'stack' }, engine ? h('div', { class: 'muted small' }, `엔진: ${engine} · LaTeX를 직접 고칠 수 있습니다`) : null, preview, ta, snip, h('div', { class: 'row' }, handBtn)),
    buttons: [{ label: '취소', value: null }, { label: 'LaTeX 복사', validate: () => { navigator.clipboard?.writeText(ta.value); toast('복사했습니다'); return false; } }, { label: actions ? '새 노트로 저장' : '확인', primary: true, value: () => ta.value.trim() }] });
  if (v && done) done(v);
  return v;
}
// Screenshot / photo -> clean text
async function runOCR(src) {
  const wantsClaude = !isNative || S.settings.ocrEngine === 'claude';
  if (wantsClaude && !S.settings.claudeKey) { needKey('이미지 텍스트 추출'); return null; }
  const done = busy('이미지에서 텍스트를 추출하는 중…');
  try { return await ocrImage({ dataURL: src, settings: S.settings }); }
  catch (e) { toast('텍스트 추출 실패: ' + (e.message || e), 4500); return null; } finally { done(); }
}
async function ocrToNote(src) {
  const r = await runOCR(src); if (!r) return;
  const res = await previewOCR(r, src, {}); if (!res) return;
  await createTextNote(res.title || '캡처 텍스트', res.html, { tags: ['캡처'] });
}
// Preview of recognised content (rendered tables / formulas) with editable Markdown source.
// forInsert: returns HTML to insert under an image; otherwise {title, html} for a new note.
async function previewOCR(r, src, { forInsert = false } = {}) {
  const titleIn = h('input', { class: 'input', value: r.title || '캡처 텍스트', 'aria-label': '제목' });
  const ta = h('textarea', { class: 'input mono', rows: 8 }, r.markdown || r.text);
  const view = h('div', { class: 'ocr-preview rich-area' });
  const draw = debounce(() => { view.innerHTML = markdownToHTML(ta.value); view.querySelectorAll('.math-tex').forEach((el) => renderMath(el, el.dataset.tex, el.classList.contains('display')).catch(() => {})); }, 250);
  ta.addEventListener('input', draw); draw();
  const keep = h('input', { type: 'checkbox', checked: S.settings.ocrKeepImage });
  const again = S.settings.claudeKey && r.engine.startsWith('ML Kit') ? h('button', { class: 'btn small', onclick: async () => { const d = busy('AI로 표·수식까지 다시 정리하는 중…'); try { const r2 = await ocrImage({ dataURL: src, settings: S.settings, engine: 'claude' }); ta.value = r2.markdown; titleIn.value = r2.title; draw(); } catch (e) { toast(e.message); } finally { d(); } } }, '✨ AI로 표·수식까지 정리') : null;
  const src2 = h('details', { class: 'help' }, h('summary', {}, '원문(마크다운) 직접 고치기'), ta);
  const ok = await modal({ title: '가져온 내용', wide: true, body: h('div', { class: 'stack' }, h('div', { class: 'muted small' }, `엔진: ${r.engine} · 표와 수식은 그대로 노트에 들어갑니다`), forInsert ? null : titleIn, view, src2, forInsert ? null : h('label', { class: 'check' }, keep, ' 원본 그림도 노트에 첨부'), again),
    buttons: [{ label: '취소', value: false }, { label: '복사', validate: () => { navigator.clipboard?.writeText(ta.value); toast('복사했습니다'); return false; } }, { label: forInsert ? '그림 아래에 넣기' : '노트로 저장', primary: true, value: true }] });
  if (!ok) return null;
  const html = markdownToHTML(ta.value);
  if (forInsert) return html;
  S.settings.ocrKeepImage = keep.checked; saveSettings();
  return { title: titleIn.value.trim(), html: html + (keep.checked ? `<div><br></div><img src="${src}" class="note-img" data-w="60"><div><br></div>` : '') };
}
function pickImagesForOCR() {
  const inp = h('input', { type: 'file', accept: 'image/*', multiple: true });
  inp.onchange = async () => { for (const f of inp.files) await ocrToNote(await compressImage(f, 2400, 0.92)); };
  inp.click();
}
// Content shared from other apps (Android "Share → WARPS Note")
async function handleShared(d) {
  if (!d?.kind) return;
  if (d.kind === 'image' && d.base64) await ocrToNote(`data:${d.mimeType || 'image/png'};base64,${d.base64}`);
  else if (d.kind === 'text' && d.text) await createTextNote(d.subject || d.text.split('\n')[0].slice(0, 40), textToHTML(d.text), { tags: ['공유'] });
}
// Android back button: close the top-most layer first
function handleBack() {
  const iv = $('.image-viewer'); if (iv) { iv.querySelector('[aria-label="닫기"]')?.click(); return true; }
  const pm = $('.pop-menu'); if (pm) { pm.remove(); return true; }
  const md = [...document.querySelectorAll('.modal-wrap')].pop(); if (md) { const x = md.querySelector('.modal-head .icon-btn'); if (x) x.click(); else md.remove(); return true; }
  if (S.open) { closeEditor(); return true; }
  if (document.body.classList.contains('drawer-open')) { document.body.classList.remove('drawer-open'); return true; }
  if (S.view !== 'all' || S.folder || S.q) { S.folder = null; S.q = ''; $('#search').value = ''; go('all'); return true; }
  return false;
}
function themeBar() {
  const cs = getComputedStyle(document.documentElement);
  return { dark: document.documentElement.dataset.theme === 'dark', color: cs.getPropertyValue('--surface').trim() || '#ffffff' };
}
function viewRecognitionSettings(Row, sel) {
  const st = S.settings;
  const keyIn = h('input', { class: 'input', type: 'password', value: st.claudeKey, placeholder: 'sk-ant-…', autocomplete: 'off', onchange: async (e) => { st.claudeKey = e.target.value.trim(); await saveSettings(); toast(st.claudeKey ? 'API 키를 저장했습니다 (이 기기에만)' : 'API 키를 삭제했습니다'); } });
  return h('section', { class: 'card' }, h('h3', {}, '🤖 인식 (손글씨 · 수식 · 캡처)'),
    h('div', { class: 'rec-table' },
      h('div', {}, h('b', {}, '손글씨 → 텍스트'), h('span', {}, isNative ? '기기 내 ML Kit (오프라인·무료) / Claude' : 'Claude')),
      h('div', {}, h('b', {}, '손글씨 → 수식'), h('span', {}, 'Claude → LaTeX (KaTeX로 표시)')),
      h('div', {}, h('b', {}, '캡처·사진 → 텍스트'), h('span', {}, isNative ? '기기 내 ML Kit 한국어 OCR + 자동 정리 / Claude' : 'Claude'))),
    h('label', { class: 'field' }, h('span', {}, 'Anthropic API 키 (수식 인식·AI 정리용)'), h('div', { class: 'row' }, keyIn, h('button', { class: 'btn small', type: 'button', onclick: () => { keyIn.type = keyIn.type === 'password' ? 'text' : 'password'; } }, '보기'))),
    h('p', { class: 'muted small' }, 'console.anthropic.com에서 발급합니다. 키는 이 기기에만 저장되며 동기화·백업에 포함되지 않습니다. 인식할 때 손글씨/캡처 이미지가 Anthropic API로 전송되고, 사용량만큼 요금이 부과됩니다.'),
    Row('AI 모델', sel('claudeModel', CLAUDE_MODELS, false)),
    Row('AI로 제목 자동 만들기', h('input', { type: 'checkbox', class: 'switch', checked: !!st.aiTitle, onchange: (e) => { st.aiTitle = e.target.checked; saveSettings(); } }), '제목을 비워 두면 노트를 닫을 때 내용을 요약한 제목을 만듭니다 (키가 없으면 첫 줄로 만듦)'),
    Row('손글씨 입력 자동 변환', h('input', { type: 'checkbox', class: 'switch', checked: !!st.handAuto, onchange: (e) => { st.handAuto = e.target.checked; saveSettings(); } }), '손글씨 입력창에서 쓰기를 멈추면 1.2초 뒤 자동으로 글자로 바꿉니다'),
    isNative ? Row('손글씨 텍스트 인식 엔진', sel('inkEngine', [['auto', '기기 내 우선 (오프라인)'], ['claude', '항상 Claude (정확도↑)']], false)) : null,
    isNative ? Row('손글씨 언어 (기기 내)', sel('inkLang', [['ko', '한국어'], ['en-US', '영어'], ['ja', '일본어'], ['zh-Hani-CN', '중국어(간체)']], false), '처음 사용할 때 언어 모델(약 20MB)을 내려받습니다') : null,
    isNative ? Row('캡처 텍스트 추출 엔진', sel('ocrEngine', [['auto', '기기 내 (오프라인)'], ['claude', 'Claude (UI 제거·문단 정리 우수)']], false)) : null);
}

// ---------------- titles ----------------
function firstLine(text) {
  const line = (text || '').split('\n').map((l) => l.replace(/\$([^$]+)\$/g, '$1').replace(/^[-*•#>\s☐☑]+/, '').trim()).find(Boolean) || '';
  if (line.length <= 30) return line;
  const cut = line.slice(0, 30); const sp = cut.lastIndexOf(' ');
  return (sp > 15 ? cut.slice(0, sp) : cut) + '…';
}
function deriveTitle(n) {
  if (n.type === 'checklist') { const items = (n.items || []).filter((i) => i.text.trim()); return items.length ? firstLine(items[0].text) + (items.length > 1 ? ` 외 ${items.length - 1}개` : '') : ''; }
  if (n.type === 'sketch') { if (n.recognized?.trim()) return firstLine(n.recognized); return (n.sketch?.strokes || []).length ? `손글씨 ${fmtDate(n.createdAt, false)}` : ''; }
  let text = htmlToText(n.html || '');
  if (S.profile.signature) text = text.split('\n').filter((l) => l.trim() !== `— ${S.profile.signature}`).join('\n'); // the signature is not a title
  if (text.trim()) return firstLine(text);
  return /<img/.test(n.html || '') ? `사진 노트 ${fmtDate(n.createdAt, false)}` : '';
}
const titleSig = (n) => { const t = n.type === 'sketch' ? (n.recognized || '') : notePlainText({ ...n, locked: false }); return `${t.length}:${t.slice(0, 80)}`; };
function displayTitle(n) { return (n.title || '').trim() || (n.locked ? '잠긴 노트' : deriveTitle(n)) || `노트 ${fmtDate(n.createdAt, false)}`; }
// Summarise into a short title with Claude (only when the user left the title empty and has a key)
async function aiTitle(n) {
  if (!S.settings.aiTitle || !S.settings.claudeKey) return;
  const text = n.type === 'sketch' ? (n.recognized || '') : notePlainText(n);
  if (text.replace(/\s/g, '').length < 40) return;
  const sig = titleSig(n); if (n.aiTitleSig === sig) return;
  try {
    const t = await summarizeTitle({ text, settings: S.settings });
    const cur = S.notes.find((x) => x.id === n.id);
    if (t && cur && cur.autoTitle && !cur.locked && titleSig(cur) === sig && !(S.open && S.open.note.id === cur.id)) { cur.title = t; cur.aiTitleSig = sig; await saveNote(cur, { touch: false }); if (!S.open) render(); }
  } catch { /* offline or no credit: keep first-line title */ }
}

let kbHintShown = 0;
function keyboardHint() { if (Date.now() - kbHintShown > 8000) { kbHintShown = Date.now(); toast('키보드를 닫았습니다. 이제 손글씨를 쓰세요'); } }

// ---------------- text area under a handwriting note ----------------
function sketchTextPanel(work, markDirty) {
  const ta = h('textarea', { class: 'input', rows: 4, placeholder: '여기에 글자를 입력하세요. 위 손글씨의 "🔤 텍스트" 변환 결과도 여기에 들어갑니다. (검색 가능)', 'aria-label': '손글씨 노트 텍스트' }, work.recognized || '');
  ta.addEventListener('input', () => { work.recognized = ta.value; markDirty(); });
  const state = h('span', { class: 'muted small' }, '▾ 접기');
  const panel = h('div', { class: 'sketch-text' },
    h('button', { class: 'sketch-text-head', type: 'button', onclick: () => { const c = panel.classList.toggle('collapsed'); state.textContent = c ? '▸ 펼치기' : '▾ 접기'; } }, h('span', {}, '📝 텍스트 입력란'), state), ta);
  return panel;
}

// ---------------- handwriting input strip inside text notes ----------------
function toggleHandInput() {
  const o = S.open; if (!o?.editor) return;
  if (o.handPanelEl) { o.handTimerOff?.(); o.handPad?.destroy(); o.handPanelEl.remove(); o.handPanelEl = null; o.handPad = null; return; }
  if ((!isNative || S.settings.inkEngine === 'claude') && !S.settings.claudeKey) { needKey('손글씨 입력'); return; }
  const host = h('div', { class: 'hand-input-pad' });
  const status = h('span', { class: 'muted small' }, isNative && S.settings.inkEngine !== 'claude' ? '기기 안에서 인식 (오프라인)' : 'Claude로 인식');
  const auto = h('input', { type: 'checkbox', checked: !!S.settings.handAuto, onchange: () => { S.settings.handAuto = auto.checked; saveSettings(); } });
  let timer = null, busyNow = false;
  const eraseBtn = h('button', { class: 'btn small', title: '지우개 (다시 누르면 펜)', onclick: () => {
    const pad = o.handPad; if (!pad) return;
    pad.tool = pad.tool === 'eraser' ? 'pen' : 'eraser';
    eraseBtn.classList.toggle('primary', pad.tool === 'eraser'); eraseBtn.textContent = pad.tool === 'eraser' ? '✏️ 펜으로' : '🧽 지우개';
  } }, '🧽 지우개');
  const convert = async () => {
    clearTimeout(timer); const pad = o.handPad; if (!pad || busyNow || !pad.data.strokes.length) return;
    busyNow = true; status.textContent = '인식 중…';
    const sent = pad.data.strokes.length;
    const r = await recognizeWithProgress(pad, 'text', { quiet: true });
    busyNow = false; status.textContent = S.settings.handAuto ? '쓰기를 멈추면 글자로 바뀝니다' : '"변환"을 누르면 글자로 바뀝니다';
    if (o.handPad !== pad) return; // strip was closed meanwhile
    if (r?.text) { o.editor.insertHTML(escapeHTML(r.text.trim()) + '&nbsp;'); pad.discard(sent); }
    if (pad.data.strokes.length && S.settings.handAuto) timer = setTimeout(convert, 1200);
  };
  const panel = h('div', { class: 'hand-input' },
    h('div', { class: 'hand-input-bar' }, h('b', {}, '✍ 손글씨 입력'), status, h('div', { class: 'grow' }),
      h('label', { class: 'check small' }, auto, ' 자동 변환'),
      eraseBtn,
      h('button', { class: 'btn small ghost', onclick: () => { o.handPad?.undo(); } }, '↶'),
      h('button', { class: 'btn small ghost', onclick: () => { clearTimeout(timer); o.handPad?.discard(); } }, '모두 지우기'),
      h('button', { class: 'btn small', onclick: () => { o.editor.insertHTML('&nbsp;'); } }, '띄어쓰기'),
      h('button', { class: 'btn small', onclick: () => { o.editor.insertHTML('<br>'); } }, '줄바꿈'),
      h('button', { class: 'btn small primary', onclick: convert }, '변환'),
      h('button', { class: 'icon-btn small', 'aria-label': '손글씨 입력 닫기', onclick: toggleHandInput }, '✕')),
    host);
  o.panel.insertBefore(panel, o.panel.querySelector('.editor-foot'));
  o.handPanelEl = panel; o.handTimerOff = () => clearTimeout(timer);
  requestAnimationFrame(() => {
    const w = Math.max(320, Math.round(host.clientWidth || 600));
    const pad = new SketchPad(host, { w, h: 200, bg: 'lined', strokes: [] }, { onChange: () => { clearTimeout(timer); if (S.settings.handAuto) timer = setTimeout(convert, 1200); } });
    pad.fingerDraw = true; pad.size = 3; pad.sensitivity = S.settings.penSensitivity;
    pad.dismissKeyboard = false; // the text cursor in the note must stay where the writing goes
    pad.color = getComputedStyle(document.documentElement).getPropertyValue('--ink').trim() || '#1f2937';
    o.handPad = pad;
  });
}

// ---------------- onboarding & help ----------------
const HELP = [
  ['📝', '노트 만들기', ['오른쪽 아래 ＋ 버튼을 누르고 텍스트 노트, 체크리스트, 손글씨, 캡처·사진 → 텍스트 중에서 고릅니다.', '제목을 비워 두면 내용의 첫 줄(또는 AI 요약)로 제목이 자동으로 만들어집니다.', '노트는 입력하는 즉시 자동 저장됩니다.']],
  ['🎨', '글자 꾸미기', ['글자를 선택한 뒤 위쪽 도구 막대에서 굵게·기울임·밑줄(실선/이중/물결/점선)·취소선, 글씨 색, 형광펜 강조, 글꼴·크기를 바꿉니다.', '줄 맨 앞에서 "- " 를 치면 목록, "1. " 은 번호 목록, "[] " 는 체크박스, "# " 은 제목, "> " 는 인용이 됩니다.', 'Ctrl+D 로 오늘 날짜와 시간을 넣습니다.']],
  ['✍️', '손글씨 노트', ['＋ → 손글씨 / 그림. S펜·애플펜슬은 누르는 힘에 따라 굵기가 바뀌고, 손가락으로도 쓸 수 있습니다.', '펜·만년필·연필·붓·형광펜, 지우개, 도형을 고를 수 있고 두 손가락으로 확대/축소합니다.', '"🔤 텍스트" 를 누르면 손글씨가 글자로 바뀌어 아래 📝 텍스트 입력란에 들어갑니다. 입력란에 직접 타자로 써도 됩니다.', '"∑ 수식" 을 누르면 손으로 쓴 수식이 수식으로 바뀝니다 (Claude API 키 필요).']],
  ['✍가', '손글씨로 글자 입력', ['텍스트 노트 도구 막대의 "✍가" 를 누르면 아래쪽에 손글씨 입력창이 열립니다.', '입력창에 쓰고 잠시 멈추면 커서 위치에 글자로 바뀌어 들어갑니다 (자동 변환을 끄면 "변환" 버튼).', 'Android 앱은 인터넷 없이 기기 안에서 인식합니다.']],
  ['🖼', '그림에서 텍스트 가져오기', ['노트 속 그림을 꾹 누르면(PC는 마우스 오른쪽 버튼) 메뉴가 열립니다. "텍스트 가져오기" 를 누르세요.', '글자, 표, 수식, 목록을 읽어 미리 보여 주고 "그림 아래에 넣기" 로 노트에 넣습니다. 표는 표로, 수식은 수식으로 들어갑니다.', '스크린샷은 갤러리에서 공유 → WARPS Note 를 누르거나 ＋ → 캡처·사진 → 텍스트 로 바로 노트를 만듭니다.', '표·수식까지 정확히 살리려면 설정 → 인식 에 Claude API 키를 넣으세요. 키가 없으면 Android 기기 내 인식으로 글자만 가져옵니다.']],
  ['∑', '수식', ['텍스트 노트 도구 막대의 ∑ 를 누르면 LaTeX 로 수식을 쓰거나 "손으로 쓰기" 로 수식을 그려 넣을 수 있습니다.', '노트 속 수식을 누르면 수정·복사·삭제할 수 있습니다.']],
  ['📅', '캘린더와 알림', ['노트의 ⏰ 버튼에서 알림 시간, 반복(매일/매주/매월/매년), 캘린더 날짜를 정합니다.', '왼쪽 메뉴 → 캘린더에서 날짜별 노트를 보고 그 날짜로 일기·노트·할 일을 바로 만듭니다.', '⋮ 메뉴 → Google 캘린더에 추가 로 일정을 보낼 수 있습니다.']],
  ['🔒', '잠금(암호)', ['노트의 🔓 버튼을 누르면 마스터 비밀번호로 잠깁니다 (AES-256 암호화). 잠긴 노트는 비밀번호를 넣어야 열립니다.', '설정 → 보안에서 앱 실행 시 잠금과 자동 잠금 시간을 정합니다.', '마스터 비밀번호를 잊으면 잠긴 노트는 복구할 수 없습니다.']],
  ['☁️', 'Google 계정 동기화', ['설정 → Google 동기화에서 OAuth 클라이언트 ID를 넣고 연결합니다. 노트는 내 Google Drive의 앱 전용 숨김 공간에 저장됩니다.', '오른쪽 위 ☁ 아이콘 색: 초록 = 동기화됨, 노랑 = 올릴 변경 있음, 빨강 = 오류.']],
  ['📥', '가져오기와 백업', ['왼쪽 메뉴 → 가져오기 / 백업에서 다른 노트앱 백업 파일이나 .txt 파일을 가져옵니다.', '"백업 내보내기" 로 전체 노트를 파일로 저장하고, 암호화 백업도 만들 수 있습니다.']],
  ['🎨', '화면 테마', ['오른쪽 위 🎨 또는 설정 → 화면 스타일에서 19가지 테마, 강조 색, 글꼴, 글자 크기를 고릅니다.']],
  ['💡', '그 밖의 팁', ['노트 카드를 꾹 누르면(PC는 오른쪽 클릭) 고정·색상·폴더·보관·삭제 메뉴가 열립니다.', '휴지통으로 보낸 직후 나오는 "실행 취소" 로 바로 되돌릴 수 있습니다. 휴지통은 30일 뒤 자동으로 비워집니다.', '⋮ 메뉴 → 버전 기록 에서 예전 내용으로 되돌릴 수 있습니다.', '단축키: Ctrl+K 검색 · Ctrl+Alt+N 새 노트 · Esc 닫기']],
];
function viewHelp() {
  return h('div', { class: 'page narrow' },
    h('section', { class: 'card help-hero' }, h('h2', {}, 'WARPS Note 사용 설명서'), h('p', { class: 'muted' }, '궁금한 기능을 눌러 펼쳐 보세요.'), h('div', { class: 'row wrap' }, h('button', { class: 'btn primary', onclick: () => onboarding() }, '처음 안내 다시 보기'))),
    HELP.map(([icon, title, lines], i) => h('details', { class: 'card help-item', open: i < 2 },
      h('summary', {}, h('span', { class: 'help-ico' }, icon), h('b', {}, title)),
      h('ul', {}, lines.map((l) => h('li', {}, l))))));
}
async function onboarding() {
  const steps = [
    ['👋', 'WARPS Note에 오신 것을 환영합니다', '색상으로 정리하는 노트, 체크리스트, 손글씨, 캘린더, 잠금, Google 동기화를 한 앱에서 씁니다.'],
    ['＋', '노트 만들기', '오른쪽 아래 ＋ 버튼으로 텍스트 · 체크리스트 · 손글씨 · 캡처→텍스트 노트를 만듭니다. 제목은 비워 두면 자동으로 만들어집니다.'],
    ['✍️', '손글씨와 인식', '손글씨 노트에서 🔤 텍스트 / ∑ 수식 버튼으로 손글씨를 글자와 수식으로 바꿉니다. 텍스트 노트의 ✍가 버튼은 손으로 쓰면 바로 글자가 입력됩니다.'],
    ['🖼', '그림을 꾹 누르기', '노트 속 그림을 꾹 누르고 "텍스트 가져오기" 를 고르면 글자·표·수식을 그대로 노트로 가져옵니다.'],
    ['❓', '언제든 도움말', '왼쪽 메뉴 맨 아래 "사용 설명서" 또는 오른쪽 위 ? 버튼에서 기능 설명을 다시 볼 수 있습니다.'],
  ];
  let i = 0; let closeFn;
  const ico = h('div', { class: 'ob-ico' }); const tt = h('h2', {}); const tx = h('p', {}); const dots = h('div', { class: 'ob-dots' });
  const next = h('button', { class: 'btn primary' });
  const draw = () => { const [a, b, c] = steps[i]; ico.textContent = a; tt.textContent = b; tx.textContent = c; next.textContent = i === steps.length - 1 ? '시작하기' : '다음'; dots.innerHTML = ''; steps.forEach((_, k) => dots.append(h('span', { class: k === i ? 'on' : '' }))); };
  next.onclick = () => { if (i < steps.length - 1) { i++; draw(); } else closeFn(); };
  const body = h('div', { class: 'onboard' }, ico, tt, tx, dots, h('div', { class: 'row center' }, h('button', { class: 'btn ghost', onclick: () => closeFn() }, '건너뛰기'), next));
  draw();
  await modal({ body, buttons: [], onOpen: ({ close }) => { closeFn = close; } });
  S.meta.onboarded = true; db.set('meta', S.meta);
}

export async function boot() {
  await load(); applyTheme(S.settings);
  if (!isNative && !isDesktop && 'serviceWorker' in navigator && location.protocol.startsWith('http')) navigator.serviceWorker.register('sw.js').catch(() => {});
  document.documentElement.classList.toggle('native', isNative);
  document.documentElement.classList.toggle('desktop', isDesktop);
  await appLockGate();
  bindGlobal(); await purgeTrash(); render(); checkReminders();
  if (!S.meta.onboarded) setTimeout(() => onboarding(), 400);
  initNative({ onBack: handleBack, onShare: handleShared, onNotificationTap: (id) => { const n = S.notes.find((x) => x.id === id); if (n) openNote(n); }, theme: themeBar() });
  if (isNative) for (const n of S.notes) if (n.reminder && !n.reminder.done) scheduleReminder({ ...n, preview: notePlainText(n) }).catch(() => {});
  const p = new URLSearchParams(location.search);
  if (p.get('new')) newNote(p.get('new') === 'checklist' ? 'checklist' : p.get('new') === 'sketch' ? 'sketch' : 'text');
  if (p.get('note')) { const n = S.notes.find((x) => x.id === p.get('note')); if (n) openNote(n); }
  window.__warps = S; // debugging aid
}
boot();
