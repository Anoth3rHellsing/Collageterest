import { FORMAT_GROUPS, resolveSize, describeSize, pdfPageSize, findFormat } from './lib/formats.js';
import { LAYOUTS } from './lib/layouts.js';
import { analyzeCollection, aggregatePalette } from './lib/recommend.js';
import { planCollage, drawCollage, hitTest, DEFAULT_SETTINGS } from './lib/render.js';
import { decodeImage, analyzeBitmap, nextFrame } from './lib/analysis.js';
import { buildPdf, buildTokens, buildMarkdownReport, buildHtmlReport } from './lib/exporters.js';
import { seedFromCells, defaultEntry, entryFromRect, frameRect, cropOf } from './lib/freeform.js';
import { removeBackground, applyMask } from './lib/cutout.js';
import { segment } from './lib/segment.js';
import { parseRanges, formatRanges, inRanges, spanOf, clampRanges, stepRanges, missingIn, chunkRanges, countChunks } from './lib/ranges.js';
import { NEWS, newsSince } from './lib/news.js';
import { createEditor } from './editor.js';

const api = window.api;
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

// ---------------------------------------------------------------- estado
const state = {
  items: [],
  sources: [],
  settings: loadSettings(),
  zoom: 0, // 0 = ajustar
  activeId: null,
  hoverRecIds: null,
  plan: null,
  result: { summary: {}, recs: [] },
  projectPath: null,
  dirty: false,
  order: 0,
  busy: false,
  free: null, // posiciones del modo «A mano»: { [itemId]: entrada libre }
  composed: new Set(), // tramos que se han visto en «A mano»: su colocación se respeta al exportar series
  cropping: null, // id de la imagen que se está recortando
  range: null, // tramo de pines en uso: { sourceId, ranges, size }
  job: null, // tarea larga en curso: { cancelled, finished }
};
let editor = null;

function loadSettings() {
  try {
    const raw = JSON.parse(localStorage.getItem('collageterest.settings') || '{}');
    return { ...DEFAULT_SETTINGS, ...raw, title: '', subtitle: '', heroId: null };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}
function persistSettings() {
  try {
    const rest = { ...state.settings };
    delete rest.title;
    delete rest.subtitle;
    delete rest.heroId;
    localStorage.setItem('collageterest.settings', JSON.stringify(rest));
  } catch {
    /* almacenamiento no disponible */
  }
}

// ---------------------------------------------------------------- utilidades UI
let toastTimer;
function toast(msg, type = 'info', ms = 3200) {
  const el = $('#toast');
  el.textContent = msg;
  el.className = `toast show ${type}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.className = 'toast'), ms);
}
function status(text) {
  $('#statusText').textContent = text;
}
function progress(loaded, total) {
  const bar = $('#progress');
  if (!total || loaded >= total) {
    bar.hidden = true;
    return;
  }
  bar.hidden = false;
  $('#progressBar').style.width = `${Math.round((loaded / total) * 100)}%`;
}
function markDirty() {
  state.dirty = true;
  updateProjectName();
}
function updateProjectName() {
  const base = state.projectPath ? state.projectPath.split(/[\\/]/).pop() : state.settings.title || 'Proyecto sin título';
  $('#projectName').textContent = `${base}${state.dirty ? ' •' : ''}`;
  api?.setUnsaved?.(state.dirty && state.items.length > 0);
}
const errMsg = (err) => String(err?.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

// ---------------------------------------------------------------- render programado
let renderQueued = false;
let analysisTimer = null;
function scheduleRender({ analysis = true } = {}) {
  if (!renderQueued) {
    renderQueued = true;
    requestAnimationFrame(() => {
      renderQueued = false;
      renderPreview();
    });
  }
  if (analysis) {
    clearTimeout(analysisTimer);
    analysisTimer = setTimeout(runAnalysis, 250);
  }
}

function selectedItems() {
  return state.items.filter((it) => it.selected && it.status === 'ready');
}

function currentSize() {
  return resolveSize(state.settings);
}

function currentPalette() {
  return state.result.summary.palette?.length ? state.result.summary.palette : aggregatePalette(selectedItems(), 8);
}

function renderPreview() {
  const size = currentSize();
  const items = selectedItems();
  $('#sizeLabel').textContent = describeSize(size);
  $('#sizeReadout').textContent = `${describeSize(size)}${size.clamped ? ' (limitado al máximo del lienzo)' : ''}`;
  const wrap = $('#canvasWrap');
  const canvas = $('#preview');
  $('#emptyState').hidden = state.items.length > 0;
  $('#canvasStage').hidden = state.items.length === 0;
  if (!state.items.length) {
    state.plan = null;
    $('#layoutLabel').hidden = true;
    editor?.update();
    updateItemTools();
    return;
  }
  if (items.some((it) => !it.bitmap || (it.edit?.cutout && !it.cutBitmap && !cutting.has(it.id)))) ensureBitmaps();
  if (state.settings.layout === 'free') {
    ensureFreeEntries(items, size);
    if (state.range && !state.job) state.composed.add(composedKey(state.range.sourceId, state.range.ranges));
  }
  const plan = planCollage(items, state.settings, size, currentPalette(), state.free);
  state.plan = plan;
  const label = LAYOUTS.find((l) => l.id === plan.layoutId)?.label || plan.layoutId;
  $('#layoutLabel').hidden = false;
  $('#layoutLabel').textContent = state.settings.layout === 'auto' ? `Auto → ${label}` : label;
  $('#layoutLabel').title = plan.autoReason || '';

  const availW = wrap.clientWidth - 56;
  const availH = wrap.clientHeight - 56;
  const fit = Math.min(availW / size.width, availH / size.height);
  const scale = state.zoom ? state.zoom : fit;
  $('#zoomLabel').textContent = state.zoom ? `${Math.round(scale * 100)} %` : `Ajustar (${Math.round(fit * 100)} %)`;
  const cssW = Math.max(1, Math.round(size.width * scale));
  const cssH = Math.max(1, Math.round(size.height * scale));
  const dpr = window.devicePixelRatio || 1;
  canvas.style.width = `${cssW}px`;
  canvas.style.height = `${cssH}px`;
  canvas.width = Math.round(cssW * dpr);
  canvas.height = Math.round(cssH * dpr);
  const ctx = canvas.getContext('2d');
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.scale(canvas.width / size.width, canvas.height / size.height);
  ctx.imageSmoothingQuality = 'high';
  drawCollage(ctx, plan, state.settings, { flaggedIds: state.hoverRecIds });
  editor?.drawCropGhost(ctx);
  state.previewScale = canvas.width / size.width / dpr;
  editor?.update();
  updateItemTools();
}

// ---------------------------------------------------------------- modo «A mano»
/** Pasa a edición libre partiendo de las posiciones de una maqueta (por defecto, la actual). */
function enterFree(fromLayout) {
  const size = currentSize();
  let plan = state.plan;
  if (fromLayout || !plan || plan.layoutId === 'free') {
    plan = planCollage(selectedItems(), { ...state.settings, layout: fromLayout || 'auto' }, size, currentPalette());
  }
  // se conservan las posiciones de las imágenes que no están ahora en el lienzo (otros tramos)
  state.free = { ...state.free, ...seedFromCells(plan.cells, size.width, size.height) };
  state.settings.layout = 'free';
  persistSettings();
  markDirty();
  syncDesignPanel();
  state.plan = planCollage(selectedItems(), state.settings, size, currentPalette(), state.free);
  if (!fromLayout) toast('Modo «A mano»: arrastra, escala, gira y recorta cada imagen. Ctrl/Cmd+Z deshace.', 'info', 4500);
  scheduleRender({ analysis: false });
}

const composedKey = (sourceId, ranges) => `${sourceId}:${formatRanges(ranges)}`;

/** reseed: recompone todas en vez de respetar las que ya tenían sitio. */
function ensureFreeEntries(items, size, { reseed = false } = {}) {
  const missing = items.filter((it) => !state.free?.[it.id]).length;
  // casi todas son nuevas (p. ej. otro tramo): se parte de una composición automática, sin mover las ya colocadas
  if (items.length && (reseed || missing > items.length - missing)) {
    const plan = planCollage(items, { ...state.settings, layout: 'auto' }, size, currentPalette());
    const seeded = seedFromCells(plan.cells, size.width, size.height);
    state.free = reseed ? { ...state.free, ...seeded } : { ...seeded, ...state.free };
  }
  state.free = state.free || {};
  let maxZ = Object.values(state.free).reduce((m, e) => Math.max(m, e.z || 0), 0);
  items.forEach((it, i) => {
    if (!state.free[it.id]) state.free[it.id] = defaultEntry(it, size.width, size.height, i, ++maxZ);
  });
}

function selectItem(id) {
  if (state.cropping && state.cropping !== id) editor?.finishCrop();
  state.activeId = id;
  if (id) {
    renderLibrary();
    $(`.thumb[data-id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'nearest' });
  }
  scheduleRender({ analysis: false });
}

// --- quitar fondo ---
// edit.cutMode: 'ai' (segmentación) o 'flat' (fondo liso; también los proyectos de versiones anteriores)
const cutting = new Set(); // imágenes que la IA está procesando
const cutMode = (item) => item.edit?.cutMode || 'flat';
const cutLevel = (item) => (cutMode(item) === 'ai' ? item.edit?.cutKeep ?? 50 : item.edit?.cutTol ?? 38);
const cutKey = (item) => `${cutMode(item)}:${cutLevel(item)}`;

/** Máscara de la IA: de memoria, del proyecto guardado o calculada ahora. */
async function ensureAiMask(item) {
  if (item.aiMask) return item.aiMask;
  if (item.maskUrl) {
    try {
      item.aiMask = await decodeMask(item.maskUrl);
      return item.aiMask;
    } catch {
      item.maskUrl = null;
    }
  }
  const mask = await segment(item.bitmap);
  if (mask.peak < 0.3) throw new Error('La IA no distingue un objeto principal en esta imagen.');
  item.aiMask = mask;
  return mask;
}

async function ensureCutBitmap(item) {
  if (!item.bitmap) return item.cutInfo;
  const key = cutKey(item);
  if (item.cutBitmap && item.cutUsed === key) return item.cutInfo;
  const ai = cutMode(item) === 'ai' ? await ensureAiMask(item) : null;
  if (!item.bitmap) return item.cutInfo;
  const c = new OffscreenCanvas(item.w, item.h);
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(item.bitmap, 0, 0);
  const img = g.getImageData(0, 0, item.w, item.h);
  const res = ai
    ? applyMask(img.data, item.w, item.h, ai.data, ai.w, ai.h, cutLevel(item))
    : removeBackground(img.data, item.w, item.h, { tolerance: cutLevel(item) });
  const bitmap = await createImageBitmap(new ImageData(res.data, item.w, item.h));
  item.cutBitmap?.close?.();
  item.cutBitmap = bitmap;
  item.cutUsed = key;
  item.cutInfo = { removed: res.removed, bbox: res.bbox };
  return item.cutInfo;
}

/** Cambia el recorte manteniendo la escala y la posición de la imagen en modo libre. */
function setCrop(item, crop) {
  const old = cropOf(item);
  const entry = state.free?.[item.id];
  if (state.settings.layout === 'free' && entry) {
    const size = currentSize();
    const r = frameRect(entry, size.width, size.height);
    const k = r.w / (old.w * item.w);
    const w = crop.w * item.w * k;
    const h = crop.h * item.h * k;
    state.free[item.id] = entryFromRect({ x: r.x + r.w / 2 - w / 2, y: r.y + r.h / 2 - h / 2, w, h, rotation: r.rotation }, size.width, size.height, entry.z);
  }
  item.edit.crop = { x: crop.x, y: crop.y, w: crop.w, h: crop.h };
}

const sameCrop = (a, b) => !!a && !!b && ['x', 'y', 'w', 'h'].every((k) => Math.abs(a[k] - b[k]) < 1e-4);

/** Ajusta el recorte a la silueta, dentro del recorte que ya tuviera la imagen. */
function trimToSilhouette(item, bbox) {
  const e = item.edit;
  // si el usuario ha recortado a mano después de quitar el fondo, se respeta
  if (e.autoCrop && !sameCrop(cropOf(item), e.autoCrop)) return;
  if (!e.autoCrop) e.cropBefore = { ...cropOf(item) };
  const base = e.cropBefore;
  const m = 0.01;
  const x0 = Math.max(base.x, bbox.x / item.w - m);
  const y0 = Math.max(base.y, bbox.y / item.h - m);
  const x1 = Math.min(base.x + base.w, (bbox.x + bbox.w) / item.w + m);
  const y1 = Math.min(base.y + base.h, (bbox.y + bbox.h) / item.h + m);
  const crop = x1 - x0 > 0.01 && y1 - y0 > 0.01 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : base;
  setCrop(item, crop);
  e.autoCrop = { ...item.edit.crop };
}

