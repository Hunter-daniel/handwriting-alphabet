// Builds a complete alphabet from the measured samples:
//   1. letters you actually wrote            -> used as-is ("sample")
//   2. letters that are mirror/rotation/case -> transformed from your own ink ("derived")
//      relatives of ones you wrote
//   3. everything else                       -> drawn from a skeleton template
//                                               using your measured style ("generated")
import { TEMPLATES, isUpperLike } from './glyphs.js';

export const UPPER = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'];
export const LOWER = [...'abcdefghijklmnopqrstuvwxyz'];

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const hash = (s) => [...s].reduce((h, c) => Math.imul(h ^ c.charCodeAt(0), 16777619), 2166136261);

// ------------------------------------------------------------ derivation ---

// [target, source, transform]
const FAMILY = [
  ['b', 'd', 'flipH'], ['b', 'q', 'rot180'], ['b', 'p', 'flipV'],
  ['d', 'b', 'flipH'], ['d', 'p', 'rot180'], ['d', 'q', 'flipV'],
  ['p', 'q', 'flipH'], ['p', 'd', 'rot180'], ['p', 'b', 'flipV'],
  ['q', 'p', 'flipH'], ['q', 'b', 'rot180'], ['q', 'd', 'flipV'],
  ['n', 'u', 'rot180'], ['u', 'n', 'rot180'],
  ['M', 'W', 'flipV'], ['W', 'M', 'flipV'],
];
const CASE_PAIRS = [...'cosvwxzu'].map((c) => [c, c.toUpperCase()]).concat([['l', 'I']]);
const RULES = [...FAMILY];
for (const [lo, up] of CASE_PAIRS) RULES.push([up, lo, 'scale'], [lo, up, 'scale']);

function heightClass(ch, style) {
  if (/[gjpqy]/.test(ch)) return { top: 1, bottom: -style.desc };
  if (/[bdfhkl]/.test(ch)) return { top: style.asc, bottom: 0 };
  if (/[a-z]/.test(ch)) return { top: ch === 't' ? 1.4 : 1, bottom: 0 };
  return { top: style.cap, bottom: 0 };
}

/**
 * Resample a glyph through an affine map given in "glyph space" (pixels,
 * X to the right, Y up from the baseline):  X' = aX + bY + c,  Y' = dY + e.
 * Bilinear sampling; optional edge sharpening for enlargements.
 */
export function affineGlyph(g, [a, b, c, d, e], sharpen = 1) {
  const topPx = g.top * g.xhPx;
  const corners = [[0, topPx], [g.w, topPx], [0, topPx - g.h], [g.w, topPx - g.h]]
    .map(([X, Y]) => [a * X + b * Y + c, d * Y + e]);
  const xs = corners.map((p) => p[0]), ys = corners.map((p) => p[1]);
  const x0 = Math.floor(Math.min(...xs)), x1 = Math.ceil(Math.max(...xs));
  const y0 = Math.floor(Math.min(...ys)), y1 = Math.ceil(Math.max(...ys));
  const w = x1 - x0, h = y1 - y0;
  const out = new Uint8ClampedArray(w * h);
  const src = g.alpha;
  const at = (x, y) => (x < 0 || y < 0 || x >= g.w || y >= g.h ? 0 : src[y * g.w + x]);
  for (let oy = 0; oy < h; oy++) {
    const Yp = y1 - (oy + 0.5);
    const Y = (Yp - e) / d;
    const sy = topPx - Y - 0.5;
    const iy = Math.floor(sy), fy = sy - iy;
    for (let ox = 0; ox < w; ox++) {
      const Xp = x0 + ox + 0.5;
      const sx = (Xp - b * Y - c) / a - 0.5;
      const ix = Math.floor(sx), fx = sx - ix;
      let v = (at(ix, iy) * (1 - fx) + at(ix + 1, iy) * fx) * (1 - fy) +
        (at(ix, iy + 1) * (1 - fx) + at(ix + 1, iy + 1) * fx) * fy;
      if (sharpen > 1) v = (v - 128) * sharpen + 128;
      out[oy * w + ox] = v;
    }
  }
  return { alpha: out, w, h, top: y1 / g.xhPx };
}

