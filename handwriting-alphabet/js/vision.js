// Image analysis: binarisation, deskew, glyph segmentation, alignment with the
// typed sentence, and measurement of the writer's style.
import { templateWidth } from './glyphs.js';

const D2R = Math.PI / 180;
export const DESC = new Set([...'gjpqy,']);
export const ASC = new Set([...'bdfhkl']);
export const XLET = new Set([...'acemnorsuvwxz']);
const PUNCT = new Set([...".,'`’"]);

export function median(arr) {
  if (!arr.length) return NaN;
  const a = Float64Array.from(arr).sort();
  const m = a.length >> 1;
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}

// ---------------------------------------------------------------- pixels ---

function binarize(canvas, sensitivity) {
  const w = canvas.width, h = canvas.height;
  const data = canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, w, h).data;
  const raw = new Float32Array(w * h);
  for (let i = 0, j = 0; i < raw.length; i++, j += 4) {
    raw[i] = 0.299 * data[j] + 0.587 * data[j + 1] + 0.114 * data[j + 2];
  }
  const gray = boxMean(raw, w, h, 1);
  const r = Math.max(8, Math.round(Math.min(w, h) / 10));
  const mean = boxMean(gray, w, h, r);
  const mask = new Uint8Array(w * h);
  const t = sensitivity;
  for (let i = 0; i < mask.length; i++) {
    const m = mean[i];
    if (gray[i] < m * (1 - t) && m - gray[i] > 14) mask[i] = 1;
  }
  return { data, gray, mean, mask, w, h };
}

function boxMean(src, w, h, r) {
  const W = w + 1;
  const ii = new Float64Array(W * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      row += src[y * w + x];
      ii[(y + 1) * W + x + 1] = ii[y * W + x + 1] + row;
    }
  }
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - r), y1 = Math.min(h, y + r + 1);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - r), x1 = Math.min(w, x + r + 1);
      const s = ii[y1 * W + x1] - ii[y0 * W + x1] - ii[y1 * W + x0] + ii[y0 * W + x0];
      out[y * w + x] = s / ((y1 - y0) * (x1 - x0));
    }
  }
  return out;
}

function estimateSkew(mask, w, h) {
  const xs = [], ys = [];
  let count = 0;
  for (let i = 0; i < mask.length; i++) if (mask[i]) count++;
  const stride = Math.max(1, Math.floor(count / 40000));
  let k = 0;
  for (let i = 0; i < mask.length; i++) {
    if (mask[i] && k++ % stride === 0) { xs.push(i % w); ys.push((i / w) | 0); }
  }
  if (xs.length < 50) return 0;
  const size = w + h + 2;
  const bins = new Float32Array(size);
  let best = 0, bestScore = -1;
  for (let deg = -15; deg <= 15; deg += 0.5) {
    const s = Math.sin(deg * D2R), c = Math.cos(deg * D2R);
    bins.fill(0);
    for (let i = 0; i < xs.length; i++) {
      const b = Math.round(xs[i] * s + ys[i] * c) + w;
      if (b >= 0 && b < size) bins[b]++;
    }
    let score = 0;
    for (let i = 0; i < size; i++) score += bins[i] * bins[i];
    // tiny bias towards 0 so flat images don't drift
    score *= 1 - Math.abs(deg) * 0.0005;
    if (score > bestScore) { bestScore = score; best = deg; }
  }
  return best * D2R;
}

function rotateCanvas(src, a) {
  const w = src.width, h = src.height;
  const c = Math.abs(Math.cos(a)), s = Math.abs(Math.sin(a));
  const W = Math.round(w * c + h * s), H = Math.round(w * s + h * c);
  const out = document.createElement('canvas');
  out.width = W; out.height = H;
  const ctx = out.getContext('2d', { willReadFrequently: true });
  // fill with the page colour (median of the border) so no artificial edges appear
  const d = src.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, w, h).data;
  const samples = [];
  for (let x = 0; x < w; x += 7) samples.push(4 * x, 4 * ((h - 1) * w + x));
  for (let y = 0; y < h; y += 7) samples.push(4 * (y * w), 4 * (y * w + w - 1));
  const ch = [0, 1, 2].map((o) => Math.round(median(samples.map((i) => d[i + o]))));
  ctx.fillStyle = `rgb(${ch[0]},${ch[1]},${ch[2]})`;
  ctx.fillRect(0, 0, W, H);
  ctx.translate(W / 2, H / 2);
  ctx.rotate(a);
  ctx.drawImage(src, -w / 2, -h / 2);
  return out;
}

