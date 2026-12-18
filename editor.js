'use strict';
/* Snap & Annotate editor: stack images (linear; grid on request), annotate each image, export.
   Annotations live in their image's source pixels, so they follow it through reorder, rotate, crop and resize. */

const EXT = !!globalThis.chrome?.runtime?.id;   // also works as a plain page (paste/drop only)
const STORE_KEY = 'snap-annotate-settings';
const TITLE = document.title;
const ENCODE_DEBOUNCE_MS = 250;
const MAX_SIDE = 16384;       // browser canvas limits
const MAX_AREA = 64e6;
const THUMB = { w: 118, h: 84 };
const TOAST_MS = 2400;
const UNDO_LIMIT = 100;
const HIT_PX = 6;             // pointer tolerance (output px)
const MIN_DRAG_PX = 4;        // shorter drags count as clicks
const MIN_BOX_PX = 4;         // smallest box side a resize allows (output px)
const PEN_STEP_PX = 2;        // freehand: skip points closer than this to the last (output px)
const HANDLE_PX = 5;          // handle half-size (screen px)
const HANDLE_HIT_PX = 9;      // handle grab radius (screen px)
const ROTATE_GAP_PX = 24;     // rotation knob distance outside the box (screen px)
const ROTATE_SNAP = Math.PI / 12;    // Shift while rotating: 15° steps
const ROTATE_STICK = Math.PI / 60;   // within 3° of a right angle snaps to it
const BOX_HANDLES = [[-1, -1], [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0]];   // box-local (±1 = edge)
const HANDLE = { BOX: 'box', ROTATE: 'rotate', END: 'end', SCALE: 'scale', RADIUS: 'radius' };
const LONG_ASPECT = 2.5;      // linear stacks longer than this (long:short) get a grid suggestion
const GRID_MIN_ITEMS = 3;
const GRAB_TIMEOUT_MS = 1500;
const MAX_SCREEN_PX = 8192;   // desktop capture otherwise defaults below native resolution
const SCREENSHOT_CAP = { height: MAX_SCREEN_PX, fps: 30 };
const SOUND = { OFF: 'off', ON: 'on' };
const MEDIA = { IMAGE: 'image', VIDEO: 'video' };   // editor mode: each shows only its own controls
const ARROW_HEAD_ANGLE = 0.45;   // radians off the shaft
const ARROW_HEAD_RATIO = 4;      // head length / stroke width
const LINE_HEIGHT = 1.25;
const TEXT_PAD = 0.35;           // text box padding / font size
const TEXT_PROBE_EM = 6;         // width (in font sizes) sampled for AUTO color while a new text has no box
const ACCENT = '#38bdf8';
const FONT = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
const PALETTE = ['#ef4444', '#f97316', '#fde047', '#22c55e', '#3b82f6', '#a855f7', '#111827', '#ffffff'];
const NO_BG = 'none';
const FILL = { BOX: 'box', NONE: 'none' };   // text: on a colored box (swatches pick the box) or bare (swatches pick the text)
const AUTO = 'auto';             // text color: black or white, whichever reads best on what's behind it
const BACKDROP_SAMPLE = 8;       // px side of the downscaled patch averaged for AUTO text without a background
const SIZES = {   // presets, output px
  S: { stroke: 3, font: 16, step: 12, marker: 14 },
  M: { stroke: 5, font: 22, step: 16, marker: 22 },
  L: { stroke: 8, font: 32, step: 22, marker: 32 },
};
const SIZE_KIND = { STROKE: 'stroke', FONT: 'font', MARKER: 'marker', STEP: 'step' };
const SIZE_RANGE = { stroke: [1, 40], font: [8, 160], marker: [4, 80], step: [6, 80] };   // output px
const SIZE_LABEL = { stroke: 'Width', font: 'Font', marker: 'Marker', step: 'Step' };
const TOOL = { SELECT: 'select', CROP: 'crop', TEXT: 'text', RECT: 'rect', ARROW: 'arrow', PEN: 'pen', HIGHLIGHT: 'highlight', STEP: 'step' };
const TOOL_KEYS = { v: TOOL.SELECT, c: TOOL.CROP, t: TOOL.TEXT, r: TOOL.RECT, a: TOOL.ARROW, p: TOOL.PEN, h: TOOL.HIGHLIGHT, n: TOOL.STEP };
const COLOR_KEY = { [TOOL.HIGHLIGHT]: 'marker', [TOOL.TEXT]: 'textInk' };   // setting holding each tool's color; others: ink
const SIZE_OF = { [TOOL.TEXT]: SIZE_KIND.FONT, [TOOL.STEP]: SIZE_KIND.STEP, [TOOL.HIGHLIGHT]: SIZE_KIND.MARKER };   // others: stroke
const PANELS = { SHOWN: 'shown', HIDDEN: 'hidden' };   // hidden = focus mode: sidebar and tray out of the way
const UNDO = { PUSH: 'push', SKIP: 'skip' };
const PROP = { COLOR: 'color', BG: 'bg', SIZE: 'size' };
const ALL_PROPS = Object.values(PROP);
const OVERLAY = { ON: 'on', OFF: 'off' };
const TEXT_END = { SAVE: 'save', CANCEL: 'cancel' };
const MOVE = 'move', RESIZE = 'resize';   // drag kinds besides drawing tools
const FORMATS = {
  png: { mime: 'image/png', ext: 'png', alpha: true },
  png8: { mime: 'image/png', ext: 'png', alpha: true, palette: true },
  jpeg: { mime: 'image/jpeg', ext: 'jpg', lossy: true },
  webp: { mime: 'image/webp', ext: 'webp', lossy: true, alpha: true },
};
const DEFAULTS = {
  mode: 'auto', gridCols: 2, gridFit: 'contain', match: 'max',
  format: 'png', quality: 90, colors: 256, dither: true,
  resizeMode: 'maxLong', maxPx: 2500, scale: 100,
  gap: 0, pad: 0, bg: '#ffffff',
  tool: TOOL.ARROW, sizes: { ...SIZES.M }, ink: '#ef4444', textInk: AUTO, marker: '#fde047', textBg: '#ef4444', textFill: FILL.BOX,
  zoom: 'fit', delay: 0, panels: PANELS.SHOWN, autoCopy: true, videoQuality: 'med', mic: false, media: MEDIA.IMAGE,
};

const loadSettings = () => { try { return JSON.parse(localStorage.getItem(STORE_KEY)) ?? {}; } catch { return {}; } };
const S = { ...DEFAULTS, ...loadSettings() };
if (!FORMATS[S.format]) S.format = DEFAULTS.format;
if (!Object.values(MEDIA).includes(S.media)) S.media = DEFAULTS.media;
if (S.textBg === NO_BG) Object.assign(S, { textBg: DEFAULTS.textBg, textFill: FILL.NONE });   // pre-FILL setting
S.sizes = { ...DEFAULTS.sizes, ...S.sizes };
delete S.size;   // pre-slider S/M/L setting

let items = [];          // { name, img, url, rotation, crop: {x,y,w,h} source px | null, anns: [] }
let cells = [];          // per item on canvas: { it, k (source→output scale), m, inv, box }
let selected = null;     // { it, a }
let drag = null;         // { kind: MOVE | tool, c, start, cur, ... }
let editing = null;      // text being edited: { c, a, isNew }
let suggestion = null;   // { cols, rows, aspect } when a grid would fit better
let dragIndex = null;    // thumbnail being reordered
let dirty = false;       // changed since the last copy/download: closing the tab asks first
const undoStack = [], redoStack = [];

const $ = id => document.getElementById(id);
const $$ = sel => document.querySelectorAll(sel);
const canvas = $('previewCanvas'), base = document.createElement('canvas'), textEditor = $('textEditor');
const fmt = () => FORMATS[S.format];
const parse = v => v !== '' && isFinite(v) ? Number(v) : v;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const fileSize = bytes => bytes >= 1024 ** 2 ? `${(bytes / 1024 ** 2).toFixed(2)} MB` : `${Math.round(bytes / 1024)} KB`;
// Output/file size readouts: compact one in the header, detailed one in the Output size panel
const info = (key, html) => $$(`[data-info="${key}"]`).forEach(n => n.innerHTML = html);
const save = () => { try { localStorage.setItem(STORE_KEY, JSON.stringify(S)); } catch {} };

let toastTimer;
function toast(msg) {
  $('toast').textContent = msg;
  $('toast').classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('toast').classList.remove('show'), TOAST_MS);
}