/** Recalcula la imagen sin fondo con los ajustes actuales. Devuelve false si no hay nada que quitar o falla. */
async function applyCutout(item, report = toast) {
  const e = item.edit;
  const ai = cutMode(item) === 'ai';
  if (ai && !item.aiMask && !item.maskUrl) {
    cutting.add(item.id);
    status('La IA está separando el objeto del fondo…');
    updateItemTools();
  } else status('Quitando el fondo…');
  await nextFrame();
  try {
    const info = await ensureCutBitmap(item);
    // mientras trabajaba, la imagen pudo borrarse o su edición deshacerse
    if (!info || !state.items.includes(item) || item.edit !== e) {
      status('Listo.');
      return false;
    }
    if (info.removed < 0.01) {
      status('Listo.');
      report(ai ? 'La IA no ha encontrado un fondo que quitar en esta imagen.' : 'No hay un fondo liso alrededor de esta imagen. Prueba con el modo IA.', 'error', 5000);
      return false;
    }
    e.cutout = true;
    trimToSilhouette(item, info.bbox);
    status(`Fondo quitado (${Math.round(info.removed * 100)} % de la imagen). Usa el control deslizante si sobra o falta.`);
    return true;
  } catch (err) {
    status('No se pudo quitar el fondo.');
    report(errMsg(err), 'error', 6000);
    return false;
  } finally {
    cutting.delete(item.id);
    updateItemTools();
  }
}

function restoreBackground(item) {
  const e = item.edit;
  e.cutout = false;
  if (e.autoCrop && sameCrop(cropOf(item), e.autoCrop)) setCrop(item, e.cropBefore);
  delete e.autoCrop;
  delete e.cropBefore;
}

const allCut = (items) => items.length > 0 && items.every((it) => it.edit?.cutout);

/** Quita el fondo a todas las imágenes del collage, o lo restaura si ya lo tienen todas quitado. Se deshace de una vez. */
async function cutoutAll() {
  const items = selectedItems();
  if (!items.length || cutting.size) return;
  if (state.cropping) editor?.finishCrop();
  if (allCut(items)) {
    items.forEach(restoreBackground);
    status('Fondos restaurados.');
    return commitEdit();
  }
  const pending = items.filter((it) => !it.edit?.cutout);
  await runJob('Quitar el fondo a todas', async (job) => {
    let done = 0;
    let lastError = '';
    for (const [i, item] of pending.entries()) {
      job.update(`Imagen ${i + 1} de ${pending.length}`, i, pending.length);
      await ensureAllBitmaps();
      if (job.cancelled) break;
      if (!item.bitmap) continue;
      item.edit = item.edit || {};
      item.edit.cutMode = item.edit.cutMode || 'ai';
      if (await applyCutout(item, (msg) => (lastError = msg))) done++;
      scheduleRender({ analysis: false });
    }
    if (done) commitEdit();
    if (!done && !job.cancelled) throw new Error(lastError || 'No se pudo quitar el fondo.');
    status(`Fondo quitado en ${done} de ${pending.length} imágenes.`);
    if (job.cancelled) return `Cancelado. Fondo quitado en ${done} de ${pending.length} imágenes.`;
    return done === pending.length ? null : `Fondo quitado en ${done} de ${pending.length} imágenes. En el resto la IA no distingue un objeto principal.`;
  });
}

async function toggleCutout(id) {
  const item = state.items.find((it) => it.id === id);
  if (!item?.bitmap || cutting.has(id)) return;
  item.edit = item.edit || {};
  const e = item.edit;
  if (e.cutout) {
    restoreBackground(item);
    status('Fondo restaurado.');
    commitEdit();
    return;
  }
  e.cutMode = e.cutMode || 'ai';
  if (await applyCutout(item)) commitEdit();
}

async function setCutMode(item, mode) {
  if (!item?.edit?.cutout || cutting.has(item.id) || cutMode(item) === mode) return updateItemTools();
  const previous = item.edit.cutMode;
  item.edit.cutMode = mode;
  if (await applyCutout(item)) return commitEdit();
  if (item.edit) item.edit.cutMode = previous;
  await ensureCutBitmaps();
  updateItemTools();
}

async function ensureCutBitmaps() {
  const pending = state.items.filter((it) => it.selected && it.edit?.cutout && it.bitmap && !cutting.has(it.id) && (!it.cutBitmap || it.cutUsed !== cutKey(it)));
  for (const it of pending) {
    try {
      await ensureCutBitmap(it);
    } catch (err) {
      it.edit.cutout = false;
      toast(`No se pudo quitar el fondo de «${it.title || it.fileName || 'una imagen'}»: ${errMsg(err)}`, 'error', 6000);
    }
  }
  if (pending.length) scheduleRender({ analysis: false });
}

/** La máscara viaja en el proyecto como PNG en grises: al abrirlo no hay que volver a ejecutar la IA. */
async function encodeMask({ data, w, h }) {
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let p = 0; p < w * h; p++) {
    rgba[p * 4] = rgba[p * 4 + 1] = rgba[p * 4 + 2] = data[p];
    rgba[p * 4 + 3] = 255;
  }
  const c = new OffscreenCanvas(w, h);
  c.getContext('2d').putImageData(new ImageData(rgba, w, h), 0, 0);
  return blobToDataUrl(await c.convertToBlob({ type: 'image/png' }));
}

async function decodeMask(url) {
  const bmp = await createImageBitmap(await (await fetch(url)).blob());
  const c = new OffscreenCanvas(bmp.width, bmp.height);
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(bmp, 0, 0);
  const { data } = g.getImageData(0, 0, bmp.width, bmp.height);
  const mask = new Uint8Array(bmp.width * bmp.height);
  for (let p = 0; p < mask.length; p++) mask[p] = data[p * 4];
  return { data: mask, w: bmp.width, h: bmp.height };
}

const blobToDataUrl = (blob) =>
  new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(fr.result);
    fr.onerror = () => reject(fr.error);
    fr.readAsDataURL(blob);
  });

// --- barra de herramientas de la imagen seleccionada ---
function updateItemTools() {
  const it = state.activeId && state.items.find((x) => x.id === state.activeId && x.selected);
  $('#itemTools').hidden = !it;
  const inCollage = selectedItems();
  $('#cutoutAll').hidden = !state.items.length;
  $('#cutoutAll').disabled = !inCollage.length || cutting.size > 0;
  $('#cutoutAll').textContent = allCut(inCollage) ? 'Restaurar el fondo a todas' : 'Quitar el fondo a todas';
  $('#undoBtn').disabled = hist.idx <= 0;
  $('#redoBtn').disabled = hist.idx >= hist.stack.length - 1;
  if (!it) return;
  $('[data-tool="crop"]').classList.toggle('on', state.cropping === it.id);
  $('[data-tool="crop"]').textContent = state.cropping === it.id ? 'Terminar recorte' : 'Recortar';
  $('[data-tool="cutout"]').classList.toggle('on', !!it.edit?.cutout);
  const busy = cutting.has(it.id);
  $('[data-tool="cutout"]').disabled = busy;
  $('[data-tool="cutout"]').textContent = busy ? 'Quitando fondo…' : it.edit?.cutout ? 'Restaurar fondo' : 'Quitar fondo';
  $('#tolWrap').hidden = !it.edit?.cutout || busy;
  const ai = cutMode(it) === 'ai';
  $('#cutMode').value = cutMode(it);
  $('#cutTolLabel').textContent = ai ? 'Conservar' : 'Tolerancia';
  $('#cutTolLabel').title = ai ? 'Más alto conserva más zonas dudosas; más bajo recorta más ceñido' : 'Más alto quita más fondo';
  $('#cutTol').min = 5;
  $('#cutTol').max = ai ? 95 : 110;
  $('#cutTol').value = cutLevel(it);
  $('[data-tool="flip"]').classList.toggle('on', !!it.edit?.flip);
}

function setupItemTools() {
  $$('[data-tool]').forEach((b) => b.addEventListener('click', () => editor.run(b.dataset.tool)));
  let tolTimer;
  $('#cutTol').addEventListener('input', (e) => {
    const it = state.items.find((x) => x.id === state.activeId);
    if (!it?.edit?.cutout) return;
    it.edit[cutMode(it) === 'ai' ? 'cutKeep' : 'cutTol'] = Number(e.target.value);
    clearTimeout(tolTimer);
    tolTimer = setTimeout(async () => {
      const info = await ensureCutBitmap(it).catch(() => null);
      if (!info || !it.edit?.cutout) return;
      trimToSilhouette(it, info.bbox);
      commitEdit();
    }, 150);
  });
  $('#cutMode').addEventListener('change', (e) => setCutMode(state.items.find((x) => x.id === state.activeId), e.target.value));
  $('#undoBtn').onclick = undo;
  $('#redoBtn').onclick = redo;
}

// --- deshacer / rehacer ---
const hist = { stack: [], idx: -1 };
const clone = (v) => (v == null ? v : JSON.parse(JSON.stringify(v)));

function snapshot() {
  const edits = {};
  const selected = {};
  const out = {};
  for (const it of state.items) {
    edits[it.id] = clone(it.edit) || null;
    selected[it.id] = it.selected;
    out[it.id] = it.out;
  }
  // JSON no admite Infinity (tramos abiertos): los tramos no se modifican, basta con la referencia
  return { layout: state.settings.layout, free: clone(state.free), edits, selected, out, range: state.range };
}

function commitHistory() {
  hist.stack = hist.stack.slice(0, hist.idx + 1);
  hist.stack.push(snapshot());
  if (hist.stack.length > 120) hist.stack.shift();
  hist.idx = hist.stack.length - 1;
  updateItemTools();
}

function resetHistory() {
  hist.stack = [];
  hist.idx = -1;
  commitHistory();
}

function applySnapshot(snap) {
  state.settings.layout = snap.layout;
  state.free = clone(snap.free);
  for (const it of state.items) {
    if (it.id in snap.edits) it.edit = clone(snap.edits[it.id]) || undefined;
    if (it.id in snap.selected) it.selected = snap.selected[it.id];
    if (it.id in snap.out) it.out = snap.out[it.id];
  }
  setRange(snap.range);
  state.cropping = null;
  persistSettings();
  markDirty();
  syncDesignPanel();
  renderLibrary();
  ensureCutBitmaps();
  scheduleRender();
}

function undo() {
  if (hist.idx <= 0) return toast('Nada que deshacer.');
  hist.idx--;
  applySnapshot(hist.stack[hist.idx]);
}
function redo() {
  if (hist.idx >= hist.stack.length - 1) return toast('Nada que rehacer.');
  hist.idx++;
  applySnapshot(hist.stack[hist.idx]);
}

/** Cambio hecho desde el editor: se guarda en el historial y se recalcula. */
function commitEdit() {
  markDirty();
  commitHistory();
  renderLibrary();
  scheduleRender();
}

// ---------------------------------------------------------------- análisis y recomendaciones
function runAnalysis() {
  const size = currentSize();
  const cellSizes = new Map();
  if (state.plan) for (const c of state.plan.cells) cellSizes.set(c.item.id, { w: c.img.w, h: c.img.h });
  state.result = analyzeCollection(
    state.items.filter((it) => it.status === 'ready'),
    { size, settings: state.settings, cellSizes }
  );
  renderInsights();
  renderLibrary();
  if (state.settings.showPalette) scheduleRender({ analysis: false });
}

function flaggedSet() {
  const set = new Map();
  for (const r of state.result.recs || []) {
    if (r.ids && (r.severity === 'warn' || r.severity === 'tip')) for (const id of r.ids) set.set(id, r.title);
  }
  return set;
}

// ---------------------------------------------------------------- carga de imágenes
function makeItem(data) {
  return {
    id: data.id,
    title: data.title || '',
    description: data.description || '',
    pinUrl: data.pinUrl || '',
    link: data.link || '',
    imageUrl: data.imageUrl || null,
    fallbackUrl: data.fallbackUrl || null,
    board: data.board || '',
    sourceId: data.sourceId,
    localPath: data.localPath || null,
    fileName: data.fileName || null,
    dominantColor: data.dominantColor || null,
    selected: data.selected !== false,
    out: !!data.out, // descartada a mano: no vuelve al elegir su tramo
    pos: data.pos ?? null, // posición en su tablero (desde 1)
    order: data.order ?? state.order++,
    status: 'loading',
    w: data.width || 0,
    h: data.height || 0,
  };
}