function components(mask, w, h) {
  const lab = new Int32Array(w * h);
  const stack = new Int32Array(w * h);
  const comps = [];
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i] || lab[i]) continue;
    const id = comps.length + 1;
    let sp = 0;
    stack[sp++] = i;
    lab[i] = id;
    const px = [];
    while (sp) {
      const p = stack[--sp];
      px.push(p);
      const x = p % w, y = (p / w) | 0;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= w) continue;
          const q = yy * w + xx;
          if (mask[q] && !lab[q]) { lab[q] = id; stack[sp++] = q; }
        }
      }
    }
    comps.push(makeGlyph(Int32Array.from(px), w));
  }
  return comps;
}

export function makeGlyph(pixels, w) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of pixels) {
    const x = p % w, y = (p / w) | 0;
    if (x < x0) x0 = x; if (x > x1) x1 = x;
    if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  return {
    pixels, x0, y0, x1, y1,
    w: x1 - x0 + 1, h: y1 - y0 + 1,
    cx: (x0 + x1) / 2, cy: (y0 + y1) / 2,
    area: pixels.length, ch: '', line: 0,
  };
}

export function mergeGlyphs(a, b, w) {
  const px = new Int32Array(a.pixels.length + b.pixels.length);
  px.set(a.pixels); px.set(b.pixels, a.pixels.length);
  const g = makeGlyph(px, w);
  g.line = a.line; g.word = a.word; g.ch = a.ch || b.ch;
  return g;
}

/** Slant (dx/dy, positive = leaning right) of a set of pixels, from second moments. */
function pixelSlant(pixels, w) {
  let n = 0, mx = 0, my = 0;
  for (const p of pixels) { mx += p % w; my += (p / w) | 0; n++; }
  mx /= n; my /= n;
  let cxy = 0, cyy = 0;
  for (const p of pixels) {
    const dx = (p % w) - mx, dy = ((p / w) | 0) - my;
    cxy += dx * dy; cyy += dy * dy;
  }
  return cyy > 0 ? -cxy / cyy : 0;
}

/**
 * Split one glyph into parts following expected letter widths, cutting at the
 * emptiest (slant-corrected) columns near each expected boundary.
 */
export function splitGlyph(g, weights, W, slant) {
  const k = weights.length;
  if (k < 2) return [g];
  const yRef = g.cy;
  const u = new Float32Array(g.pixels.length);
  let u0 = Infinity, u1 = -Infinity;
  g.pixels.forEach((p, i) => {
    const v = (p % W) + slant * (((p / W) | 0) - yRef);
    u[i] = v; if (v < u0) u0 = v; if (v > u1) u1 = v;
  });
  const span = Math.max(2, Math.ceil(u1 - u0) + 1);
  const hist = new Float32Array(span);
  for (const v of u) hist[Math.floor(v - u0)]++;
  const total = weights.reduce((a, b) => a + b, 0);
  const cuts = [];
  let acc = 0;
  for (let j = 0; j < k - 1; j++) {
    acc += weights[j];
    const ideal = (span * acc) / total;
    const r = Math.max(2, (0.35 * span * Math.min(weights[j], weights[j + 1])) / total);
    const lo = Math.max((cuts.length ? cuts[cuts.length - 1] : 0) + 1, Math.floor(ideal - r));
    const hi = Math.min(span - 2, Math.ceil(ideal + r));
    let best = Math.round(ideal), bestScore = Infinity;
    for (let c = lo; c <= hi; c++) {
      const sc = hist[c] + (hist[c - 1] || 0) * 0.5 + (hist[c + 1] || 0) * 0.5 + Math.abs(c - ideal) * 0.15;
      if (sc < bestScore) { bestScore = sc; best = c; }
    }
    cuts.push(Math.min(Math.max(best, lo), span - 1));
  }
  const buckets = Array.from({ length: k }, () => []);
  g.pixels.forEach((p, i) => {
    const c = Math.floor(u[i] - u0);
    let b = 0;
    while (b < cuts.length && c >= cuts[b]) b++;
    buckets[b].push(p);
  });
  return buckets.filter((b) => b.length).map((b) => {
    const ng = makeGlyph(Int32Array.from(b), W);
    ng.line = g.line; ng.word = g.word;
    return ng;
  });
}

// ------------------------------------------------------------- alignment ---

function letterWeight(ch) { return templateWidth(ch) + 0.25; }

