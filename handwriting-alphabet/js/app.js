import { segment, measure, mergeGlyphs, splitGlyph } from './vision.js';
import { buildAlphabet, renderSheet, renderText, normalizeSample, UPPER, LOWER } from './synth.js';
import { templateWidth } from './glyphs.js';

const $ = (id) => document.getElementById(id);
const STORE_KEY = 'hand-alphabet-profile-v1';

const state = {
  src: null,        // full-resolution photo canvas
  crop: null,       // {x,y,w,h} in src pixels
  seg: null,        // segmentation result
  sel: -1,          // selected glyph index
  samples: null,
  style: null,
  measuredStyle: null,
  alphabet: null,
  seed: 1,
};

// ------------------------------------------------------------- helpers ---
function show(id) { $(id).hidden = false; $(id).scrollIntoView({ behavior: 'smooth', block: 'start' }); }
function busy(msg) { $('busy-msg').textContent = msg; $('busy').hidden = false; }
function idle() { $('busy').hidden = true; }
function later(fn) { return new Promise((res, rej) => setTimeout(() => { try { res(fn()); } catch (e) { rej(e); } }, 40)); }
function msg(id, text) { const el = $(id); el.hidden = !text; el.textContent = text || ''; }

function canvasFrom(source, w, h, maxSide = 3000) {
  const s = Math.min(1, maxSide / Math.max(w, h));
  const c = document.createElement('canvas');
  c.width = Math.round(w * s); c.height = Math.round(h * s);
  c.getContext('2d').drawImage(source, 0, 0, c.width, c.height);
  return c;
}

async function saveCanvas(canvas, name) {
  const blob = await new Promise((r) => canvas.toBlob(r, 'image/png'));
  const file = new File([blob], name, { type: 'image/png' });
  if (navigator.canShare && navigator.canShare({ files: [file] }) && /Mobi|Android|iPhone|iPad/i.test(navigator.userAgent)) {
    try { await navigator.share({ files: [file], title: name }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

// -------------------------------------------------------------- camera ---
let stream = null;
let facing = 'environment';

async function openCamera() {
  msg('camera-msg', '');
  if (!navigator.mediaDevices?.getUserMedia) {
    msg('camera-msg', window.isSecureContext
      ? 'This browser cannot open the camera directly. Use “Choose photo” — on phones it also offers “Take Photo”.'
      : 'The camera needs a secure (https://) page. Open this app from its GitHub Pages https:// address, or use “Choose photo”.');
    return;
  }
  stopCamera();
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: facing }, width: { ideal: 3840 }, height: { ideal: 2160 } },
      audio: false,
    });
  } catch (e) {
    const denied = e.name === 'NotAllowedError' || e.name === 'SecurityError';
    msg('camera-msg', denied
      ? 'Camera permission was denied. Allow camera access for this site in your browser settings (on iPhone: Settings › Safari › Camera; on Android: tap the lock icon next to the address) and try again — or use “Choose photo”.'
      : `Could not open the camera (${e.name}). You can use “Choose photo” instead.`);
    return;
  }
  const v = $('video');
  v.srcObject = stream;
  $('camera-wrap').hidden = false;
  await v.play().catch(() => {});
}

function stopCamera() {
  if (stream) stream.getTracks().forEach((t) => t.stop());
  stream = null;
  $('camera-wrap').hidden = true;
}

function shoot() {
  const v = $('video');
  if (!v.videoWidth) return;
  const c = canvasFrom(v, v.videoWidth, v.videoHeight);
  stopCamera();
  setPhoto(c);
}

function loadFile(file) {
  if (!file) return;
  const url = URL.createObjectURL(file);
  const img = new Image();
  img.onload = () => {
    setPhoto(canvasFrom(img, img.naturalWidth, img.naturalHeight));
    URL.revokeObjectURL(url);
  };
  img.onerror = () => msg('camera-msg', 'Could not read that image. Try a JPEG or PNG photo.');
  img.src = url;
}

