/* Draftline — fast canvas capture with one-click agent handoff. No dependencies. */
(() => {
'use strict';

const $ = (s) => document.querySelector(s);
const cfg = window.DRAFTLINE_CONFIG || {};
const COLORS = ['#1f2430', '#3b5bdb', '#dc2626', '#16a34a', '#f59e0b', '#a855f7', '#facc15'];
const SHAPE_TOOLS = ['rect', 'circle', 'diamond', 'line', 'arrow'];
const DEFAULT_ROLE = { rect: 'group box', circle: 'node', diamond: 'decision node', line: 'connector', arrow: 'flow arrow' };

const state = {
  tool: 'pen', penColor: COLORS[0], hlColor: '#facc15', size: 4,
  view: { x: 0, y: 0 }, sel: null, penSeen: false,
  undo: [], redo: [], rec: null,
};
let note = null;
let notes = [];
let gesture = null;
let cur = null;      // stroke being drawn
let tmpShape = null; // shape being drawn
let eraserPos = null;

// ---------- helpers ----------
const pad = (n) => String(n).padStart(2, '0');
const fmt = (s) => { s = Math.max(0, Math.floor(s)); return `${pad(s / 3600 | 0)}:${pad((s / 60 | 0) % 60)}:${pad(s % 60)}`; };
const rand = (n = 4) => Math.random().toString(36).slice(2, 2 + n);
const r1 = (v) => Math.round(v * 10) / 10;
const svg = (p) => `<svg viewBox="0 0 24 24">${p}</svg>`;
const ICON = {
  trash: '<path d="M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13"/>',
  hl: '<path d="M9 15l-3 5h6l1-2"/><path d="M9 15l8-11 4 3-8 11z"/>',
  plusRow: '<path d="M4 8h16M4 14h16M12 17v5M9.5 19.5h5"/>',
};
function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') el.className = v;
    else if (k === 'html') el.innerHTML = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) el.setAttribute(k, v);
  }
  for (const kid of kids.flat()) if (kid != null) el.append(kid.nodeType ? kid : document.createTextNode(kid));
  return el;
}
let toastTimer;
function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 2400);
}
const elapsed = () => Math.max(0, Math.round((Date.now() - note.createdAt) / 1000));
const nid = (p) => p + (++note.seq);
const device = () => { const w = innerWidth; return w < 640 ? 'mobile' : w < 1024 ? 'tablet' : 'desktop'; };

// ---------- storage (IndexedDB) ----------
const DB = {
  db: null,
  open() {
    return new Promise((res, rej) => {
      if (!window.indexedDB) return rej(new Error('IndexedDB unavailable'));
      const r = indexedDB.open('draftline', 1);
      r.onupgradeneeded = () => { r.result.createObjectStore('notes', { keyPath: 'id' }); r.result.createObjectStore('audio', { keyPath: 'id' }); };
      r.onsuccess = () => { this.db = r.result; res(); };
      r.onerror = () => rej(r.error);
    });
  },
  tx(store, mode, fn) {
    return new Promise((res, rej) => {
      if (!this.db) return res(undefined);
      const t = this.db.transaction(store, mode); const rq = fn(t.objectStore(store));
      t.oncomplete = () => res(rq && rq.result); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error);
    });
  },
  all: (s) => DB.tx(s, 'readonly', (o) => o.getAll()),
  get: (s, id) => DB.tx(s, 'readonly', (o) => o.get(id)),
  put: (s, v) => DB.tx(s, 'readwrite', (o) => o.put(v)),
  del: (s, id) => DB.tx(s, 'readwrite', (o) => o.delete(id)),
};
let saveTimer;
function scheduleSave() {
  $('#saveState').textContent = 'Saving…';
  clearTimeout(saveTimer); saveTimer = setTimeout(saveNow, 350);
}
async function saveNow() {
  clearTimeout(saveTimer);
  if (!note) return;
  note.updatedAt = Date.now();
  try { await DB.put('notes', note); $('#saveState').textContent = 'Saved'; }
  catch (e) { $('#saveState').textContent = 'Not saved'; toast('Could not save (storage full?)'); }
}
addEventListener('pagehide', saveNow);
document.addEventListener('visibilitychange', () => { if (document.hidden) saveNow(); });

function newNote() {
  const now = Date.now();
  return {
    id: 'n' + now.toString(36) + rand(3), sessionId: `dl_${now}_${rand(5)}`, title: '',
    createdAt: now, updatedAt: now, seq: 0,
    strokes: [], shapes: [], texts: [], tables: [], images: [], transcript: [], clips: [],
  };
}