function derive(src, target, kind, style) {
  const H = src.xhPx, s = style.slant;
  let m, sharpen = 1;
  if (kind === 'scale') {
    const cls = heightClass(target, style);
    const hSrc = src.h / H;
    const k = (cls.top - cls.bottom) / hSrc;
    const bottomPx = (src.top - hSrc) * H;
    // scale about the baseline, keep the slant angle unchanged
    m = [k, 0, 0, k, -k * bottomPx + cls.bottom * H];
    sharpen = k > 1.15 ? 1.5 : 1;
  } else if (kind === 'flipH') {
    // mirror in "un-slanted" space so the slant direction is preserved
    m = [-1, 2 * s, 0, 1, 0];
  } else if (kind === 'flipV') {
    // flip around the middle of the x-height band, preserve the slant
    m = [1, -2 * s, s * H, -1, H];
  } else {
    m = [-1, 0, 0, -1, H]; // 180° rotation keeps slant naturally
  }
  const r = affineGlyph(src, m, sharpen);
  if (kind === 'scale' && m[0] > 1.1) {
    // enlarging also fattens the pen line; thin it back to the writer's stroke width
    erode(r, Math.round(((m[0] - 1) * style.weight * H) / 3));
  }
  const label = { flipH: 'mirrored', flipV: 'flipped', rot180: 'rotated', scale: 'resized' }[kind];
  return { ...src, _canvas: null, _u: null, ...r, ch: target, source: 'derived', from: `${src.ch} ${label}` };
}

/**
 * Bring a captured letter to a standard resolution (64 px per x-height) so it
 * stays crisp when drawn large; enlargement is bilinear + edge sharpening.
 */
export function normalizeSample(g, xhPx = 64) {
  const k = xhPx / g.xhPx;
  if (Math.abs(k - 1) < 0.05) return g;
  const r = affineGlyph(g, [k, 0, 0, k, 0], k > 1.3 ? 1.6 : 1.15);
  return { ...g, _canvas: null, _u: null, ...r, top: (r.top * g.xhPx) / xhPx, xhPx };
}

/** Grey-scale erosion (3×3 min filter applied `n` times) of an alpha image in place. */
function erode(g, n) {
  const { w, h } = g;
  let a = g.alpha;
  for (let k = 0; k < n; k++) {
    const b = new Uint8ClampedArray(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      let m = 255;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const yy = y + dy, xx = x + dx;
        const v = yy < 0 || yy >= h || xx < 0 || xx >= w ? 0 : a[yy * w + xx];
        if (v < m) m = v;
      }
      b[y * w + x] = m;
    }
    a = b;
  }
  g.alpha = a;
}

/** Horizontal extent of a glyph measured along the slant (xh units). */
export function slantExtent(g, slant) {
  if (g._u && g._u.s === slant) return g._u;
  let lo = Infinity, hi = -Infinity;
  for (let y = 0; y < g.h; y++) {
    const Y = g.top - (y + 0.5) / g.xhPx;
    for (let x = 0; x < g.w; x++) {
      if (g.alpha[y * g.w + x] < 90) continue;
      const u = (x + 0.5) / g.xhPx - slant * Y;
      if (u < lo) lo = u; if (u > hi) hi = u;
    }
  }
  if (lo === Infinity) { lo = 0; hi = g.w / g.xhPx; }
  return (g._u = { s: slant, lo, hi });
}

// ------------------------------------------------------------- synthesis ---

function chaikin(pts, iters) {
  for (let k = 0; k < iters && pts.length > 2; k++) {
    const out = [pts[0]];
    for (let i = 0; i < pts.length - 1; i++) {
      const [ax, ay] = pts[i], [bx, by] = pts[i + 1];
      out.push([0.75 * ax + 0.25 * bx, 0.75 * ay + 0.25 * by], [0.25 * ax + 0.75 * bx, 0.25 * ay + 0.75 * by]);
    }
    out.push(pts[pts.length - 1]);
    pts = out;
  }
  return pts;
}

function densify(pts, step) {
  const out = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    const [ax, ay] = pts[i - 1], [bx, by] = pts[i];
    const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / step));
    for (let k = 1; k <= n; k++) out.push([ax + ((bx - ax) * k) / n, ay + ((by - ay) * k) / n]);
  }
  return out;
}