// ---------------------------------------------------------------- crop ---
const crop = { scale: 1, drag: null };

function setPhoto(c) {
  state.src = c;
  state.crop = null;
  drawCrop();
  show('step-crop');
}

function drawCrop() {
  const cv = $('crop-canvas');
  const src = state.src;
  crop.scale = Math.min(1, 1100 / Math.max(src.width, src.height));
  cv.width = Math.round(src.width * crop.scale);
  cv.height = Math.round(src.height * crop.scale);
  cv.style.maxHeight = '60vh';
  cv.style.width = 'auto';
  cv.style.maxWidth = '100%';
  cv.style.margin = '0 auto';
  const ctx = cv.getContext('2d');
  ctx.drawImage(src, 0, 0, cv.width, cv.height);
  const r = crop.drag || (state.crop && {
    x: state.crop.x * crop.scale, y: state.crop.y * crop.scale, w: state.crop.w * crop.scale, h: state.crop.h * crop.scale,
  });
  if (r) {
    const n = norm(r);
    ctx.fillStyle = 'rgba(15,23,42,.55)';
    ctx.fillRect(0, 0, cv.width, n.y);
    ctx.fillRect(0, n.y + n.h, cv.width, cv.height - n.y - n.h);
    ctx.fillRect(0, n.y, n.x, n.h);
    ctx.fillRect(n.x + n.w, n.y, cv.width - n.x - n.w, n.h);
    ctx.strokeStyle = '#facc15';
    ctx.lineWidth = Math.max(2, cv.width / 300);
    ctx.strokeRect(n.x, n.y, n.w, n.h);
  }
}
const norm = (r) => ({ x: Math.min(r.x, r.x + r.w), y: Math.min(r.y, r.y + r.h), w: Math.abs(r.w), h: Math.abs(r.h) });

function cropPoint(e) {
  const cv = $('crop-canvas');
  const b = cv.getBoundingClientRect();
  return [(e.clientX - b.left) * (cv.width / b.width), (e.clientY - b.top) * (cv.height / b.height)];
}

function initCrop() {
  const cv = $('crop-canvas');
  cv.addEventListener('pointerdown', (e) => {
    cv.setPointerCapture(e.pointerId);
    const [x, y] = cropPoint(e);
    crop.drag = { x, y, w: 0, h: 0 };
  });
  cv.addEventListener('pointermove', (e) => {
    if (!crop.drag) return;
    const [x, y] = cropPoint(e);
    crop.drag.w = x - crop.drag.x; crop.drag.h = y - crop.drag.y;
    drawCrop();
  });
  const end = () => {
    if (!crop.drag) return;
    const n = norm(crop.drag);
    crop.drag = null;
    if (n.w > 20 && n.h > 10) {
      const s = crop.scale;
      state.crop = {
        x: Math.max(0, Math.round(n.x / s)), y: Math.max(0, Math.round(n.y / s)),
        w: Math.min(state.src.width, Math.round(n.w / s)), h: Math.min(state.src.height, Math.round(n.h / s)),
      };
    }
    drawCrop();
  };
  cv.addEventListener('pointerup', end);
  cv.addEventListener('pointercancel', end);
  $('btn-crop-reset').onclick = () => { state.crop = null; drawCrop(); };
  $('btn-rotate').onclick = () => {
    const s = state.src;
    const c = document.createElement('canvas');
    c.width = s.height; c.height = s.width;
    const ctx = c.getContext('2d');
    ctx.translate(c.width, 0); ctx.rotate(Math.PI / 2); ctx.drawImage(s, 0, 0);
    setPhoto(c);
  };
  $('sens').oninput = () => { $('sens-out').textContent = $('sens').value; };
}

function workCanvas() {
  const src = state.src;
  const r = state.crop || { x: 0, y: 0, w: src.width, h: src.height };
  const s = Math.min(2, 2400 / Math.max(r.w, r.h));
  const c = document.createElement('canvas');
  c.width = Math.round(r.w * s); c.height = Math.round(r.h * s);
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, r.x, r.y, r.w, r.h, 0, 0, c.width, c.height);
  return c;
}