/** Fit a group of glyphs (one word) to the characters of one typed word. */
function fitGroup(group, chars, W, hMed, slant) {
  group = group.slice();
  const hasPunct = chars.some((c) => PUNCT.has(c));
  while (group.length > chars.length && group.length > 1) {
    const medArea = median(group.map((g) => g.area));
    let ti = 0;
    group.forEach((g, i) => { if (g.area < group[ti].area) ti = i; });
    if (!hasPunct && group[ti].area < 0.06 * medArea) { group.splice(ti, 1); continue; }
    let bi = 0, bs = Infinity;
    for (let i = 0; i < group.length - 1; i++) {
      const a = group[i], b = group[i + 1];
      const s = (b.x0 - a.x1) / hMed + 0.5 * Math.min(a.w, b.w) / hMed;
      if (s < bs) { bs = s; bi = i; }
    }
    group.splice(bi, 2, mergeGlyphs(group[bi], group[bi + 1], W));
  }
  if (group.length < chars.length) {
    // Dynamic programming: give each glyph a consecutive run of characters so
    // that its width best matches the expected width of those characters.
    const G = group.length, N = chars.length;
    const e = chars.map(letterWeight);
    const scale = group.reduce((s, g) => s + g.w, 0) / e.reduce((a, b) => a + b, 0);
    const pre = [0];
    e.forEach((v) => pre.push(pre[pre.length - 1] + v));
    const INF = 1e18;
    const dp = Array.from({ length: G + 1 }, () => new Float64Array(N + 1).fill(INF));
    const from = Array.from({ length: G + 1 }, () => new Int32Array(N + 1));
    dp[0][0] = 0;
    for (let g = 1; g <= G; g++) {
      for (let n = g; n <= N - (G - g); n++) {
        for (let m = g - 1; m < n; m++) {
          if (dp[g - 1][m] >= INF) continue;
          const exp = scale * (pre[n] - pre[m]);
          const err = (group[g - 1].w - exp) / exp;
          const c = dp[g - 1][m] + err * err + 0.04 * (n - m - 1);
          if (c < dp[g][n]) { dp[g][n] = c; from[g][n] = m; }
        }
      }
    }
    const runs = [];
    let n = N;
    for (let g = G; g >= 1; g--) { const m = from[g][n]; runs.unshift([m, n]); n = m; }
    const out = [];
    group.forEach((gl, i) => {
      const [a, b] = runs[i];
      if (b - a <= 1) { out.push(gl); return; }
      const parts = splitGlyph(gl, e.slice(a, b), W, slant);
      out.push(...parts);
    });
    group = out;
  }
  group.forEach((g, i) => { g.ch = chars[i] || ''; });
  return group;
}

// --------------------------------------------------------------- analyse ---

/**
 * Segment the writing in `srcCanvas` into glyphs and label them with the
 * characters of `text`.
 */
