import { FORMAT_GROUPS, resolveSize, describeSize, pdfPageSize, findFormat } from './lib/formats.js';
import { LAYOUTS } from './lib/layouts.js';
import { analyzeCollection, aggregatePalette } from './lib/recommend.js';
import { planCollage, drawCollage, hitTest, DEFAULT_SETTINGS } from './lib/render.js';
import { decodeImage, analyzeBitmap, nextFrame } from './lib/analysis.js';
import { buildPdf, buildTokens, buildMarkdownReport, buildHtmlReport } from './lib/exporters.js';
import { seedFromCells, defaultEntry, entryFromRect, frameRect, cropOf } from './lib/freeform.js';
import { removeBackground } from './lib/cutout.js';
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
  cropping: null, // id de la imagen que se está recortando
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
  if (state.settings.layout === 'free') ensureFreeEntries(items, size);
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
  state.free = seedFromCells(plan.cells, size.width, size.height);
  state.settings.layout = 'free';
  persistSettings();
  markDirty();
  syncDesignPanel();
  state.plan = planCollage(selectedItems(), state.settings, size, currentPalette(), state.free);
  if (!fromLayout) toast('Modo «A mano»: arrastra, escala, gira y recorta cada imagen. Ctrl/Cmd+Z deshace.', 'info', 4500);
  scheduleRender({ analysis: false });
}