async function analyze() {
  const text = $('sentence').value.trim();
  if (!text) { msg('analyze-msg', 'Please type the sentence you wrote so each letter can be identified.'); return; }
  msg('analyze-msg', '');
  busy('Finding your letters…');
  try {
    const seg = await later(() => segment(workCanvas(), text, +$('sens').value / 100));
    state.seg = seg;
    state.sel = -1;
    const letters = [...text.replace(/\s+/g, '')].length;
    const found = seg.glyphs.length;
    if (!found) { msg('analyze-msg', 'No writing was found. Try cropping tighter or raising the sensitivity.'); return; }
    drawReview();
    show('step-review');
    if (found !== letters) msg('analyze-msg', `Found ${found} marks for ${letters} characters — please check the boxes in step 3.`);
  } catch (e) {
    console.error(e);
    msg('analyze-msg', 'Something went wrong while analysing: ' + e.message);
  } finally { idle(); }
}

// -------------------------------------------------------------- review ---
const review = { scale: 1 };

function drawReview() {
  const { seg } = state;
  const cv = $('review-canvas');
  review.scale = Math.min(1, 1400 / seg.canvas.width);
  cv.width = Math.round(seg.canvas.width * review.scale);
  cv.height = Math.round(seg.canvas.height * review.scale);
  const ctx = cv.getContext('2d');
  ctx.drawImage(seg.canvas, 0, 0, cv.width, cv.height);
  ctx.fillStyle = 'rgba(255,255,255,.35)';
  ctx.fillRect(0, 0, cv.width, cv.height);
  const s = review.scale;
  const fs = Math.max(12, Math.round(seg.hMed * s * 0.45));
  ctx.font = `700 ${fs}px system-ui, sans-serif`;
  seg.glyphs.forEach((g, i) => {
    const sel = i === state.sel;
    const hue = (i * 47) % 360;
    ctx.strokeStyle = sel ? '#4f46e5' : g.ch ? `hsl(${hue} 80% 42%)` : '#94a3b8';
    ctx.lineWidth = sel ? 4 : 2;
    ctx.strokeRect(g.x0 * s, g.y0 * s, g.w * s, g.h * s);
    if (g.ch) {
      ctx.fillStyle = sel ? '#4f46e5' : `hsl(${hue} 80% 35%)`;
      ctx.fillText(g.ch, g.x0 * s, Math.max(fs, g.y0 * s - 4));
    }
  });
  drawStrip();
  const ed = $('editor');
  ed.hidden = state.sel < 0;
  if (state.sel >= 0) $('ed-label').value = seg.glyphs[state.sel].ch;
}

function drawStrip() {
  const { seg } = state;
  const strip = $('strip');
  strip.innerHTML = '';
  seg.glyphs.forEach((g, i) => {
    const d = document.createElement('div');
    d.className = 'g' + (i === state.sel ? ' sel' : '') + (g.ch ? '' : ' off');
    const c = document.createElement('canvas');
    const pad = 3;
    c.width = g.w + pad * 2; c.height = g.h + pad * 2;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
    const id = ctx.getImageData(0, 0, c.width, c.height);
    for (const p of g.pixels) {
      const x = (p % seg.W) - g.x0 + pad, y = ((p / seg.W) | 0) - g.y0 + pad;
      const k = (y * c.width + x) * 4;
      id.data[k] = id.data[k + 1] = id.data[k + 2] = 20;
    }
    ctx.putImageData(id, 0, 0);
    const span = document.createElement('span');
    span.textContent = g.ch || '–';
    d.append(c, span);
    d.onclick = () => select(i);
    strip.appendChild(d);
    if (i === state.sel) requestAnimationFrame(() => d.scrollIntoView({ block: 'nearest', inline: 'center' }));
  });
}