export function segment(srcCanvas, text, sensitivity = 0.15) {
  let canvas = srcCanvas;
  let img = binarize(canvas, sensitivity);
  const ang = estimateSkew(img.mask, img.w, img.h);
  if (Math.abs(ang) > 0.4 * D2R) {
    canvas = rotateCanvas(canvas, ang);
    img = binarize(canvas, sensitivity);
  }
  const { w: W, h: H } = img;
  let comps = components(img.mask, W, H);

  let hMed = median(comps.filter((c) => c.area >= 20).map((c) => c.h)) || 10;
  comps = comps.filter((c) =>
    c.area >= Math.max(4, 0.004 * hMed * hMed) &&
    !(c.h > 0.8 * H) && !(c.w > 0.8 * W && c.h > 0.3 * H) &&
    !(c.w > 6 * hMed && c.h < 0.5 * hMed) && // ruled lines
    !(c.x0 === 0 || c.y0 === 0 || c.x1 === W - 1 || c.y1 === H - 1 ? c.area > 0.5 * hMed * hMed && (c.w > 4 * hMed || c.h > 4 * hMed) : false));
  const bigAll = comps.filter((c) => c.h >= 0.45 * hMed || c.w >= 0.6 * hMed);
  hMed = median(bigAll.map((c) => c.h)) || hMed;

  // ---- text lines from the projection of the glyph "cores"
  const prof = new Float32Array(H);
  for (const c of comps) {
    if (c.h < 0.45 * hMed && c.w < 0.6 * hMed) continue;
    const a = Math.round(c.y0 + 0.25 * c.h), b = Math.round(c.y1 - 0.25 * c.h);
    for (let y = a; y <= b; y++) prof[y]++;
  }
  let bands = [];
  for (let y = 0; y < H; y++) {
    if (prof[y] > 0) {
      const last = bands[bands.length - 1];
      if (last && y - last[1] < 0.2 * hMed) last[1] = y; else bands.push([y, y]);
    }
  }
  if (!bands.length) bands = [[0, H - 1]];
  const bandOf = (c) => {
    let bi = 0, bd = Infinity;
    bands.forEach(([a, b], i) => {
      const d = c.cy < a ? a - c.cy : c.cy > b ? c.cy - b : 0;
      if (d < bd) { bd = d; bi = i; }
    });
    return bi;
  };
  let lines = bands.map(() => []);
  for (const c of comps) lines[bandOf(c)].push(c);
  lines = lines.filter((l) => l.some((c) => c.h >= 0.45 * hMed));

  const preSlant = Math.max(-0.7, Math.min(0.7,
    median(bigAll.filter((c) => c.h > 0.8 * hMed).map((c) => pixelSlant(c.pixels, W))) || 0));

  // ---- per line: attach dots, merge overlapping pieces
  lines = lines.map((line, li) => {
    const big = line.filter((c) => c.h >= 0.45 * hMed || c.w >= 0.6 * hMed);
    const small = line.filter((c) => !big.includes(c));
    const keep = [...big];
    for (const s of small) {
      let best = null, bd = Infinity;
      for (const b of big) {
        if (s.y1 > b.y0 + 0.35 * b.h) continue; // must sit above
        if (b.y0 - s.y1 > 1.2 * hMed) continue;
        const tol = 0.35 * hMed;
        if (s.cx < b.x0 - tol || s.cx > b.x1 + tol) continue;
        // compare against where the slanted stroke top would be
        const d = Math.abs(s.cx - (b.cx + preSlant * (b.cy - s.cy) * 0.5));
        if (d < bd) { bd = d; best = b; }
      }
      if (best) {
        const m = mergeGlyphs(best, s, W);
        keep[keep.indexOf(best)] = m;
        big[big.indexOf(best)] = m;
      } else keep.push(s);
    }
    let gl = keep.sort((a, b) => a.x0 - b.x0);
    let changed = true;
    while (changed) {
      changed = false;
      for (let i = 0; i < gl.length - 1 && !changed; i++) {
        for (let j = i + 1; j < gl.length && gl[j].x0 <= gl[i].x1; j++) {
          const ov = Math.min(gl[i].x1, gl[j].x1) - gl[j].x0 + 1;
          if (ov >= 0.75 * Math.min(gl[i].w, gl[j].w)) {
            const m = mergeGlyphs(gl[i], gl[j], W);
            gl.splice(j, 1); gl[i] = m; changed = true; break;
          }
        }
      }
      gl.sort((a, b) => a.x0 - b.x0);
    }
    gl.forEach((g) => (g.line = li));
    return gl;
  });

  // ---- word grouping using the number of words that were typed
  const words = text.trim().split(/\s+/).filter(Boolean).map((w) => [...w]);
  const gaps = [];
  lines.forEach((gl, li) => {
    const lh = median(gl.map((g) => g.h));
    let maxX1 = -Infinity;
    for (let i = 0; i < gl.length - 1; i++) {
      maxX1 = Math.max(maxX1, gl[i].x1);
      gaps.push({ li, i, v: (gl[i + 1].x0 - maxX1) / lh });
    }
  });
  const K = words.length - lines.length;
  let glyphs = [];
  if (K >= 0 && gaps.length >= K && lines.every((l) => l.length)) {
    const chosen = new Set(gaps.sort((a, b) => b.v - a.v).slice(0, K).map((g) => `${g.li}:${g.i}`));
    const groups = [];
    lines.forEach((gl, li) => {
      let cur = [];
      gl.forEach((g, i) => {
        cur.push(g);
        if (chosen.has(`${li}:${i}`)) { groups.push(cur); cur = []; }
      });
      if (cur.length) groups.push(cur);
    });
    groups.forEach((grp, i) => {
      const fitted = fitGroup(grp, words[i], W, hMed, preSlant);
      fitted.forEach((g) => (g.word = i));
      glyphs.push(...fitted);
    });
  } else {
    // Fallback: treat everything as one sequence
    const all = lines.flat();
    glyphs = fitGroup(all, words.flat(), W, hMed, preSlant);
    glyphs.forEach((g) => (g.word = 0));
  }
  return { canvas, img, glyphs, hMed, slant: preSlant, W, H };
}

// ----------------------------------------------------------- measurement ---