async function ingestBlob(item, blob) {
  try {
    const { bitmap, width, height } = await decodeImage(blob);
    item.bitmap = bitmap;
    item.w = width;
    item.h = height;
    item.thumb = URL.createObjectURL(blob);
    item.analysis = analyzeBitmap(bitmap);
    item.status = 'ready';
  } catch (err) {
    item.status = 'error';
    item.error = errMsg(err);
  }
}

async function downloadInto(items) {
  const BATCH = 24;
  let done = 0;
  for (let i = 0; i < items.length; i += BATCH) {
    const batch = items.slice(i, i + BATCH);
    const res = await api.downloadImages(batch.map((it) => ({ id: it.id, url: it.imageUrl, fallbackUrl: it.fallbackUrl })));
    for (const r of res) {
      const it = batch.find((b) => b.id === r.id);
      if (!it) continue;
      if (r.ok) await ingestBlob(it, new Blob([r.data]));
      else {
        it.status = 'error';
        it.error = r.error;
      }
      done++;
      if (done % 4 === 0) await nextFrame();
    }
    progress(done, items.length);
    status(`Analizando imágenes… ${done}/${items.length}`);
    renderLibrary();
    scheduleRender();
  }
  progress(1, 1);
}

/** Libera las imágenes que no están en el collage (se recuperan solas) para poder recorrer tableros grandes. */
function releaseBitmaps() {
  if (state.items.length < 200) return;
  for (const it of state.items) {
    if (it.selected || !it.thumb || cutting.has(it.id)) continue;
    it.bitmap?.close?.();
    it.cutBitmap?.close?.();
    it.bitmap = it.cutBitmap = null;
  }
}

let restoring = null;
/** Vuelve a decodificar las imágenes del collage que se habían liberado. */
function ensureBitmaps() {
  restoring ??= (async () => {
    for (const it of selectedItems().filter((x) => !x.bitmap)) {
      try {
        const { bitmap } = await decodeImage(await (await fetch(it.thumb)).blob());
        if (it.bitmap || !state.items.includes(it)) bitmap.close();
        else it.bitmap = bitmap;
      } catch (err) {
        it.status = 'error';
        it.error = errMsg(err);
      }
    }
    await ensureCutBitmaps();
    restoring = null;
    scheduleRender({ analysis: false });
  })();
  return restoring;
}

/** Como ensureBitmaps, pero sin conformarse con una recuperación que empezó con otras imágenes en el collage. */
async function ensureAllBitmaps() {
  do await ensureBitmaps();
  while (selectedItems().some((it) => !it.bitmap));
}

const sourceKey = (input, boardId) =>
  boardId ? `id:${boardId}` : String(input || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^([a-z]{2,3}\.)?pinterest\.[a-z.]+\//, '').replace(/[?#].*$/, '').replace(/^\/+|\/+$/g, '');

/** Intercala los pines nuevos en el orden de su tablero, aunque los tramos se carguen salteados. */
function insertInOrder(source, fresh) {
  const list = [...state.items].sort((a, b) => a.order - b.order);
  for (const it of fresh) {
    const next = list.findIndex((x) => x.sourceId === source.id && x.pos > it.pos);
    if (next >= 0) list.splice(next, 0, it);
    else {
      const last = list.findLastIndex((x) => x.sourceId === source.id);
      list.splice(last < 0 ? list.length : last + 1, 0, it);
    }
  }
  list.forEach((it, i) => (it.order = i));
  state.order = list.length;
  state.items = list;
}

/**
 * Carga los pines de `ranges`. fresh: relee el tablero en vez de seguir donde se quedó.
 * replace: el collage pasa a ser ese tramo aunque haya otros tableros cargados.
 * Devuelve true si ha podido leer el tablero.
 */
async function loadBoard(input, mode, { boardId, ranges, fresh = false, replace = false, size } = {}) {
  if (state.busy) return toast('Espera a que termine la carga actual.');
  state.busy = true;
  $('#boardSubmit').disabled = true;
  renderRangeBar();
  status('Conectando con Pinterest…');
  try {
    const { from, to } = spanOf(ranges);
    const res = await api.fetchBoard({ input, mode, boardId, from, limit: Math.min(to, from + MAX_LOAD - 1), fresh });
    const key = sourceKey(input, boardId);
    let source = state.sources.find((s) => s.mode !== 'local' && sourceKey(s.input, s.boardId) === key);
    const combining = state.items.some((it) => it.sourceId !== source?.id);
    if (!source) {
      source = { id: `s${Date.now().toString(36)}`, input: input || '', boardId: boardId || null };
      state.sources.push(source);
    }
    Object.assign(source, { title: res.title, mode: res.mode, requestedMode: mode, total: res.pinCount || null, end: res.end || null });
    const existing = new Map(state.items.map((it) => [it.id, it]));
    const wanted = res.pins.filter((p) => inRanges(ranges, p.pos));
    const added = [];
    for (const p of wanted) {
      const known = existing.get(`pin-${p.id}`);
      if (!known) added.push(makeItem({ ...p, id: `pin-${p.id}`, sourceId: source.id }));
      else if (known.sourceId === source.id) known.pos = p.pos;
    }
    insertInOrder(source, added);
    source.count = state.items.filter((it) => it.sourceId === source.id).length;
    // con un solo tablero el collage pasa a ser el tramo pedido; al combinar varios, se suma a lo que hay
    const span = spanOf(ranges);
    const reachable = clampRanges(ranges, source.end);
    if ((replace || !combining) && reachable.length) selectRange(source, reachable, size || (span.to === Infinity ? null : span.to - span.from + 1));
    else setRange(null);
    renderSources();
    renderLibrary();
    if (res.warning) toast(res.warning, 'info', 7000);
    status(`«${res.title}»: ${wanted.length} pines (${added.length} nuevos). Descargando…`);
    if (!state.job && !state.settings.title && state.sources.length === 1) {
      state.settings.title = res.title;
      $('#title').value = res.title;
    }
    markDirty();
    scheduleRender();
    switchTab('left', 'library');
    await downloadInto(added);
    commitHistory();
    const failed = added.filter((it) => it.status === 'error').length;
    const spanText = wanted.length ? ` (${wanted[0].pos}–${wanted[wanted.length - 1].pos}${res.pinCount ? ` de ${res.pinCount}` : ''})` : '';
    status(`«${res.title}» listo: ${wanted.length - failed} pines${spanText}${failed ? `; ${failed} no se pudieron descargar` : ''}.`);
    if (to - from + 1 > MAX_LOAD && res.pins.length >= MAX_LOAD) toast(`Se cargan como mucho ${MAX_LOAD} pines de una vez. Pasa al tramo siguiente para continuar.`, 'info', 6000);
    return true;
  } catch (err) {
    status('Error al cargar el tablero.');
    toast(errMsg(err), 'error', 7000);
  } finally {
    state.busy = false;
    $('#boardSubmit').disabled = false;
    progress(1, 1);
    renderRangeBar();
  }
}

// ---------------------------------------------------------------- tramos de pines
const MAX_LOAD = 1000;
const rangeSource = () => state.sources.find((s) => s.id === (state.range?.sourceId || $('#rangeSource').value)) || state.sources[0];
const itemsOf = (source) => state.items.filter((it) => it.sourceId === source.id);
const inActiveRange = (it) => !state.range || (it.sourceId === state.range.sourceId && inRanges(state.range.ranges, it.pos));
/** Último pin conocido del tablero (null si aún no se sabe). */
const sourceEnd = (source) => (source.mode === 'local' ? itemsOf(source).length : source.end || source.total || null);

function setRange(range) {
  const had = !!state.range;
  state.range = range && state.sources.some((s) => s.id === range.sourceId) ? range : null;
  const filter = $('#libraryFilter');
  const option = $('option[value="range"]', filter);
  option.hidden = option.disabled = !state.range;
  if (state.range) {
    option.textContent = `Tramo ${formatRanges(state.range.ranges, '–')}`;
    if (!had) filter.value = 'range';
  } else if (filter.value === 'range') filter.value = 'all';
  renderRangeBar();
}

/** El collage pasa a contener solo los pines del tramo (menos los descartados a mano). */
function selectRange(source, ranges, size) {
  if (state.cropping) editor?.finishCrop();
  for (const it of state.items) it.selected = it.sourceId === source.id && !it.out && inRanges(ranges, it.pos);
  state.activeId = null;
  const span = spanOf(ranges);
  setRange({ sourceId: source.id, ranges, size: size || (span.to === Infinity ? null : span.to - span.from + 1) });
  $('#libraryFilter').value = 'range';
  releaseBitmaps();
}

/** Usa un tramo; si faltan pines por cargar, los pide a Pinterest. */
async function useRange(source, wanted, size) {
  if (state.busy) return toast('Espera a que termine la carga actual.');
  const ranges = clampRanges(wanted, source.mode === 'local' ? sourceEnd(source) : source.end);
  if (!ranges.length) return toast(`«${source.title}» solo tiene ${sourceEnd(source)} pines.`, 'error');
  const have = new Set(itemsOf(source).map((it) => it.pos));
  if (source.mode !== 'local' && missingIn(ranges, have, source.end)) {
    return loadBoard(source.input, source.requestedMode || source.mode, { boardId: source.boardId, ranges, replace: true, size });
  }
  selectRange(source, ranges, size);
  commitEdit();
  status(`Tramo ${formatRanges(ranges, '–')} de «${source.title}»: ${selectedItems().length} imágenes en el collage.`);
}

function clearRange() {
  if (!state.range) return;
  const { sourceId } = state.range;
  setRange(null);
  state.items.forEach((it) => (it.selected = it.sourceId === sourceId ? !it.out : it.selected));
  commitEdit();
}

function stepRange(dir) {
  const source = rangeSource();
  if (!source || !state.range) return;
  const next = stepRanges(state.range.ranges, dir, sourceEnd(source), state.range.size);
  if (next?.length) useRange(source, next, state.range.size);
}

function renderRangeBar() {
  const bar = $('#rangeBar');
  bar.hidden = !state.sources.length;
  if (bar.hidden) return;
  const select = $('#rangeSource');
  const current = rangeSource();
  select.hidden = state.sources.length < 2;
  select.replaceChildren(...state.sources.map((s) => new Option(s.title, s.id)));
  select.value = current.id;
  const input = $('#rangeInput');
  if (document.activeElement !== input) input.value = state.range ? formatRanges(state.range.ranges) : '';
  const end = sourceEnd(current);
  const step = (dir) => !state.busy && state.range && stepRanges(state.range.ranges, dir, end, state.range.size)?.length;
  for (const [id, dir] of [['#rangePrev', -1], ['#rangeNext', 1]]) {
    const to = state.range && stepRanges(state.range.ranges, dir, end, state.range.size);
    $(id).disabled = !step(dir);
    $(id).title = to?.length ? `${dir > 0 ? 'Siguiente' : 'Anterior'}: pines ${formatRanges(to, '–')}` : 'No hay más pines';
  }
  $('#rangeClear').hidden = !state.range;
  const loaded = itemsOf(current).length;
  $('#rangeInfo').textContent = `${loaded} ${loaded === 1 ? 'pin cargado' : 'pines cargados'}${end && end > loaded ? ` de ${end}. Los que falten se cargan solos` : ''}.`;
}

function setupRangeBar() {
  $('#rangeForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const source = state.sources.find((s) => s.id === $('#rangeSource').value) || state.sources[0];
    if (!source) return;
    try {
      const ranges = parseRanges($('#rangeInput').value);
      $('#rangeInput').blur();
      useRange(source, ranges);
    } catch (err) {
      toast(errMsg(err), 'error');
    }
  });
  $('#rangeSource').addEventListener('change', () => {
    const id = $('#rangeSource').value;
    if (!state.range || state.range.sourceId === id) return renderRangeBar();
    const source = state.sources.find((s) => s.id === id);
    useRange(source, state.range.ranges);
  });
  $('#rangePrev').onclick = () => stepRange(-1);
  $('#rangeNext').onclick = () => stepRange(1);
  $('#rangeClear').onclick = clearRange;
}

/** Pines que pide el formulario de carga. Devuelve null (y avisa) si el texto no vale. */
function formRanges() {
  try {
    return parseRanges($('#boardRange').value.trim() || $('#boardRange').placeholder);
  } catch (err) {
    toast(errMsg(err), 'error');
    return null;
  }
}

/** Numera por orden los pines de proyectos guardados sin posición. */
function ensurePositions() {
  for (const s of state.sources) {
    const list = itemsOf(s).sort((a, b) => a.order - b.order);
    if (list.some((it) => it.pos == null)) list.forEach((it, i) => (it.pos = i + 1));
  }
}