// ---------- canvas ----------
const board = $('#board'), canvas = $('#ink'), ctx = canvas.getContext('2d'), layer = $('#layer');
let dpr = 1, raf = 0;
function resize() {
  const r = board.getBoundingClientRect(); dpr = window.devicePixelRatio || 1;
  canvas.width = Math.round(r.width * dpr); canvas.height = Math.round(r.height * dpr);
  canvas.style.width = r.width + 'px'; canvas.style.height = r.height + 'px';
  redraw();
}
addEventListener('resize', resize);
function applyView() {
  layer.style.transform = `translate(${state.view.x}px, ${state.view.y}px)`;
  board.style.backgroundPosition = `${state.view.x}px ${state.view.y}px`;
}
function redraw() { if (!raf) raf = requestAnimationFrame(() => { raf = 0; paint(); }); }
function paint() {
  const c = ctx;
  c.setTransform(1, 0, 0, 1, 0, 0); c.clearRect(0, 0, canvas.width, canvas.height);
  c.setTransform(dpr, 0, 0, dpr, state.view.x * dpr, state.view.y * dpr);
  if (!note) return;
  for (const s of note.strokes) drawStroke(c, s);
  for (const s of note.shapes) drawShape(c, s);
  if (cur) drawStroke(c, cur);
  if (tmpShape) drawShape(c, tmpShape);
  const sel = selShape();
  if (sel) drawSelection(c, sel);
  if (eraserPos && gesture && gesture.type === 'erase') {
    c.beginPath(); c.arc(eraserPos.x, eraserPos.y, eraseR(), 0, 7); c.lineWidth = 1.5; c.strokeStyle = 'rgba(31,36,48,.55)'; c.stroke();
  }
}
function drawStroke(c, s) {
  const p = s.pts; if (!p.length) return;
  c.save();
  c.lineCap = 'round'; c.lineJoin = 'round'; c.strokeStyle = s.color; c.fillStyle = s.color; c.lineWidth = s.size;
  if (s.tool === 'hl') c.globalAlpha = 0.38;
  if (p.length < 2) { c.beginPath(); c.arc(p[0][0], p[0][1], s.size / 2, 0, 7); c.fill(); c.restore(); return; }
  c.beginPath(); c.moveTo(p[0][0], p[0][1]);
  for (let i = 1; i < p.length - 1; i++) c.quadraticCurveTo(p[i][0], p[i][1], (p[i][0] + p[i + 1][0]) / 2, (p[i][1] + p[i + 1][1]) / 2);
  c.lineTo(p[p.length - 1][0], p[p.length - 1][1]);
  c.stroke(); c.restore();
}
const bounds = (s) => ({ x: Math.min(s.sx, s.ex), y: Math.min(s.sy, s.ey), w: Math.abs(s.ex - s.sx), h: Math.abs(s.ey - s.sy) });
function drawShape(c, s) {
  const b = bounds(s);
  c.save(); c.lineCap = 'round'; c.lineJoin = 'round'; c.strokeStyle = s.color; c.lineWidth = s.size; c.beginPath();
  if (s.type === 'rect') c.roundRect ? c.roundRect(b.x, b.y, b.w, b.h, 6) : c.rect(b.x, b.y, b.w, b.h);
  else if (s.type === 'circle') c.ellipse(b.x + b.w / 2, b.y + b.h / 2, b.w / 2, b.h / 2, 0, 0, Math.PI * 2);
  else if (s.type === 'diamond') { const mx = b.x + b.w / 2, my = b.y + b.h / 2; c.moveTo(mx, b.y); c.lineTo(b.x + b.w, my); c.lineTo(mx, b.y + b.h); c.lineTo(b.x, my); c.closePath(); }
  else {
    c.moveTo(s.sx, s.sy); c.lineTo(s.ex, s.ey);
    if (s.type === 'arrow') {
      const a = Math.atan2(s.ey - s.sy, s.ex - s.sx), L = 10 + s.size * 2;
      c.moveTo(s.ex - L * Math.cos(a - 0.45), s.ey - L * Math.sin(a - 0.45)); c.lineTo(s.ex, s.ey); c.lineTo(s.ex - L * Math.cos(a + 0.45), s.ey - L * Math.sin(a + 0.45));
    }
  }
  c.stroke();
  if (s.label) {
    c.font = '600 14px ui-sans-serif, system-ui, sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle';
    const cx = (s.sx + s.ex) / 2, cy = (s.sy + s.ey) / 2;
    if (s.type === 'line' || s.type === 'arrow') {
      const w = c.measureText(s.label).width + 10; c.fillStyle = '#f7f5f0'; c.fillRect(cx - w / 2, cy - 11, w, 22);
    }
    c.fillStyle = '#1f2430'; c.fillText(s.label, cx, cy, Math.max(40, b.w - 8 || 200));
  }
  c.restore();
}
function drawSelection(c, s) {
  const b = bounds(s); c.save(); c.strokeStyle = '#3b5bdb'; c.fillStyle = '#fff'; c.lineWidth = 1.5;
  if (s.type !== 'line' && s.type !== 'arrow') { c.setLineDash([5, 4]); c.strokeRect(b.x - 6, b.y - 6, b.w + 12, b.h + 12); c.setLineDash([]); }
  for (const [x, y] of [[s.sx, s.sy], [s.ex, s.ey]]) { c.beginPath(); c.arc(x, y, 6, 0, 7); c.fill(); c.stroke(); }
  c.restore();
}

// ---------- geometry / hit tests ----------
const selShape = () => (state.sel && note.shapes.find((s) => s.id === state.sel)) || null;
function distSeg(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
  let t = l2 ? ((px - ax) * dx + (py - ay) * dy) / l2 : 0; t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}
function hitShape(s, x, y, tol = 8) {
  const b = bounds(s);
  if (s.type === 'line' || s.type === 'arrow') return distSeg(x, y, s.sx, s.sy, s.ex, s.ey) <= tol + 4;
  if (x < b.x - tol || x > b.x + b.w + tol || y < b.y - tol || y > b.y + b.h + tol) return false;
  if (s.type === 'circle') { const rx = b.w / 2 + tol, ry = b.h / 2 + tol; return ((x - b.x - b.w / 2) / rx) ** 2 + ((y - b.y - b.h / 2) / ry) ** 2 <= 1; }
  if (s.type === 'diamond') return Math.abs(x - b.x - b.w / 2) / (b.w / 2 + tol) + Math.abs(y - b.y - b.h / 2) / (b.h / 2 + tol) <= 1;
  return true;
}
const topShapeAt = (x, y) => { for (let i = note.shapes.length - 1; i >= 0; i--) if (hitShape(note.shapes[i], x, y)) return note.shapes[i]; return null; };
function strokeBB(pts) {
  let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
  for (const p of pts) { if (p[0] < a) a = p[0]; if (p[1] < b) b = p[1]; if (p[0] > c) c = p[0]; if (p[1] > d) d = p[1]; }
  return [a, b, c, d];
}
const eraseR = () => state.size * 3 + 8;

// ---------- history (strokes + shapes only) ----------
const snap = () => ({ strokes: note.strokes.slice(), shapes: note.shapes.map((s) => ({ ...s })) });
function pushHist() { state.undo.push(snap()); if (state.undo.length > 100) state.undo.shift(); state.redo.length = 0; updateHistBtns(); }
function restore(s) { note.strokes = s.strokes; note.shapes = s.shapes; state.sel = null; showProps(); changed(); }
function undo() { if (!state.undo.length) return; state.redo.push(snap()); restore(state.undo.pop()); updateHistBtns(); }
function redo() { if (!state.redo.length) return; state.undo.push(snap()); restore(state.redo.pop()); updateHistBtns(); }
function updateHistBtns() { $('#undo').disabled = !state.undo.length; $('#redo').disabled = !state.redo.length; }
function changed() { redraw(); scheduleSave(); }

// ---------- pointer interaction ----------
const touches = new Map();
const world = (e) => { const r = board.getBoundingClientRect(); return { x: e.clientX - r.left - state.view.x, y: e.clientY - r.top - state.view.y }; };
let lastTap = { t: 0, x: 0, y: 0 };

