// Pressure-sensitive handwriting / drawing pad.
// - Pointer Events: real pressure from S Pen / Apple Pencil / Wacom; simulated (velocity) pressure for finger & mouse.
// - Palm rejection: once a pen is seen, single-finger touch pans instead of drawing (toggleable).
// - Vector strokes stored in page coordinates -> lossless zoom (0.25x~8x), pinch / ctrl+wheel / buttons.
export const TOOLS = {
  pen: { label: '펜', min: 0.3, k: 0.9, gamma: 0.8, opacity: 1 },
  fountain: { label: '만년필', min: 0.12, k: 1.5, gamma: 1.4, opacity: 1 },
  pencil: { label: '연필', min: 0.45, k: 0.6, gamma: 1, opacity: 0.8, grain: true },
  brush: { label: '붓', min: 0.08, k: 2.2, gamma: 1.6, opacity: 0.92 },
  marker: { label: '형광펜', min: 2.4, k: 0, gamma: 1, opacity: 0.38, flat: true },
  eraserPx: { label: '부분 지우개', min: 1, k: 0, gamma: 1, opacity: 1 }, // constant width, erases pixels of earlier strokes
};
export const PAGE_H = 1754, PAGE_W = 1240;

export class SketchPad {
  constructor(host, data, { onChange, readOnly = false } = {}) {
    this.host = host; this.onChange = onChange || (() => {}); this.readOnly = readOnly;
    this.data = Object.assign({ w: PAGE_W, h: PAGE_H, bg: 'lined', strokes: [] }, data || {});
    this.tool = 'pen'; this.color = '#1f2937'; this.size = 4; this.sensitivity = 1; this.shape = 'line';
    this.fingerDraw = true; this.penSeen = false;
    this.view = { s: 1, x: 0, y: 0 };
    this.undoStack = []; this.redoStack = [];
    this.pointers = new Map(); this.active = null; this.pinch = null;
    host.classList.add('sketch-host');
    this.bg = document.createElement('canvas'); this.ink = document.createElement('canvas'); this.live = document.createElement('canvas');
    for (const c of [this.bg, this.ink, this.live]) { c.className = 'sketch-layer'; host.append(c); }
    this.live.style.touchAction = 'none';
    this.grain = this.makeGrain();
    this.ro = new ResizeObserver(() => this.resize()); this.ro.observe(host);
    if (!readOnly) this.bindEvents();
    this.resize();
  }
  destroy() { this.ro.disconnect(); this.host.innerHTML = ''; }