// ================= GEOMETRY & LAYOUT =================
const fullRect = it => ({ x: 0, y: 0, w: it.img.naturalWidth, h: it.img.naturalHeight });
const srcRect = it => it.crop ?? fullRect(it);
const dims = it => { const r = srcRect(it); return it.rotation % 180 ? { w: r.h, h: r.w } : { w: r.w, h: r.h }; };

// Auto is always linear: mostly portraits → side by side, otherwise stacked
function effectiveMode() {
  if (S.mode !== 'auto') return S.mode;
  const portraits = items.filter(it => { const d = dims(it); return d.h > d.w; }).length;
  return portraits > items.length - portraits ? 'horizontal' : 'vertical';
}

// Cells in source pixels: grid uses uniform tiles, stacks normalize the shared side
function layout(mode = effectiveMode(), gridCols = S.gridCols) {
  const { gap, pad } = S;
  const pick = S.match === 'min' ? Math.min : Math.max;
  const ds = items.map(it => ({ it, ...dims(it) }));
  const out = [];
  if (mode === 'grid') {
    const cols = Math.min(gridCols, ds.length), rows = Math.ceil(ds.length / cols);
    const cw = pick(...ds.map(d => d.w)), ch = pick(...ds.map(d => d.h));
    ds.forEach((d, i) => out.push({ ...d, x: pad + (i % cols) * (cw + gap), y: pad + Math.floor(i / cols) * (ch + gap), cw, ch }));
    return { cells: out, W: 2 * pad + cols * cw + (cols - 1) * gap, H: 2 * pad + rows * ch + (rows - 1) * gap };
  }
  const vert = mode === 'vertical';
  const side = pick(...ds.map(d => vert ? d.w : d.h));
  let pos = pad;
  for (const d of ds) {
    const s = side / (vert ? d.w : d.h), cw = d.w * s, ch = d.h * s;
    out.push({ ...d, x: vert ? pad : pos, y: vert ? pos : pad, cw, ch });
    pos += (vert ? ch : cw) + gap;
  }
  pos += pad - gap;
  return { cells: out, W: vert ? side + 2 * pad : pos, H: vert ? pos : side + 2 * pad };
}

// Grid is only suggested (never applied) when a linear stack gets long
function gridSuggestion() {
  const mode = effectiveMode();
  if (mode === 'grid' || items.length < GRID_MIN_ITEMS) return null;
  const aspect = ({ W, H }) => Math.max(W, H) / Math.min(W, H);
  const current = aspect(layout(mode));
  if (current <= LONG_ASPECT) return null;
  let best = null;
  for (let cols = 2; cols < items.length; cols++) {
    const rows = Math.ceil(items.length / cols);
    const score = aspect(layout('grid', cols)) * cols * rows / items.length;   // penalize empty cells
    if (!best || score < best.score) best = { cols, rows, score };
  }
  return best && best.score < current ? { ...best, aspect: current } : null;
}

function scaleFactor(W, H) {
  const limited = { maxLong: Math.max(W, H), maxWidth: W, maxHeight: H }[S.resizeMode];
  const f = S.resizeMode === 'scale' ? S.scale / 100 : Math.min(1, S.maxPx / limited);
  const safe = Math.min(f, MAX_SIDE / Math.max(W, H), Math.sqrt(MAX_AREA / (W * H)));
  return { f: safe, capped: safe < f };
}

// Source px of an image → canvas px (fit, rotation and crop in one matrix)
function cellOf(c, f) {
  const fit = S.gridFit === 'cover' ? Math.max : Math.min;
  const k = fit(c.cw / c.w, c.ch / c.h) * f, r = srcRect(c.it);
  const m = new DOMMatrix()
    .translate((c.x + c.cw / 2) * f, (c.y + c.ch / 2) * f)
    .rotate(c.it.rotation)
    .scale(k)
    .translate(-(r.x + r.w / 2), -(r.y + r.h / 2));
  return { it: c.it, k, m, inv: m.inverse(), box: [c.x * f, c.y * f, c.cw * f, c.ch * f] };
}

const cellOfItem = it => cells.find(c => c.it === it);
const toSource = (c, p) => { const q = c.inv.transformPoint(new DOMPoint(p.x, p.y)); return { x: q.x, y: q.y }; };
const toCanvasPt = (c, p) => { const q = c.m.transformPoint(new DOMPoint(p.x, p.y)); return { x: q.x, y: q.y }; };
const toCanvas = e => {
  const r = canvas.getBoundingClientRect();
  return { x: (e.clientX - r.left) * canvas.width / r.width, y: (e.clientY - r.top) * canvas.height / r.height };
};

// Cell containing p, else the nearest one
function cellAt(p) {
  let best = null, bestD = Infinity;
  for (const c of cells) {
    const [x, y, w, h] = c.box;
    const d = Math.hypot(Math.max(x - p.x, 0, p.x - x - w), Math.max(y - p.y, 0, p.y - y - h));
    if (d < bestD) { bestD = d; best = c; }
  }
  return best;
}

// ================= ANNOTATIONS =================
const contrast = hex => {
  const n = parseInt(hex.slice(1), 16);
  return (n >> 16) * 0.299 + (n >> 8 & 255) * 0.587 + (n & 255) * 0.114 > 160 ? '#111827' : '#ffffff';
};
// Average color of the image under box b (source px), as #rrggbb
const sampler = Object.assign(document.createElement('canvas'), { width: BACKDROP_SAMPLE, height: BACKDROP_SAMPLE })
  .getContext('2d', { willReadFrequently: true });
function backdrop(img, b) {
  const x = Math.max(0, b.x), y = Math.max(0, b.y);
  const w = Math.min(img.naturalWidth ?? img.width, b.x + b.w) - x, h = Math.min(img.naturalHeight ?? img.height, b.y + b.h) - y;
  if (w < 1 || h < 1) return '#ffffff';
  sampler.imageSmoothingQuality = 'high';
  sampler.drawImage(img, x, y, w, h, 0, 0, BACKDROP_SAMPLE, BACKDROP_SAMPLE);
  const d = sampler.getImageData(0, 0, BACKDROP_SAMPLE, BACKDROP_SAMPLE).data, sum = [0, 0, 0];
  for (let i = 0; i < d.length; i += 4) for (let j = 0; j < 3; j++) sum[j] += d[i + j];
  return '#' + sum.map(v => Math.round(v / (d.length / 4)).toString(16).padStart(2, '0')).join('');
}

// Text color to draw: AUTO = black/white against its box, or the image under it when it has none
const inkOf = (a, it) => a.color !== AUTO ? a.color
  : contrast(a.bg !== NO_BG ? a.bg : it ? backdrop(it.img, bbox(a)) : '#ffffff');

const line = (ctx, a) => { ctx.beginPath(); ctx.moveTo(a.x1, a.y1); ctx.lineTo(a.x2, a.y2); ctx.stroke(); };

// Drawn in the owner image's source px (ctx already transformed)
// Box frame: center, half sizes, axes u/v rotated by a.angle (radians, about the center)
function frame(a) {
  const t = a.angle ?? 0;
  return {
    cx: (a.x1 + a.x2) / 2, cy: (a.y1 + a.y2) / 2, hw: Math.abs(a.x2 - a.x1) / 2, hh: Math.abs(a.y2 - a.y1) / 2,
    u: { x: Math.cos(t), y: Math.sin(t) }, v: { x: -Math.sin(t), y: Math.cos(t) },
  };
}
const local = (f, hx, hy) => ({ x: f.cx + hx * f.hw * f.u.x + hy * f.hh * f.v.x, y: f.cy + hx * f.hw * f.u.y + hy * f.hh * f.v.y });
const toLocal = (f, q) => { const dx = q.x - f.cx, dy = q.y - f.cy; return { x: dx * f.u.x + dy * f.u.y, y: dx * f.v.x + dy * f.v.y }; };
const dot = (d, w) => d.x * w.x + d.y * w.y;
function ptsBox(pts) {
  const xs = pts.map(p => p.x), ys = pts.map(p => p.y), x = Math.min(...xs), y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}
const padBox = (b, p) => ({ x: b.x - p, y: b.y - p, w: b.w + 2 * p, h: b.h + 2 * p });