board.addEventListener('pointerdown', (e) => {
  if (e.target.closest('.block, .props')) return;
  $('#hint').hidden = true;
  if (e.pointerType === 'pen') state.penSeen = true;
  if (e.pointerType === 'touch') {
    touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (touches.size === 2) { cancelGesture(); gesture = { type: 'pan2' }; return; }
  }
  if (gesture) return;
  board.setPointerCapture(e.pointerId);
  const p = world(e), t = state.tool, palmPan = state.penSeen && e.pointerType === 'touch' && t !== 'select';
  gesture = { id: e.pointerId, start: p, last: p, sx: e.clientX, sy: e.clientY, moved: false, hist: false };
  if (palmPan) { gesture.type = 'pan'; return; }
  if (t === 'select') {
    const s = selShape();
    if (s) {
      const hs = Math.hypot(p.x - s.sx, p.y - s.sy) < 14 ? 'start' : Math.hypot(p.x - s.ex, p.y - s.ey) < 14 ? 'end' : null;
      if (hs) { gesture.type = 'handle'; gesture.which = hs; return; }
    }
    const hit = topShapeAt(p.x, p.y);
    if (hit) { state.sel = hit.id; gesture.type = 'move'; showProps(); redraw(); return; }
    if (state.sel) { state.sel = null; showProps(); redraw(); }
    gesture.type = 'pan';
  } else if (t === 'pen' || t === 'hl') {
    gesture.type = 'draw';
    cur = { id: 'cur', tool: t, color: t === 'hl' ? state.hlColor : state.penColor, size: t === 'hl' ? state.size * 3 + 6 : state.size, pts: [[r1(p.x), r1(p.y)]] };
    redraw();
  } else if (t === 'eraser') {
    gesture.type = 'erase'; eraserPos = p; doErase(p.x, p.y);
  } else if (SHAPE_TOOLS.includes(t)) {
    gesture.type = 'shape';
    tmpShape = { id: 'tmp', type: t, sx: p.x, sy: p.y, ex: p.x, ey: p.y, label: '', role: '', color: state.penColor, size: Math.max(2, state.size) };
  }
});

board.addEventListener('pointermove', (e) => {
  if (e.pointerType === 'touch' && touches.has(e.pointerId)) {
    const prev = touches.get(e.pointerId); const cur2 = { x: e.clientX, y: e.clientY };
    if (gesture && gesture.type === 'pan2') {
      const n = touches.size; // average movement of both fingers
      state.view.x += (cur2.x - prev.x) / n; state.view.y += (cur2.y - prev.y) / n; applyView(); redraw();
    }
    touches.set(e.pointerId, cur2);
  }
  if (!gesture || gesture.id !== e.pointerId) return;
  const g = gesture, p = world(e);
  if (Math.hypot(e.clientX - g.sx, e.clientY - g.sy) > 4) g.moved = true;
  if (g.type === 'draw') {
    const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
    for (const ev of (evs.length ? evs : [e])) addPoint(world(ev));
    redraw();
  } else if (g.type === 'erase') {
    const dx = p.x - g.last.x, dy = p.y - g.last.y, n = Math.max(1, Math.ceil(Math.hypot(dx, dy) / (eraseR() / 2)));
    for (let i = 1; i <= n; i++) doErase(g.last.x + dx * i / n, g.last.y + dy * i / n);
    eraserPos = p; g.last = p; redraw();
  } else if (g.type === 'shape') {
    tmpShape.ex = p.x; tmpShape.ey = p.y;
    if (e.shiftKey && tmpShape.type !== 'line' && tmpShape.type !== 'arrow') { const d = Math.max(Math.abs(p.x - tmpShape.sx), Math.abs(p.y - tmpShape.sy)); tmpShape.ex = tmpShape.sx + Math.sign(p.x - tmpShape.sx || 1) * d; tmpShape.ey = tmpShape.sy + Math.sign(p.y - tmpShape.sy || 1) * d; }
    redraw();
  } else if (g.type === 'move') {
    const s = selShape(); if (!s || !g.moved) return;
    if (!g.hist) { pushHist(); g.hist = true; }
    const dx = p.x - g.last.x, dy = p.y - g.last.y; s.sx += dx; s.ex += dx; s.sy += dy; s.ey += dy; g.last = p; changed();
  } else if (g.type === 'handle') {
    const s = selShape(); if (!s) return;
    if (!g.hist) { pushHist(); g.hist = true; }
    if (g.which === 'start') { s.sx = p.x; s.sy = p.y; } else { s.ex = p.x; s.ey = p.y; }
    changed();
  } else if (g.type === 'pan') {
    state.view.x += p.x - g.last.x; state.view.y += p.y - g.last.y;
    // world() already accounts for view; recompute last from the new view to avoid drift
    g.last = world(e); applyView(); redraw();
  }
});

function addPoint(p) {
  const pts = cur.pts, l = pts[pts.length - 1];
  const dx = p.x - l[0], dy = p.y - l[1], d = Math.hypot(dx, dy);
  if (d < 0.6) return;
  const n = Math.ceil(d / 3);
  for (let i = 1; i <= n; i++) pts.push([r1(l[0] + dx * i / n), r1(l[1] + dy * i / n)]);
}

function endGesture(e) {
  touches.delete(e.pointerId);
  if (gesture && gesture.type === 'pan2') { if (touches.size === 0) gesture = null; return; }
  if (!gesture || gesture.id !== e.pointerId) return;
  const g = gesture; gesture = null;
  if (g.type === 'draw' && cur) {
    pushHist(); cur.id = nid('s'); cur.t = elapsed(); cur.bb = strokeBB(cur.pts);
    note.strokes.push(cur); cur = null; changed();
  } else if (g.type === 'shape' && tmpShape) {
    const s = tmpShape; tmpShape = null;
    if (Math.hypot(s.ex - s.sx, s.ey - s.sy) > 8) {
      pushHist(); s.id = nid('sh'); s.role = DEFAULT_ROLE[s.type]; note.shapes.push(s);
      state.sel = s.id; setTool('select'); showProps(); changed();
    } else redraw();
  } else if (g.type === 'erase') { eraserPos = null; redraw(); }
  else if (g.type === 'pan' && !g.moved && state.tool === 'select') {
    const now = Date.now();
    if (now - lastTap.t < 320 && Math.hypot(g.start.x - lastTap.x, g.start.y - lastTap.y) < 24) { addText(g.start.x, g.start.y); lastTap.t = 0; }
    else lastTap = { t: now, x: g.start.x, y: g.start.y };
  }
}
function cancelGesture() {
  cur = null; tmpShape = null; eraserPos = null; gesture = null; redraw();
}
board.addEventListener('pointerup', endGesture);
board.addEventListener('pointercancel', endGesture);
board.addEventListener('wheel', (e) => { e.preventDefault(); state.view.x -= e.deltaX; state.view.y -= e.deltaY; applyView(); redraw(); }, { passive: false });