function select(i) {
  state.sel = Math.max(-1, Math.min(state.seg.glyphs.length - 1, i));
  drawReview();
}

function initReview() {
  const cv = $('review-canvas');
  cv.addEventListener('click', (e) => {
    const b = cv.getBoundingClientRect();
    const x = ((e.clientX - b.left) * (cv.width / b.width)) / review.scale;
    const y = ((e.clientY - b.top) * (cv.height / b.height)) / review.scale;
    let best = -1, bd = Infinity;
    state.seg.glyphs.forEach((g, i) => {
      const dx = Math.max(g.x0 - x, 0, x - g.x1), dy = Math.max(g.y0 - y, 0, y - g.y1);
      const d = Math.hypot(dx, dy) + (g.w * g.h) * 1e-6;
      if (d < bd) { bd = d; best = i; }
    });
    if (bd < state.seg.hMed * 0.5) select(best);
  });
  $('ed-prev').onclick = () => select(state.sel - 1);
  $('ed-next').onclick = () => select(state.sel + 1);
  $('ed-label').oninput = () => {
    const g = state.seg.glyphs[state.sel];
    if (!g) return;
    g.ch = [...$('ed-label').value.trim()].slice(-1).join('');
    const keep = $('ed-label').value;
    drawReview();
    $('ed-label').value = keep;
  };
  $('ed-merge').onclick = () => {
    const gl = state.seg.glyphs, i = state.sel;
    if (i < 0 || i >= gl.length - 1) return;
    gl.splice(i, 2, mergeGlyphs(gl[i], gl[i + 1], state.seg.W));
    drawReview();
  };
  $('ed-split').onclick = () => {
    const gl = state.seg.glyphs, i = state.sel;
    if (i < 0) return;
    const parts = splitGlyph(gl[i], [1, 1], state.seg.W, state.seg.slant);
    if (parts.length < 2) return;
    parts[0].ch = gl[i].ch; parts[1].ch = '';
    gl.splice(i, 1, ...parts);
    drawReview();
  };
  $('ed-delete').onclick = () => {
    const g = state.seg.glyphs[state.sel];
    if (!g) return;
    g.ch = '';
    select(state.sel + 1 < state.seg.glyphs.length ? state.sel + 1 : state.sel);
  };
}

// -------------------------------------------------------------- result ---
async function generate() {
  busy('Learning your style…');
  try {
    const m = await later(() => measure(state.seg));
    if (!m.samples.some((s) => /[A-Za-z]/.test(s.ch))) {
      alert('No labelled letters yet — give at least a few boxes a letter.');
      return;
    }
    state.samples = m.samples.map((s) => normalizeSample(s));
    state.measuredStyle = { ...m.style };
    state.style = { ...m.style };
    await later(rebuild);
    syncStyleInputs();
    show('step-result');
  } catch (e) {
    console.error(e);
    alert('Could not build the alphabet: ' + e.message);
  } finally { idle(); }
}

function rebuild() {
  state.alphabet = buildAlphabet(state.samples, state.style, { useDerived: $('use-derived').checked });
  renderSheet($('sheet'), state.alphabet, state.style);
  const count = { sample: 0, derived: 0, generated: 0 };
  for (const ch of [...UPPER, ...LOWER]) { const e = state.alphabet.get(ch); if (e) count[e.source]++; }
  $('result-summary').textContent =
    `${count.sample} letters came straight from your photo, ${count.derived} were transformed from your own strokes, and ${count.generated} were generated to match your slant, weight and proportions.`;
  renderPlayground();
}

function renderPlayground() {
  if (!state.alphabet) return;
  renderText($('pg-canvas'), $('playground').value, state.alphabet, state.style, {
    size: +$('pg-size').value, ruled: $('pg-ruled').checked, seed: state.seed, width: 1200,
  });
}

function fmt(k, v) {
  if (k === 'slant') return `${Math.round(Math.atan(v) * 180 / Math.PI)}°`;
  return (+v).toFixed(2);
}