export function synthGlyph(ch, style, variant = 0, xhPx = 64) {
  const strokes = TEMPLATES[ch];
  if (!strokes) return null;
  const rand = rng(hash(ch) + variant * 7919);
  const upper = isUpperLike(ch);
  const capW = upper ? style.cap / (10 / 6) : 1;
  const sizeJ = 1 + (rand() - 0.5) * 0.06;
  const mapY = (y) => {
    if (upper) return y >= 0 ? (y / 10) * style.cap : (y / 4) * style.desc;
    if (y <= 0) return (y / 4) * style.desc;
    if (y <= 6) return y / 6;
    return 1 + ((y - 6) / 4) * (style.asc - 1);
  };
  const wob = style.wobble * 0.045;
  const paths = strokes.map((s) => {
    let pts = chaikin(s.map((p) => [...p]), Math.round(style.roundness * 3));
    pts = densify(pts, 0.2);
    const ph = [rand() * 6.28, rand() * 6.28, rand() * 6.28, rand() * 6.28];
    const fr = [2 + rand() * 2, 4 + rand() * 3];
    let sLen = 0, prev = null;
    return pts.map(([tx, ty]) => {
      let X = (tx / 6) * style.widthScale * capW * sizeJ;
      let Y = mapY(ty) * sizeJ;
      if (prev) sLen += Math.hypot(X - prev[0], Y - prev[1]);
      prev = [X, Y];
      X += wob * (Math.sin(fr[0] * sLen + ph[0]) + 0.5 * Math.sin(fr[1] * sLen + ph[1]));
      Y += wob * (Math.sin(fr[0] * sLen + ph[2]) + 0.5 * Math.sin(fr[1] * sLen + ph[3]));
      X += Y * style.slant;
      return [X, Y, sLen];
    });
  });
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const p of paths) for (const [x, y] of p) {
    minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y);
  }
  const lw = style.weight * xhPx;
  const pad = Math.ceil(lw) + 3;
  const w = Math.ceil((maxX - minX) * xhPx) + 2 * pad;
  const h = Math.ceil((maxY - minY) * xhPx) + 2 * pad;
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.strokeStyle = '#000';
  const toPx = ([x, y]) => [pad + (x - minX) * xhPx, pad + (maxY - y) * xhPx];
  for (const p of paths) {
    const base = lw * (0.9 + rand() * 0.2);
    const pf = 2 + rand() * 2, pp = rand() * 6.28;
    for (let i = 1; i < p.length; i++) {
      const [ax, ay] = toPx(p[i - 1]), [bx, by] = toPx(p[i]);
      ctx.lineWidth = Math.max(1, base * (0.88 + 0.12 * Math.sin(pf * p[i][2] + pp)));
      ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke();
    }
    if (p.length === 1) { const [ax, ay] = toPx(p[0]); ctx.beginPath(); ctx.arc(ax, ay, base / 2, 0, 7); ctx.fill(); }
  }
  const d = ctx.getImageData(0, 0, w, h).data;
  const alpha = new Uint8ClampedArray(w * h);
  for (let i = 0; i < alpha.length; i++) alpha[i] = d[i * 4 + 3];
  return { ch, alpha, w, h, xhPx, top: maxY + pad / xhPx, source: 'generated' };
}

// ------------------------------------------------------------ glyph sets ---

/**
 * @returns Map ch -> { variants: glyph[], source, from }
 */
export function buildAlphabet(samples, style, opts = {}) {
  const set = new Map();
  for (const s of samples) {
    if (!set.has(s.ch)) set.set(s.ch, { variants: [], source: 'sample' });
    set.get(s.ch).variants.push(s);
  }
  if (opts.useDerived !== false) {
    // only derive from letters that were really written (no chains of guesses)
    const real = new Set(set.keys());
    for (const [target, src, kind] of RULES) {
      if (set.has(target) || !real.has(src)) continue;
      const variants = set.get(src).variants.map((v) => derive(v, target, kind, style));
      set.set(target, { variants, source: 'derived', from: variants[0].from });
    }
  }
  for (const ch of [...UPPER, ...LOWER, ...'0123456789.,!?\'-']) {
    if (set.has(ch)) continue;
    const variants = [0, 1, 2].map((v) => synthGlyph(ch, style, v)).filter(Boolean);
    if (variants.length) set.set(ch, { variants, source: 'generated' });
  }
  return set;
}

/** Returns a canvas for the glyph tinted in `ink`, cached per colour. */
export function glyphCanvas(g, ink) {
  if (g._canvas && g._ink === ink) return g._canvas;
  const c = document.createElement('canvas');
  c.width = g.w; c.height = g.h;
  const ctx = c.getContext('2d');
  const id = ctx.createImageData(g.w, g.h);
  const r = parseInt(ink.slice(1, 3), 16), gr = parseInt(ink.slice(3, 5), 16), b = parseInt(ink.slice(5, 7), 16);
  for (let i = 0; i < g.alpha.length; i++) {
    id.data[i * 4] = r; id.data[i * 4 + 1] = gr; id.data[i * 4 + 2] = b; id.data[i * 4 + 3] = g.alpha[i];
  }
  ctx.putImageData(id, 0, 0);
  g._canvas = c; g._ink = ink;
  return c;
}

/** Draw glyph with its baseline at (x, baseY) and x-height `xh` px. Returns drawn width. */
export function drawGlyph(ctx, g, x, baseY, xh, ink) {
  const s = xh / g.xhPx;
  ctx.drawImage(glyphCanvas(g, ink), x, baseY - g.top * xh, g.w * s, g.h * s);
  return g.w * s;
}

export const SOURCE_COLORS = { sample: '#16a34a', derived: '#2563eb', generated: '#ea580c' };