function doErase(x, y) {
  const r = eraseR(), r2 = r * r; let changedAny = false; const out = [];
  const startHist = () => { if (gesture && !gesture.hist) { pushHist(); gesture.hist = true; } };
  for (const s of note.strokes) {
    const bb = s.bb || (s.bb = strokeBB(s.pts));
    if (x < bb[0] - r || x > bb[2] + r || y < bb[1] - r || y > bb[3] + r) { out.push(s); continue; }
    let hit = false;
    for (const p of s.pts) if ((p[0] - x) ** 2 + (p[1] - y) ** 2 <= r2) { hit = true; break; }
    if (!hit) { out.push(s); continue; }
    startHist(); changedAny = true;
    let seg = [];
    const flush = () => { if (seg.length >= 2) out.push({ id: nid('s'), tool: s.tool, color: s.color, size: s.size, t: s.t, pts: seg, bb: strokeBB(seg) }); seg = []; };
    for (const p of s.pts) { if ((p[0] - x) ** 2 + (p[1] - y) ** 2 <= r2) flush(); else seg.push(p); }
    flush();
  }
  const keep = note.shapes.filter((s) => !hitShape(s, x, y, r * 0.4));
  if (keep.length !== note.shapes.length) { startHist(); note.shapes = keep; changedAny = true; if (!keep.find((s) => s.id === state.sel)) { state.sel = null; showProps(); } }
  if (changedAny) { note.strokes = out; scheduleSave(); }
}

// ---------- tools UI ----------
function setTool(t) {
  state.tool = t;
  document.body.className = 'tool-' + t;
  document.querySelectorAll('[data-tool]').forEach((b) => b.classList.toggle('active', b.dataset.tool === t));
  if (t !== 'select' && state.sel) { state.sel = null; showProps(); redraw(); }
  renderSwatches();
}
function renderSwatches() {
  const box = $('#swatches'); box.innerHTML = '';
  const key = state.tool === 'hl' ? 'hlColor' : 'penColor';
  box.style.display = state.tool === 'eraser' ? 'none' : '';
  for (const c of COLORS) {
    box.append(h('button', { class: 'swatch' + (state[key] === c ? ' active' : ''), style: `background:${c}`, 'aria-label': 'Color ' + c, onclick: () => { state[key] = c; renderSwatches(); } }));
  }
}
document.querySelectorAll('[data-tool]').forEach((b) => b.addEventListener('click', () => setTool(b.dataset.tool)));
document.querySelectorAll('#sizes [data-size]').forEach((b) => b.addEventListener('click', () => {
  state.size = +b.dataset.size; document.querySelectorAll('#sizes button').forEach((x) => x.classList.toggle('active', x === b));
}));
$('#undo').onclick = undo; $('#redo').onclick = redo;
addEventListener('keydown', (e) => {
  const tag = (e.target.tagName || '').toLowerCase(); if (tag === 'input' || tag === 'textarea') return;
  const k = e.key.toLowerCase();
  if ((e.ctrlKey || e.metaKey) && k === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); }
  else if ((e.ctrlKey || e.metaKey) && k === 'y') { e.preventDefault(); redo(); }
  else if ((k === 'delete' || k === 'backspace') && selShape()) { deleteSelected(); }
  else if (!e.ctrlKey && !e.metaKey && !e.altKey) { const m = { v: 'select', p: 'pen', h: 'hl', e: 'eraser' }[k]; if (m) setTool(m); if (k === 'escape') { state.sel = null; showProps(); redraw(); } }
});

// shape props
function showProps() {
  const s = selShape(); $('#props').hidden = !s;
  if (s) { $('#propLabel').value = s.label || ''; $('#propNote').value = s.role || ''; }
}
function deleteSelected() { const s = selShape(); if (!s) return; pushHist(); note.shapes = note.shapes.filter((x) => x !== s); state.sel = null; showProps(); changed(); }
$('#propLabel').addEventListener('input', (e) => { const s = selShape(); if (s) { s.label = e.target.value; changed(); } });
$('#propNote').addEventListener('input', (e) => { const s = selShape(); if (s) { s.role = e.target.value; scheduleSave(); } });
$('#propDelete').onclick = deleteSelected;

// ---------- DOM blocks: text, tables, images ----------
function viewCenter(w = 260, h = 80) {
  const r = board.getBoundingClientRect(), k = (note.texts.length + note.tables.length + note.images.length) % 6;
  return { x: Math.round(r.width / 2 - state.view.x - w / 2 + k * 28 - 70), y: Math.round(r.height / 4 - state.view.y - h / 2 + k * 90) };
}
function dragBar(bar, obj) {
  bar.addEventListener('pointerdown', (e) => {
    if (e.target.closest('button')) return;
    e.preventDefault(); bar.setPointerCapture(e.pointerId);
    const sx = e.clientX, sy = e.clientY, ox = obj.x, oy = obj.y, el = bar.parentElement;
    const mv = (ev) => { obj.x = Math.round(ox + ev.clientX - sx); obj.y = Math.round(oy + ev.clientY - sy); el.style.left = obj.x + 'px'; el.style.top = obj.y + 'px'; };
    const up = () => { bar.removeEventListener('pointermove', mv); bar.removeEventListener('pointerup', up); bar.removeEventListener('pointercancel', up); scheduleSave(); };
    bar.addEventListener('pointermove', mv); bar.addEventListener('pointerup', up); bar.addEventListener('pointercancel', up);
  });
}
const iconBtn = (icon, title, fn, cls = '') => h('button', { title, 'aria-label': title, class: cls, onclick: fn, html: svg(icon) });
function removeFrom(arr, obj) { arr.splice(arr.indexOf(obj), 1); renderBlocks(); scheduleSave(); }