const DRAW = {
  rect(ctx, a) {
    const f = frame(a);
    ctx.strokeStyle = a.color;
    ctx.lineWidth = a.width;
    ctx.lineJoin = 'round';
    ctx.translate(f.cx, f.cy);
    ctx.rotate(a.angle ?? 0);
    ctx.strokeRect(-f.hw, -f.hh, 2 * f.hw, 2 * f.hh);
  },
  pen(ctx, a) {
    const p = a.pts;
    ctx.strokeStyle = a.color;
    ctx.lineWidth = a.width;
    ctx.lineCap = ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(p[0].x, p[0].y);
    // Curves through segment midpoints: smooth, no overshoot
    for (let i = 1; i < p.length - 1; i++) ctx.quadraticCurveTo(p[i].x, p[i].y, (p[i].x + p[i + 1].x) / 2, (p[i].y + p[i + 1].y) / 2);
    ctx.lineTo(p.at(-1).x, p.at(-1).y);
    ctx.stroke();
  },
  arrow(ctx, a) {
    const ang = Math.atan2(a.y2 - a.y1, a.x2 - a.x1), head = a.width * ARROW_HEAD_RATIO;
    ctx.strokeStyle = ctx.fillStyle = a.color;
    ctx.lineWidth = a.width;
    ctx.lineCap = 'round';
    // Shaft stops inside the head so the tip stays sharp
    line(ctx, { ...a, x2: a.x2 - Math.cos(ang) * head * 0.6, y2: a.y2 - Math.sin(ang) * head * 0.6 });
    ctx.beginPath();
    ctx.moveTo(a.x2, a.y2);
    for (const s of [-1, 1]) ctx.lineTo(a.x2 - head * Math.cos(ang + s * ARROW_HEAD_ANGLE), a.y2 - head * Math.sin(ang + s * ARROW_HEAD_ANGLE));
    ctx.closePath();
    ctx.fill();
  },
  highlight(ctx, a) {
    ctx.globalCompositeOperation = 'multiply';   // marker look: dark text stays readable
    ctx.strokeStyle = a.color;
    ctx.lineWidth = a.width;
    ctx.lineCap = 'butt';
    line(ctx, a);
  },
  step(ctx, a) {
    ctx.fillStyle = a.color;
    ctx.beginPath();
    ctx.arc(a.x, a.y, a.r, 0, 2 * Math.PI);
    ctx.fill();
    ctx.fillStyle = contrast(a.color);
    ctx.font = `700 ${a.r * 1.15}px ${FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(a.n), a.x, a.y + a.r * 0.06);
  },
  text(ctx, a, it) {
    ctx.font = `600 ${a.size}px ${FONT}`;
    const lines = a.text.split('\n'), lh = a.size * LINE_HEIGHT, pad = a.size * TEXT_PAD;
    a.w = Math.max(...lines.map(l => ctx.measureText(l).width)) + 2 * pad;   // cached box for hit-testing
    a.h = lines.length * lh + 2 * pad;
    if (a.bg !== NO_BG) {
      ctx.fillStyle = a.bg;
      ctx.beginPath();
      ctx.roundRect(a.x, a.y, a.w, a.h, a.size * 0.25);
      ctx.fill();
    }
    ctx.fillStyle = inkOf(a, it);
    ctx.textBaseline = 'middle';
    lines.forEach((l, i) => ctx.fillText(l, a.x + pad, a.y + pad + (i + 0.5) * lh));
  },
};

function bbox(a) {
  if (a.type === TOOL.TEXT) return { x: a.x, y: a.y, w: a.w ?? 0, h: a.h ?? 0 };
  if (a.type === TOOL.STEP) return { x: a.x - a.r, y: a.y - a.r, w: 2 * a.r, h: 2 * a.r };
  if (a.type === TOOL.PEN) return padBox(ptsBox(a.pts), a.width / 2);
  if (a.type === TOOL.RECT && a.angle) return padBox(ptsBox(BOX_HANDLES.map(([hx, hy]) => local(frame(a), hx, hy))), a.width / 2);
  const p = a.width / 2 + (a.type === TOOL.ARROW ? a.width * 2 : 0);
  return { x: Math.min(a.x1, a.x2) - p, y: Math.min(a.y1, a.y2) - p, w: Math.abs(a.x2 - a.x1) + 2 * p, h: Math.abs(a.y2 - a.y1) + 2 * p };
}

const inBox = (q, b, m) => q.x >= b.x - m && q.x <= b.x + b.w + m && q.y >= b.y - m && q.y <= b.y + b.h + m;
const segDist = (p, a) => {
  const dx = a.x2 - a.x1, dy = a.y2 - a.y1;
  const t = Math.max(0, Math.min(1, ((p.x - a.x1) * dx + (p.y - a.y1) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(p.x - a.x1 - t * dx, p.y - a.y1 - t * dy);
};

// Lines hit near the stroke, boxes near their border (so things inside stay clickable), the rest inside
function hits(a, q, tol) {
  const reach = tol + a.width / 2;
  if (a.type === TOOL.ARROW || a.type === TOOL.HIGHLIGHT) return segDist(q, a) <= reach;
  if (a.type === TOOL.PEN) return a.pts.some((p, i) => i && segDist(q, { x1: a.pts[i - 1].x, y1: a.pts[i - 1].y, x2: p.x, y2: p.y }) <= reach);
  if (a.type === TOOL.RECT) {   // border only, in the box's own (rotated) frame
    const f = frame(a), b = { x: -f.hw, y: -f.hh, w: 2 * f.hw, h: 2 * f.hh }, lq = toLocal(f, q);
    return inBox(lq, b, reach) && !inBox(lq, b, -reach);
  }
  return inBox(q, bbox(a), tol);
}

// Topmost annotation under canvas point p
function hitTest(p) {
  for (const c of [...cells].reverse()) {
    const q = toSource(c, p), tol = HIT_PX / c.k;
    const a = [...c.it.anns].reverse().find(x => hits(x, q, tol));
    if (a) return { it: c.it, a };
  }
  return null;
}

function moveAnn(a, dx, dy) {
  if (a.pts) a.pts.forEach(p => { p.x += dx; p.y += dy; });
  else if ('x1' in a) { a.x1 += dx; a.x2 += dx; a.y1 += dy; a.y2 += dy; } else { a.x += dx; a.y += dy; }
}

// ================= HANDLES (resize / rotate the selection) =================
const cssScale = () => canvas.getBoundingClientRect().width / canvas.width || 1;   // screen px per canvas px
const boxCursor = (hx, hy) => !hx ? 'ns-resize' : !hy ? 'ew-resize' : hx * hy > 0 ? 'nwse-resize' : 'nesw-resize';

// Handles of annotation a in cell c, canvas px: { kind, x, y, cursor, ... }
function handlesOf(c, a) {
  const H = (kind, q, cursor, extra) => ({ kind, cursor, ...toCanvasPt(c, q), ...extra });
  switch (a.type) {
    case TOOL.RECT: {
      const f = frame(a), ctr = toCanvasPt(c, { x: f.cx, y: f.cy }), gap = ROTATE_GAP_PX / cssScale();
      // Rotation knob off the top edge; bottom edge or inside the box when that would fall off the canvas (undrawable, ungrabbable)
      const knob = (hy, out) => {
        const stem = toCanvasPt(c, local(f, 0, hy)), len = Math.hypot(stem.x - ctr.x, stem.y - ctr.y) || 1;
        return { kind: HANDLE.ROTATE, cursor: 'grab', stem, offset: -hy * Math.PI / 2,
          x: stem.x + out * (stem.x - ctr.x) / len * gap, y: stem.y + out * (stem.y - ctr.y) / len * gap };
      };
      const onCanvas = k => k.x >= gap / 2 && k.y >= gap / 2 && k.x <= canvas.width - gap / 2 && k.y <= canvas.height - gap / 2;
      return [
        ...BOX_HANDLES.map(([hx, hy]) => H(HANDLE.BOX, local(f, hx, hy), boxCursor(hx, hy), { hx, hy })),
        [knob(-1, 1), knob(1, 1), knob(-1, -1)].find(onCanvas) ?? knob(-1, -1),
      ];
    }
    case TOOL.PEN: {
      const b = ptsBox(a.pts);
      return BOX_HANDLES.filter(([hx, hy]) => hx && hy)
        .map(([hx, hy]) => H(HANDLE.BOX, { x: b.x + (hx + 1) / 2 * b.w, y: b.y + (hy + 1) / 2 * b.h }, boxCursor(hx, hy), { hx, hy }));
    }
    case TOOL.ARROW: case TOOL.HIGHLIGHT:
      return [1, 2].map(end => H(HANDLE.END, { x: a[`x${end}`], y: a[`y${end}`] }, 'crosshair', { end }));
    case TOOL.TEXT: return [H(HANDLE.SCALE, { x: a.x + (a.w ?? 0), y: a.y + (a.h ?? 0) }, 'nwse-resize')];
    case TOOL.STEP: return [H(HANDLE.RADIUS, { x: a.x + a.r, y: a.y }, 'ew-resize')];
  }
  return [];
}

function handleAt(p) {
  if (!selected) return null;
  const c = cellOfItem(selected.it), tol = HANDLE_HIT_PX / cssScale();
  return c && handlesOf(c, selected.a).find(h => Math.hypot(h.x - p.x, h.y - p.y) <= tol);
}

// Apply handle h dragged to q (source px) on a, starting from its original o; k = source→output scale
function resize(a, o, h, q, k, e) {
  switch (h.kind) {
    case HANDLE.ROTATE: {
      const f = frame(o), t = Math.atan2(q.y - f.cy, q.x - f.cx) + h.offset;   // knob's edge follows the pointer
      const step = e.shiftKey ? ROTATE_SNAP : Math.PI / 2, snapped = Math.round(t / step) * step;
      a.angle = e.shiftKey || Math.abs(t - snapped) < ROTATE_STICK ? snapped : t;
      return;
    }
    case HANDLE.END: {
      const other = h.end === 1 ? { x: o.x2, y: o.y2 } : { x: o.x1, y: o.y1 };
      const p = o.type === TOOL.HIGHLIGHT ? straighten(other, q) : q;
      a[`x${h.end}`] = p.x;
      a[`y${h.end}`] = p.y;
      return;
    }
    case HANDLE.SCALE:
      a.size = Math.max(SIZE_RANGE.font[0] / k, o.size * Math.max((q.x - o.x) / o.w, (q.y - o.y) / o.h));
      return;
    case HANDLE.RADIUS:
      a.r = Math.max(SIZE_RANGE.step[0] / k, Math.hypot(q.x - o.x, q.y - o.y));
      return;
    case HANDLE.BOX:
      return o.type === TOOL.PEN ? scalePts(a, o, h, q) : resizeBox(a, o, h, q, MIN_BOX_PX / k);
  }
}

// Box side/corner drag in the box's own frame; the opposite side/corner stays put (dragging past it flips)
function resizeBox(a, o, { hx, hy }, q, min) {
  const f = frame(o), A = local(f, -hx, -hy), d = { x: q.x - A.x, y: q.y - A.y };
  const du = dot(d, f.u), dv = dot(d, f.v);
  const w = hx ? Math.max(min, Math.abs(du)) : 2 * f.hw, h = hy ? Math.max(min, Math.abs(dv)) : 2 * f.hh;
  const ou = hx ? Math.sign(du || hx) * w / 2 : 0, ov = hy ? Math.sign(dv || hy) * h / 2 : 0;
  const cx = A.x + ou * f.u.x + ov * f.v.x, cy = A.y + ou * f.u.y + ov * f.v.y;
  Object.assign(a, { x1: cx - w / 2, y1: cy - h / 2, x2: cx + w / 2, y2: cy + h / 2 });
}

// Freehand corner drag: scale points about the opposite corner
function scalePts(a, o, { hx, hy }, q) {
  const b = ptsBox(o.pts), ax = hx > 0 ? b.x : b.x + b.w, ay = hy > 0 ? b.y : b.y + b.h;
  const sx = b.w ? (q.x - ax) / (hx * b.w) : 1, sy = b.h ? (q.y - ay) / (hy * b.h) : 1;
  a.pts = o.pts.map(p => ({ x: ax + (p.x - ax) * sx, y: ay + (p.y - ay) * sy }));
}

// Apply current toolbar style to an annotation; sizes are output px converted by k (source→output scale)
const colorKeyOf = type => COLOR_KEY[type] ?? 'ink';
const sizeKindOf = type => SIZE_OF[type] ?? SIZE_KIND.STROKE;
const activeType = () => selected?.a.type ?? S.tool;
const sizeProp = type => type === TOOL.TEXT ? 'size' : type === TOOL.STEP ? 'r' : 'width';   // annotation field (source px)

function applyStyle(a, k, props = ALL_PROPS) {
  if (props.includes(PROP.COLOR)) a.color = S[colorKeyOf(a.type)];
  if (props.includes(PROP.BG) && a.type === TOOL.TEXT) a.bg = S.textFill === FILL.BOX ? S.textBg : NO_BG;
  if (props.includes(PROP.SIZE)) a[sizeProp(a.type)] = S.sizes[sizeKindOf(a.type)] / k;
  return a;
}

// Toolbar takes over a selected annotation's style, so tweaks start from what it has
function adoptStyle(a, k) {
  S[colorKeyOf(a.type)] = a.color;
  if (a.type === TOOL.TEXT) Object.assign(S, a.bg === NO_BG ? { textFill: FILL.NONE } : { textFill: FILL.BOX, textBg: a.bg });
  S.sizes[sizeKindOf(a.type)] = Math.round(a[sizeProp(a.type)] * k);
}

const nextStep = () => 1 + Math.max(0, ...items.flatMap(it => it.anns).filter(a => a.type === TOOL.STEP).map(a => a.n));
const straighten = (a, b) => Math.abs(b.x - a.x) >= Math.abs(b.y - a.y) ? { x: b.x, y: a.y } : { x: a.x, y: b.y };

// ================= UNDO =================
const snapshot = () => items.map(it => ({ ...it, anns: structuredClone(it.anns) }));
function pushUndo() {
  undoStack.push(snapshot());
  if (undoStack.length > UNDO_LIMIT) undoStack.shift();
  redoStack.length = 0;
  dirty = true;
}
function stepHistory(from, to) {
  commitText(TEXT_END.CANCEL);
  if (!from.length) return;
  dirty = true;
  to.push(snapshot());
  items = from.pop();
  selected = null;
  refresh();
}
const undo = () => stepHistory(undoStack, redoStack);
const redo = () => stepHistory(redoStack, undoStack);

// ================= RENDERING =================
const SHOW = {
  auto: () => S.mode === 'auto',
  suggest: () => !!suggestion,
  grid: () => effectiveMode() === 'grid',
  px: () => S.resizeMode !== 'scale',
  scale: () => S.resizeMode === 'scale',
  quality: () => fmt().lossy,
  palette: () => fmt().palette,
  noAlpha: () => S.bg === 'transparent' && !fmt().alpha,
  items: () => items.length > 0,
  empty: () => !items.length,
};

const colorKey = () => colorKeyOf(activeType());
// What the swatch row colors: the box of boxed text, otherwise the tool's color
const swatchTarget = () => activeType() === TOOL.TEXT && S.textFill === FILL.BOX ? ['textBg', PROP.BG] : [colorKey(), PROP.COLOR];
const textInk = () => S.textInk === AUTO ? contrast(S.textBg) : S.textInk;
const sizeKind = () => sizeKindOf(activeType());

// Reflect settings into all controls (skip the focused input so typing isn't overwritten)
function syncUI() {
  $$('[data-bind]').forEach(c => {
    const v = S[c.dataset.bind];
    if (c.type === 'checkbox') c.checked = v;
    else if (c !== document.activeElement && !(c.type === 'color' && !String(v).startsWith('#'))) c.value = v;
  });
  $$('[data-set]').forEach(b => {
    const [k, v] = b.dataset.set.split('=');
    b.classList.toggle('active', String(S[k]) === v);
  });
  $$('[data-show]').forEach(n => n.classList.toggle('hidden', !SHOW[n.dataset.show]()));
  $$('[data-out]').forEach(o => o.textContent = `${S[o.dataset.out]}%`);
  $$('[data-tool]').forEach(b => b.classList.toggle('active', b.dataset.tool === S.tool));
  const kind = sizeKind(), size = S.sizes[kind];
  $$('[data-size]').forEach(b => b.classList.toggle('active', SIZES[b.dataset.size][kind] === size));
  [$('sizeRange').min, $('sizeRange').max] = SIZE_RANGE[kind];
  $('sizeRange').value = size;
  if (document.activeElement !== $('sizeNum')) $('sizeNum').value = size;
  $('sizeLabel').textContent = SIZE_LABEL[kind];
  const [swatchKey] = swatchTarget(), textFill = activeType() === TOOL.TEXT ? S.textFill : null;
  $$('[data-color]').forEach(b => b.classList.toggle('active', b.dataset.color === S[swatchKey]));
  $$('[data-textink]').forEach(b => b.classList.toggle('active', b.dataset.textink === S.textInk));
  $$('[data-need=items]').forEach(b => b.disabled = !items.length);
  $$('[data-need=text]').forEach(b => b.disabled = !textFill);
  $$('[data-need=textbox]').forEach(b => b.disabled = textFill !== FILL.BOX);
  $$('[data-need=textplain]').forEach(b => b.disabled = textFill !== FILL.NONE);
  const boxed = S.textFill === FILL.BOX;
  $('btnTextBox').classList.toggle('active', boxed);
  $('btnTextBox').title = boxed ? 'Text on a box: colors pick the box (click for bare text)' : 'Bare text: colors pick the text (click for a box)';
  Object.assign($('btnTextInk').style, { backgroundColor: S.textBg, color: textInk() });
  if (S.textInk !== AUTO) $('textInkPicker').value = S.textInk;
  $('btnDelete').disabled = !selected;   // always present: a toggling button would reflow the toolbar and move the canvas
  if (S[swatchKey] !== AUTO) $('inkPicker').value = S[swatchKey];
  document.body.classList.toggle('focus', S.panels === PANELS.HIDDEN);
  document.body.dataset.media = S.media;
  $('btnPanels').textContent = S.panels === PANELS.HIDDEN ? '☰ Panels' : '⛶ Focus';
  $('btnUndo').disabled = !undoStack.length;
  $('btnRedo').disabled = !redoStack.length;
  $('autoResolved').textContent = effectiveMode() === 'horizontal' ? 'Horizontal (N×1, portraits)' : 'Vertical (1×N)';
  if (suggestion) $('suggestText').textContent = `Long strip (1:${suggestion.aspect.toFixed(1)}). A ${suggestion.cols}×${suggestion.rows} grid would fit better.`;
  $('stage').classList.toggle('actual', S.zoom === 'actual');
  canvas.dataset.cursor = S.tool;   // not data-tool: that would make canvas clicks act as tool buttons
}

// Full render: layout + image layer; annotations are composed on top
function render() {
  suggestion = gridSuggestion();
  syncUI();
  cancelEncode();
  if (!items.length) {
    cells = [];
    info('out', '');
    info('detail', 'No images');
    info('size', '');
    return;
  }
  const { cells: laid, W, H } = layout(), { f, capped } = scaleFactor(W, H);
  canvas.width = base.width = Math.max(1, Math.round(W * f));
  canvas.height = base.height = Math.max(1, Math.round(H * f));
  canvas.style.width = S.zoom === 'actual' ? `${canvas.width / devicePixelRatio}px` : '';
  cells = laid.map(c => cellOf(c, f));

  const ctx = base.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  const transparent = S.bg === 'transparent' && fmt().alpha;
  canvas.classList.toggle('checker', transparent);
  if (!transparent) {
    ctx.fillStyle = S.bg === 'transparent' ? '#ffffff' : S.bg;
    ctx.fillRect(0, 0, base.width, base.height);
  }
  for (const c of cells) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(...c.box);
    ctx.clip();
    drawImageAt(ctx, c.it, c.m);
    ctx.restore();
  }

  info('out', `${canvas.width} × ${canvas.height} px`);
  info('detail', `${Math.round(W)} × ${Math.round(H)} → <strong>${canvas.width} × ${canvas.height} px</strong> (${Math.round(f * 100)}%)`
    + (capped ? '<br>capped at browser canvas limit' : ''));
  compose();
  scheduleEncode();
}

// Image clipped to its crop, through matrix m (source px → target px)
function drawImageAt(ctx, it, m) {
  const r = srcRect(it);
  ctx.save();
  ctx.setTransform(m);
  ctx.beginPath();
  ctx.rect(r.x, r.y, r.w, r.h);
  ctx.clip();
  ctx.drawImage(it.img, 0, 0);
  ctx.restore();
}

function drawAnns(ctx, it, m) {
  for (const a of it.anns) {
    if (a.editing) continue;
    ctx.save();
    ctx.setTransform(m);
    DRAW[a.type](ctx, a, it);
    ctx.restore();
  }
}

// Image layer + annotations (+ selection and drag preview when editing)
function compose(ctx = canvas.getContext('2d'), overlay = OVERLAY.ON) {
  if (!items.length) return;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  ctx.drawImage(base, 0, 0);
  for (const c of cells) drawAnns(ctx, c.it, c.m);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  if (overlay === OVERLAY.OFF) return;
  if (selected) outlineSelection(ctx);
  if (drag && drag.kind !== MOVE && drag.kind !== RESIZE) {
    if (drag.kind === TOOL.CROP) cropPreview(ctx);
    else {
      const shape = drag.kind === TOOL.PEN ? { pts: drag.pts } : { x1: drag.start.x, y1: drag.start.y, x2: drag.cur.x, y2: drag.cur.y };
      ctx.save();
      DRAW[drag.kind](ctx, applyStyle({ type: drag.kind, ...shape }, 1));
      ctx.restore();
    }
  }
}

// Dashed outline (rotated with a box) + handles; sizes in screen px so they look the same at any zoom
function outlineSelection(ctx) {
  const c = cellOfItem(selected.it), a = selected.a;
  if (!c) return;
  const s = cssScale(), hs = handlesOf(c, a);
  ctx.save();
  ctx.strokeStyle = ACCENT;
  ctx.lineWidth = 1.5 / s;
  ctx.setLineDash([5 / s, 4 / s]);
  ctx.beginPath();
  if (a.type === TOOL.RECT) hs.filter(h => h.kind === HANDLE.BOX && h.hx && h.hy).forEach(h => ctx.lineTo(h.x, h.y));
  else {
    const b = bbox(a), PAD = 4 / s;
    const corners = [[b.x, b.y], [b.x + b.w, b.y], [b.x + b.w, b.y + b.h], [b.x, b.y + b.h]].map(([x, y]) => toCanvasPt(c, { x, y }));
    const x = Math.min(...corners.map(p => p.x)) - PAD, y = Math.min(...corners.map(p => p.y)) - PAD;
    ctx.rect(x, y, Math.max(...corners.map(p => p.x)) + PAD - x, Math.max(...corners.map(p => p.y)) + PAD - y);
  }
  ctx.closePath();
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.fillStyle = '#ffffff';
  for (const h of hs) {
    ctx.beginPath();
    if (h.kind === HANDLE.ROTATE) {
      ctx.moveTo(h.stem.x, h.stem.y);
      ctx.lineTo(h.x, h.y);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(h.x, h.y, HANDLE_PX / s, 0, 2 * Math.PI);
    } else ctx.rect(h.x - HANDLE_PX / s, h.y - HANDLE_PX / s, 2 * HANDLE_PX / s, 2 * HANDLE_PX / s);
    ctx.fill();
    ctx.stroke();
  }
  ctx.restore();
}

function cropPreview(ctx) {
  const { start: a, cur: b, c } = drag;
  const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y), w = Math.abs(b.x - a.x), h = Math.abs(b.y - a.y);
  ctx.save();
  ctx.fillStyle = 'rgba(2, 6, 23, 0.55)';
  ctx.beginPath();
  ctx.rect(...c.box);
  ctx.rect(x, y, w, h);
  ctx.fill('evenodd');
  ctx.setLineDash([6, 4]);
  ctx.strokeStyle = ACCENT;
  ctx.lineWidth = 1.5;
  ctx.strokeRect(x, y, w, h);
  ctx.restore();
}

function renderThumbs() {
  const dpr = devicePixelRatio || 1;
  $('thumbsBar').replaceChildren(...items.map((it, i) => {
    const { w, h } = dims(it), s = Math.min(THUMB.w / w, THUMB.h / h), r = srcRect(it);
    const card = document.createElement('div');
    card.className = 'thumb-card';
    card.draggable = true;
    card.dataset.i = i;
    card.title = it.name;
    card.innerHTML = `
      <div class="thumb-box"><span class="thumb-num">#${i + 1}</span><canvas></canvas></div>
      <div class="thumb-dims">${w}×${h}${it.crop ? ' • cropped' : ''}</div>
      <div class="thumb-btns">
        <button type="button" data-act="left" title="Move earlier" ${i === 0 ? 'disabled' : ''}>◀</button>
        <button type="button" data-act="right" title="Move later" ${i === items.length - 1 ? 'disabled' : ''}>▶</button>
        <button type="button" data-act="rotate" title="Rotate 90°">↻</button>
        <button type="button" data-act="uncrop" title="Undo crop" ${it.crop ? '' : 'disabled'}>⤢</button>
        <button type="button" data-act="remove" class="btn-danger" title="Remove">✕</button>
      </div>`;
    const tc = card.querySelector('canvas');
    tc.width = Math.max(1, Math.round(w * s * dpr));
    tc.height = Math.max(1, Math.round(h * s * dpr));
    tc.style.width = `${w * s}px`;
    const m = new DOMMatrix().translate(tc.width / 2, tc.height / 2).rotate(it.rotation).scale(s * dpr).translate(-(r.x + r.w / 2), -(r.y + r.h / 2));
    const ctx = tc.getContext('2d');
    drawImageAt(ctx, it, m);
    drawAnns(ctx, it, m);
    return card;
  }));
}

function refresh() { renderThumbs(); render(); }
function update() { save(); render(); }
// Annotation-only change: no relayout needed
function changed() { cancelEncode(); compose(); renderThumbs(); syncUI(); scheduleEncode(); }

// ================= ENCODING (debounced; cached for download/copy) =================
let encodeTimer, encodeGen = 0, blobPromise = null;

function cancelEncode() {
  encodeGen++;
  clearTimeout(encodeTimer);
  blobPromise = null;
}

function scheduleEncode() {
  const gen = encodeGen;
  info('size', 'estimating…');
  encodeTimer = setTimeout(() => getBlob().then(({ blob, note }) => {
    if (gen !== encodeGen) return;
    info('size', `${fileSize(blob.size)}${note ? ` • ${note}` : ''}`);
  }), ENCODE_DEBOUNCE_MS);
}

const toBlob = (c, mime, quality) => new Promise(res => c.toBlob(res, mime, quality));
const getBlob = () => blobPromise ??= encode();

// Final image without selection outlines
function exportCanvas() {
  const c = document.createElement('canvas');
  c.width = canvas.width;
  c.height = canvas.height;
  compose(c.getContext('2d'), OVERLAY.OFF);
  return c;
}

// PNG-8 runs in a Worker (png8.js); inline fallback when workers are unavailable (e.g. file://)
function png8Job(job) {
  return new Promise(resolve => {
    const inline = () => resolve(encodeJob(job));
    let worker;
    try { worker = new Worker('png8.js'); } catch { return inline(); }
    worker.onmessage = e => { worker.terminate(); resolve(e.data); };
    worker.onerror = e => { e.preventDefault(); worker.terminate(); inline(); };
    worker.postMessage(job);
  });
}

async function encode() {
  const c = exportCanvas();
  if (!fmt().palette) return { blob: await toBlob(c, fmt().mime, S.quality / 100) };
  info('size', 'reducing colors…');
  const { width: w, height: h } = c;
  const dither = S.dither ? DITHER.FLOYD_STEINBERG : DITHER.NONE;
  const r = await png8Job({ px: c.getContext('2d').getImageData(0, 0, w, h).data, w, h, colors: S.colors, dither });
  return { blob: r.blob, note: `${r.colors} colors, ${r.depth}-bit${r.lossless ? ', lossless' : ''}` };
}

// Download as <prefix>_2026-12-18_143005.<ext>
function saveAs(blob, prefix, ext) {
  const d = new Date(), p = n => String(n).padStart(2, '0');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${prefix}_${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}.${ext}`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  toast(`Saved ${a.download}`);
}

async function download() {
  if (!items.length) return;
  commitText(TEXT_END.SAVE);
  saveAs((await getBlob()).blob, 'screenshot', fmt().ext);
  dirty = false;
}

// Clipboard takes PNG only; a promise keeps the user gesture valid while encoding
function copy() {
  if (!items.length) return;
  commitText(TEXT_END.SAVE);
  if (!window.ClipboardItem || !navigator.clipboard?.write) return toast('This browser cannot copy images');
  const png = fmt().mime === 'image/png' ? getBlob().then(r => r.blob) : toBlob(exportCanvas(), 'image/png');
  navigator.clipboard.write([new ClipboardItem({ 'image/png': png })])
    .then(() => { dirty = false; toast('Copied to clipboard'); }, () => toast('Copy to clipboard failed'));
}

// Captures land on the clipboard right away; the clipboard needs a focused page, so wait for focus if needed
function autoCopy() {
  if (!S.autoCopy) return;
  if (document.hasFocus()) copy();
  else addEventListener('focus', copy, { once: true });
}

// ================= IMAGES =================
// Crop given as fractions of the image (region capture) → source px
function fracCrop(img, f) {
  const W = img.naturalWidth, H = img.naturalHeight, x = Math.round(f.x * W), y = Math.round(f.y * H);
  const w = Math.min(W - x, Math.round(f.w * W)), h = Math.min(H - y, Math.round(f.h * H));
  return w >= W && h >= H ? null : { x, y, w, h };
}

// entries: [{ blob, name, crop? }]; panels: captures open in focus (edit) mode, added files with the panels (tiling)
async function addImages(entries, panels = PANELS.SHOWN) {
  if (!entries.length) return;
  const loaded = await Promise.all(entries.map(({ blob, name, crop }) => new Promise(res => {
    const url = URL.createObjectURL(blob), img = new Image();
    img.onload = () => res({ name: name || 'image.png', img, url, rotation: 0, anns: [], crop: crop ? fracCrop(img, crop) : null });
    img.onerror = () => { URL.revokeObjectURL(url); res(null); };
    img.src = url;
  })));
  const ok = loaded.filter(Boolean), failed = entries.length - ok.length;
  if (ok.length) {
    pushUndo();
    items.push(...ok);
    Object.assign(S, { media: MEDIA.IMAGE, panels });
    save();
    refresh();
  }
  toast(`Added ${ok.length} image${ok.length === 1 ? '' : 's'}${failed ? ` (${failed} could not be read)` : ''}`);
  return ok.length;
}

const fileEntries = list => [...list].filter(f => f.type.startsWith('image/')).map(f => ({ blob: f, name: f.name }));

// Captures queued by the service worker (tab / region)
async function takeCaptures() {
  const caps = await chrome.runtime.sendMessage({ type: 'take-captures' }).catch(() => null);
  if (!caps?.length) return;
  if (await addImages(await Promise.all(caps.map(async c => ({ blob: await (await fetch(c.dataUrl)).blob(), name: c.name, crop: c.crop }))), PANELS.HIDDEN)) autoCopy();
}

// Share picker: the extension's needs no click in this tab (popup → Screen / window opens it directly).
// cap: { height, fps } limits (scaled down, aspect kept); SOUND.ON adds system audio where the source has it
function pickStream(cap = SCREENSHOT_CAP, sound = SOUND.OFF) {
  if (!EXT) return navigator.mediaDevices.getDisplayMedia({ video: { height: { max: cap.height }, frameRate: cap.fps }, audio: sound === SOUND.ON, selfBrowserSurface: 'exclude' });
  const sources = sound === SOUND.ON ? ['screen', 'window', 'audio'] : ['screen', 'window'];
  return new Promise((ok, fail) => chrome.desktopCapture.chooseDesktopMedia(sources, (id, opts) => {
    if (!id) return fail();
    const src = { chromeMediaSource: 'desktop', chromeMediaSourceId: id };
    ok(navigator.mediaDevices.getUserMedia({
      video: { mandatory: { ...src, maxWidth: MAX_SCREEN_PX, maxHeight: cap.height, maxFrameRate: cap.fps } },
      audio: !!opts?.canRequestAudioTrack && { mandatory: src },
    }));
  }));
}

const badge = (text, color = ACCENT) => EXT && Promise.all([chrome.action.setBadgeBackgroundColor({ color }), chrome.action.setBadgeText({ text })]);

// Delay before a screen capture / recording starts, counted down on the tab title and toolbar badge
async function countdown() {
  for (let s = S.delay; s > 0; s--) {
    document.title = `${s}… ${TITLE}`;
    badge(String(s));
    await sleep(1000);
  }
  document.title = TITLE;
  badge('');
}

// Back to the editor after capturing another window
const focusEditor = () => EXT && chrome.tabs.getCurrent(t => { chrome.tabs.update(t.id, { active: true }); chrome.windows.update(t.windowId, { focused: true }); });

// Any window/screen; the delay runs after picking so you can switch to the target
async function captureScreen() {
  let stream;
  try {
    stream = await pickStream();
  } catch {
    return toast('Screen capture cancelled');
  }
  const [track] = stream.getVideoTracks(), video = document.createElement('video');
  video.srcObject = stream;
  video.muted = true;
  try {
    await video.play();
    await countdown();
    // grabFrame works in background tabs; fall back to the live <video> if no frame arrives
    const timeout = sleep(GRAB_TIMEOUT_MS).then(() => { throw new Error('no frame'); });
    const frame = await Promise.race([new ImageCapture(track).grabFrame(), timeout]).catch(() => video);
    const c = document.createElement('canvas');
    c.width = frame.videoWidth ?? frame.width;
    c.height = frame.videoHeight ?? frame.height;
    c.getContext('2d').drawImage(frame, 0, 0);
    if (await addImages([{ blob: await toBlob(c, 'image/png'), name: `${track.label || 'screen'}.png` }], PANELS.HIDDEN)) autoCopy();
  } finally {
    stream.getTracks().forEach(t => t.stop());
    focusEditor();
  }
}

// ================= TEXT EDITING =================
function openText(c, a, isNew) {
  editing = { c, a, isNew };
  selected = null;
  a.editing = true;
  compose();
  const r = canvas.getBoundingClientRect(), css = r.width / canvas.width;
  const p = toCanvasPt(c, a), fontPx = a.size * c.k * css;
  Object.assign(textEditor.style, {
    left: `${r.left + p.x * css}px`,
    top: `${r.top + p.y * css}px`,
    font: `600 ${fontPx}px ${FONT}`,
    lineHeight: String(LINE_HEIGHT),
    padding: `${fontPx * TEXT_PAD}px`,
    color: inkOf({ ...a, w: a.w || a.size * TEXT_PROBE_EM, h: a.h || a.size * LINE_HEIGHT }, c.it),   // new text has no box yet
    background: a.bg === NO_BG ? 'rgba(15, 23, 42, 0.35)' : a.bg,
  });
  textEditor.value = a.text;
  textEditor.classList.remove('hidden');
  requestAnimationFrame(() => { textEditor.focus(); textEditor.select(); });
}

function commitText(end) {
  if (!editing) return;
  const { c, a, isNew } = editing, text = textEditor.value.replace(/\s+$/, '');
  editing = null;
  a.editing = false;
  textEditor.classList.add('hidden');
  if (text && !isNew) selected = { it: c.it, a };   // a style click right after typing restyles it
  if (end === TEXT_END.CANCEL || text === a.text) return compose();
  pushUndo();
  const anns = c.it.anns;
  if (!text) anns.splice(anns.indexOf(a), 1);   // emptied text = delete
  else {
    a.text = text;
    if (isNew) anns.push(a);
    selected = { it: c.it, a };
  }
  changed();
}

textEditor.addEventListener('keydown', e => {
  e.stopPropagation();
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); commitText(TEXT_END.SAVE); }
  else if (e.key === 'Escape') commitText(TEXT_END.CANCEL);
});
textEditor.addEventListener('blur', () => commitText(TEXT_END.SAVE));