async function importFiles(files) {
  const imgs = files.filter((f) => /^image\//.test(f.type) || /\.(png|jpe?g|webp|gif|avif|bmp)$/i.test(f.name));
  if (!imgs.length) return toast('No hay imágenes en lo que has soltado.');
  const sourceId = ensureLocalSource();
  const items = imgs.map((f) =>
    makeItem({ id: `local-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`, title: f.name.replace(/\.[^.]+$/, ''), fileName: f.name, localPath: api?.pathForFile?.(f) || null, board: 'Imágenes locales', sourceId })
  );
  numberLocal(items);
  state.items.push(...items);
  status(`Importando ${items.length} imágenes…`);
  for (let i = 0; i < items.length; i++) {
    await ingestBlob(items[i], imgs[i]);
    if (i % 4 === 3) await nextFrame();
  }
  updateLocalSourceCount();
  markDirty();
  renderSources();
  renderLibrary();
  scheduleRender();
  status(items.length === 1 ? '1 imagen importada.' : `${items.length} imágenes importadas.`);
}

async function importPaths(paths) {
  if (!paths.length) return;
  const sourceId = ensureLocalSource();
  const res = await api.readLocalFiles(paths);
  const items = [];
  for (const r of res) {
    if (!r.ok) continue;
    const name = r.path.split(/[\\/]/).pop();
    const it = makeItem({ id: `local-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`, title: name.replace(/\.[^.]+$/, ''), fileName: name, localPath: r.path, board: 'Imágenes locales', sourceId });
    numberLocal([it]);
    state.items.push(it);
    items.push(it);
    await ingestBlob(it, new Blob([r.data]));
  }
  updateLocalSourceCount();
  markDirty();
  renderSources();
  renderLibrary();
  scheduleRender();
  status(items.length === 1 ? '1 imagen importada.' : `${items.length} imágenes importadas.`);
}

function ensureLocalSource() {
  let s = state.sources.find((x) => x.mode === 'local');
  if (!s) {
    s = { id: 'local', title: 'Imágenes locales', mode: 'local', count: 0 };
    state.sources.push(s);
  }
  return s.id;
}
/** Las imágenes propias también se numeran, para poder trabajarlas por tramos. */
function numberLocal(items) {
  let last = state.items.reduce((m, it) => (it.sourceId === 'local' ? Math.max(m, it.pos || 0) : m), 0);
  items.forEach((it) => (it.pos = ++last));
  if (state.range) setRange(null);
}
function updateLocalSourceCount() {
  const s = state.sources.find((x) => x.mode === 'local');
  if (s) s.count = state.items.filter((it) => it.sourceId === s.id).length;
}

function removeSource(id) {
  const removed = state.items.filter((it) => it.sourceId === id);
  removed.forEach((it) => {
    it.bitmap?.close?.();
    it.cutBitmap?.close?.();
    if (it.thumb) URL.revokeObjectURL(it.thumb);
  });
  state.items = state.items.filter((it) => it.sourceId !== id);
  state.sources = state.sources.filter((s) => s.id !== id);
  if (state.range?.sourceId === id) {
    // el tramo desaparece con su tablero: vuelven a verse los demás
    state.items.forEach((it) => (it.selected = !it.out));
  }
  setRange(state.range);
  markDirty();
  renderSources();
  renderLibrary();
  scheduleRender();
}

// ---------------------------------------------------------------- fuentes
function renderSources() {
  const list = $('#sourceList');
  $('#sourcesCard').hidden = state.sources.length === 0;
  renderRangeBar();
  const MODE = { public: 'completo', rss: 'rss', api: 'api', local: 'local' };
  list.innerHTML = '';
  for (const s of state.sources) {
    const li = document.createElement('li');
    const count = state.items.filter((it) => it.sourceId === s.id).length;
    li.innerHTML = `<span class="name"></span><span class="mode-tag">${MODE[s.mode] || s.mode}</span><span class="meta">${count}</span><button class="remove" title="Quitar">×</button>`;
    $('.name', li).textContent = s.title;
    $('.name', li).title = s.input || s.title;
    $('.remove', li).onclick = () => removeSource(s.id);
    list.appendChild(li);
  }
}

// ---------------------------------------------------------------- biblioteca
let dragId = null;
function renderLibrary() {
  const grid = $('#libraryGrid');
  const filter = $('#libraryFilter').value;
  const flags = flaggedSet();
  const ready = state.items.filter((it) => it.status !== 'error');
  $('#libraryCount').textContent = `${state.items.filter((it) => it.selected && it.status === 'ready').length}/${ready.length}`;
  const visible = [...ready]
    .sort((a, b) => a.order - b.order)
    .filter((it) => (filter === 'selected' ? it.selected : filter === 'excluded' ? !it.selected : filter === 'flagged' ? flags.has(it.id) : filter === 'range' ? inActiveRange(it) : true));
  $('#libraryEmpty').hidden = visible.length > 0;
  $('#libraryEmpty').textContent = state.items.length ? 'No hay imágenes con este filtro.' : 'Aún no hay imágenes.';
  const frag = document.createDocumentFragment();
  for (const it of visible) {
    const el = document.createElement('div');
    el.className = `thumb${it.selected ? '' : ' excluded'}${state.activeId === it.id ? ' active' : ''}`;
    el.draggable = true;
    el.dataset.id = it.id;
    el.title = [it.title, [it.board, it.pos && `pin ${it.pos}`].filter(Boolean).join(' · '), flags.get(it.id)].filter(Boolean).join('\n');
    if (it.thumb) {
      const img = document.createElement('img');
      img.src = it.thumb;
      img.loading = 'lazy';
      img.alt = it.title || '';
      el.appendChild(img);
    }
    const dom = it.analysis?.palette?.[0]?.hex;
    if (dom) {
      const dot = document.createElement('span');
      dot.className = 'dot';
      dot.style.background = dom;
      el.appendChild(dot);
    }
    const star = document.createElement('button');
    star.className = `star${state.settings.heroId === it.id ? ' on' : ''}`;
    star.textContent = '★';
    star.title = 'Destacar (maquetas Mosaico y Bento)';
    star.onclick = (e) => {
      e.stopPropagation();
      setSetting('heroId', state.settings.heroId === it.id ? null : it.id);
      if (!['hero', 'bento'].includes(state.settings.layout)) setSetting('layout', 'hero');
      renderLibrary();
    };
    el.appendChild(star);
    if (flags.has(it.id)) {
      const f = document.createElement('span');
      f.className = 'flag';
      f.textContent = '!';
      el.appendChild(f);
    }
    if (it.pos) {
      const n = document.createElement('span');
      n.className = 'pos';
      n.textContent = it.pos;
      el.appendChild(n);
    }
    if (it.status === 'loading') el.style.opacity = 0.4;
    frag.appendChild(el);
  }
  grid.replaceChildren(frag);
}

function setupLibrary() {
  const grid = $('#libraryGrid');
  grid.addEventListener('click', (e) => {
    const el = e.target.closest('.thumb');
    if (!el) return;
    const it = state.items.find((x) => x.id === el.dataset.id);
    if (!it || it.status !== 'ready') return;
    it.selected = !it.selected;
    it.out = !it.selected;
    state.activeId = it.id;
    if (!it.selected && state.cropping === it.id) state.cropping = null;
    commitEdit();
  });
  grid.addEventListener('dblclick', (e) => {
    const el = e.target.closest('.thumb');
    const it = el && state.items.find((x) => x.id === el.dataset.id);
    if (it?.pinUrl) api.openExternal(it.pinUrl);
  });
  grid.addEventListener('dragstart', (e) => {
    const el = e.target.closest('.thumb');
    if (!el) return;
    dragId = el.dataset.id;
    el.classList.add('dragging');
    e.dataTransfer.effectAllowed = 'copyMove';
    e.dataTransfer.setData('text/x-collage-item', dragId);
  });
  grid.addEventListener('dragend', () => {
    dragId = null;
    $$('.thumb', grid).forEach((t) => t.classList.remove('dragging', 'drop-target'));
  });
  grid.addEventListener('dragover', (e) => {
    if (!dragId) return;
    e.preventDefault();
    $$('.thumb.drop-target', grid).forEach((t) => t.classList.remove('drop-target'));
    e.target.closest('.thumb')?.classList.add('drop-target');
  });
  grid.addEventListener('drop', (e) => {
    if (!dragId) return;
    e.preventDefault();
    e.stopPropagation();
    const target = e.target.closest('.thumb');
    if (!target || target.dataset.id === dragId) return;
    const ordered = [...state.items].sort((a, b) => a.order - b.order);
    const from = ordered.findIndex((it) => it.id === dragId);
    const [moved] = ordered.splice(from, 1);
    const to = ordered.findIndex((it) => it.id === target.dataset.id);
    ordered.splice(to, 0, moved);
    ordered.forEach((it, i) => (it.order = i));
    state.order = ordered.length;
    if (state.settings.sort !== 'original') setSetting('sort', 'original');
    markDirty();
    renderLibrary();
    scheduleRender();
  });
  $$('[data-select]').forEach((b) =>
    b.addEventListener('click', () => {
      const mode = b.dataset.select;
      // con un tramo activo, «Todas» e «Invertir» actúan solo sobre él
      for (const it of state.items) {
        if (!inActiveRange(it)) continue;
        it.selected = mode === 'all' ? true : mode === 'none' ? false : !it.selected;
        if (it.selected) it.out = false;
      }
      commitEdit();
    })
  );
  $('#libraryFilter').addEventListener('change', renderLibrary);
}

// ---------------------------------------------------------------- panel de diseño
const LAYOUT_ICONS = {
  auto: '<rect x="2" y="2" width="12" height="12" rx="2"/><rect x="16" y="2" width="12" height="7" rx="2"/><rect x="16" y="11" width="12" height="3" rx="1"/><rect x="2" y="16" width="26" height="6" rx="2"/>',
  grid: '<rect x="2" y="2" width="8" height="9" rx="1.5"/><rect x="11" y="2" width="8" height="9" rx="1.5"/><rect x="20" y="2" width="8" height="9" rx="1.5"/><rect x="2" y="13" width="8" height="9" rx="1.5"/><rect x="11" y="13" width="8" height="9" rx="1.5"/><rect x="20" y="13" width="8" height="9" rx="1.5"/>',
  masonry: '<rect x="2" y="2" width="8" height="12" rx="1.5"/><rect x="2" y="16" width="8" height="6" rx="1.5"/><rect x="11" y="2" width="8" height="6" rx="1.5"/><rect x="11" y="10" width="8" height="12" rx="1.5"/><rect x="20" y="2" width="8" height="9" rx="1.5"/><rect x="20" y="13" width="8" height="9" rx="1.5"/>',
  justified: '<rect x="2" y="2" width="11" height="6" rx="1.5"/><rect x="14" y="2" width="14" height="6" rx="1.5"/><rect x="2" y="9" width="7" height="6" rx="1.5"/><rect x="10" y="9" width="10" height="6" rx="1.5"/><rect x="21" y="9" width="7" height="6" rx="1.5"/><rect x="2" y="16" width="16" height="6" rx="1.5"/><rect x="19" y="16" width="9" height="6" rx="1.5"/>',
  hero: '<rect x="2" y="2" width="14" height="20" rx="1.5"/><rect x="17" y="2" width="11" height="6" rx="1.5"/><rect x="17" y="9" width="5" height="6" rx="1.5"/><rect x="23" y="9" width="5" height="6" rx="1.5"/><rect x="17" y="16" width="11" height="6" rx="1.5"/>',
  bento: '<rect x="2" y="2" width="12" height="12" rx="2"/><rect x="15" y="2" width="13" height="7" rx="2"/><rect x="15" y="10" width="6" height="4" rx="1.5"/><rect x="22" y="10" width="6" height="12" rx="2"/><rect x="2" y="15" width="19" height="7" rx="2"/>',
  free: '<rect x="4" y="5" width="12" height="9" rx="1"/><rect x="13" y="10" width="10" height="11" rx="1" transform="rotate(8 18 15)"/><path d="M22 2l5 5-2 .6 2 3-1.4.9-2-3-1.6 1.5z" fill="currentColor"/>',
  moodboard: '<rect x="3" y="3" width="9" height="11" rx="1" transform="rotate(-6 7 8)"/><rect x="13" y="2" width="9" height="8" rx="1" transform="rotate(5 17 6)"/><rect x="18" y="11" width="9" height="10" rx="1" transform="rotate(-4 22 16)"/><rect x="5" y="14" width="10" height="8" rx="1" transform="rotate(4 10 18)"/>',
};
const SHORT_LAYOUT = { auto: 'Auto', grid: 'Cuadrícula', masonry: 'Masonry', justified: 'Filas', hero: 'Mosaico', bento: 'Bento', moodboard: 'Moodboard', free: 'A mano' };

function setSetting(key, value, { render = true } = {}) {
  if (key === 'layout' && value !== 'free') state.cropping = null;
  state.settings[key] = value;
  persistSettings();
  markDirty();
  syncDesignPanel();
  if (key === 'layout') commitHistory();
  if (render) scheduleRender();
}

function buildDesignPanel() {
  // formatos
  const sel = $('#formatId');
  for (const g of FORMAT_GROUPS) {
    const og = document.createElement('optgroup');
    og.label = g.label;
    for (const f of g.formats) {
      const o = document.createElement('option');
      o.value = f.id;
      o.textContent = f.unit === 'mm' ? `${f.label} — ${f.w}×${f.h} mm` : f.label;
      og.appendChild(o);
    }
    sel.appendChild(og);
  }
  const custom = document.createElement('option');
  custom.value = 'custom';
  custom.textContent = 'Personalizado…';
  sel.appendChild(custom);
  sel.addEventListener('change', () => {
    const f = findFormat(sel.value);
    if (f && f.unit === 'px' && state.settings.orientation !== 'auto') {
      // los formatos de pantalla tienen orientación propia
      state.settings.orientation = f.w >= f.h ? 'landscape' : 'portrait';
    }
    setSetting('formatId', sel.value);
  });

  // maquetas
  const lg = $('#layoutGrid');
  for (const l of LAYOUTS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'layout-card';
    b.dataset.value = l.id;
    b.title = l.hint;
    b.innerHTML = `<svg viewBox="0 0 30 24" aria-hidden="true">${LAYOUT_ICONS[l.id]}</svg><span>${SHORT_LAYOUT[l.id]}</span>`;
    b.onclick = () => {
      if (l.id === 'free' && !state.free) {
        enterFree();
        commitHistory();
      } else setSetting('layout', l.id);
    };
    lg.appendChild(b);
  }

  // segmentados
  for (const id of ['orientation', 'fit', 'titleAlign']) {
    $$(`#${id} button`).forEach((b) => (b.onclick = () => setSetting(id, b.dataset.value)));
  }
  // rangos y números
  const ranges = ['columns', 'gap', 'padding', 'radius', 'frame', 'rotation', 'paletteCount'];
  for (const id of ranges) $(`#${id}`).addEventListener('input', (e) => setSetting(id, Number(e.target.value)));
  for (const id of ['customW', 'customH']) $(`#${id}`).addEventListener('change', (e) => setSetting(id, Number(e.target.value)));
  $('#customUnit').addEventListener('change', (e) => setSetting('customUnit', e.target.value));
  $('#dpi').addEventListener('change', (e) => setSetting('dpi', Number(e.target.value)));
  $('#sort').addEventListener('change', (e) => setSetting('sort', e.target.value));
  $('#background').addEventListener('input', (e) => setSetting('background', e.target.value));
  for (const id of ['shadow', 'evenBottom', 'showCaptions', 'showNumbers', 'showCredits', 'showPalette', 'paletteHex']) {
    $(`#${id}`).addEventListener('change', (e) => setSetting(id, e.target.checked));
  }
  for (const id of ['title', 'subtitle']) {
    $(`#${id}`).addEventListener('input', (e) => {
      state.settings[id] = e.target.value;
      markDirty();
      scheduleRender({ analysis: false });
    });
  }
  $('#reshuffle').onclick = () => setSetting('seed', Math.floor(Math.random() * 1e6));
  $('#reseedBtn').onclick = () => {
    if (!window.confirm('Se perderá la colocación a mano actual (puedes deshacer con Ctrl/Cmd+Z). ¿Continuar?')) return;
    enterFree($('#reseedFrom').value);
    commitHistory();
  };
  syncDesignPanel();
}

function syncDesignPanel() {
  const s = state.settings;
  $('#formatId').value = s.formatId;
  const f = findFormat(s.formatId);
  const isCustom = s.formatId === 'custom';
  $('#customSize').hidden = !isCustom;
  $('#customW').value = s.customW;
  $('#customH').value = s.customH;
  $('#customUnit').value = s.customUnit;
  $('#dpi').disabled = !(isCustom ? s.customUnit !== 'px' : f?.unit === 'mm');
  $('#dpi').value = String(s.dpi);
  $('#dpi').title = $('#dpi').disabled ? 'Los formatos en píxeles no dependen del DPI (se usa para el PDF)' : 'Resolución de impresión';
  $('#orientation').style.visibility = isCustom ? 'hidden' : 'visible';
  const size = currentSize();
  const isLandscape = size.width >= size.height;
  $$('#orientation button').forEach((b) => b.classList.toggle('on', (b.dataset.value === 'landscape') === isLandscape));
  $$('#fit button').forEach((b) => b.classList.toggle('on', b.dataset.value === s.fit));
  $$('#titleAlign button').forEach((b) => b.classList.toggle('on', b.dataset.value === s.titleAlign));
  $$('#layoutGrid .layout-card').forEach((b) => b.classList.toggle('on', b.dataset.value === s.layout));
  $('#layoutHint').textContent = LAYOUTS.find((l) => l.id === s.layout)?.hint || '';
  const effective = s.layout === 'auto' && state.plan ? state.plan.layoutId : s.layout;
  $$('[data-for]').forEach((el) => (el.hidden = !el.dataset.for.split(' ').includes(effective)));
  for (const id of ['columns', 'gap', 'padding', 'radius', 'frame', 'rotation', 'paletteCount']) $(`#${id}`).value = s[id];
  $('#columnsValue').textContent = s.columns ? s.columns : 'auto';
  $('#gapValue').textContent = s.gap;
  $('#paddingValue').textContent = s.padding;
  $('#radiusValue').textContent = s.radius;
  $('#frameValue').textContent = s.frame || 'no';
  $('#rotationValue').textContent = `±${s.rotation}°`;
  $('#paletteCountValue').textContent = s.paletteCount;
  $('#sort').value = s.sort;
  $('#background').value = s.background;
  for (const id of ['shadow', 'evenBottom', 'showCaptions', 'showNumbers', 'showCredits', 'showPalette', 'paletteHex']) $(`#${id}`).checked = !!s[id];
  if (document.activeElement !== $('#title')) $('#title').value = s.title;
  if (document.activeElement !== $('#subtitle')) $('#subtitle').value = s.subtitle;
  renderBgSwatches();
}

function renderBgSwatches() {
  const box = $('#bgSwatches');
  const pal = state.result.summary.palette || [];
  const neutrals = ['#ffffff', '#f4f2ee', '#111216'];
  const fromPal = [...pal].sort((a, b) => b.L - a.L).slice(0, 3).map((c) => c.hex);
  const roles = state.result.summary.roles;
  const list = [...new Set([...neutrals, ...(roles ? [roles.background, roles.surface] : []), ...fromPal])].slice(0, 8);
  box.innerHTML = '';
  for (const hex of list) {
    const b = document.createElement('button');
    b.style.background = hex;
    b.title = hex;
    b.onclick = () => setSetting('background', hex);
    box.appendChild(b);
  }
}

// ---------------------------------------------------------------- insights
function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast(`Copiado: ${text}`);
  } catch {
    toast(text);
  }
}