function renderBlocks() {
  layer.innerHTML = '';
  if (note.texts.length + note.tables.length + note.images.length) $('#hint').hidden = true;
  for (const t of note.texts) layer.append(textBlock(t));
  for (const t of note.tables) layer.append(tableBlock(t));
  for (const i of note.images) layer.append(imageBlock(i));
}
function textBlock(t) {
  const ta = h('textarea', { rows: 1, placeholder: 'Type a note…', 'aria-label': 'Text note' });
  ta.value = t.content;
  const grow = () => { ta.style.height = 'auto'; ta.style.height = ta.scrollHeight + 'px'; };
  ta.addEventListener('input', () => { t.content = ta.value; grow(); scheduleSave(); });
  ta.addEventListener('blur', () => { if (!t.content.trim()) removeFrom(note.texts, t); });
  const hlBtn = iconBtn(ICON.hl, 'Highlight (exports as [HIGHLIGHT])', () => { t.highlighted = !t.highlighted; el.classList.toggle('hl', t.highlighted); hlBtn.classList.toggle('on', t.highlighted); scheduleSave(); }, t.highlighted ? 'on' : '');
  const bar = h('div', { class: 'bar' }, h('span', { class: 'grow' }, fmt(t.timestampSec)), hlBtn, iconBtn(ICON.trash, 'Delete note', () => removeFrom(note.texts, t)));
  const el = h('div', { class: 'block text' + (t.highlighted ? ' hl' : ''), style: `left:${t.x}px;top:${t.y}px` }, bar, ta);
  dragBar(bar, t); requestAnimationFrame(grow);
  return el;
}
function tableBlock(t) {
  const hdr = h('tr', {}, t.headers.map((v, c) => h('th', {}, cellInput(v, (nv) => { t.headers[c] = nv; }, 'Header ' + (c + 1)))));
  const body = t.rows.map((row, r) => h('tr', {}, row.map((v, c) => h('td', {}, cellInput(v, (nv) => { t.rows[r][c] = nv; }, `Row ${r + 1} col ${c + 1}`)))));
  const mk = (txt, title, fn) => h('button', { title, 'aria-label': title, onclick: fn }, txt);
  const bar = h('div', { class: 'bar' }, h('span', { class: 'grow' }, 'Table ' + fmt(t.timestampSec)),
    mk('+R', 'Add row', () => { t.rows.push(t.headers.map(() => '')); renderBlocks(); scheduleSave(); }),
    mk('−R', 'Remove last row', () => { if (t.rows.length > 1) { t.rows.pop(); renderBlocks(); scheduleSave(); } }),
    mk('+C', 'Add column', () => { t.headers.push(''); t.rows.forEach((r) => r.push('')); renderBlocks(); scheduleSave(); }),
    mk('−C', 'Remove last column', () => { if (t.headers.length > 1) { t.headers.pop(); t.rows.forEach((r) => r.pop()); renderBlocks(); scheduleSave(); } }),
    iconBtn(ICON.trash, 'Delete table', () => removeFrom(note.tables, t)));
  const el = h('div', { class: 'block table', style: `left:${t.x}px;top:${t.y}px` }, bar, h('div', { class: 'scroll' }, h('table', {}, h('thead', {}, hdr), h('tbody', {}, body))));
  dragBar(bar, t); return el;
}
function cellInput(v, set, label) {
  const i = h('input', { 'aria-label': label, autocomplete: 'off' }); i.value = v;
  i.addEventListener('input', () => { set(i.value); scheduleSave(); }); return i;
}
function imageBlock(im) {
  const img = h('img', { src: im.dataUrl, alt: im.caption || im.name, style: `width:${im.w}px` });
  const cap = h('input', { class: 'cap', placeholder: 'Add caption or context…', 'aria-label': 'Image caption' }); cap.value = im.caption || '';
  cap.addEventListener('input', () => { im.caption = cap.value; scheduleSave(); });
  const bar = h('div', { class: 'bar' }, h('span', { class: 'grow' }, 'Image ' + fmt(im.timestampSec)), iconBtn(ICON.trash, 'Delete image', () => removeFrom(note.images, im)));
  const el = h('div', { class: 'block image', style: `left:${im.x}px;top:${im.y}px` }, bar, img, cap);
  dragBar(bar, im); return el;
}
function addText(x, y) {
  if (state.tool !== 'select') setTool('select');
  const p = x == null ? viewCenter() : { x: Math.round(x), y: Math.round(y) };
  const t = { id: nid('tb'), x: p.x, y: p.y, content: '', highlighted: false, timestampSec: elapsed() };
  note.texts.push(t); renderBlocks(); scheduleSave();
  const tas = layer.querySelectorAll('.block.text textarea'); tas[tas.length - 1].focus();
}
$('#addText').onclick = () => addText();
$('#addTable').onclick = () => {
  setTool('select'); const p = viewCenter(320, 120);
  note.tables.push({ id: nid('tbl'), x: p.x, y: p.y, timestampSec: elapsed(), headers: ['', '', ''], rows: [['', '', ''], ['', '', '']] });
  renderBlocks(); scheduleSave(); const ins = layer.querySelectorAll('.block.table'); ins[ins.length - 1].querySelector('th input').focus();
};
$('#addImage').onclick = () => $('#imageInput').click();
$('#imageInput').addEventListener('change', async (e) => {
  for (const f of e.target.files) {
    try {
      const { dataUrl, w, h: hh } = await downscale(f); const p = viewCenter(280, 200);
      const ext = dataUrl.startsWith('data:image/png') ? 'png' : 'jpg';
      const id = nid('img');
      note.images.push({ id, x: p.x, y: p.y, w: Math.min(280, w), nat: [w, hh], name: f.name || 'image', ref: `${note.sessionId}_${id}.${ext}`, caption: '', dataUrl, timestampSec: elapsed() });
    } catch { toast('Could not read that image'); }
  }
  e.target.value = ''; setTool('select'); renderBlocks(); scheduleSave();
});
function downscale(file) {
  return new Promise((res, rej) => {
    const url = URL.createObjectURL(file), img = new Image();
    img.onload = () => {
      const k = Math.min(1, 1600 / Math.max(img.width, img.height)), w = Math.round(img.width * k), hh = Math.round(img.height * k);
      const c = document.createElement('canvas'); c.width = w; c.height = hh; c.getContext('2d').drawImage(img, 0, 0, w, hh);
      URL.revokeObjectURL(url);
      res({ dataUrl: file.type === 'image/png' ? c.toDataURL('image/png') : c.toDataURL('image/jpeg', 0.85), w, h: hh });
    };
    img.onerror = () => { URL.revokeObjectURL(url); rej(new Error('bad image')); };
    img.src = url;
  });
}

// ---------- voice: MediaRecorder + Web Speech ----------
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
$('#srSupport').textContent = SR ? 'Live transcription is on while recording (Web Speech API).' : 'This browser has no Web Speech API, so audio records but lines won’t auto-transcribe. Use “Add line” to type them.';
$('#speakerName').value = localStorage.getItem('dl_speaker') || 'Speaker 1';
$('#speakerName').addEventListener('input', (e) => localStorage.setItem('dl_speaker', e.target.value));
const speaker = () => $('#speakerName').value.trim() || 'Speaker 1';