// ================= CANVAS POINTER =================
canvas.addEventListener('pointerdown', e => {
  if (e.button !== 0 || !cells.length) return;
  e.preventDefault();   // keep focus where it is (the text editor commits explicitly)
  commitText(TEXT_END.SAVE);
  if (document.activeElement !== document.body) document.activeElement?.blur();   // let tool shortcuts work
  canvas.setPointerCapture(e.pointerId);
  const p = toCanvas(e), c = cellAt(p), hit = hitTest(p), h = handleAt(p);

  if (h) {   // handles of the selection win over anything under them
    const hc = cellOfItem(selected.it);
    drag = { kind: RESIZE, h, c: hc, orig: structuredClone(selected.a), moved: false };
    if (h.kind === HANDLE.ROTATE) canvas.style.cursor = 'grabbing';
  } else if (S.tool === TOOL.SELECT || grabs(hit)) {
    const reopen = hit && hit.a === selected?.a && hit.a.type === TOOL.TEXT;
    selected = hit;
    if (hit) {
      const hc = cellOfItem(hit.it);
      adoptStyle(hit.a, hc.k);
      drag = { kind: MOVE, c: hc, start: p, last: toSource(hc, p), moved: false, reopen };
    }
  } else if (S.tool === TOOL.TEXT) {
    if (hit?.a.type === TOOL.TEXT) openText(cellOfItem(hit.it), hit.a, false);
    else {
      const q = toSource(c, p), a = applyStyle({ type: TOOL.TEXT, x: q.x, y: q.y, text: '' }, c.k);
      a.y -= a.size * (LINE_HEIGHT / 2 + TEXT_PAD);   // click marks the first line's middle
      openText(c, a, true);
    }
  } else if (S.tool === TOOL.STEP) {
    const q = toSource(c, p);
    addAnn(c, applyStyle({ type: TOOL.STEP, x: q.x, y: q.y, n: nextStep() }, c.k));
  } else {
    selected = null;   // drawing starts the next element
    drag = { kind: S.tool, c, start: p, cur: p, pts: [p] };
  }
  syncUI();
  compose();
});