export function renderSheet(canvas, alphabet, style, opts = {}) {
  const cols = opts.cols || 6;
  const xh = 50;
  const cellW = 200, cellH = Math.round(xh * (Math.max(style.asc, style.cap) + style.desc + 0.8));
  const rowsU = Math.ceil(UPPER.length / cols), rowsL = Math.ceil(LOWER.length / cols);
  const titleH = 56;
  canvas.width = cols * cellW;
  canvas.height = titleH * 2 + (rowsU + rowsL) * cellH + 10;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fffdf8';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  let y = 0;
  const section = (title, list, rows) => {
    ctx.fillStyle = '#334155';
    ctx.font = '600 28px system-ui, sans-serif';
    ctx.fillText(title, 16, y + 38);
    y += titleH;
    list.forEach((ch, i) => {
      const cx = (i % cols) * cellW, cy = y + Math.floor(i / cols) * cellH;
      const base = cy + Math.round((Math.max(style.asc, style.cap) + 0.35) * xh);
      ctx.strokeStyle = '#e2e8f0'; ctx.lineWidth = 1;
      ctx.strokeRect(cx + 0.5, cy + 0.5, cellW - 1, cellH - 1);
      ctx.strokeStyle = '#cbd5e1';
      ctx.beginPath(); ctx.moveTo(cx + 8, base + 0.5); ctx.lineTo(cx + cellW - 8, base + 0.5); ctx.stroke();
      ctx.setLineDash([4, 5]);
      ctx.beginPath(); ctx.moveTo(cx + 8, base - xh + 0.5); ctx.lineTo(cx + cellW - 8, base - xh + 0.5); ctx.stroke();
      ctx.setLineDash([]);
      const entry = alphabet.get(ch);
      ctx.fillStyle = '#94a3b8';
      ctx.font = '18px system-ui, sans-serif';
      ctx.fillText(ch, cx + 10, cy + 24);
      if (!entry) return;
      ctx.fillStyle = SOURCE_COLORS[entry.source];
      ctx.beginPath(); ctx.arc(cx + cellW - 16, cy + 16, 7, 0, 7); ctx.fill();
      const g = entry.variants[0];
      const gw = g.w * (xh / g.xhPx);
      drawGlyph(ctx, g, cx + (cellW - gw) / 2, base, xh, style.ink);
    });
    y += rows * cellH;
  };
  section('Uppercase', UPPER, rowsU);
  section('Lowercase', LOWER, rowsL);
}

/** Lay out and render arbitrary text in the handwriting. */
export function renderText(canvas, text, alphabet, style, opts = {}) {
  const xh = opts.size || 34;
  const width = opts.width || 1200;
  const margin = 40;
  const lineH = xh * (Math.max(style.asc, style.cap) + style.desc + 0.9) * (opts.lineSpacing || 1);
  const rand = rng(opts.seed || 1);
  const spacing = style.spacing * xh;
  const space = xh * (0.55 + Math.max(0, style.spacing));
  const pick = (ch) => {
    const e = alphabet.get(ch) || alphabet.get(ch.toLowerCase()) || alphabet.get(ch.toUpperCase());
    if (!e) return null;
    return e.variants[Math.floor(rand() * e.variants.length)];
  };
  // layout
  const placed = [];
  let x = margin, line = 0;
  for (const para of text.split('\n')) {
    const words = para.split(/ +/);
    words.forEach((word, wi) => {
      const gl = [...word].map(pick);
      const adv = (g) => { const u = slantExtent(g, style.slant); return (u.hi - u.lo) * xh + spacing; };
      const ww = gl.reduce((s, g) => s + (g ? adv(g) : space), 0);
      if (x + ww > width - margin && x > margin) { x = margin; line++; }
      gl.forEach((g) => {
        if (!g) { x += space; return; }
        const jy = (rand() - 0.5) * 0.08 * xh;
        // align the glyph's slanted left edge with the pen position
        const u = slantExtent(g, style.slant);
        placed.push({ g, x: x - u.lo * xh - style.slant * jy, line, jy });
        x += adv(g);
      });
      if (wi < words.length - 1) x += space;
    });
    x = margin; line++;
  }
  canvas.width = width;
  canvas.height = Math.max(1, line) * lineH + margin * 1.5;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fffdf8';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const base0 = margin * 0.5 + xh * (Math.max(style.asc, style.cap) + 0.3);
  if (opts.ruled) {
    ctx.strokeStyle = '#bfdbfe'; ctx.lineWidth = 2;
    for (let l = 0; l < line; l++) {
      const y = Math.round(base0 + l * lineH) + 0.5;
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(width, y); ctx.stroke();
    }
  }
  for (const p of placed) drawGlyph(ctx, p.g, p.x, base0 + p.line * lineH + p.jy, xh, style.ink);
}