async function startRec() {
  const n = note, rec = { note: n, active: true, startSec: elapsed(), lastEnd: elapsed(), chunks: [], t0: Date.now() };
  state.rec = rec; updateRecUI();
  try {
    if (navigator.mediaDevices && window.MediaRecorder) {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!rec.active) { stream.getTracks().forEach((t) => t.stop()); return; }
      rec.stream = stream;
      const mime = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/webm'].find((m) => MediaRecorder.isTypeSupported(m));
      rec.mr = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
      rec.mr.ondataavailable = (ev) => ev.data && ev.data.size && rec.chunks.push(ev.data);
      rec.mr.onstop = () => finishClip(rec);
      rec.mr.start(1000);
    } else throw new Error('no recorder');
  } catch (err) {
    if (!SR) { toast('Microphone unavailable: ' + (err.name || err.message)); state.rec = null; updateRecUI(); return; }
    toast('Audio capture unavailable — transcript only');
  }
  if (SR && rec.active) startSR(rec);
  rec.timer = setInterval(updateRecUI, 500);
}
function startSR(rec) {
  const sr = new SR(); rec.sr = sr; sr.continuous = true; sr.interimResults = true; sr.lang = navigator.language || 'en-US';
  sr.onresult = (ev) => {
    let interim = '';
    for (let i = ev.resultIndex; i < ev.results.length; i++) {
      const r = ev.results[i], txt = r[0].transcript.trim();
      if (r.isFinal) {
        if (txt) { const end = elapsed(); rec.note.transcript.push({ startSec: rec.lastEnd, endSec: Math.max(end, rec.lastEnd), speaker: speaker(), text: txt }); rec.lastEnd = end; if (rec.note === note) scheduleSave(); }
      } else interim += txt + ' ';
    }
    const box = $('#interim'); box.textContent = interim; box.hidden = !interim; renderTranscript();
  };
  sr.onerror = (ev) => { if (ev.error === 'not-allowed' || ev.error === 'service-not-allowed') { toast('Speech recognition permission denied'); rec.srDead = true; } };
  sr.onend = () => { if (rec.active && !rec.srDead) { try { sr.start(); } catch {} } };
  try { sr.start(); } catch {}
}
function stopRec() {
  const rec = state.rec; if (!rec) return; rec.active = false; state.rec = null;
  clearInterval(rec.timer); try { rec.sr && rec.sr.stop(); } catch {}
  if (rec.mr && rec.mr.state !== 'inactive') rec.mr.stop(); else if (rec.stream) rec.stream.getTracks().forEach((t) => t.stop());
  $('#interim').hidden = true; updateRecUI(); scheduleSave(); renderTranscript();
}
async function finishClip(rec) {
  rec.stream.getTracks().forEach((t) => t.stop());
  if (!rec.chunks.length) return;
  const mime = rec.mr.mimeType || 'audio/webm', blob = new Blob(rec.chunks, { type: mime }), n = rec.note;
  const id = 'a' + Date.now().toString(36) + rand(3);
  try { await DB.put('audio', { id, blob, mime }); n.clips.push({ id, startSec: rec.startSec, durSec: Math.round((Date.now() - rec.t0) / 1000), mime }); await DB.put('notes', n); toast('Recording saved'); }
  catch { toast('Could not store audio'); }
  renderTranscript();
}
function updateRecUI() {
  const b = $('#btnRec'), on = !!state.rec;
  b.classList.toggle('on', on); b.setAttribute('aria-label', on ? 'Stop recording' : 'Start recording');
  $('#recTime').textContent = on ? fmt((Date.now() - state.rec.t0) / 1000).slice(3) : 'Record';
}
$('#btnRec').onclick = () => (state.rec ? stopRec() : startRec());

function renderTranscript() {
  const ul = $('#transcriptList'); if (!ul || $('#transcriptDrawer').hidden) return;
  if (ul.contains(document.activeElement)) return; // don't clobber typing
  ul.innerHTML = '';
  note.transcript.forEach((l, i) => {
    const sp = h('input', { class: 'sp', 'aria-label': 'Speaker' }); sp.value = l.speaker;
    const tx = h('input', { class: 'tx', 'aria-label': 'Transcript text' }); tx.value = l.text;
    sp.oninput = () => { l.speaker = sp.value; scheduleSave(); }; tx.oninput = () => { l.text = tx.value; scheduleSave(); };
    ul.append(h('li', {}, h('span', { class: 'ts' }, fmt(l.startSec)), sp, tx, h('button', { title: 'Delete line', onclick: () => { note.transcript.splice(i, 1); scheduleSave(); renderTranscript(); } }, '×')));
  });
  const cl = $('#clipList'); cl.innerHTML = '';
  if (!note.clips.length) cl.append(h('li', { class: 'muted' }, 'No recordings yet.'));
  note.clips.forEach((c, i) => {
    const li = h('li', {}, h('span', {}, `Recording ${i + 1} · ${fmt(c.durSec).slice(3)} · starts ${fmt(c.startSec)}`));
    li.append(h('button', { class: 'ghost-btn', onclick: async (ev) => {
      const rec = await DB.get('audio', c.id); if (!rec) return toast('Audio not found');
      const a = h('audio', { controls: true, src: URL.createObjectURL(rec.blob) }); ev.target.replaceWith(a); a.play().catch(() => {});
    } }, '▶ Play'));
    li.append(h('button', { class: 'ghost-btn', onclick: async () => { const rec = await DB.get('audio', c.id); if (rec) download(`${note.sessionId}_rec${i + 1}.${rec.mime.includes('mp4') ? 'm4a' : 'webm'}`, rec.blob); } }, 'Download'));
    li.append(h('button', { class: 'ghost-btn', onclick: async () => { await DB.del('audio', c.id); note.clips.splice(i, 1); scheduleSave(); renderTranscript(); } }, 'Delete'));
    cl.append(li);
  });
}
$('#addLine').onclick = () => { note.transcript.push({ startSec: elapsed(), endSec: elapsed(), speaker: speaker(), text: '' }); scheduleSave(); renderTranscript(); const t = $('#transcriptList').querySelectorAll('.tx'); t[t.length - 1].focus(); };