// Drawing tools grab an existing element under the pointer, for quick edits without switching to Select.
// Not crop (it acts on the image), not text-on-text (the text tool edits it directly).
const grabs = hit => !!hit && S.tool !== TOOL.CROP && !(S.tool === TOOL.TEXT && hit.a.type === TOOL.TEXT);

canvas.addEventListener('pointermove', e => {
  const p = toCanvas(e);
  if (!drag) {
    const h = handleAt(p);
    canvas.style.cursor = h ? h.cursor : grabs(hitTest(p)) ? 'move' : '';   // '' = the tool's cursor
    return;
  }
  if (drag.kind === RESIZE) {
    if (!drag.moved) { pushUndo(); drag.moved = true; }
    resize(selected.a, drag.orig, drag.h, toSource(drag.c, p), drag.c.k, e);
  } else if (drag.kind === TOOL.PEN) {
    if (Math.hypot(p.x - drag.cur.x, p.y - drag.cur.y) >= PEN_STEP_PX) drag.pts.push(drag.cur = p);
  } else if (drag.kind === MOVE) {
    if (!drag.moved && Math.hypot(p.x - drag.start.x, p.y - drag.start.y) < MIN_DRAG_PX) return;
    if (!drag.moved) { pushUndo(); drag.moved = true; }
    const q = toSource(drag.c, p);
    moveAnn(selected.a, q.x - drag.last.x, q.y - drag.last.y);
    drag.last = q;
  } else {
    drag.cur = drag.kind === TOOL.HIGHLIGHT ? straighten(drag.start, p) : p;
  }
  compose();
});