function renderInsights() {
  const root = $('#insights');
  const { summary, recs } = state.result;
  const actionable = (recs || []).filter((r) => r.severity === 'warn' || r.severity === 'tip').length;
  $('#recCount').textContent = actionable;
  $('#recCount').hidden = actionable === 0;
  root.replaceChildren();
  if (!summary.selected) {
    root.appendChild(el('p', 'hint', 'Carga referencias para ver el análisis visual, la paleta y las recomendaciones.'));
    return;
  }
  const st = summary.stats || {};
  // métricas
  const b1 = el('div', 'ins-block');
  b1.appendChild(el('h4', null, 'Resumen'));
  const stats = el('div', 'stats');
  const stat = (v, l) => {
    const d = el('div', 'stat');
    d.appendChild(el('b', null, v));
    d.appendChild(el('span', null, l));
    stats.appendChild(d);
  };
  stat(String(summary.selected), 'referencias');
  stat(`${Math.round(st.brightness || 0)}`, 'luminosidad');
  stat(`${Math.round((st.darkShare || 0) * 100)} %`, 'oscuras');
  stat(`${Math.round(st.saturation || 0)}`, 'saturación');
  stat(`${Math.round((st.whitespace || 0) * 100)} %`, 'espacio libre');
  stat(st.warmth > 0.15 ? 'Cálida' : st.warmth < -0.15 ? 'Fría' : 'Neutra', 'temperatura');
  b1.appendChild(stats);
  if (summary.tags?.length) {
    const tags = el('div', 'tags');
    tags.style.marginTop = '8px';
    summary.tags.forEach((t) => tags.appendChild(el('span', 'tagchip', t.label)));
    b1.appendChild(tags);
  }
  root.appendChild(b1);

  // paleta
  if (summary.palette?.length) {
    const b = el('div', 'ins-block');
    const h = el('h4', null, `Paleta · ${summary.harmony?.label || ''}`);
    b.appendChild(h);
    const pal = el('div', 'palette');
    summary.palette.forEach((c) => {
      const sw = el('div', 'swatch', c.hex.toUpperCase());
      sw.style.background = c.hex;
      sw.style.color = c.L > 60 ? '#111' : '#fff';
      sw.title = `Clic para copiar · peso ${Math.round(c.weight * 100)} %`;
      sw.appendChild(el('small', null, `${Math.round(c.weight * 100)}%`));
      sw.onclick = () => copyText(c.hex);
      pal.appendChild(sw);
    });
    b.appendChild(pal);
    if (summary.harmony) b.appendChild(el('p', 'hint', summary.harmony.detail));
    root.appendChild(b);
  }
  if (summary.roles) {
    const b = el('div', 'ins-block');
    b.appendChild(el('h4', null, 'Roles de color propuestos'));
    const g = el('div', 'roles');
    const names = { background: 'Fondo', surface: 'Superficie', text: 'Texto', primary: 'Primario', onPrimary: 'Sobre primario', accent: 'Acento' };
    for (const [k, label] of Object.entries(names)) {
      const v = summary.roles[k];
      const s = el('span');
      const i = el('i');
      i.style.background = v;
      s.appendChild(i);
      s.appendChild(el('span', null, `${label} ${v}`));
      s.onclick = () => copyText(v);
      g.appendChild(s);
    }
    b.appendChild(g);
    b.appendChild(el('p', 'hint', `Contraste texto/fondo: ${summary.roles.textContrast}:1`));
    root.appendChild(b);
  }

  // recomendaciones
  const rb = el('div', 'ins-block');
  rb.appendChild(el('h4', null, 'Recomendaciones'));
  const TYPE = { layout: 'Maqueta', format: 'Formato', curation: 'Curación', color: 'Color', research: 'Research', typography: 'Tipografía' };
  const ICON = { warn: '⚠', tip: '💡', insight: '🔎', ok: '✓', info: 'ℹ' };
  for (const r of recs) {
    const card = el('div', `rec ${r.severity}`);
    const t = el('div', 'rec-title');
    t.appendChild(el('span', null, ICON[r.severity] || '•'));
    t.appendChild(el('span', null, r.title));
    if (r.swatch) {
      const c = el('i', 'chip');
      c.style.background = r.swatch;
      t.appendChild(c);
    }
    t.appendChild(el('span', 'rec-type', TYPE[r.type] || ''));
    card.appendChild(t);
    card.appendChild(el('p', null, r.detail));
    if (r.action) {
      const btn = el('button', 'btn small', r.action.label);
      btn.onclick = () => applyAction(r.action);
      card.appendChild(btn);
    }
    if (r.ids?.length) {
      card.onmouseenter = () => {
        state.hoverRecIds = new Set(r.ids);
        scheduleRender({ analysis: false });
      };
      card.onmouseleave = () => {
        state.hoverRecIds = null;
        scheduleRender({ analysis: false });
      };
    }
    rb.appendChild(card);
  }
  root.appendChild(rb);

  if (summary.typography) {
    const b = el('div', 'ins-block');
    b.appendChild(el('h4', null, 'Tipografía sugerida'));
    const d = el('div', 'typo');
    d.appendChild(el('b', null, summary.typography.pair));
    d.appendChild(el('p', 'hint', summary.typography.why));
    b.appendChild(d);
    root.appendChild(b);
  }
  if (summary.contrastPairs?.length) {
    const b = el('div', 'ins-block');
    b.appendChild(el('h4', null, 'Pares accesibles (WCAG)'));
    const list = el('div', 'pairs');
    summary.contrastPairs.forEach((p) => {
      const row = el('div', 'pair');
      const aa = el('span', 'aa', 'Aa');
      aa.style.background = p.bg;
      aa.style.color = p.fg;
      row.appendChild(aa);
      row.appendChild(el('span', null, `${p.fg} / ${p.bg} · ${p.ratio}:1 · ${p.level}`));
      list.appendChild(row);
    });
    b.appendChild(list);
    root.appendChild(b);
  }
  if (summary.patterns?.length) {
    const b = el('div', 'ins-block');
    b.appendChild(el('h4', null, 'Patrones UX/UI (por texto de los pines)'));
    const bars = el('div', 'bars');
    summary.patterns.slice(0, 8).forEach((p) => {
      const row = el('div', 'bar');
      row.appendChild(el('span', null, p.label));
      row.appendChild(el('span', 'muted mono', String(p.count)));
      const tr = el('div', 'track');
      const fill = el('div', 'fill');
      fill.style.width = `${Math.round(p.share * 100)}%`;
      tr.appendChild(fill);
      row.appendChild(tr);
      bars.appendChild(row);
    });
    b.appendChild(bars);
    root.appendChild(b);
  }
  if (summary.keywords?.length) {
    const b = el('div', 'ins-block');
    b.appendChild(el('h4', null, 'Palabras clave'));
    const tags = el('div', 'tags');
    summary.keywords.forEach((k) => tags.appendChild(el('span', 'tagchip', `${k.term} · ${k.count}`)));
    b.appendChild(tags);
    root.appendChild(b);
  }
  const eb = el('div', 'row wrap');
  [['report-html', 'Informe HTML'], ['report-md', 'Informe Markdown'], ['tokens-json', 'Tokens JSON'], ['tokens-css', 'Variables CSS']].forEach(([k, l]) => {
    const btn = el('button', 'btn small', l);
    btn.onclick = () => exportExtra(k);
    eb.appendChild(btn);
  });
  root.appendChild(eb);
}