// ---------- notes list ----------
function renderNotes() {
  const ul = $('#notesList'); ul.innerHTML = '';
  for (const n of notes.slice().sort((a, b) => b.updatedAt - a.updatedAt)) {
    const count = n.strokes.length + n.shapes.length + n.texts.length + n.tables.length + n.images.length;
    ul.append(h('li', { class: n.id === note.id ? 'current' : '' },
      h('button', { class: 'open', onclick: () => { openNote(n.id); closeDrawer('notesDrawer'); } }, h('b', {}, n.title || 'Untitled Draft'), h('span', {}, `${new Date(n.updatedAt).toLocaleString()} · ${count} items`)),
      iconBtn(ICON.trash, 'Delete note', async () => {
        if (!confirm(`Delete “${n.title || 'Untitled Draft'}”? This can’t be undone.`)) return;
        for (const c of n.clips) await DB.del('audio', c.id);
        await DB.del('notes', n.id); notes = notes.filter((x) => x !== n);
        if (n === note) { if (state.rec) stopRec(); notes.length ? openNote(notes[0].id) : createAndOpen(); }
        renderNotes();
      }, 'icon-btn danger')));
  }
}
async function openNote(id) {
  if (state.rec) stopRec();
  await saveNow();
  note = notes.find((n) => n.id === id);
  localStorage.setItem('dl_last', id);
  state.view = { x: 0, y: 0 }; state.sel = null; state.undo = []; state.redo = []; cur = tmpShape = gesture = null;
  $('#title').value = note.title; applyView(); showProps(); updateHistBtns(); renderBlocks(); renderTranscript(); redraw();
}
async function createAndOpen() {
  const n = newNote(); notes.push(n); await DB.put('notes', n); await openNote(n.id); renderNotes();
}
$('#newNote').onclick = async () => { await createAndOpen(); closeDrawer('notesDrawer'); };
$('#title').addEventListener('input', (e) => { note.title = e.target.value; scheduleSave(); });

// ---------- drawers / modal ----------
function openDrawer(id) { $('#' + id).hidden = false; if (id === 'notesDrawer') renderNotes(); if (id === 'transcriptDrawer') renderTranscript(); }
function closeDrawer(id) { $('#' + id).hidden = true; }
$('#btnNotes').onclick = () => openDrawer('notesDrawer');
$('#btnTranscript').onclick = () => openDrawer('transcriptDrawer');
document.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => closeDrawer(b.dataset.close)));
$('#handoffModal').addEventListener('pointerdown', (e) => { if (e.target.id === 'handoffModal') closeDrawer('handoffModal'); });
addEventListener('keydown', (e) => { if (e.key === 'Escape') ['handoffModal', 'notesDrawer', 'transcriptDrawer'].forEach(closeDrawer); });

// ---------- handoff ----------
function inkBounds(n) {
  const strokes = n.strokes.filter((s) => s.pts.length);
  if (!strokes.length) return { x: 0, y: 0, w: 0, h: 0 };
  let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
  for (const s of strokes) { const bb = s.bb || strokeBB(s.pts); a = Math.min(a, bb[0]); b = Math.min(b, bb[1]); c = Math.max(c, bb[2]); d = Math.max(d, bb[3]); }
  return { x: Math.round(a), y: Math.round(b), w: Math.round(c - a), h: Math.round(d - b) };
}
function snapshotCanvas(n) {
  const all = [...n.strokes.map((s) => ({ bb: s.bb || strokeBB(s.pts) })), ...n.shapes.map((s) => { const b = bounds(s); return { bb: [b.x, b.y, b.x + b.w, b.y + b.h] }; })];
  if (!all.length) return null;
  const x0 = Math.min(...all.map((o) => o.bb[0])) - 24, y0 = Math.min(...all.map((o) => o.bb[1])) - 24;
  const x1 = Math.max(...all.map((o) => o.bb[2])) + 24, y1 = Math.max(...all.map((o) => o.bb[3])) + 24;
  const k = Math.min(2, 4000 / Math.max(x1 - x0, y1 - y0)), c = document.createElement('canvas');
  c.width = Math.max(1, Math.round((x1 - x0) * k)); c.height = Math.max(1, Math.round((y1 - y0) * k));
  const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.setTransform(k, 0, 0, k, -x0 * k, -y0 * k);
  n.strokes.forEach((s) => drawStroke(g, s)); n.shapes.forEach((s) => drawShape(g, s));
  return c;
}
const oneLine = (s) => String(s).replace(/\s*\n\s*/g, ' ').trim();
const cell = (s) => oneLine(s).replace(/\|/g, '\\|') || ' ';