function ensureFreeEntries(items, size) {
  if (!state.free) {
    const plan = planCollage(items, { ...state.settings, layout: 'auto' }, size, currentPalette());
    state.free = seedFromCells(plan.cells, size.width, size.height);
  }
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
async function ensureCutBitmap(item) {
  const tol = item.edit?.cutTol ?? 38;
  if (item.cutBitmap && item.cutTolUsed === tol) return item.cutInfo;
  const c = new OffscreenCanvas(item.w, item.h);
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(item.bitmap, 0, 0);
  const img = g.getImageData(0, 0, item.w, item.h);
  const res = removeBackground(img.data, item.w, item.h, { tolerance: tol });
  item.cutBitmap?.close?.();
  item.cutBitmap = await createImageBitmap(new ImageData(res.data, item.w, item.h));
  item.cutTolUsed = tol;
  item.cutInfo = { removed: res.removed, bbox: res.bbox };
  return item.cutInfo;
}

/** Ajusta el recorte a la silueta tras quitar el fondo, manteniendo la escala en modo libre. */
function trimToSilhouette(item, bbox) {
  const m = 0.01;
  const crop = {
    x: Math.max(0, bbox.x / item.w - m),
    y: Math.max(0, bbox.y / item.h - m),
    w: 0,
    h: 0,
  };
  crop.w = Math.min(1 - crop.x, bbox.w / item.w + 2 * m);
  crop.h = Math.min(1 - crop.y, bbox.h / item.h + 2 * m);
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
  item.edit.crop = crop;
}

async function toggleCutout(id) {
  const item = state.items.find((it) => it.id === id);
  if (!item?.bitmap) return;
  item.edit = item.edit || {};
  if (item.edit.cutout) {
    item.edit.cutout = false;
    commitEdit();
    return;
  }
  status('Quitando el fondo…');
  await nextFrame();
  const info = await ensureCutBitmap(item);
  if (info.removed < 0.01) {
    status('Listo.');
    return toast('No se encontró un fondo liso alrededor de esta imagen. Funciona mejor con objetos sobre fondo uniforme.', 'error', 5000);
  }
  item.edit.cutout = true;
  trimToSilhouette(item, info.bbox);
  status(`Fondo quitado (${Math.round(info.removed * 100)} % de la imagen). Ajusta la tolerancia si sobra o falta.`);
  commitEdit();
}

async function ensureCutBitmaps() {
  const pending = state.items.filter((it) => it.edit?.cutout && it.bitmap && (!it.cutBitmap || it.cutTolUsed !== (it.edit.cutTol ?? 38)));
  for (const it of pending) await ensureCutBitmap(it);
  if (pending.length) scheduleRender({ analysis: false });
}

// --- barra de herramientas de la imagen seleccionada ---
function updateItemTools() {
  const it = state.activeId && state.items.find((x) => x.id === state.activeId && x.selected);
  $('#itemTools').hidden = !it;
  $('#undoBtn').disabled = hist.idx <= 0;
  $('#redoBtn').disabled = hist.idx >= hist.stack.length - 1;
  if (!it) return;
  $('[data-tool="crop"]').classList.toggle('on', state.cropping === it.id);
  $('[data-tool="crop"]').textContent = state.cropping === it.id ? 'Terminar recorte' : 'Recortar';
  $('[data-tool="cutout"]').classList.toggle('on', !!it.edit?.cutout);
  $('[data-tool="cutout"]').textContent = it.edit?.cutout ? 'Restaurar fondo' : 'Quitar fondo';
  $('#tolWrap').hidden = !it.edit?.cutout;
  $('#cutTol').value = it.edit?.cutTol ?? 38;
  $('[data-tool="flip"]').classList.toggle('on', !!it.edit?.flip);
}

function setupItemTools() {
  $$('[data-tool]').forEach((b) => b.addEventListener('click', () => editor.run(b.dataset.tool)));
  let tolTimer;
  $('#cutTol').addEventListener('input', (e) => {
    const it = state.items.find((x) => x.id === state.activeId);
    if (!it?.edit?.cutout) return;
    it.edit.cutTol = Number(e.target.value);
    clearTimeout(tolTimer);
    tolTimer = setTimeout(async () => {
      const info = await ensureCutBitmap(it);
      trimToSilhouette(it, info.bbox);
      commitEdit();
    }, 150);
  });
  $('#undoBtn').onclick = undo;
  $('#redoBtn').onclick = redo;
}

// --- deshacer / rehacer ---
const hist = { stack: [], idx: -1 };
const clone = (v) => (v == null ? v : JSON.parse(JSON.stringify(v)));

function snapshot() {
  const edits = {};
  const selected = {};
  for (const it of state.items) {
    edits[it.id] = clone(it.edit) || null;
    selected[it.id] = it.selected;
  }
  return { layout: state.settings.layout, free: clone(state.free), edits, selected };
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
  }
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

async function loadBoard(input, mode, { boardId, limit } = {}) {
  if (state.busy) return toast('Espera a que termine la carga actual.');
  state.busy = true;
  $('#boardSubmit').disabled = true;
  status('Conectando con Pinterest…');
  try {
    const res = await api.fetchBoard({ input, mode, boardId, limit });
    const sourceId = `s${Date.now().toString(36)}`;
    const existing = new Set(state.items.map((it) => it.id));
    const fresh = res.pins
      .map((p) => makeItem({ ...p, id: `pin-${p.id}`, sourceId }))
      .filter((it) => !existing.has(it.id));
    const source = { id: sourceId, title: res.title, input: input || '', boardId: boardId || null, mode: res.mode, count: fresh.length, requestedMode: mode };
    state.sources.push(source);
    state.items.push(...fresh);
    renderSources();
    renderLibrary();
    if (res.warning) toast(res.warning, 'info', 6000);
    status(`«${res.title}»: ${res.pins.length} pines (${fresh.length} nuevos). Descargando…`);
    if (!state.settings.title && state.sources.length === 1) {
      state.settings.title = res.title;
      $('#title').value = res.title;
    }
    markDirty();
    await downloadInto(fresh);
    const failed = fresh.filter((it) => it.status === 'error').length;
    status(`«${res.title}» listo: ${fresh.length - failed} imágenes${failed ? ` (${failed} no se pudieron descargar)` : ''}.`);
    switchTab('left', 'library');
  } catch (err) {
    status('Error al cargar el tablero.');
    toast(errMsg(err), 'error', 7000);
  } finally {
    state.busy = false;
    $('#boardSubmit').disabled = false;
    progress(1, 1);
  }
}

async function importFiles(files) {
  const imgs = files.filter((f) => /^image\//.test(f.type) || /\.(png|jpe?g|webp|gif|avif|bmp)$/i.test(f.name));
  if (!imgs.length) return toast('No hay imágenes en lo que has soltado.');
  const sourceId = ensureLocalSource();
  const items = imgs.map((f) =>
    makeItem({ id: `local-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`, title: f.name.replace(/\.[^.]+$/, ''), fileName: f.name, localPath: api?.pathForFile?.(f) || null, board: 'Imágenes locales', sourceId })
  );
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
  status(`${items.length} imágenes importadas.`);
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
    state.items.push(it);
    items.push(it);
    await ingestBlob(it, new Blob([r.data]));
  }
  updateLocalSourceCount();
  markDirty();
  renderSources();
  renderLibrary();
  scheduleRender();
  status(`${items.length} imágenes importadas.`);
}

function ensureLocalSource() {
  let s = state.sources.find((x) => x.mode === 'local');
  if (!s) {
    s = { id: 'local', title: 'Imágenes locales', mode: 'local', count: 0 };
    state.sources.push(s);
  }
  return s.id;
}
function updateLocalSourceCount() {
  const s = state.sources.find((x) => x.mode === 'local');
  if (s) s.count = state.items.filter((it) => it.sourceId === s.id).length;
}

function removeSource(id) {
  const removed = state.items.filter((it) => it.sourceId === id);
  removed.forEach((it) => {
    it.bitmap?.close?.();
    if (it.thumb) URL.revokeObjectURL(it.thumb);
  });
  state.items = state.items.filter((it) => it.sourceId !== id);
  state.sources = state.sources.filter((s) => s.id !== id);
  markDirty();
  renderSources();
  renderLibrary();
  scheduleRender();
}

// ---------------------------------------------------------------- fuentes
function renderSources() {
  const list = $('#sourceList');
  $('#sourcesCard').hidden = state.sources.length === 0;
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
    .filter((it) => (filter === 'selected' ? it.selected : filter === 'excluded' ? !it.selected : filter === 'flagged' ? flags.has(it.id) : true));
  $('#libraryEmpty').hidden = visible.length > 0;
  $('#libraryEmpty').textContent = state.items.length ? 'No hay imágenes con este filtro.' : 'Aún no hay imágenes.';
  const frag = document.createDocumentFragment();
  for (const it of visible) {
    const el = document.createElement('div');
    el.className = `thumb${it.selected ? '' : ' excluded'}${state.activeId === it.id ? ' active' : ''}`;
    el.draggable = true;
    el.dataset.id = it.id;
    el.title = [it.title, it.board, flags.get(it.id)].filter(Boolean).join('\n');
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
      state.items.forEach((it) => (it.selected = mode === 'all' ? true : mode === 'none' ? false : !it.selected));
      markDirty();
      renderLibrary();
      scheduleRender();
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
      state.items.forEach((it) => ids.has(it.id) && (it.selected = false));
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

const baseName = () => (state.settings.title || 'collage').replace(/[\\/:*?"<>|]+/g, '').trim().slice(0, 80) || 'collage';

async function exportImage(fmt, quality, scale) {
  if (!selectedItems().length) return toast('No hay imágenes en el collage.');
  status('Generando imagen a tamaño completo…');
  await nextFrame();
  try {
    const { canvas, size, W, H } = await renderFull(scale);
    let data;
    let filters;
    let ext = fmt;
    if (fmt === 'pdf') {
      const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: quality / 100 });
      const page = pdfPageSize(size);
      data = buildPdf(new Uint8Array(await blob.arrayBuffer()), page.w, page.h, { title: state.settings.title || 'Collage' });
      filters = [{ name: 'PDF', extensions: ['pdf'] }];
    } else {
      const type = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' }[fmt];
      const blob = await canvas.convertToBlob({ type, quality: quality / 100 });
      data = new Uint8Array(await blob.arrayBuffer());
      filters = [{ name: fmt.toUpperCase(), extensions: [fmt === 'jpg' ? 'jpg' : fmt] }];
      ext = fmt;
    }
    const saved = await api.saveFile({ defaultName: `${baseName()}.${ext}`, filters, data });
    status(saved ? `Exportado: ${saved} (${W}×${H})` : 'Exportación cancelada.');
    if (saved) toast('Collage exportado.');
  } catch (err) {
    status('Error al exportar.');
    toast(errMsg(err), 'error', 6000);
  }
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
    const dataUrl = await new Promise((res) => {
      const fr = new FileReader();
      fr.onload = () => res(fr.result);
      fr.readAsDataURL(blob);
    });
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
  $$('[data-export]', dlg).forEach((b) =>
    b.addEventListener('click', () => {
      dlg.close('cancel');
      exportExtra(b.dataset.export);
    })
  );
  return () => {
    update();
    dlg.returnValue = '';
    dlg.showModal();
  };
}

// ---------------------------------------------------------------- proyectos
function serializeProject() {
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
        .map(({ id, title, description, pinUrl, link, imageUrl, fallbackUrl, board, sourceId, localPath, fileName, selected, order, w, h, edit }) => ({
          id, title, description, pinUrl, link, imageUrl, fallbackUrl, board, sourceId, localPath, fileName, selected, order, width: w, height: h, edit: edit || null,
        })),
      free: state.free,
    },
    null,
    2
  );
}

async function saveProject() {
  const saved = await api.saveFile({
    defaultName: state.projectPath || `${baseName()}.collage`,
    filters: [{ name: 'Proyecto Collageterest', extensions: ['collage'] }],
    text: serializeProject(),
  });
  if (saved) {
    state.projectPath = saved;
    state.dirty = false;
    updateProjectName();
    toast('Proyecto guardado.');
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
  state.cropping = null;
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
  const items = (data.items || []).map((d) => Object.assign(makeItem(d), { edit: d.edit || undefined }));
  state.free = data.free || null;
  state.order = items.reduce((m, it) => Math.max(m, it.order + 1), 0);
  state.items = items;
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
    tip.querySelector('.muted').textContent = `${it.board || ''} · ${it.w}×${it.h}px`;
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
    if (e.target.closest('input, textarea')) return;
    const files = [...(e.clipboardData?.files || [])];
    if (files.length) return importFiles(files);
    const text = e.clipboardData?.getData('text') || '';
    if (/pinterest\.|pin\.it/i.test(text)) {
      $('#boardUrl').value = text.trim();
      switchTab('left', 'sources');
      loadBoard(text.trim(), $('#boardMode').value, { limit: Number($('#boardLimit').value) });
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
        $('button', li).onclick = () => loadBoard(b.name, 'api', { boardId: b.id, limit: Number($('#boardLimit').value) });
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

function setupActions(openExport) {
  const actions = {
    new: async () => (await confirmDiscard()) && resetProject(),
    open: async () => (await confirmDiscard()) && openProject(),
    'open-pending': async () => {
      const f = await api.consumePendingOpen();
      if (f && (await confirmDiscard())) openProject(f);
    },
    save: saveProject,
    copy: copyCollage,
    export: openExport,
    import: async () => importPaths(await api.pickImages()),
    // Deshacer/rehacer del menú: en campos de texto actúan sobre el texto; si no, sobre el collage.
    undo: () => (document.activeElement?.matches('input, textarea') ? document.execCommand('undo') : undo()),
    redo: () => (document.activeElement?.matches('input, textarea') ? document.execCommand('redo') : redo()),
  };
  $$('[data-action]').forEach((b) => b.addEventListener('click', () => actions[b.dataset.action]?.()));
  api.onMenu((a) => actions[a]?.());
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
    loadBoard(v, $('#boardMode').value, { limit: Number($('#boardLimit').value) || 150 });
  });
  $('#clearCache').onclick = async () => {
    await api.clearCache();
    toast('Caché vaciada.');
  };
  api.onProgress((p) => {
    if (p.stage === 'pins') status(`Leyendo pines… ${p.loaded}${p.total ? `/${p.total}` : ''}`);
  });
  window.addEventListener('keydown', (e) => {
    if (e.target.closest('input, textarea, select')) return;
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
  window.addEventListener('beforeunload', (e) => {
    if (state.dirty && state.items.length) e.returnValue = false;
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