canvas.addEventListener('pointerup', () => {
  const d = drag;
  drag = null;
  if (!d) return;
  if (d.kind === RESIZE) {
    canvas.style.cursor = '';
    if (!d.moved) return compose();
    adoptStyle(selected.a, d.c.k);   // a resized text/step size becomes the toolbar size
    return changed();
  }
  if (d.kind === MOVE) {
    if (d.moved) changed();
    else if (d.reopen) openText(d.c, selected.a, false);
    return;
  }
  const far = q => Math.hypot(q.x - d.start.x, q.y - d.start.y) >= MIN_DRAG_PX;
  if (!(d.kind === TOOL.PEN ? d.pts.some(far) : far(d.cur))) return compose();
  if (d.kind === TOOL.PEN) return addAnn(d.c, applyStyle({ type: TOOL.PEN, pts: d.pts.map(q => toSource(d.c, q)) }, d.c.k));
  const a = toSource(d.c, d.start), b = toSource(d.c, d.cur);
  if (d.kind === TOOL.CROP) return cropItem(d.c.it, a, b);
  addAnn(d.c, applyStyle({ type: d.kind, x1: a.x, y1: a.y, x2: b.x, y2: b.y }, d.c.k));
});

// New annotation stays selected: a color/size click right after restyles it and the next ones
function addAnn(c, a) {
  pushUndo();
  c.it.anns.push(a);
  selected = { it: c.it, a };
  changed();
}