function applyAction(a) {
  switch (a.kind) {
    case 'setLayout':
      setSetting('layout', a.value);
      break;
    case 'setOrientation':
      setSetting('orientation', a.value);
      break;
    case 'setFormat':
      setSetting('formatId', a.value);
      break;
    case 'setDpi':
      setSetting('dpi', a.value);
      break;
    case 'setSort':
      setSetting('sort', a.value);
      break;
    case 'setBackground':
      setSetting('background', a.value);
      break;
    case 'toggle':
      setSetting(a.key, a.value);
      break;
    case 'deselect': {
      const ids = new Set(a.ids);
      state.items.forEach((it) => ids.has(it.id) && Object.assign(it, { selected: false, out: true }));
      commitEdit();
      toast(`${ids.size === 1 ? '1 imagen descartada' : `${ids.size} imágenes descartadas`}. Puedes recuperarlas en la Biblioteca.`);
      break;
    }
    default:
      break;
  }
  state.hoverRecIds = null;
}

// ---------------------------------------------------------------- exportación
async function renderFull(scale = 1) {
  await ensureAllBitmaps();
  const size = currentSize();
  const s = Math.min(scale, Math.sqrt((16384 * 16384 * 0.5) / (size.width * size.height)), 16384 / Math.max(size.width, size.height));
  const W = Math.round(size.width * s);
  const H = Math.round(size.height * s);
  const canvas = new OffscreenCanvas(W, H);
  const ctx = canvas.getContext('2d');
  ctx.scale(W / size.width, H / size.height);
  ctx.imageSmoothingQuality = 'high';
  const plan = planCollage(selectedItems(), state.settings, size, currentPalette(), state.free);
  drawCollage(ctx, plan, state.settings);
  return { canvas, size, W, H };
}

const rangeSuffix = () => (state.range ? ` ${formatRanges(state.range.ranges)}` : '');
const safeName = (text) => text.replace(/[\\/:*?"<>|]+/g, '').trim();
const baseName = () => safeName(`${state.settings.title || 'collage'}${rangeSuffix()}`).slice(0, 80) || 'collage';

async function encodeCollage(fmt, quality, scale) {
  const { canvas, size, W, H } = await renderFull(scale);
  if (fmt === 'pdf') {
    const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: quality / 100 });
    const page = pdfPageSize(size);
    return { W, H, data: buildPdf(new Uint8Array(await blob.arrayBuffer()), page.w, page.h, { title: state.settings.title || 'Collage' }) };
  }
  const type = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' }[fmt];
  const blob = await canvas.convertToBlob({ type, quality: quality / 100 });
  return { W, H, data: new Uint8Array(await blob.arrayBuffer()) };
}

async function exportImage(fmt, quality, scale) {
  if (!selectedItems().length) return toast('No hay imágenes en el collage.');
  status('Generando imagen a tamaño completo…');
  await nextFrame();
  try {
    const { data, W, H } = await encodeCollage(fmt, quality, scale);
    const filters = [{ name: fmt.toUpperCase(), extensions: [fmt] }];
    const saved = await api.saveFile({ defaultName: `${baseName()}.${fmt}`, filters, data });
    status(saved ? `Exportado: ${saved} (${W}×${H})` : 'Exportación cancelada.');
    if (saved) toast('Collage exportado.');
  } catch (err) {
    status('Error al exportar.');
    toast(errMsg(err), 'error', 6000);
  }
}

/**
 * Un collage por cada `size` pines del tablero, guardados en una carpeta. Va cargando los pines que falten.
 * Al terminar, el collage que había en pantalla queda como estaba.
 */
async function exportSeries(source, ranges, size, fmt, quality, scale) {
  if (state.busy) return toast('Espera a que termine la carga actual.');
  const dir = await api.pickFolder();
  if (!dir) return;
  if (state.cropping) editor?.finishCrop();
  await runJob('Exportar el tablero por tramos', async (job) => {
    const before = { snap: snapshot(), stack: hist.stack, idx: hist.idx, dirty: state.dirty, activeId: state.activeId, filter: $('#libraryFilter').value };
    const known = new Set(state.items.map((it) => it.id));
    const onScreen = new Set(selectedItems().map((it) => it.id));
    const getEnd = () => sourceEnd(source);
    const digits = Math.max(3, String(getEnd() || '').length);
    const pad = (n) => String(n).padStart(digits, '0');
    const title = safeName(state.settings.title || source.title || 'collage').slice(0, 80) || 'collage';
    const collages = (n) => `${n} ${n === 1 ? 'collage guardado' : 'collages guardados'}`;
    let saved = 0;
    let failedPins = 0;
    let error = null;
    try {
      let i = 0;
      for (const chunk of chunkRanges(ranges, size, getEnd)) {
        if (job.cancelled) break;
        const total = countChunks(ranges, size, getEnd());
        job.update(`Collage ${i + 1}${total ? ` de ${total}` : ''}: pines ${formatRanges([chunk], '–')}`, i, total);
        i++;
        const have = new Set(itemsOf(source).map((it) => it.pos));
        if (source.mode !== 'local' && missingIn([chunk], have, source.end)) {
          const ok = await loadBoard(source.input, source.requestedMode || source.mode, { boardId: source.boardId, ranges: [chunk], replace: true, size });
          if (!ok) throw new Error('No se pudieron leer más pines de Pinterest.');
          if (job.cancelled) break;
        }
        const reachable = clampRanges([chunk], source.mode === 'local' ? getEnd() : source.end);
        if (!reachable.length) break; // el tablero era más corto de lo que decía
        selectRange(source, reachable, size);
        failedPins += itemsOf(source).filter((it) => it.status === 'error' && inRanges(reachable, it.pos)).length;
        const items = selectedItems();
        if (!items.length) {
          if (!source.end && !itemsOf(source).some((it) => inRanges(reachable, it.pos))) break;
          continue; // tramo descartado entero
        }
        if (state.settings.layout === 'free') {
          // un tramo que nunca se ha visto así mezclaría trozos de otras composiciones
          const asSeen = state.composed.has(composedKey(source.id, reachable)) || (items.length === onScreen.size && items.every((it) => onScreen.has(it.id)));
          ensureFreeEntries(items, currentSize(), { reseed: !asSeen });
        }
        runAnalysis(); // la paleta y los créditos son los de este tramo
        const { data } = await encodeCollage(fmt, quality, scale);
        await api.saveInFolder({ name: `${title} ${pad(reachable[0].from)}-${pad(reachable[0].to)}.${fmt}`, data });
        saved++;
      }
    } catch (err) {
      error = err;
    } finally {
      const added = state.items.filter((it) => !known.has(it.id));
      for (const it of added) it.selected = false;
      applySnapshot(before.snap);
      hist.stack = before.stack;
      hist.idx = before.idx;
      state.dirty = before.dirty || added.length > 0;
      state.activeId = before.activeId;
      if (before.filter !== 'range' || state.range) $('#libraryFilter').value = before.filter;
      releaseBitmaps();
      renderSources();
      renderLibrary();
      updateProjectName();
      updateItemTools();
    }
    status(`Serie: ${collages(saved)} en ${dir}`);
    if (saved) job.folder = true;
    if (error) throw saved ? new Error(`${collages(saved)} antes del error: ${errMsg(error)}`) : error;
    const notes = failedPins ? ` ${failedPins} ${failedPins === 1 ? 'pin no se pudo descargar' : 'pines no se pudieron descargar'}.` : '';
    if (job.cancelled) return `Cancelado: ${collages(saved)}.${notes}`;
    return saved ? `Listo: ${collages(saved)}.${notes}` : 'No hay imágenes en esos pines.';
  });
}

async function copyCollage() {
  if (!selectedItems().length) return toast('No hay imágenes en el collage.');
  try {
    const { canvas } = await renderFull(1);
    const blob = await canvas.convertToBlob({ type: 'image/png' });
    await api.copyImage(new Uint8Array(await blob.arrayBuffer()));
    toast('Collage copiado. Pégalo en Figma, Miro, Slides…');
  } catch (err) {
    toast(errMsg(err), 'error');
  }
}

async function exportExtra(kind) {
  const { summary, recs } = state.result;
  if (!summary.selected) return toast('No hay datos que exportar todavía.');
  const items = selectedItems();
  const sizeLabel = describeSize(currentSize());
  let text;
  let ext;
  let name;
  if (kind === 'report-html') {
    status('Generando informe…');
    const { canvas } = await renderFull(Math.min(1, 1800 / currentSize().width));
    const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.85 });
    const dataUrl = await blobToDataUrl(blob);
    text = buildHtmlReport({ summary, recs, items, settings: state.settings, sizeLabel, collageDataUrl: dataUrl });
    ext = 'html';
    name = `${baseName()} - informe`;
  } else if (kind === 'report-md') {
    text = buildMarkdownReport({ summary, recs, items, settings: state.settings, sizeLabel });
    ext = 'md';
    name = `${baseName()} - informe`;
  } else {
    const tokens = buildTokens(summary);
    text = kind === 'tokens-json' ? tokens.json : tokens.css;
    ext = kind === 'tokens-json' ? 'tokens.json' : 'css';
    name = `${baseName()} - paleta`;
  }
  const saved = await api.saveFile({ defaultName: `${name}.${ext}`, filters: [{ name: ext.toUpperCase(), extensions: [ext.split('.').pop()] }], text });
  if (saved) toast('Archivo guardado.');
  status(saved ? `Guardado: ${saved}` : 'Cancelado.');
}

function setupExportDialog() {
  const dlg = $('#exportDialog');
  const update = () => {
    const fmt = $('input[name="fmt"]:checked', dlg).value;
    $('#qualityField').hidden = fmt === 'png';
    const size = currentSize();
    const sc = Number($('#exportScale').value);
    $('#exportSize').textContent = `${Math.round(size.width * sc)} × ${Math.round(size.height * sc)} px${fmt === 'pdf' && size.physical ? ` · página ${size.physical.w}×${size.physical.h} ${size.physical.unit}` : ''}`;
    $('#qualityValue').textContent = $('#quality').value;
  };
  $$('input[name="fmt"]', dlg).forEach((r) => r.addEventListener('change', update));
  $('#quality').addEventListener('input', update);
  $('#exportScale').addEventListener('change', update);
  dlg.addEventListener('close', () => {
    if (dlg.returnValue !== 'default') return;
    const fmt = $('input[name="fmt"]:checked', dlg).value;
    exportImage(fmt, Number($('#quality').value), Number($('#exportScale').value));
  });
  const seriesPlan = () => {
    const text = $('#seriesRange').value.trim();
    const size = Math.round(Number($('#seriesSize').value));
    if (!(size >= 1 && size <= 500)) throw new Error('Elige entre 1 y 500 pines por collage.');
    return { ranges: text ? parseRanges(text) : [{ from: 1, to: Infinity }], size };
  };
  const updateSeries = () => {
    const source = rangeSource();
    $('#seriesBox').hidden = !source;
    if (!source) return;
    try {
      const { ranges, size } = seriesPlan();
      const n = countChunks(ranges, size, sourceEnd(source));
      $('#seriesInfo').textContent = `«${source.title}»: ${n == null ? 'tantos collages como hagan falta' : n === 0 ? `solo tiene ${sourceEnd(source)} pines` : `${n} ${n === 1 ? 'collage' : 'collages'}`}.`;
      $('#doSeries').disabled = n === 0;
    } catch (err) {
      $('#seriesInfo').textContent = errMsg(err);
      $('#doSeries').disabled = true;
    }
  };
  $('#seriesRange').addEventListener('input', updateSeries);
  $('#seriesSize').addEventListener('input', updateSeries);
  // Intro en estos campos lanza la serie, no la exportación normal
  $$('#seriesRange, #seriesSize').forEach((input) =>
    input.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      $('#doSeries').click();
    })
  );
  $('#doSeries').addEventListener('click', () => {
    const { ranges, size } = seriesPlan();
    dlg.close('cancel');
    exportSeries(rangeSource(), ranges, size, $('input[name="fmt"]:checked', dlg).value, Number($('#quality').value), Number($('#exportScale').value));
  });
  $$('[data-export]', dlg).forEach((b) =>
    b.addEventListener('click', () => {
      dlg.close('cancel');
      exportExtra(b.dataset.export);
    })
  );
  return () => {
    if (dlg.open) return;
    if (!$('#seriesSize').value || state.range?.size) $('#seriesSize').value = Math.min(500, state.range?.size || 40);
    update();
    updateSeries();
    dlg.returnValue = '';
    dlg.showModal();
  };
}