/** Deterministic: same note + same `now` => identical output. */
function compile(n, { embed = false, now = new Date() } = {}) {
  const iso = now.toISOString().replace(/\.\d{3}Z$/, 'Z');
  const snapName = `${n.sessionId}_snapshot.png`;
  const title = n.title.trim() || 'Untitled Draft';
  const texts = n.texts.filter((t) => t.content.trim()).map((t, i) => ({ t, i }))
    .sort((a, b) => a.t.timestampSec - b.t.timestampSec || a.i - b.i).map((o) => o.t);
  const shapes = n.shapes.map((s) => ({ id: s.id, type: s.type, label: s.label || '', role: s.role || '', bounds: Object.fromEntries(Object.entries(bounds(s)).map(([k, v]) => [k, Math.round(v)])) }));
  const hasInk = n.strokes.length || n.shapes.length;
  let snapRef = hasInk ? snapName : undefined;
  if (embed && hasInk) { const c = snapshotCanvas(n); if (c) snapRef = c.toDataURL('image/png'); }
  const payload = {
    sessionId: n.sessionId, noteTitle: title, exportedAt: iso,
    textBlocks: texts.map((t) => ({ id: t.id, timestampSec: t.timestampSec, highlighted: !!t.highlighted, content: t.content.trim() })),
    strokesSummary: { strokeCount: n.strokes.length, inkBounds: inkBounds(n), ...(snapRef ? { canvasSnapshotDataUrlOrPath: snapRef } : {}) },
    shapes: shapes.map((s) => ({ id: s.id, type: s.type, label: s.label, bounds: s.bounds })),
    tables: n.tables.map((t) => ({ id: t.id, headers: t.headers.slice(), rows: t.rows.map((r) => r.slice()) })),
    images: n.images.map((im) => ({ id: im.id, ref: im.ref, caption: im.caption || '', timestampSec: im.timestampSec ?? null, ...(embed ? { dataUrl: im.dataUrl } : {}) })),
    transcript: n.transcript.filter((l) => l.text.trim()).map((l) => ({ startSec: l.startSec, endSec: l.endSec, speaker: l.speaker, text: l.text.trim() })),
  };
  const none = '_None captured._';
  const L = [];
  L.push('# DRAFTLINE SESSION HANDOFF',
    '- **App:** Draftline Web Canvas', `- **Session ID:** \`${n.sessionId}\``, `- **Note Title:** ${title}`,
    `- **Captured At (ISO):** ${iso}`, `- **Device / Viewport:** ${device()}`, '',
    '## 1. Objective & Requested Agent Action',
    'Read the captured canvas notes, shapes, tables, image references, and timestamped transcript below.',
    'Extract:', '1. Key decisions and context', '2. Action items with owners, priorities, and next steps', '3. Open questions or ambiguities',
    '4. Concrete implementation or execution steps if a codebase/task is implied', '',
    '## 2. Typed & Highlighted Notes');
  if (!texts.length) L.push(none);
  for (const t of texts) {
    const body = t.content.trim().split('\n').join('\n  ');
    L.push(t.highlighted ? `- [HIGHLIGHT] ${body}` : `- [${fmt(t.timestampSec)}] ${body}`);
  }
  L.push('', '## 3. Canvas Elements (Shapes, Tables & Images)', '### Shapes & Connectors');
  if (!shapes.length) L.push(none);
  for (const s of shapes) { const b = s.bounds; L.push(`- \`${s.type}\` ("${oneLine(s.label)}") at bounds \`x:${b.x}, y:${b.y}, w:${b.w}, h:${b.h}\` — ${oneLine(s.role) || DEFAULT_ROLE[s.type]}`); }
  L.push('', '### Drawn Tables');
  if (!n.tables.length) L.push(none);
  n.tables.forEach((t, i) => {
    if (i) L.push('');
    L.push(`_Table ${t.id}_`, '', `| ${t.headers.map(cell).join(' | ')} |`, `| ${t.headers.map(() => ':---').join(' | ')} |`);
    t.rows.forEach((r) => L.push(`| ${r.map(cell).join(' | ')} |`));
  });
  L.push('', '### Imported Images');
  if (!n.images.length) L.push(none);
  for (const im of n.images) { const cap = oneLine(im.caption || ''); L.push(`- \`![${cap || im.name}](${im.ref})\` — Note around \`${fmt(im.timestampSec)}\`: ${cap || '(no caption)'}`); }
  L.push('', '## 4. Voice Transcript (Timestamped)');
  if (!payload.transcript.length) L.push(none);
  for (const l of payload.transcript) L.push(`- \`[${fmt(l.startSec)}]\` ${l.speaker || 'Speaker 1'}: ${oneLine(l.text)}`);
  L.push('', '## 5. Raw Structured Payload (JSON)', '```json', JSON.stringify(payload, null, 2), '```', '');
  return { markdown: L.join('\n'), payload, iso };
}

async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch {}
  const ta = $('#handoffText'); ta.focus(); ta.select();
  try { return document.execCommand('copy'); } catch { return false; }
}
let lastCompile = null;
async function handoff() {
  await saveNow();
  lastCompile = compile(note);
  $('#handoffText').value = lastCompile.markdown;
  $('#handoffModal').hidden = false;
  $('#shareBtn').hidden = !navigator.share; $('#saveServer').hidden = !cfg.saveEndpoint;
  const ok = await copyText(lastCompile.markdown), pill = $('#copyState');
  pill.textContent = ok ? 'Copied to clipboard' : 'Copy blocked — use Copy prompt'; pill.classList.toggle('warn', !ok);
  if (ok) toast('Handoff copied — paste it into your agent');
}
$('#btnHandoff').onclick = handoff;
$('#copyAgain').onclick = async () => { const ok = await copyText($('#handoffText').value); toast(ok ? 'Copied' : 'Select the text and copy manually'); };
$('#shareBtn').onclick = () => navigator.share({ title: `Draftline: ${note.title || 'Untitled Draft'}`, text: $('#handoffText').value }).catch(() => {});
function download(name, data) {
  const blob = data instanceof Blob ? data : new Blob([data], { type: 'text/plain;charset=utf-8' });
  const a = h('a', { href: URL.createObjectURL(blob), download: name }); document.body.append(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1500);
}
const embedOn = () => $('#embedAssets').checked;
$('#dlMd').onclick = () => { const c = compile(note, { embed: embedOn() }); download(`${note.sessionId}.md`, c.markdown); };
$('#dlJson').onclick = () => { const c = compile(note, { embed: embedOn() }); download(`${note.sessionId}.json`, JSON.stringify(c.payload, null, 2)); };
$('#dlAssets').onclick = async () => {
  const files = [];
  const c = snapshotCanvas(note); if (c) files.push([`${note.sessionId}_snapshot.png`, await new Promise((r) => c.toBlob(r, 'image/png'))]);
  for (const im of note.images) files.push([im.ref, await (await fetch(im.dataUrl)).blob()]);
  if (!files.length) return toast('No ink or images to download');
  files.forEach(([n, b], i) => setTimeout(() => download(n, b), i * 350));
};
$('#saveServer').onclick = async () => {
  let token = localStorage.getItem('dl_token') || prompt('Server token (from your cPanel config.php):'); if (!token) return;
  try {
    const c = compile(note, { embed: embedOn() });
    const r = await fetch(cfg.saveEndpoint, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Draftline-Token': token }, body: JSON.stringify({ sessionId: note.sessionId, markdown: c.markdown, payload: c.payload }) });
    const j = await r.json().catch(() => ({}));
    if (r.ok && j.ok) { localStorage.setItem('dl_token', token); toast('Saved to server'); }
    else { if (r.status === 401) localStorage.removeItem('dl_token'); toast('Server refused: ' + (j.error || r.status)); }
  } catch { toast('Could not reach the server'); }
};

// test/debug hook (harmless): lets the handoff be compiled deterministically
window.Draftline = { compile: (opts) => compile(note, opts), get note() { return note; } };

// ---------- boot ----------
(async function init() {
  try { await DB.open(); notes = (await DB.all('notes')) || []; }
  catch { toast('Storage unavailable — notes won’t persist'); }
  if (!notes.length) { const n = newNote(); notes.push(n); await DB.put('notes', n); }
  document.querySelector('#sizes button[data-size="4"]').classList.add('active');
  setTool('pen'); resize();
  await openNote(notes.find((n) => n.id === localStorage.getItem('dl_last'))?.id || notes.sort((a, b) => b.updatedAt - a.updatedAt)[0].id);
  if (note.strokes.length + note.texts.length + note.shapes.length) $('#hint').hidden = true;
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) navigator.serviceWorker.register('sw.js').catch(() => {});
})();
})();