// Crop (source px) = dragged rect ∩ current crop
function cropItem(it, a, b) {
  const cur = srcRect(it);
  const x1 = Math.max(cur.x, Math.floor(Math.min(a.x, b.x))), y1 = Math.max(cur.y, Math.floor(Math.min(a.y, b.y)));
  const x2 = Math.min(cur.x + cur.w, Math.ceil(Math.max(a.x, b.x))), y2 = Math.min(cur.y + cur.h, Math.ceil(Math.max(a.y, b.y)));
  if (x2 - x1 < 1 || y2 - y1 < 1) return compose();
  pushUndo();
  it.crop = { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
  refresh();
}

// ================= TOOLBAR =================
function setTool(tool) {
  commitText(TEXT_END.SAVE);
  S.tool = tool;
  if (tool !== TOOL.SELECT) selected = null;
  save();
  syncUI();
  compose();
}

// Toolbar style change; also restyles the selected annotation (only the changed property)
function setStyle(key, value, prop) {
  S[key] = value;
  restyle(prop);
}
const setSwatch = color => { const [key, prop] = swatchTarget(); setStyle(key, color, prop); };

// Size of the active tool / selection, clamped to its range; a slider drag records one undo step
function setSize(value, undo = UNDO.PUSH) {
  const kind = sizeKind(), [lo, hi] = SIZE_RANGE[kind];
  if (!isFinite(value)) return syncUI();
  S.sizes[kind] = Math.min(hi, Math.max(lo, Math.round(value)));
  restyle(PROP.SIZE, undo);
}

function restyle(prop, undo = UNDO.PUSH) {
  save();
  if (!selected) return syncUI();
  if (undo === UNDO.PUSH) pushUndo();
  applyStyle(selected.a, cellOfItem(selected.it).k, [prop]);
  changed();
}

function deleteSelected() {
  if (!selected) return;
  pushUndo();
  const anns = selected.it.anns;
  anns.splice(anns.indexOf(selected.a), 1);
  selected = null;
  changed();
}

function buildSwatches(group, attr) {
  group.prepend(...PALETTE.map(color => {
    const b = Object.assign(document.createElement('button'), { type: 'button', className: 'swatch', title: color });
    b.dataset[attr] = b.style.backgroundColor = color;
    return b;
  }));
}
buildSwatches($('inkSwatches'), 'color');
buildSwatches($('inkPopover'), 'textink');
$('btnTextInk').onclick = () => $('inkPopover').classList.toggle('hidden');
$('btnTextBox').onclick = () => setStyle('textFill', S.textFill === FILL.BOX ? FILL.NONE : FILL.BOX, PROP.BG);
document.addEventListener('pointerdown', e => { if (!e.target.closest('.popover-host')) $('inkPopover').classList.add('hidden'); });

// ================= EVENTS =================
document.addEventListener('click', e => {
  const t = e.target.closest('[data-set], [data-tool], [data-size], [data-color], [data-textink]');
  if (!t) return;
  const ds = t.dataset;
  if (ds.set) {
    const [k, v] = ds.set.split('=');
    S[k] = parse(v);
    update();
  } else if (ds.tool) setTool(ds.tool);
  else if (ds.size) setSize(SIZES[ds.size][sizeKind()]);
  else if (ds.color) setSwatch(ds.color);
  else {
    setStyle('textInk', ds.textink, PROP.COLOR);
    $('inkPopover').classList.add('hidden');
  }
});
let sliding = false;   // undo once per slider drag
$('sizeRange').addEventListener('input', e => { setSize(+e.target.value, sliding ? UNDO.SKIP : UNDO.PUSH); sliding = true; });
$('sizeRange').addEventListener('change', () => { sliding = false; });
$('sizeNum').addEventListener('change', e => setSize(+e.target.value));
$('sizeNum').addEventListener('keydown', e => { if (e.key === 'Enter') e.target.blur(); });
const togglePanels = () => {
  S.panels = S.panels === PANELS.HIDDEN ? PANELS.SHOWN : PANELS.HIDDEN;
  commitText(TEXT_END.SAVE);   // its overlay would sit at the old position
  save();
  syncUI();
};
$('inkPicker').addEventListener('change', e => setSwatch(e.target.value));
$('textInkPicker').addEventListener('change', e => setStyle('textInk', e.target.value, PROP.COLOR));

$$('[data-bind]').forEach(c => c.addEventListener('input', () => {
  if (c.value === '') return;
  let v = c.type === 'checkbox' ? c.checked : parse(c.value);
  if (typeof v === 'number') v = Math.min(+c.max || Infinity, Math.max(+c.min || 0, v));
  S[c.dataset.bind] = v;
  update();
}));
$$('[data-bind]').forEach(c => c.addEventListener('blur', syncUI));   // show clamped value after typing

// Tray: reorder / rotate / uncrop / remove (all undoable)
const move = (from, to) => items.splice(to, 0, items.splice(from, 1)[0]);
const ACTIONS = {
  left: i => move(i, i - 1),
  right: i => move(i, i + 1),
  rotate: i => { items[i] = { ...items[i], rotation: (items[i].rotation + 90) % 360 }; },
  uncrop: i => { items[i] = { ...items[i], crop: null }; },
  remove: i => items.splice(i, 1),
};
const bar = $('thumbsBar');
bar.addEventListener('click', e => {
  const b = e.target.closest('[data-act]');
  if (!b) return;
  pushUndo();
  selected = null;
  ACTIONS[b.dataset.act](+b.closest('.thumb-card').dataset.i);
  refresh();
});
bar.addEventListener('dragstart', e => {
  const card = e.target.closest('.thumb-card');
  dragIndex = +card.dataset.i;
  card.classList.add('dragging');
  e.dataTransfer.effectAllowed = 'move';
  e.dataTransfer.setData('text/plain', '');   // Firefox needs data to start a drag
});
bar.addEventListener('dragend', () => { dragIndex = null; refresh(); });
bar.addEventListener('drop', e => {
  const card = e.target.closest('.thumb-card');
  if (dragIndex === null || !card || +card.dataset.i === dragIndex) return;
  pushUndo();
  move(dragIndex, +card.dataset.i);
});

// Files dropped anywhere / pasted (not while typing text)
window.addEventListener('dragover', e => e.preventDefault());
window.addEventListener('drop', e => {
  e.preventDefault();
  if (e.dataTransfer.files.length) addImages(fileEntries(e.dataTransfer.files));
});
window.addEventListener('paste', e => {
  if (e.target === textEditor || !e.clipboardData?.files.length) return;
  addImages(fileEntries(e.clipboardData.files));
});

window.addEventListener('keydown', e => {
  if (e.target.closest?.('input, textarea, select') || S.media === MEDIA.VIDEO) return;
  const mod = e.metaKey || e.ctrlKey, k = e.key.toLowerCase();
  if (mod && k === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); }
  else if (mod && k === 'y') { e.preventDefault(); redo(); }
  else if (mod && k === 's') { e.preventDefault(); download(); }
  else if (mod && k === 'c' && !getSelection().toString()) { e.preventDefault(); copy(); }
  else if (!mod && !e.altKey && TOOL_KEYS[k]) setTool(TOOL_KEYS[k]);
  else if (!mod && k === 'f') togglePanels();
  else if (!mod && (k === '[' || k === ']')) setSize(S.sizes[sizeKind()] + (k === ']' ? 1 : -1));
  else if ((k === 'delete' || k === 'backspace') && selected) { e.preventDefault(); deleteSelected(); }
  else if (k === 'escape') { selected = null; drag = null; syncUI(); compose(); }
});