  // ---------- geometry ----------
  resize() {
    const r = this.host.getBoundingClientRect(); this.dpr = window.devicePixelRatio || 1;
    this.cw = Math.max(1, r.width); this.ch = Math.max(1, r.height);
    for (const c of [this.bg, this.ink, this.live]) {
      c.width = Math.round(this.cw * this.dpr); c.height = Math.round(this.ch * this.dpr);
      c.style.width = this.cw + 'px'; c.style.height = this.ch + 'px';
    }
    if (!this.fitted && this.cw > 40) { this.fitted = true; this.fit(); return; }
    this.renderAll();
  }
  fit() {
    const s = Math.min(this.cw / this.data.w, 4);
    this.view = { s, x: (this.cw - this.data.w * s) / 2, y: 0 }; this.renderAll(); this.emitView();
  }
  zoomBy(f, cx = this.cw / 2, cy = this.ch / 2) {
    const s2 = Math.min(8, Math.max(0.25, this.view.s * f)); const k = s2 / this.view.s;
    this.view.x = cx - (cx - this.view.x) * k; this.view.y = cy - (cy - this.view.y) * k; this.view.s = s2;
    this.clampView(); this.scheduleRender(); this.emitView();
  }
  setZoom(s) { this.zoomBy(s / this.view.s); }
  clampView() {
    const { s } = this.view, pw = this.data.w * s, ph = this.data.h * s, m = 80;
    this.view.x = pw < this.cw ? (this.cw - pw) / 2 : Math.min(m, Math.max(this.cw - pw - m, this.view.x));
    this.view.y = Math.min(m, Math.max(Math.min(0, this.ch - ph - m), this.view.y));
  }
  emitView() { this.onView?.(this.view.s); }
  toPage(e) { const [lx, ly] = this.local(e); return [(lx - this.view.x) / this.view.s, (ly - this.view.y) / this.view.s]; }
  // Position relative to the drawing canvas. offsetX/offsetY come from the browser's own hit-testing, so they stay
  // correct when the soft keyboard shifts the visual viewport (clientX vs getBoundingClientRect can disagree then).
  local(e) {
    if (e.target === this.live && Number.isFinite(e.offsetX) && Number.isFinite(e.offsetY)) {
      this.off = [e.offsetX - e.clientX, e.offsetY - e.clientY]; // remembered for coalesced events (they carry no target)
      return [e.offsetX, e.offsetY];
    }
    if (this.off) return [e.clientX + this.off[0], e.clientY + this.off[1]];
    const r = this.live.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top];
  }

  // ---------- input ----------
  bindEvents() {
    const el = this.live;
    el.addEventListener('pointerdown', (e) => this.down(e));
    el.addEventListener('pointermove', (e) => this.move(e));
    el.addEventListener('pointerup', (e) => this.up(e));
    el.addEventListener('pointercancel', (e) => this.up(e, true));
    // capture lost without pointerup (e.g. the OS took over the gesture): never leave a stuck pointer behind,
    // a stale touch would turn every later single-finger stroke into a pinch
    el.addEventListener('lostpointercapture', (e) => { if (this.pointers.has(e.pointerId)) this.up(e, true); });
    el.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') this.up(e); });
    el.addEventListener('wheel', (e) => {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) { const [x, y] = this.local(e); this.zoomBy(Math.exp(-e.deltaY * 0.0022), x, y); }
      else { this.view.x -= e.deltaX; this.view.y -= e.deltaY; this.clampView(); this.scheduleRender(); }
    }, { passive: false });
    el.addEventListener('contextmenu', (e) => e.preventDefault());
  }
  down(e) {
    e.preventDefault();
    // A text field still has focus (soft keyboard open): close the keyboard first and skip this touch,
    // because the layout jumps while the keyboard hides and the stroke would land in the wrong place.
    const ae = document.activeElement;
    if (this.dismissKeyboard !== false && ae && ae !== document.body && (ae.matches?.('input, textarea, select') || ae.isContentEditable) && !this.host.contains(ae)) {
      ae.blur(); this.onKeyboardDismiss?.(); return;
    }
    try { this.live.setPointerCapture?.(e.pointerId); } catch { /* synthetic pointer */ }
    if (e.pointerType === 'pen') this.penSeen = true;
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, type: e.pointerType });
    const touches = [...this.pointers.values()].filter((p) => p.type === 'touch');
    if (e.pointerType === 'touch' && touches.length >= 2) {
      // second finger: abort a finger stroke and start pinch
      if (this.active?.pointerType === 'touch') { this.active = null; this.clearLive(); }
      this.startPinch(); return;
    }
    const fingerPans = e.pointerType === 'touch' && (!this.fingerDraw || this.penSeen);
    if (fingerPans || e.button === 1 || this.tool === 'hand') { this.pan = { id: e.pointerId, x: e.clientX, y: e.clientY }; return; }
    if (this.active) return;
    const eraserEnd = e.button === 5 || (e.buttons & 32) || (e.pointerType === 'pen' && (e.button === 2 || (e.buttons & 2)));
    const tool = eraserEnd ? 'eraser' : this.tool;
    const p = this.toPage(e);
    if (tool === 'eraser') { this.active = { kind: 'erase', id: e.pointerId, pointerType: e.pointerType, removed: [] }; this.eraseAt(p); return; }
    if (tool === 'shape') { this.active = { kind: 'shape', id: e.pointerId, pointerType: e.pointerType, a: p, b: p }; return; }
    const stroke = { tool, color: this.color, size: this.size, pts: [], t: Date.now() };
    if (tool === 'eraserPx') stroke.size = this.size * 3;
    this.active = { kind: 'draw', id: e.pointerId, pointerType: e.pointerType, stroke, last: null };
    this.addPoint(e);
  }
  move(e) {
    const pp = this.pointers.get(e.pointerId); if (pp) { pp.x = e.clientX; pp.y = e.clientY; }
    if (this.pinch) { this.updatePinch(); return; }
    if (this.pan && this.pan.id === e.pointerId) {
      this.view.x += e.clientX - this.pan.x; this.view.y += e.clientY - this.pan.y; this.pan.x = e.clientX; this.pan.y = e.clientY;
      this.clampView(); this.scheduleRender(); return;
    }
    const a = this.active; if (!a || a.id !== e.pointerId) return;
    this.local(e);
    if (a.kind === 'erase') { this.coalesced(e).forEach((ce) => this.eraseAt(this.toPage(ce))); return; }
    if (a.kind === 'shape') { a.b = this.toPage(e); a.shift = e.shiftKey; this.drawLiveShape(); return; }
    for (const ce of this.coalesced(e)) this.addPoint(ce);
    this.drawLive();
  }
  up(e, cancel) {
    this.pointers.delete(e.pointerId);
    if (this.pinch && [...this.pointers.values()].filter((p) => p.type === 'touch').length < 2) { this.pinch = null; this.emitView(); }
    if (this.pan && this.pan.id === e.pointerId) { this.pan = null; return; }
    const a = this.active; if (!a || a.id !== e.pointerId) return;
    this.active = null;
    if (cancel) { this.clearLive(); return; }
    if (a.kind === 'erase') { this.clearLive(); if (a.removed.length) this.commit({ type: 'erase', items: a.removed }); return; }
    if (a.kind === 'shape') {
      this.clearLive();
      if (Math.hypot(a.b[0] - a.a[0], a.b[1] - a.a[1]) < 3) return;
      const s = { tool: 'shape', shape: this.shape, color: this.color, size: this.size, pts: [[...a.a, 0.5], [...this.constrain(a), 0.5]], t: Date.now() };
      this.data.strokes.push(s); this.safeDraw(this.ink.getContext('2d'), s, this.view); this.commit({ type: 'add', stroke: s }); return;
    }
    this.addPoint(e, a); const s = a.stroke; this.clearLive();
    if (!s.pts.length) return;
    s.pts = s.pts.map(([x, y, p]) => [Math.round(x * 10) / 10, Math.round(y * 10) / 10, Math.round(p * 100) / 100]);
    this.data.strokes.push(s); this.safeDraw(this.ink.getContext('2d'), s, this.view);
    this.commit({ type: 'add', stroke: s });
  }
  addPoint(e, a = this.active) { const [x, y] = this.toPage(e); const now = e.timeStamp || performance.now();
    let p = e.pressure;
    if (e.pointerType === 'mouse' || (e.pointerType === 'touch' && (p === 0 || p === 1 || p === 0.5)) || !p) {
      // Simulated pressure: slower stroke = thicker ink
      const v = a.last ? Math.hypot(x - a.last.x, y - a.last.y) / Math.max(1, now - a.last.t) : 0;
      const target = Math.max(0.25, Math.min(0.85, 0.85 - v * 0.35));
      p = a.last ? a.last.p + (target - a.last.p) * 0.35 : 0.55;
    }
    p = 0.5 + (p - 0.5) * this.sensitivity; p = Math.max(0.02, Math.min(1, p));
    const pts = a.stroke.pts; const last = pts[pts.length - 1];
    if (last && Math.hypot(x - last[0], y - last[1]) < 0.35 / this.view.s) return;
    pts.push([x, y, p]); a.last = { x, y, t: now, p };
  }
  coalesced(e) { const l = e.getCoalescedEvents?.(); return l && l.length ? l : [e]; }
  constrain(a) {
    if (!a.shift) return a.b;
    const dx = a.b[0] - a.a[0], dy = a.b[1] - a.a[1];
    if (this.shape === 'line' || this.shape === 'arrow') { const ang = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4); const d = Math.hypot(dx, dy); return [a.a[0] + Math.cos(ang) * d, a.a[1] + Math.sin(ang) * d]; }
    const m = Math.max(Math.abs(dx), Math.abs(dy)); return [a.a[0] + Math.sign(dx) * m, a.a[1] + Math.sign(dy) * m];
  }
  startPinch() {
    const t = [...this.pointers.values()].filter((p) => p.type === 'touch').slice(0, 2);
    this.pan = null;
    this.pinch = { d: Math.hypot(t[0].x - t[1].x, t[0].y - t[1].y), cx: (t[0].x + t[1].x) / 2, cy: (t[0].y + t[1].y) / 2, view: { ...this.view } };
  }
  updatePinch() {
    const t = [...this.pointers.values()].filter((p) => p.type === 'touch').slice(0, 2); if (t.length < 2) return;
    const r = this.live.getBoundingClientRect(); const P = this.pinch;
    const d = Math.hypot(t[0].x - t[1].x, t[0].y - t[1].y); const cx = (t[0].x + t[1].x) / 2, cy = (t[0].y + t[1].y) / 2;
    const s = Math.min(8, Math.max(0.25, P.view.s * d / P.d)); const k = s / P.view.s;
    const ox = P.cx - r.left, oy = P.cy - r.top;
    this.view = { s, x: ox - (ox - P.view.x) * k + (cx - P.cx), y: oy - (oy - P.view.y) * k + (cy - P.cy) };
    this.clampView(); this.scheduleRender();
  }

  // ---------- erase ----------
  eraseAt([x, y]) {
    const r = this.size * 2.5 + 4 / this.view.s; const a = this.active; let hit = false;
    for (let i = this.data.strokes.length - 1; i >= 0; i--) {
      const s = this.data.strokes[i];
      if (this.hitStroke(s, x, y, r)) { a.removed.push({ stroke: s, index: i }); this.data.strokes.splice(i, 1); hit = true; }
    }
    if (hit) this.renderInk();
    const ctx = this.live.getContext('2d'); this.clearLive(); ctx.save(); ctx.scale(this.dpr, this.dpr);
    ctx.strokeStyle = '#8888'; ctx.lineWidth = 1; ctx.beginPath();
    ctx.arc(x * this.view.s + this.view.x, y * this.view.s + this.view.y, r * this.view.s, 0, Math.PI * 2); ctx.stroke(); ctx.restore();
  }
  hitStroke(s, x, y, r) {
    const pts = s.tool === 'shape' ? this.shapeOutline(s) : s.pts; const w = s.size * (TOOLS[s.tool]?.flat ? 2.4 : 1);
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b = pts[i + 1] || a;
      const dx = b[0] - a[0], dy = b[1] - a[1]; const L = dx * dx + dy * dy;
      const t = L ? Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / L)) : 0;
      if (Math.hypot(x - (a[0] + t * dx), y - (a[1] + t * dy)) <= r + w / 2) return true;
    }
    return false;
  }
  shapeOutline(s) {
    const [[x0, y0], [x1, y1]] = s.pts;
    if (s.shape === 'rect') return [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]];
    if (s.shape === 'ellipse') { const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, rx = Math.abs(x1 - x0) / 2, ry = Math.abs(y1 - y0) / 2; return Array.from({ length: 37 }, (_, i) => [cx + rx * Math.cos(i * Math.PI / 18), cy + ry * Math.sin(i * Math.PI / 18)]); }
    return [[x0, y0], [x1, y1]];
  }

  // ---------- history ----------
  commit(action) { this.undoStack.push(action); this.redoStack = []; if (this.undoStack.length > 300) this.undoStack.shift(); this.onChange(); }
  undo() {
    const a = this.undoStack.pop(); if (!a) return;
    if (a.type === 'add') { const i = this.data.strokes.lastIndexOf(a.stroke); if (i >= 0) this.data.strokes.splice(i, 1); }
    if (a.type === 'erase') [...a.items].reverse().forEach(({ stroke, index }) => this.data.strokes.splice(index, 0, stroke));
    if (a.type === 'clear') this.data.strokes = a.strokes;
    this.redoStack.push(a); this.renderInk(); this.onChange();
  }
  redo() {
    const a = this.redoStack.pop(); if (!a) return;
    if (a.type === 'add') this.data.strokes.push(a.stroke);
    if (a.type === 'erase') a.items.forEach(({ stroke }) => { const i = this.data.strokes.indexOf(stroke); if (i >= 0) this.data.strokes.splice(i, 1); });
    if (a.type === 'clear') this.data.strokes = [];
    this.undoStack.push(a); this.renderInk(); this.onChange();
  }
  clear() { if (!this.data.strokes.length) return; const old = this.data.strokes; this.data.strokes = []; this.renderInk(); this.commit({ type: 'clear', strokes: old }); }
  // Drop the first n strokes (or everything) without history: used by the handwriting input strip after conversion
  discard(n = Infinity) { this.data.strokes.splice(0, n); this.undoStack = []; this.redoStack = []; this.renderInk(); }
  addPage() { this.data.h += PAGE_H; this.renderAll(); this.onChange(); }
  setBg(bg) { this.data.bg = bg; this.renderBg(); this.onChange(); }

  // ---------- rendering ----------
  scheduleRender() { if (this.raf) return; this.raf = requestAnimationFrame(() => { this.raf = 0; this.renderAll(); }); }
  renderAll() { this.renderBg(); this.renderInk(); }
  renderBg() {
    const ctx = this.bg.getContext('2d'); const { s, x, y } = this.view; const { w, h, bg } = this.data;
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, this.bg.width, this.bg.height);
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    const cs = getComputedStyle(this.host);
    ctx.fillStyle = cs.getPropertyValue('--paper').trim() || '#fff';
    ctx.shadowColor = 'rgba(0,0,0,.18)'; ctx.shadowBlur = 12; ctx.fillRect(x, y, w * s, h * s); ctx.shadowBlur = 0;
    ctx.save(); ctx.beginPath(); ctx.rect(x, y, w * s, h * s); ctx.clip();
    ctx.strokeStyle = cs.getPropertyValue('--paper-line').trim() || '#c8d3e6'; ctx.fillStyle = ctx.strokeStyle; ctx.lineWidth = 1;
    const step = 40 * s;
    const y0 = y + Math.max(0, Math.floor(-y / step)) * step, yEnd = Math.min(y + h * s, this.ch);
    if (bg === 'lined' || bg === 'grid') { ctx.beginPath(); for (let yy = y0 + step; yy < yEnd; yy += step) { ctx.moveTo(x, Math.round(yy) + 0.5); ctx.lineTo(x + w * s, Math.round(yy) + 0.5); } ctx.stroke(); }
    if (bg === 'grid') { ctx.beginPath(); for (let xx = x + step; xx < x + w * s; xx += step) { ctx.moveTo(Math.round(xx) + 0.5, Math.max(y, 0)); ctx.lineTo(Math.round(xx) + 0.5, yEnd); } ctx.stroke(); }
    if (bg === 'dot') { const r = Math.max(0.8, 1.6 * s); for (let yy = y0 + step; yy < yEnd; yy += step) for (let xx = x + step; xx < x + w * s; xx += step) { ctx.beginPath(); ctx.arc(xx, yy, r, 0, 7); ctx.fill(); } }
    if (bg === 'lined') { ctx.strokeStyle = '#f1a3a3'; ctx.beginPath(); ctx.moveTo(x + 90 * s, y); ctx.lineTo(x + 90 * s, y + h * s); ctx.stroke(); }
    // page breaks
    ctx.setLineDash([6, 6]); ctx.strokeStyle = '#9993';
    for (let py = PAGE_H; py < h; py += PAGE_H) { ctx.beginPath(); ctx.moveTo(x, y + py * s); ctx.lineTo(x + w * s, y + py * s); ctx.stroke(); }
    ctx.restore();
  }
  renderInk() {
    const ctx = this.ink.getContext('2d'); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, this.ink.width, this.ink.height);
    for (const st of this.data.strokes) this.safeDraw(ctx, st, this.view);
  }
  safeDraw(ctx, st, view, live = false, opts) {
    try { this.drawStroke(ctx, st, view, live, opts); } catch (err) { if (!this.warned) { this.warned = true; console.warn('stroke skipped', err); } }
  }
  clearLive() { const c = this.live.getContext('2d'); c.setTransform(1, 0, 0, 1, 0, 0); c.clearRect(0, 0, this.live.width, this.live.height); }
  drawLive() { this.clearLive(); const a = this.active; if (a?.stroke) this.safeDraw(this.live.getContext('2d'), a.stroke, this.view, true); }
  drawLiveShape() {
    this.clearLive(); const a = this.active;
    this.safeDraw(this.live.getContext('2d'), { tool: 'shape', shape: this.shape, color: this.color, size: this.size, pts: [[...a.a, 0.5], [...this.constrain(a), 0.5]] }, this.view);
  }
  widthAt(st, p) {
    const T = TOOLS[st.tool] || TOOLS.pen; const size = Number.isFinite(st.size) && st.size > 0 ? st.size : 4;
    return T.flat ? size * T.min : size * (T.min + T.k * Math.pow(Number.isFinite(p) ? p : 0.5, T.gamma));
  }
  // Draw one stroke into ctx. Each stroke is painted opaque on a bbox-sized scratch canvas, then composited
  // with the tool's opacity -> no dark blotches where segments overlap (important for highlighter/pencil).
  drawStroke(ctx, st, view, live = false, { dpr = this.dpr, forceColor = null } = {}) {
    const S = view.s * dpr;
    const pts = st.pts; if (!pts?.length) return;
    const T = TOOLS[st.tool] || TOOLS.pen;
    const size = Number.isFinite(st.size) && st.size > 0 ? st.size : 4;
    const maxW = st.tool === 'shape' ? size : (T.flat ? size * T.min : size * (T.min + T.k));
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const [x, y] of pts) { if (x < minX) minX = x; if (y < minY) minY = y; if (x > maxX) maxX = x; if (y > maxY) maxY = y; }
    const padPg = maxW + 12;
    let bx = Math.floor((minX - padPg) * S + view.x * dpr), by = Math.floor((minY - padPg) * S + view.y * dpr);
    let bw = Math.ceil((maxX - minX + padPg * 2) * S), bh = Math.ceil((maxY - minY + padPg * 2) * S);
    // clip to the visible canvas
    const cx0 = Math.max(0, bx), cy0 = Math.max(0, by), cx1 = Math.min(ctx.canvas.width, bx + bw), cy1 = Math.min(ctx.canvas.height, by + bh);
    if (!(cx1 > cx0) || !(cy1 > cy0)) return; // off-screen, or NaN from damaged data
    const sc = this.scratch || (this.scratch = document.createElement('canvas'));
    sc.width = cx1 - cx0; sc.height = cy1 - cy0;
    const g = sc.getContext('2d');
    g.setTransform(S, 0, 0, S, view.x * dpr - cx0, view.y * dpr - cy0);
    g.lineCap = 'round'; g.lineJoin = 'round';
    g.strokeStyle = g.fillStyle = st.tool === 'eraserPx' ? '#000' : (forceColor || st.color || '#000');
    if (st.tool === 'shape') this.pathShape(g, st);
    else if (T.flat) {
      g.lineCap = 'butt'; g.lineWidth = this.widthAt(st, 0.5); g.beginPath(); this.smoothPath(g, pts); g.stroke();
    } else if (pts.length === 1) {
      g.beginPath(); g.arc(pts[0][0], pts[0][1], this.widthAt(st, pts[0][2]) / 2, 0, Math.PI * 2); g.fill();
    } else {
      // variable-width: midpoint quadratic segments, each with its own width
      let prevMid = pts[0];
      for (let i = 1; i < pts.length; i++) {
        const p0 = pts[i - 1], p1 = pts[i]; const mid = [(p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2, (p0[2] + p1[2]) / 2];
        g.lineWidth = this.widthAt(st, p0[2]);
        g.beginPath(); g.moveTo(prevMid[0], prevMid[1]); g.quadraticCurveTo(p0[0], p0[1], mid[0], mid[1]); g.stroke();
        prevMid = mid;
      }
      const l = pts[pts.length - 1]; g.lineWidth = this.widthAt(st, l[2]); g.beginPath(); g.moveTo(prevMid[0], prevMid[1]); g.lineTo(l[0], l[1]); g.stroke();
    }
    if (T.grain) { g.setTransform(1, 0, 0, 1, 0, 0); g.globalCompositeOperation = 'destination-out'; g.fillStyle = this.grainPattern(g); g.fillRect(0, 0, sc.width, sc.height); g.globalCompositeOperation = 'source-over'; }
    ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (st.tool === 'eraserPx') ctx.globalCompositeOperation = live ? 'source-over' : 'destination-out';
    ctx.globalAlpha = st.tool === 'eraserPx' ? (live ? 0.25 : 1) : T.opacity;
    ctx.drawImage(sc, cx0, cy0); ctx.restore();
  }
  smoothPath(g, pts) {
    g.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length - 1; i++) g.quadraticCurveTo(pts[i][0], pts[i][1], (pts[i][0] + pts[i + 1][0]) / 2, (pts[i][1] + pts[i + 1][1]) / 2);
    const l = pts[pts.length - 1]; g.lineTo(l[0], l[1]);
  }
  pathShape(g, st) {
    const [[x0, y0], [x1, y1]] = st.pts; g.lineWidth = Number.isFinite(st.size) && st.size > 0 ? st.size : 4; g.beginPath();
    if (st.shape === 'rect') g.rect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0));
    else if (st.shape === 'ellipse') g.ellipse((x0 + x1) / 2, (y0 + y1) / 2, Math.abs(x1 - x0) / 2, Math.abs(y1 - y0) / 2, 0, 0, Math.PI * 2);
    else {
      g.moveTo(x0, y0); g.lineTo(x1, y1);
      if (st.shape === 'arrow') { const a = Math.atan2(y1 - y0, x1 - x0), L = 10 + st.size * 3; g.moveTo(x1, y1); g.lineTo(x1 - L * Math.cos(a - 0.45), y1 - L * Math.sin(a - 0.45)); g.moveTo(x1, y1); g.lineTo(x1 - L * Math.cos(a + 0.45), y1 - L * Math.sin(a + 0.45)); }
    }
    g.stroke();
  }
  makeGrain() {
    const c = document.createElement('canvas'); c.width = c.height = 64; const g = c.getContext('2d'); const d = g.createImageData(64, 64);
    for (let i = 0; i < d.data.length; i += 4) { d.data[i + 3] = Math.random() < 0.28 ? 60 + Math.random() * 120 : 0; }
    g.putImageData(d, 0, 0); return c;
  }
  grainPattern(g) { return g.createPattern(this.grain, 'repeat'); }

  // ---------- export ----------
  async toBlob(scale = 1, withBg = true, crop = false, forceColor = null) {
    let { w, h } = this.data; let ox = 0, oy = 0;
    if (crop && this.data.strokes.length) {
      let a = [Infinity, Infinity, -Infinity, -Infinity];
      for (const s of this.data.strokes) for (const [x, y] of s.pts) a = [Math.min(a[0], x), Math.min(a[1], y), Math.max(a[2], x), Math.max(a[3], y)];
      ox = Math.max(0, a[0] - 30); oy = Math.max(0, a[1] - 30); w = Math.min(this.data.w, a[2] + 30) - ox; h = Math.min(this.data.h, a[3] + 30) - oy;
    }
    if (!Number.isFinite(w) || !Number.isFinite(h) || w < 1 || h < 1) { ox = 0; oy = 0; w = this.data.w; h = this.data.h; } // strokes outside the page
    const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w * scale)); c.height = Math.max(1, Math.round(h * scale));
    const ctx = c.getContext('2d');
    if (withBg) { ctx.fillStyle = typeof withBg === 'string' ? withBg : '#fff'; ctx.fillRect(0, 0, c.width, c.height); }
    const view = { s: scale, x: -ox * scale, y: -oy * scale };
    const ink = document.createElement('canvas'); ink.width = c.width; ink.height = c.height; const ic = ink.getContext('2d');
    for (const s of this.data.strokes) this.safeDraw(ic, s, view, false, { dpr: 1, forceColor });
    ctx.drawImage(ink, 0, 0);
    return new Promise((res) => c.toBlob(res, 'image/png'));
  }

  // Strokes for ML Kit Digital Ink: [[x, y, tMillis], ...] per stroke (shapes / pixel-eraser / highlighter excluded)
  inkStrokes() {
    return this.data.strokes.filter((s) => s.tool !== 'shape' && s.tool !== 'eraserPx' && s.tool !== 'marker')
      .map((s, i) => s.pts.map(([x, y], j) => [Math.round(x * 10) / 10, Math.round(y * 10) / 10, (s.t || i * 1000) + j * 8]));
  }
  // Optional: Chromium Handwriting Recognition API (feature-detected; not available on most platforms)
  static recognitionSupported() { return 'createHandwritingRecognizer' in navigator; }
  async recognize(lang = 'ko') {
    const rec = await navigator.createHandwritingRecognizer({ languages: [lang] });
    const drawing = rec.startDrawing({ recognitionType: 'text' });
    for (const s of this.data.strokes) {
      if (s.tool === 'shape' || s.tool === 'eraserPx') continue;
      const hs = new HandwritingStroke(); s.pts.forEach(([x, y], i) => hs.addPoint({ x, y, t: i * 10 })); drawing.addStroke(hs);
    }
    const res = await drawing.getPrediction(); drawing.clear(); rec.finish?.();
    return res?.[0]?.text || '';
  }
}