// ---------------------------------------------------------------- tareas largas
/**
 * Ejecuta una tarea con una ventana de progreso que bloquea el resto de la interfaz y permite cancelar.
 * task(job) consulta job.cancelled, avisa con job.update(texto, hechos, total) y devuelve el mensaje final (null: cerrar sin más).
 */
async function runJob(title, task) {
  if (state.job) return;
  const dlg = $('#jobDialog');
  const close = $('#jobClose');
  const started = Date.now();
  let finish;
  const job = { cancelled: false, folder: false, finished: new Promise((r) => (finish = r)) };
  job.update = (text, done, total) => {
    $('#jobText').textContent = job.cancelled ? 'Cancelando…' : text;
    $('#jobBar').style.width = `${total ? Math.round((done / total) * 100) : 0}%`;
    const left = done && total ? ((Date.now() - started) / done) * (total - done) : 0;
    $('#jobEta').textContent = left > 90000 ? `Quedan unos ${Math.round(left / 60000)} minutos` : left ? `Quedan unos ${Math.max(5, Math.round(left / 5000) * 5)} segundos` : '';
  };
  job.cancel = () => {
    job.cancelled = true;
    close.disabled = true;
    $('#jobText').textContent = 'Cancelando…';
    $('#jobEta').textContent = '';
  };
  state.job = job;
  $('#jobTitle').textContent = title;
  $('#jobFolder').hidden = true;
  close.textContent = 'Cancelar';
  close.disabled = false;
  close.onclick = job.cancel;
  dlg.oncancel = (e) => {
    e.preventDefault(); // Esc cancela la tarea; la ventana se cierra cuando para de verdad
    if (!job.cancelled) job.cancel();
  };
  job.update('Preparando…', 0, 0);
  dlg.showModal();
  let message = null;
  try {
    message = await task(job);
  } catch (err) {
    message = errMsg(err);
  }
  state.job = null;
  finish();
  if (!message) return dlg.close();
  if (!job.cancelled) $('#jobBar').style.width = '100%';
  $('#jobText').textContent = message;
  $('#jobEta').textContent = '';
  $('#jobFolder').hidden = !job.folder;
  $('#jobFolder').onclick = () => api.openFolder();
  close.textContent = 'Cerrar';
  close.disabled = false;
  close.onclick = () => dlg.close();
  dlg.oncancel = null;
}

// ---------------------------------------------------------------- proyectos
async function serializeProject() {
  for (const it of state.items) {
    if (it.aiMask && !it.maskUrl && it.edit?.cutout && cutMode(it) === 'ai') it.maskUrl = await encodeMask(it.aiMask);
  }
  return JSON.stringify(
    {
      app: 'collageterest',
      version: 1,
      savedAt: new Date().toISOString(),
      settings: state.settings,
      sources: state.sources,
      items: [...state.items]
        .filter((it) => it.status === 'ready')
        .sort((a, b) => a.order - b.order)
        .map(({ id, title, description, pinUrl, link, imageUrl, fallbackUrl, board, sourceId, localPath, fileName, selected, out, pos, order, w, h, edit, maskUrl }) => ({
          id, title, description, pinUrl, link, imageUrl, fallbackUrl, board, sourceId, localPath, fileName, selected, out, pos, order, width: w, height: h, edit: edit || null,
          mask: (edit?.cutout && edit.cutMode === 'ai' && maskUrl) || undefined,
        })),
      free: state.free,
      composed: [...state.composed],
      // texto en vez de números: un tramo abierto («80-») no cabe en JSON
      range: state.range && { sourceId: state.range.sourceId, text: formatRanges(state.range.ranges), size: state.range.size },
    },
    null,
    2
  );
}

/** Devuelve true si el proyecto quedó guardado. */
async function saveProject() {
  try {
    const saved = await api.saveFile({
      defaultName: state.projectPath || `${(state.settings.title || 'collage').replace(/[\\/:*?"<>|]+/g, '').trim() || 'collage'}.collage`,
      filters: [{ name: 'Proyecto Collageterest', extensions: ['collage'] }],
      text: await serializeProject(),
    });
    if (!saved) return false;
    state.projectPath = saved;
    state.dirty = false;
    updateProjectName();
    toast('Proyecto guardado.');
    return true;
  } catch (err) {
    toast(`No se pudo guardar: ${errMsg(err)}`, 'error', 7000);
    return false;
  }
}

function resetProject() {
  state.items.forEach((it) => {
    it.bitmap?.close?.();
    if (it.thumb) URL.revokeObjectURL(it.thumb);
  });
  state.items.forEach((it) => it.cutBitmap?.close?.());
  state.items = [];
  state.sources = [];
  state.projectPath = null;
  state.activeId = null;
  state.free = null;
  state.composed = new Set();
  state.cropping = null;
  setRange(null);
  state.order = 0;
  state.settings = { ...state.settings, title: '', subtitle: '', heroId: null };
  state.result = { summary: {}, recs: [] };
  state.dirty = false;
  renderSources();
  renderLibrary();
  renderInsights();
  syncDesignPanel();
  updateProjectName();
  resetHistory();
  scheduleRender();
}

async function openProject(file) {
  const f = file || (await api.openProject());
  if (!f) return;
  let data;
  try {
    data = JSON.parse(f.text);
    if (data.app !== 'collageterest') throw new Error('No es un proyecto de Collageterest.');
  } catch (err) {
    return toast(errMsg(err), 'error');
  }
  resetProject();
  state.settings = { ...DEFAULT_SETTINGS, ...data.settings };
  state.sources = data.sources || [];
  state.projectPath = f.path;
  const items = (data.items || []).map((d) => Object.assign(makeItem(d), { edit: d.edit || undefined, maskUrl: d.mask || null }));
  state.free = data.free || null;
  state.composed = new Set(data.composed || []);
  state.order = items.reduce((m, it) => Math.max(m, it.order + 1), 0);
  state.items = items;
  ensurePositions();
  if (data.range) {
    try {
      setRange({ sourceId: data.range.sourceId, ranges: parseRanges(data.range.text), size: data.range.size || null });
    } catch {
      setRange(null);
    }
  }
  syncDesignPanel();
  renderSources();
  renderLibrary();
  status('Recuperando imágenes del proyecto…');
  const remote = items.filter((it) => it.imageUrl);
  const local = items.filter((it) => !it.imageUrl && it.localPath);
  if (remote.length) await downloadInto(remote);
  if (local.length) {
    const res = await api.readLocalFiles(local.map((it) => it.localPath));
    for (let i = 0; i < res.length; i++) {
      if (res[i].ok) await ingestBlob(local[i], new Blob([res[i].data]));
      else local[i].status = 'error';
    }
  }
  const missing = items.filter((it) => it.status !== 'ready').length;
  await ensureCutBitmaps();
  resetHistory();
  state.dirty = false;
  updateProjectName();
  renderLibrary();
  scheduleRender();
  status(`Proyecto abierto: ${items.length - missing} imágenes${missing ? ` (${missing} no disponibles)` : ''}.`);
}

// ---------------------------------------------------------------- pestañas, zoom, eventos
function switchTab(side, name) {
  const panel = side === 'left' ? $('.panel.left') : $('.panel.right');
  $$('.tab', panel).forEach((t) => t.classList.toggle('active', t.dataset.tab === name));
  $$('.tab-panel', panel).forEach((p) => p.classList.toggle('active', p.dataset.panel === name));
}

function setupPreviewInteractions() {
  const canvas = $('#preview');
  const tip = $('#tooltip');
  const toCanvas = (e) => {
    const r = canvas.getBoundingClientRect();
    const size = currentSize();
    return { x: ((e.clientX - r.left) / r.width) * size.width, y: ((e.clientY - r.top) / r.height) * size.height };
  };
  canvas.addEventListener('mousemove', (e) => {
    if (!state.plan) return;
    if (editor?.isDragging() || state.cropping) {
      tip.hidden = true;
      return;
    }
    const p = toCanvas(e);
    const cell = hitTest(state.plan, p.x, p.y);
    if (!cell) {
      tip.hidden = true;
      return;
    }
    const it = cell.item;
    const sw = (it.analysis?.palette || []).slice(0, 5).map((c) => `<i class="sw" style="background:${c.hex}"></i>`).join('');
    tip.innerHTML = `<b></b><div class="muted"></div><div style="margin-top:4px">${sw}</div>`;
    tip.querySelector('b').textContent = `#${cell.number} ${it.title || it.fileName || 'Sin título'}`;
    tip.querySelector('.muted').textContent = [it.board, it.pos && `pin ${it.pos}`, `${it.w}×${it.h}px`].filter(Boolean).join(' · ');
    tip.hidden = false;
    tip.style.left = `${Math.min(e.clientX + 14, window.innerWidth - 310)}px`;
    tip.style.top = `${e.clientY + 14}px`;
  });
  canvas.addEventListener('mouseleave', () => (tip.hidden = true));
  canvas.addEventListener('pointerdown', () => (tip.hidden = true));
  const zoomStep = (dir) => {
    const size = currentSize();
    const wrap = $('#canvasWrap');
    const fit = Math.min((wrap.clientWidth - 56) / size.width, (wrap.clientHeight - 56) / size.height);
    const cur = state.zoom || fit;
    state.zoom = Math.min(4, Math.max(0.02, cur * (dir > 0 ? 1.25 : 0.8)));
    scheduleRender({ analysis: false });
  };
  $('#zoomIn').onclick = () => zoomStep(1);
  $('#zoomOut').onclick = () => zoomStep(-1);
  $('#zoomFit').onclick = () => {
    state.zoom = 0;
    scheduleRender({ analysis: false });
  };
  $('#canvasWrap').addEventListener(
    'wheel',
    (e) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      zoomStep(-e.deltaY);
    },
    { passive: false }
  );
  new ResizeObserver(() => scheduleRender({ analysis: false })).observe($('#canvasWrap'));
}

function setupDragDrop() {
  const overlay = $('#dropOverlay');
  let depth = 0;
  const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
  window.addEventListener('dragenter', (e) => {
    if (!hasFiles(e)) return;
    depth++;
    overlay.hidden = false;
  });
  window.addEventListener('dragleave', (e) => {
    if (!hasFiles(e)) return;
    depth = Math.max(0, depth - 1);
    if (!depth) overlay.hidden = true;
  });
  window.addEventListener('dragover', (e) => {
    if (hasFiles(e)) e.preventDefault();
  });
  window.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    depth = 0;
    overlay.hidden = true;
    if (state.job) return;
    const files = [...e.dataTransfer.files];
    const collage = files.find((f) => /\.collage$/i.test(f.name));
    if (collage) {
      collage.text().then((text) => openProject({ path: api.pathForFile(collage), text }));
      return;
    }
    importFiles(files);
  });
  // pegar URL de tablero o imágenes desde el portapapeles
  window.addEventListener('paste', (e) => {
    if (state.job || e.target.closest('input, textarea')) return;
    const files = [...(e.clipboardData?.files || [])];
    if (files.length) return importFiles(files);
    const text = e.clipboardData?.getData('text') || '';
    if (/pinterest\.|pin\.it/i.test(text)) {
      $('#boardUrl').value = text.trim();
      switchTab('left', 'sources');
      const ranges = formRanges();
      if (ranges) loadBoard(text.trim(), $('#boardMode').value, { ranges, fresh: true });
    }
  });
}