// Popup changed the shared delay: pick it up
window.addEventListener('storage', e => {
  if (e.key === STORE_KEY) { Object.assign(S, loadSettings()); syncUI(); }
});
window.addEventListener('resize', () => commitText(TEXT_END.SAVE));
// Unsaved work (incl. text being typed): Chrome shows its "Leave site?" dialog
window.addEventListener('beforeunload', e => { if (items.length && (dirty || editing)) e.preventDefault(); });

$('btnAdd').onclick = $('emptyState').onclick = () => $('fileInput').click();
$('fileInput').onchange = e => { addImages(fileEntries(e.target.files)); e.target.value = ''; };
$('btnScreen').onclick = captureScreen;
$('btnNew').onclick = () => { pushUndo(); items = []; selected = null; refresh(); toast('Cleared (Ctrl/⌘+Z to undo)'); };
$('btnUndo').onclick = undo;
$('btnRedo').onclick = redo;
$('btnCopy').onclick = copy;
$('btnDownload').onclick = download;
$('btnDelete').onclick = deleteSelected;
$('btnPanels').onclick = togglePanels;
$('btnSuggest').onclick = () => { Object.assign(S, { mode: 'grid', gridCols: suggestion.cols }); update(); };

// Requests from the popup / service worker: a message type, or the URL hash when they open the editor
const showTiling = () => { Object.assign(S, { media: MEDIA.IMAGE, panels: PANELS.SHOWN }); update(); };
const REMOTE = { 'captures-ready': takeCaptures, 'capture-screen': captureScreen, editor: showTiling };
Object.assign(S, { media: MEDIA.IMAGE, panels: PANELS.SHOWN });   // a fresh editor tiles; captures or a recording switch from here
if (EXT) {
  chrome.runtime.onMessage.addListener(m => REMOTE[m.type]?.());
  addEventListener('DOMContentLoaded', () => {   // after video.js adds its requests
    const request = REMOTE[location.hash.slice(1)];
    history.replaceState(null, '', location.pathname);
    request?.();
  });
  takeCaptures();
}
render();