function syncStyleInputs() {
  document.querySelectorAll('[data-style]').forEach((inp) => {
    const k = inp.dataset.style;
    inp.value = state.style[k];
    document.querySelector(`output[data-for="${k}"]`).textContent = fmt(k, state.style[k]);
  });
  $('ink').value = state.style.ink;
}

let raf = 0;
function scheduleRebuild() {
  cancelAnimationFrame(raf);
  raf = requestAnimationFrame(rebuild);
}

function initResult() {
  document.querySelectorAll('[data-style]').forEach((inp) => {
    inp.addEventListener('input', () => {
      const k = inp.dataset.style;
      state.style[k] = +inp.value;
      document.querySelector(`output[data-for="${k}"]`).textContent = fmt(k, inp.value);
      scheduleRebuild();
    });
  });
  $('ink').oninput = () => { state.style.ink = $('ink').value; scheduleRebuild(); };
  $('use-derived').onchange = scheduleRebuild;
  $('btn-reset-style').onclick = () => { state.style = { ...state.measuredStyle }; syncStyleInputs(); scheduleRebuild(); };
  $('playground').oninput = renderPlayground;
  $('pg-size').oninput = renderPlayground;
  $('pg-ruled').onchange = renderPlayground;
  $('pg-shuffle').onclick = () => { state.seed++; renderPlayground(); };
  $('btn-dl-sheet').onclick = () => saveCanvas($('sheet'), 'my-handwriting-alphabet.png');
  $('btn-dl-text').onclick = () => saveCanvas($('pg-canvas'), 'my-handwriting.png');
  $('btn-save').onclick = saveProfile;
  $('btn-restart').onclick = () => {
    ['step-crop', 'step-review', 'step-result'].forEach((id) => ($(id).hidden = true));
    state.seg = null; state.alphabet = null;
    show('step-capture');
  };
}

// ---------------------------------------------------------- persistence ---
const toB64 = (u8) => {
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(s);
};
const fromB64 = (b) => Uint8ClampedArray.from(atob(b), (c) => c.charCodeAt(0));

function saveProfile() {
  try {
    const data = {
      style: state.style, measuredStyle: state.measuredStyle,
      samples: state.samples.map((s) => ({ ch: s.ch, w: s.w, h: s.h, xhPx: s.xhPx, top: s.top, alpha: toB64(s.alpha) })),
    };
    localStorage.setItem(STORE_KEY, JSON.stringify(data));
    $('btn-save').textContent = '✓ Saved';
    setTimeout(() => ($('btn-save').textContent = '💾 Save on this device'), 1800);
  } catch (e) {
    alert('Could not save (storage full or private browsing?): ' + e.message);
  }
}

function loadProfile() {
  const raw = localStorage.getItem(STORE_KEY);
  if (!raw) return;
  const d = JSON.parse(raw);
  state.samples = d.samples.map((s) => ({ ...s, alpha: fromB64(s.alpha), source: 'sample' }));
  state.style = d.style;
  state.measuredStyle = d.measuredStyle || { ...d.style };
  rebuild();
  syncStyleInputs();
  show('step-result');
}

// ---------------------------------------------------------------- init ---
function init() {
  $('btn-camera').onclick = openCamera;
  $('btn-shoot').onclick = shoot;
  $('btn-cam-cancel').onclick = stopCamera;
  $('btn-flip').onclick = () => { facing = facing === 'environment' ? 'user' : 'environment'; openCamera(); };
  $('file-input').onchange = (e) => { loadFile(e.target.files[0]); e.target.value = ''; };
  $('btn-analyze').onclick = analyze;
  $('btn-generate').onclick = generate;
  $('btn-load-saved').onclick = loadProfile;
  $('saved-row').hidden = !localStorage.getItem(STORE_KEY);
  initCrop();
  initReview();
  initResult();
  // exposed for automated testing / debugging
  window.__hand = { state, setPhoto, analyze, generate, templateWidth };
}

init();