function skeletonLength(g, W) {
  const pw = g.w + 2, ph = g.h + 2;
  const m = new Uint8Array(pw * ph);
  for (const p of g.pixels) m[((p / W | 0) - g.y0 + 1) * pw + (p % W) - g.x0 + 1] = 1;
  // Zhang–Suen thinning
  let changed = true;
  const del = [];
  for (let iter = 0; changed && iter < 200; iter++) {
    changed = false;
    for (let step = 0; step < 2; step++) {
      del.length = 0;
      for (let y = 1; y < ph - 1; y++) for (let x = 1; x < pw - 1; x++) {
        const i = y * pw + x;
        if (!m[i]) continue;
        const p2 = m[i - pw], p3 = m[i - pw + 1], p4 = m[i + 1], p5 = m[i + pw + 1],
          p6 = m[i + pw], p7 = m[i + pw - 1], p8 = m[i - 1], p9 = m[i - pw - 1];
        const B = p2 + p3 + p4 + p5 + p6 + p7 + p8 + p9;
        if (B < 2 || B > 6) continue;
        const seq = [p2, p3, p4, p5, p6, p7, p8, p9, p2];
        let A = 0;
        for (let k = 0; k < 8; k++) if (!seq[k] && seq[k + 1]) A++;
        if (A !== 1) continue;
        if (step === 0 ? (p2 * p4 * p6 || p4 * p6 * p8) : (p2 * p4 * p8 || p2 * p6 * p8)) continue;
        del.push(i);
      }
      if (del.length) { changed = true; for (const i of del) m[i] = 0; }
    }
  }
  let n = 0;
  for (const v of m) n += v;
  return Math.max(1, n);
}

/**
 * Measure baselines, proportions and style; cut labelled glyph images.
 * Returns { style, samples } where samples are alpha-mask glyph images.
 */