async function setupApiPanel() {
  const refresh = async () => {
    const t = await api.getToken();
    $('#tokenStatus').textContent = t.configured ? `Token guardado (${t.preview}).` : 'Sin token configurado.';
  };
  $('#saveToken').onclick = async () => {
    await api.setToken($('#apiToken').value.trim());
    $('#apiToken').value = '';
    await refresh();
    toast('Token actualizado.');
  };
  $('#listBoards').onclick = async () => {
    const ul = $('#apiBoards');
    ul.innerHTML = '<li class="muted">Cargando…</li>';
    try {
      const boards = await api.listBoards();
      ul.innerHTML = '';
      if (!boards.length) ul.innerHTML = '<li class="muted">No hay tableros.</li>';
      for (const b of boards) {
        const li = document.createElement('li');
        li.innerHTML = `<span class="name"></span><span class="meta"></span><button class="btn small">Cargar</button>`;
        $('.name', li).textContent = b.name;
        $('.meta', li).textContent = b.pinCount ?? '';
        $('button', li).onclick = () => {
          const ranges = formRanges();
          if (ranges) loadBoard(b.name, 'api', { boardId: b.id, ranges, fresh: true });
        };
        ul.appendChild(li);
      }
    } catch (err) {
      ul.innerHTML = '';
      toast(errMsg(err), 'error');
    }
  };
  await refresh();
}

async function confirmDiscard() {
  if (!state.dirty || !state.items.length) return true;
  return window.confirm('Hay cambios sin guardar. ¿Continuar y descartarlos?');
}

// ---------------------------------------------------------------- actualizaciones
function setupUpdates(platform) {
  const btn = $('#updateBtn');
  let announced = null;
  const show = (u) => {
    if (!u) return;
    const labels = {
      available: `Actualizar a ${u.version}`,
      downloading: `Descargando ${u.percent} %`,
      ready: platform === 'darwin' ? 'Abrir instalador' : 'Reiniciar y actualizar',
    };
    btn.hidden = !labels[u.status];
    btn.disabled = u.status === 'downloading';
    btn.textContent = labels[u.status] || '';
    btn.title = u.status === 'ready' && platform !== 'darwin' ? 'Si no reinicias ahora, se instalará al cerrar la app' : u.version ? `Tienes disponible la versión ${u.version}` : '';
    if (u.status === 'available' && !u.error && announced !== u.version) {
      announced = u.version;
      toast(`Hay una versión nueva: ${u.version}. Actualiza con el botón verde de arriba.`, 'info', 7000);
    }
    if (!u.manual) return;
    if (u.status === 'none') toast('Ya tienes la última versión.');
    else if (u.status === 'checking') toast('Buscando actualizaciones…');
    else if (u.error) toast(`No se pudo ${u.version ? 'descargar la actualización' : 'comprobar si hay actualizaciones'}: ${u.error}`, 'error', 6000);
  };
  btn.onclick = () => api.runUpdate();
  api.onUpdate(show);
  api.getUpdate().then(show);
}

// ---------------------------------------------------------------- novedades
function showNews(entries) {
  const dlg = $('#newsDialog');
  if (!entries.length || dlg.open) return;
  $('#newsTitle').textContent = `Novedades de Collageterest ${entries[0].version}`;
  $('#newsBody').replaceChildren(
    ...entries.flatMap((n, i) => {
      const ul = el('ul');
      for (const [title, text] of n.items) {
        const li = el('li');
        li.append(el('b', '', title), el('span', '', text));
        ul.append(li);
      }
      return i ? [el('h4', '', `Versión ${n.version}`), ul] : [ul];
    })
  );
  dlg.showModal();
}

/** Tras una actualización enseña lo que ha cambiado, una sola vez. */
function announceVersion({ version, returning, test }) {
  if (!version || test) return;
  const KEY = 'collageterest.version';
  try {
    const used = returning || localStorage.getItem('collageterest.settings') != null;
    const entries = newsSince(version, localStorage.getItem(KEY), used);
    localStorage.setItem(KEY, version);
    showNews(entries);
  } catch {
    /* almacenamiento no disponible */
  }
}

function setupActions(openExport) {
  const actions = {
    new: async () => (await confirmDiscard()) && resetProject(),
    open: async () => (await confirmDiscard()) && openProject(),
    'open-pending': async () => {
      const f = await api.consumePendingOpen();
      if (f && (await confirmDiscard())) openProject(f);
    },
    save: saveProject,
    'save-close': async () => api.saveCloseDone(await saveProject()),
    copy: copyCollage,
    export: openExport,
    import: async () => importPaths(await api.pickImages()),
    // Deshacer/rehacer del menú: en campos de texto actúan sobre el texto; si no, sobre el collage.
    news: () => showNews(NEWS.slice(0, 1)),
    undo: () => (document.activeElement?.matches('input, textarea') ? document.execCommand('undo') : undo()),
    redo: () => (document.activeElement?.matches('input, textarea') ? document.execCommand('redo') : redo()),
  };
  $$('[data-action]').forEach((b) => b.addEventListener('click', () => actions[b.dataset.action]?.()));
  api.onMenu(async (a) => {
    // con una tarea en marcha el proyecto está a medias: solo se atiende al cierre (cancelándola antes) y a abrir un archivo (después)
    if (state.job) {
      if (a === 'save-close') state.job.cancel();
      else if (a !== 'open-pending') return;
      await state.job.finished;
    }
    actions[a]?.();
  });
  $$('[data-external]').forEach((a) =>
    a.addEventListener('click', (e) => {
      e.preventDefault();
      api.openExternal(a.href);
    })
  );
  $$('.tab').forEach((t) => t.addEventListener('click', () => switchTab(t.closest('.panel').classList.contains('left') ? 'left' : 'right', t.dataset.tab)));
  $('#boardForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const v = $('#boardUrl').value.trim();
    if (!v) return toast('Pega la URL de un tablero.');
    const ranges = formRanges();
    if (ranges) loadBoard(v, $('#boardMode').value, { ranges, fresh: true });
  });
  $('#clearCache').onclick = async () => {
    await api.clearCache();
    toast('Caché vaciada.');
  };
  api.onProgress((p) => {
    if (p.stage === 'pins') status(`Leyendo pines… ${p.loaded}${p.total ? `/${p.total}` : ''}`);
  });
  window.addEventListener('keydown', (e) => {
    if (state.job || e.target.closest('input, textarea, select')) return;
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      return e.shiftKey ? redo() : undo();
    }
    if (mod && e.key.toLowerCase() === 'y') {
      e.preventDefault();
      return redo();
    }
    if (!mod && editor?.onKey(e)) e.preventDefault();
  });
}

// ---------------------------------------------------------------- arranque
async function init() {
  if (!api) {
    document.body.innerHTML = '<p style="padding:40px">Esta interfaz debe ejecutarse dentro de la app de escritorio.</p>';
    return;
  }
  const info = await api.appInfo().catch(() => ({}));
  if (info.platform === 'darwin') document.body.classList.add('mac');
  setupUpdates(info.platform);
  buildDesignPanel();
  setupLibrary();
  setupPreviewInteractions();
  editor = createEditor({
    state,
    dom: { stage: $('#canvasStage'), canvas: $('#preview'), overlay: $('#overlay') },
    size: currentSize,
    plan: () => state.plan,
    requestRender: () => scheduleRender({ analysis: false }),
    commit: commitEdit,
    enterFree: () => enterFree(),
    select: selectItem,
    toggleCutout,
    openPin: (it) => api.openExternal(it.pinUrl),
    status,
  });
  setupItemTools();
  $('#cutoutAll').onclick = cutoutAll;
  setupRangeBar();
  resetHistory();
  setupDragDrop();
  const openExport = setupExportDialog();
  setupActions(openExport);
  await setupApiPanel();
  renderSources();
  renderLibrary();
  renderInsights();
  updateProjectName();
  scheduleRender();
  const pending = await api.consumePendingOpen();
  if (pending) openProject(pending);
  announceVersion(info);
  window.__collageReady = true;
}

// Comprobación automática usada por `npm run smoke` (CI): ejercita análisis, maquetas y exportación.
window.__smokeCheck = async () => {
  const out = { ok: false, steps: [] };
  try {
    const colors = ['#e63946', '#f1faee', '#a8dadc', '#457b9d', '#1d3557', '#ffb703', '#023047', '#8ecae6'];
    const items = [];
    for (let i = 0; i < colors.length; i++) {
      const w = i % 2 ? 300 : 200;
      const h = i % 3 ? 400 : 220;
      const c = new OffscreenCanvas(w, h);
      const x = c.getContext('2d');
      x.fillStyle = colors[i];
      x.fillRect(0, 0, w, h);
      x.fillStyle = colors[(i + 3) % colors.length];
      x.fillRect(w * 0.1, h * 0.1, w * 0.5, h * 0.2);
      const blob = await c.convertToBlob({ type: 'image/png' });
      const it = makeItem({ id: `smoke-${i}`, title: `dashboard mobile ${i}`, board: 'smoke' });
      await ingestBlob(it, blob);
      items.push(it);
    }
    out.steps.push(`analyzed:${items.filter((i) => i.status === 'ready').length}`);
    const result = analyzeCollection(items, { size: resolveSize(DEFAULT_SETTINGS), settings: DEFAULT_SETTINGS });
    out.steps.push(`palette:${result.summary.palette.length}`, `recs:${result.recs.length}`);
    for (const layout of LAYOUTS.map((l) => l.id)) {
      const settings = { ...DEFAULT_SETTINGS, layout, showPalette: true, title: 'Smoke', showCaptions: true };
      const size = { width: 800, height: 600, dpi: 72, physical: null };
      const plan = planCollage(items, settings, size, result.summary.palette);
      const cv = new OffscreenCanvas(800, 600);
      drawCollage(cv.getContext('2d'), plan, settings);
      if (plan.cells.length !== items.length) throw new Error(`layout ${layout}: ${plan.cells.length} celdas`);
    }
    out.steps.push('layouts');
    // modo «A mano»: recorte, volteo y quitar fondo
    {
      const size = { width: 800, height: 600, dpi: 72, physical: null };
      const base = planCollage(items, { ...DEFAULT_SETTINGS, layout: 'grid' }, size, []);
      const free = seedFromCells(base.cells, 800, 600);
      items[0].edit = { crop: { x: 0.1, y: 0.1, w: 0.5, h: 0.5 }, flip: true };
      const info = await ensureCutBitmap(items[1]);
      if (!(info.removed > 0.3)) throw new Error(`quitar fondo: ${info.removed}`);
      items[1].edit = { cutout: true };
      const settings = { ...DEFAULT_SETTINGS, layout: 'free', shadow: true };
      const plan = planCollage(items, settings, size, [], free);
      const cv = new OffscreenCanvas(800, 600);
      drawCollage(cv.getContext('2d'), plan, settings);
      if (plan.cells.length !== items.length || !plan.cells.every((c) => c.free)) throw new Error('modo libre');
      out.steps.push(`free+cutout:${Math.round(info.removed * 100)}`);
    }
    // quitar fondo con IA: un objeto sobre un degradado (el método de fondo liso no podría)
    {
      const c = new OffscreenCanvas(320, 320);
      const x = c.getContext('2d');
      const g = x.createLinearGradient(0, 0, 320, 320);
      g.addColorStop(0, '#bcd6e6');
      g.addColorStop(1, '#3c5a46');
      x.fillStyle = g;
      x.fillRect(0, 0, 320, 320);
      x.fillStyle = '#c0392b';
      x.beginPath();
      x.arc(160, 160, 80, 0, 7);
      x.fill();
      const t = performance.now();
      const m = await segment(await createImageBitmap(c));
      const at = (px, py) => m.data[Math.round(py * m.h) * m.w + Math.round(px * m.w)];
      if (!(at(0.5, 0.5) > 200 && at(0.05, 0.05) < 50 && at(0.95, 0.95) < 50)) throw new Error(`IA: ${at(0.5, 0.5)}/${at(0.05, 0.05)}`);
      out.steps.push(`ia:${Math.round(performance.now() - t)}ms${window.crossOriginIsolated ? ' multihilo' : ''}`);
    }
    const cv = new OffscreenCanvas(400, 300);
    cv.getContext('2d').fillRect(0, 0, 10, 10);
    const jpg = new Uint8Array(await (await cv.convertToBlob({ type: 'image/jpeg' })).arrayBuffer());
    const pdf = buildPdf(jpg, 595, 842);
    out.steps.push(`pdf:${pdf.length}`);
    out.ok = typeof api.fetchBoard === 'function' && pdf.length > jpg.length;
  } catch (err) {
    out.error = String(err?.stack || err);
  }
  return out;
};

init().catch((err) => {
  console.error(err);
  toast(errMsg(err), 'error', 8000);
});