export function measure(seg) {
  const { glyphs, img, W } = seg;
  const labelled = glyphs.filter((g) => g.ch && g.ch.trim());
  const byLine = new Map();
  labelled.forEach((g) => { if (!byLine.has(g.line)) byLine.set(g.line, []); byLine.get(g.line).push(g); });

  const lineInfo = new Map();
  for (const [li, gl] of byLine) {
    const notDesc = gl.filter((g) => !DESC.has(g.ch) && !PUNCT.has(g.ch));
    const baseline = median((notDesc.length ? notDesc : gl).map((g) => g.y1 + 1));
    const xl = gl.filter((g) => XLET.has(g.ch));
    const xh = xl.length ? median(xl.map((g) => baseline - g.y0)) : NaN;
    lineInfo.set(li, { baseline, xh });
  }
  let globalXh = median([...lineInfo.values()].map((l) => l.xh).filter((v) => v > 0));
  if (!(globalXh > 0)) {
    // no x-height letters at all (e.g. ALL CAPS): infer from capitals
    const caps = labelled.filter((g) => /[A-Z]/.test(g.ch));
    globalXh = (median(caps.map((g) => g.h)) || seg.hMed) / 1.6;
  }
  for (const info of lineInfo.values()) if (!(info.xh > 0)) info.xh = globalXh;

  const rel = (g) => {
    const { baseline, xh } = lineInfo.get(g.line);
    return { top: (baseline - g.y0) / xh, bottom: (baseline - g.y1 - 1) / xh, xh, baseline };
  };
  const ratio = (set) => median(labelled.filter((g) => set(g.ch)).map((g) => rel(g).top));
  let asc = ratio((c) => ASC.has(c));
  let cap = ratio((c) => /[A-Z]/.test(c) && c !== 'Q' && c !== 'J');
  let desc = -median(labelled.filter((g) => DESC.has(g.ch) && g.ch !== ',').map((g) => rel(g).bottom));
  if (!(asc > 1.1)) asc = cap > 1.1 ? cap * 1.05 : 1.75;
  if (!(cap > 1.1)) cap = asc * 0.95;
  if (!(desc > 0.2)) desc = 0.7;

  // slant: prefer tall letters
  const letters = labelled.filter((g) => /[A-Za-z]/.test(g.ch));
  const tall = letters.filter((g) => ASC.has(g.ch) || /[A-Z]/.test(g.ch) || DESC.has(g.ch));
  const slantSrc = tall.length >= 2 ? tall : letters;
  let slant = median(slantSrc.map((g) => pixelSlant(g.pixels, W)));
  if (!Number.isFinite(slant)) slant = seg.slant || 0;
  slant = Math.max(-0.6, Math.min(0.6, slant));

  // stroke weight = ink area / skeleton length
  let area = 0, len = 0;
  for (const g of letters) {
    const { xh } = rel(g);
    area += g.area / (xh * xh);
    len += skeletonLength(g, W) / xh;
  }
  const weight = len > 0 ? Math.max(0.04, Math.min(0.45, area / len)) : 0.12;

  // width relative to the templates (remove slant contribution first)
  const wr = [];
  for (const g of letters) {
    const tw = templateWidth(g.ch);
    if (tw < 0.5) continue;
    const { xh } = rel(g);
    const wd = Math.max(0.3 * g.w, g.w - 0.5 * Math.abs(slant) * g.h) / xh - weight;
    wr.push(wd / tw);
  }
  const widthScale = Math.max(0.5, Math.min(1.8, median(wr) || 1));

  // spacing between neighbouring letters of the same word, measured along the slant
  const uExt = (g) => {
    const { baseline } = lineInfo.get(g.line) || {};
    let lo = Infinity, hi = -Infinity;
    for (const p of g.pixels) {
      const u = (p % W) - slant * (baseline - ((p / W) | 0));
      if (u < lo) lo = u; if (u > hi) hi = u;
    }
    return [lo, hi];
  };
  const sp = [];
  for (let i = 0; i < glyphs.length - 1; i++) {
    const a = glyphs[i], b = glyphs[i + 1];
    if (a.line !== b.line || !a.ch || !b.ch || a.word !== b.word) continue;
    const d = (uExt(b)[0] - uExt(a)[1]) / lineInfo.get(a.line).xh;
    if (Number.isFinite(d) && d < 1) sp.push(d);
  }
  const spacing = Math.max(-0.3, Math.min(0.8, median(sp) || 0.12));

  // ink colour: median of the darker half of ink pixels
  const { data, gray, mean } = img;
  const inkPx = [];
  for (const g of letters) for (let i = 0; i < g.pixels.length; i += 7) inkPx.push(g.pixels[i]);
  const gmed = median(inkPx.map((p) => gray[p]));
  const dark = inkPx.filter((p) => gray[p] <= gmed);
  const rgb = [0, 1, 2].map((o) => Math.round(median(dark.map((p) => data[p * 4 + o])) || 30));
  // push colour a bit towards saturated ink (photos wash colours out)
  const lum = (rgb[0] + rgb[1] + rgb[2]) / 3;
  const ink = '#' + rgb.map((v) => Math.max(0, Math.min(255, Math.round(lum * 0.6 + (v - lum) * 1.5))).toString(16).padStart(2, '0')).join('');

  // ---- glyph images (alpha masks)
  const samples = [];
  for (const g of labelled) {
    const r = rel(g);
    const pad = 2;
    const x0 = Math.max(0, g.x0 - pad), y0 = Math.max(0, g.y0 - pad);
    const x1 = Math.min(W - 1, g.x1 + pad), y1 = Math.min(seg.H - 1, g.y1 + pad);
    const w = x1 - x0 + 1, h = y1 - y0 + 1;
    const core = new Uint8Array(w * h);
    for (const p of g.pixels) core[((p / W | 0) - y0) * w + (p % W) - x0] = 1;
    let inkLevel = median(Array.from(g.pixels.filter((_, i) => i % 3 === 0), (p) => gray[p]));
    const alpha = new Uint8ClampedArray(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x;
      let near = core[i];
      if (!near) {
        for (let dy = -1; dy <= 1 && !near; dy++) for (let dx = -1; dx <= 1; dx++) {
          const yy = y + dy, xx = x + dx;
          if (yy >= 0 && yy < h && xx >= 0 && xx < w && core[yy * w + xx]) { near = 2; break; }
        }
      }
      if (!near) continue;
      const p = (y0 + y) * W + x0 + x;
      const bg = mean[p];
      let a = (bg - gray[p]) / Math.max(10, bg - inkLevel);
      a = Math.max(0, Math.min(1, a * 1.15));
      if (near === 1) a = Math.max(a, 0.55); else a = Math.min(a, 0.85);
      alpha[i] = Math.round(a * 255);
    }
    samples.push({
      ch: g.ch, alpha, w, h, xhPx: r.xh,
      top: (r.baseline - y0) / r.xh,
      source: 'sample',
    });
  }

  return {
    style: { slant, weight, widthScale, asc, cap, desc, spacing, ink, wobble: 0.35, roundness: 0.5 },
    samples,
  };
}
