// Edición directa sobre el lienzo con el ratón: seleccionar, mover (con imán), escalar, girar,
// recortar (arrastrar la imagen, rueda para zoom, tiradores para recortar), orden de capas y menú contextual.
import { hitTest } from './lib/render.js';
import {
  frameRect,
  entryFromRect,
  resizeRect,
  rotationFromPointer,
  cropResize,
  panCrop,
  zoomCrop,
  coverCrop,
  cropOf,
  snapMove,
  bounds,
  toLocal,
  hitRect,
  HANDLES,
} from './lib/freeform.js';

const CORNERS = new Set(['nw', 'ne', 'se', 'sw']);

/**
 * host: {
 *   state, dom: { stage, canvas, overlay }, size(), plan(), requestRender(), commit(),
 *   enterFree(), select(id), toggleCutout(id), openPin(item), status(text)
 * }
 */
export function createEditor(host) {
  const { stage, canvas, overlay } = host.dom;
  const st = host.state;

  // ---------- caja de selección ----------
  const box = document.createElement('div');
  box.className = 'sel';
  box.hidden = true;
  for (const h of HANDLES) {
    const d = document.createElement('div');
    d.className = `h ${CORNERS.has(h) ? 'corner' : 'side'}`;
    d.dataset.handle = h;
    box.appendChild(d);
  }
  const rotLine = document.createElement('div');
  rotLine.className = 'rot-line';
  const rot = document.createElement('div');
  rot.className = 'h rot';
  rot.dataset.handle = 'rot';
  rot.title = 'Girar (Mayús: pasos de 15°)';
  box.append(rotLine, rot);
  const guides = document.createElement('div');
  guides.className = 'guides';
  overlay.append(guides, box);

  const menu = document.createElement('div');
  menu.className = 'ctx-menu';
  menu.hidden = true;
  document.body.appendChild(menu);

  let drag = null;
  let wheelTimer = null;
  let nudgeTimer = null;

  // ---------- utilidades ----------
  const size = () => host.size();
  const isFree = () => st.settings.layout === 'free';
  const itemOf = (id) => st.items.find((it) => it.id === id);
  const cellOf = (id) => host.plan()?.cells.find((c) => c.item.id === id) || null;
  const cssScale = () => canvas.clientWidth / size().width;

  function outPoint(e) {
    const r = canvas.getBoundingClientRect();
    const s = size();
    return { x: ((e.clientX - r.left) / r.width) * s.width, y: ((e.clientY - r.top) / r.height) * s.height };
  }

  /** Rectángulo editable de una imagen (marco de la imagen, con rotación). */
  function rectFor(id) {
    const { width: W, height: H } = size();
    if (isFree() && st.free?.[id]) return frameRect(st.free[id], W, H);
    const cell = cellOf(id);
    if (!cell) return null;
    return { ...cell.img, rotation: cell.rect.rotation || 0, z: 0 };
  }

  function setRect(id, rect) {
    const { width: W, height: H } = size();
    st.free[id] = entryFromRect(rect, W, H, st.free[id]?.z ?? 0);
  }

  function ensureEdit(item) {
    item.edit = item.edit || {};
    return item.edit;
  }

  function ensureFree() {
    if (!isFree()) {
      host.enterFree();
      return true;
    }
    return false;
  }

  // ---------- superposición ----------
  function update() {
    const id = st.activeId;
    const r = id && itemOf(id)?.selected ? rectFor(id) : null;
    if (!r) {
      box.hidden = true;
      return;
    }
    const k = cssScale();
    box.hidden = false;
    box.style.left = `${r.x * k}px`;
    box.style.top = `${r.y * k}px`;
    box.style.width = `${r.w * k}px`;
    box.style.height = `${r.h * k}px`;
    box.style.transform = r.rotation ? `rotate(${r.rotation}deg)` : '';
    const cropping = st.cropping === id;
    box.classList.toggle('cropping', cropping);
    // en maquetas automáticas el marco lo fija la maqueta: al recortar solo se mueve/acerca la imagen
    box.classList.toggle('locked', cropping && !isFree());
  }

  function showGuides(list) {
    const k = cssScale();
    guides.replaceChildren(
      ...list.map((g) => {
        const d = document.createElement('div');
        d.className = `guide ${g.type}`;
        if (g.type === 'v') d.style.left = `${g.pos * k}px`;
        else d.style.top = `${g.pos * k}px`;
        return d;
      })
    );
  }

  /** Fantasma de la imagen completa mientras se recorta. ctx en coordenadas del lienzo de salida. */
  function drawCropGhost(ctx) {
    const id = st.cropping;
    const item = id && itemOf(id);
    const r = id && rectFor(id);
    if (!item || !r || !item.bitmap) return;
    const crop = cropOf(item);
    const bmp = item.edit?.cutout && item.cutBitmap ? item.cutBitmap : item.bitmap;
    const sx = r.w / (crop.w * item.w);
    const sy = r.h / (crop.h * item.h);
    const fw = item.w * sx;
    const fh = item.h * sy;
    let gx = -crop.x * item.w * sx;
    const gy = -crop.y * item.h * sy;
    if (item.edit?.flip) gx = r.w - (gx + fw);
    ctx.save();
    ctx.translate(r.x + r.w / 2, r.y + r.h / 2);
    ctx.rotate(((r.rotation || 0) * Math.PI) / 180);
    ctx.translate(-r.w / 2, -r.h / 2);
    const draw = () => {
      if (item.edit?.flip) {
        ctx.save();
        ctx.translate(gx * 2 + fw, 0);
        ctx.scale(-1, 1);
        ctx.drawImage(bmp, gx, gy, fw, fh);
        ctx.restore();
      } else ctx.drawImage(bmp, gx, gy, fw, fh);
    };
    ctx.globalAlpha = 0.35;
    draw();
    ctx.globalAlpha = 1;
    ctx.beginPath();
    ctx.rect(0, 0, r.w, r.h);
    ctx.clip();
    draw();
    ctx.restore();
  }

  // ---------- recorte ----------
  function startCrop(id) {
    const item = itemOf(id);
    const r = rectFor(id);
    if (!item || !r || !item.w) return;
    const edit = ensureEdit(item);
    const frameAspect = r.w / r.h;
    const c = cropOf(item);
    const aspect = (item.w * c.w) / (item.h * c.h);
    if (Math.abs(Math.log(aspect / frameAspect)) > 0.01) edit.crop = coverCrop(item.w, item.h, frameAspect, c);
    st.cropping = id;
    host.select(id);
    host.status(
      isFree()
        ? 'Recortando: arrastra la imagen para encuadrar · rueda para acercar · tiradores para recortar · Enter o Esc para terminar.'
        : 'Recortando: arrastra la imagen para encuadrar · rueda para acercar · Enter o Esc para terminar.'
    );
    host.requestRender();
  }

  function finishCrop() {
    if (!st.cropping) return;
    st.cropping = null;
    host.status('Listo.');
    host.commit();
  }

  function toggleCrop(id) {
    if (st.cropping === id) finishCrop();
    else {
      if (st.cropping) finishCrop();
      startCrop(id);
    }
  }

  // ---------- acciones ----------
  const actions = {
    crop: (id) => toggleCrop(id),
    cutout: (id) => host.toggleCutout(id),
    flip: (id) => {
      const e = ensureEdit(itemOf(id));
      e.flip = !e.flip;
      host.commit();
    },
    front: (id) => {
      ensureFree();
      const max = Math.max(...Object.values(st.free).map((e) => e.z || 0));
      st.free[id].z = max + 1;
      host.commit();
    },
    back: (id) => {
      ensureFree();
      const min = Math.min(...Object.values(st.free).map((e) => e.z || 0));
      st.free[id].z = min - 1;
      host.commit();
    },
    reset: (id) => {
      const item = itemOf(id);
      item.edit = {};
      if (st.cropping === id) st.cropping = null;
      if (isFree() && st.free[id]) {
        const e = st.free[id];
        e.ar = item.w / item.h;
        e.rot = 0;
      }
      host.commit();
    },
    remove: (id) => {
      const item = itemOf(id);
      item.selected = false;
      item.out = true;
      if (st.cropping === id) st.cropping = null;
      host.select(null);
      host.commit();
    },
    open: (id) => {
      const item = itemOf(id);
      if (item?.pinUrl) host.openPin(item);
    },
  };

  function run(action, id = st.activeId) {
    if (!id || !itemOf(id) || !actions[action]) return;
    actions[action](id);
  }

  // ---------- ratón ----------
  function startDrag(kind, e, p, extra = {}) {
    const id = extra.id ?? st.activeId;
    if ((kind === 'resize' || kind === 'rotate' || kind === 'crop') && ensureFree()) host.requestRender(true);
    const item = itemOf(id);
    drag = {
      kind,
      id,
      handle: extra.handle,
      p0: p,
      c0: { x: e.clientX, y: e.clientY },
      rect0: rectFor(id),
      crop0: { ...cropOf(item) },
      moved: false,
    };
    stage.setPointerCapture(e.pointerId);
  }

  stage.addEventListener('pointerdown', (e) => {
    hideMenu();
    if (e.button !== 0 || !host.plan()) return;
    const p = outPoint(e);
    const handle = e.target.dataset?.handle;
    if (handle && st.activeId) {
      e.preventDefault();
      if (handle === 'rot') startDrag('rotate', e, p);
      else startDrag(st.cropping === st.activeId ? 'crop' : 'resize', e, p, { handle });
      return;
    }
    if (st.cropping) {
      const r = rectFor(st.cropping);
      if (r && hitRect(p.x, p.y, r)) {
        startDrag('pan', e, p, { id: st.cropping });
        return;
      }
      finishCrop();
    }
    const cell = hitTest(host.plan(), p.x, p.y);
    host.select(cell ? cell.item.id : null);
    if (cell) startDrag('move', e, p, { id: cell.item.id });
  });

  stage.addEventListener('pointermove', (e) => {
    if (!drag) {
      hoverCursor(e);
      return;
    }
    const p = outPoint(e);
    const item = itemOf(drag.id);
    if (!item) return;
    const { width: W, height: H } = size();
    switch (drag.kind) {
      case 'move': {
        if (!drag.moved) {
          if (Math.hypot(e.clientX - drag.c0.x, e.clientY - drag.c0.y) < 3) return;
          if (ensureFree()) {
            host.requestRender(true);
            drag.rect0 = rectFor(drag.id);
          }
          // la imagen que arrastras pasa al frente para que no quede tapada
          const zs = Object.values(st.free).map((en) => en.z || 0);
          const top = Math.max(...zs);
          if ((st.free[drag.id].z || 0) < top || zs.filter((z) => z === top).length > 1) st.free[drag.id].z = top + 1;
        }
        const r = { ...drag.rect0, x: drag.rect0.x + p.x - drag.p0.x, y: drag.rect0.y + p.y - drag.p0.y };
        let guidesList = [];
        if (!e.altKey) {
          const others = Object.entries(st.free)
            .filter(([id]) => id !== drag.id && itemOf(id)?.selected)
            .map(([, en]) => bounds(frameRect(en, W, H)));
          const snap = snapMove(r, others, W, H, 6 / cssScale());
          r.x += snap.dx;
          r.y += snap.dy;
          guidesList = snap.guides;
        }
        showGuides(guidesList);
        setRect(drag.id, r);
        break;
      }
      case 'resize':
        setRect(drag.id, resizeRect(drag.rect0, drag.handle, p.x, p.y, { keepAspect: !e.shiftKey || !CORNERS.has(drag.handle), min: 16 / cssScale() }));
        break;
      case 'rotate': {
        const cur = rectFor(drag.id);
        setRect(drag.id, { ...cur, rotation: rotationFromPointer(cur, p.x, p.y, { step: e.shiftKey ? 15 : 0 }) });
        break;
      }
      case 'crop': {
        const flip = !!item.edit?.flip;
        // con la imagen volteada se calcula en espejo y se refleja el resultado
        const res = cropResize(
          drag.rect0,
          flip ? mirrorCrop(drag.crop0) : drag.crop0,
          flip ? mirrorHandle(drag.handle) : drag.handle,
          ...mirrorPoint(drag.rect0, p, flip),
          item.w,
          item.h,
          { min: 16 / cssScale() }
        );
        const rect = flip ? mirrorResult(drag.rect0, res.rect) : res.rect;
        ensureEdit(item).crop = flip ? mirrorCrop(res.crop) : res.crop;
        setRect(drag.id, rect);
        break;
      }
      case 'pan': {
        const r = drag.rect0;
        const d = toLocal(p.x, p.y, { ...r, x: 0, y: 0, w: 0, h: 0 });
        const d0 = toLocal(drag.p0.x, drag.p0.y, { ...r, x: 0, y: 0, w: 0, h: 0 });
        const scale = r.w / (drag.crop0.w * item.w);
        const flipSign = item.edit?.flip ? -1 : 1;
        const dx = (-(d.x - d0.x) / scale / item.w) * flipSign;
        const dy = -(d.y - d0.y) / scale / item.h;
        ensureEdit(item).crop = panCrop(drag.crop0, dx, dy);
        break;
      }
      default:
        break;
    }
    drag.moved = true;
    host.requestRender();
  });

  const endDrag = () => {
    if (!drag) return;
    const changed = drag.moved;
    drag = null;
    showGuides([]);
    if (changed) host.commit();
  };
  stage.addEventListener('pointerup', endDrag);
  stage.addEventListener('pointercancel', endDrag);

  stage.addEventListener('dblclick', (e) => {
    const p = outPoint(e);
    const cell = host.plan() && hitTest(host.plan(), p.x, p.y);
    if (cell) toggleCrop(cell.item.id);
  });

  stage.addEventListener(
    'wheel',
    (e) => {
      if (!st.cropping || e.ctrlKey || e.metaKey) return;
      const r = rectFor(st.cropping);
      const p = outPoint(e);
      if (!r || !hitRect(p.x, p.y, r)) return;
      e.preventDefault();
      const item = itemOf(st.cropping);
      const l = toLocal(p.x, p.y, r);
      let ax = Math.min(1, Math.max(0, l.x / r.w));
      if (item.edit?.flip) ax = 1 - ax;
      const ay = Math.min(1, Math.max(0, l.y / r.h));
      ensureEdit(item).crop = zoomCrop(cropOf(item), Math.exp(-e.deltaY * 0.0018), ax, ay);
      host.requestRender();
      clearTimeout(wheelTimer);
      wheelTimer = setTimeout(() => host.commit(), 400);
    },
    { passive: false }
  );

  function hoverCursor(e) {
    if (!host.plan()) return;
    const p = outPoint(e);
    if (st.cropping) {
      const r = rectFor(st.cropping);
      canvas.style.cursor = r && hitRect(p.x, p.y, r) ? 'grab' : 'default';
      return;
    }
    const cell = hitTest(host.plan(), p.x, p.y);
    canvas.style.cursor = cell ? 'move' : 'default';
  }

  // ---------- menú contextual ----------
  function hideMenu() {
    menu.hidden = true;
  }
  stage.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    const p = outPoint(e);
    const cell = host.plan() && hitTest(host.plan(), p.x, p.y);
    if (!cell) return hideMenu();
    const id = cell.item.id;
    host.select(id);
    const item = cell.item;
    const entries = [
      ['crop', st.cropping === id ? 'Terminar recorte' : 'Recortar / encuadrar', 'Doble clic'],
      ['cutout', item.edit?.cutout ? 'Restaurar fondo' : 'Quitar fondo', ''],
      ['flip', 'Voltear horizontal', ''],
      null,
      ['front', 'Traer al frente', ']'],
      ['back', 'Enviar atrás', '['],
      null,
      ['reset', 'Restablecer imagen', ''],
      ['open', 'Abrir pin en Pinterest', '', !item.pinUrl],
      ['remove', 'Quitar del collage', 'Supr'],
    ];
    menu.replaceChildren(
      ...entries.map((en) => {
        if (!en) {
          const hr = document.createElement('hr');
          return hr;
        }
        const [act, label, key, disabled] = en;
        const b = document.createElement('button');
        b.disabled = !!disabled;
        b.innerHTML = '<span></span><kbd></kbd>';
        b.firstChild.textContent = label;
        b.lastChild.textContent = key;
        b.onclick = () => {
          hideMenu();
          run(act, id);
        };
        return b;
      })
    );
    menu.hidden = false;
    const mw = 230;
    menu.style.left = `${Math.min(e.clientX, window.innerWidth - mw - 8)}px`;
    menu.style.top = `${Math.min(e.clientY, window.innerHeight - 330)}px`;
  });
  window.addEventListener('pointerdown', (e) => {
    if (!menu.contains(e.target)) hideMenu();
  });
  window.addEventListener('blur', hideMenu);

  // ---------- arrastrar desde la biblioteca al lienzo ----------
  stage.addEventListener('dragover', (e) => {
    if ([...(e.dataTransfer?.types || [])].includes('text/x-collage-item')) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    }
  });
  stage.addEventListener('drop', (e) => {
    const id = e.dataTransfer?.getData('text/x-collage-item');
    if (!id) return;
    e.preventDefault();
    e.stopPropagation();
    const item = itemOf(id);
    if (!item || item.status !== 'ready') return;
    item.selected = true;
    ensureFree();
    const { width: W, height: H } = size();
    const p = outPoint(e);
    const max = Math.max(0, ...Object.values(st.free).map((en) => en.z || 0));
    const ar = (item.w * cropOf(item).w) / (item.h * cropOf(item).h);
    const w = Math.min(W * 0.4, Math.sqrt(0.1 * W * H * ar));
    st.free[id] = entryFromRect({ x: p.x - w / 2, y: p.y - w / ar / 2, w, h: w / ar, rotation: 0 }, W, H, max + 1);
    host.select(id);
    host.commit();
  });

  // ---------- teclado ----------
  function onKey(e) {
    const id = st.activeId;
    if (e.key === 'Escape') {
      hideMenu();
      if (st.cropping) finishCrop();
      else if (id) host.select(null);
      return true;
    }
    if (!id || !itemOf(id)?.selected) return false;
    if (e.key === 'Enter' && st.cropping) {
      finishCrop();
      return true;
    }
    if (e.key === 'Delete' || e.key === 'Backspace') {
      run('remove');
      return true;
    }
    if (e.key === ']') {
      run('front');
      return true;
    }
    if (e.key === '[') {
      run('back');
      return true;
    }
    if (e.key.startsWith('Arrow')) {
      ensureFree();
      const step = (e.shiftKey ? 10 : 1) / cssScale();
      const r = rectFor(id);
      const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
      const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
      setRect(id, { ...r, x: r.x + dx, y: r.y + dy });
      host.requestRender();
      clearTimeout(nudgeTimer);
      nudgeTimer = setTimeout(() => host.commit(), 400);
      return true;
    }
    return false;
  }

  return { update, drawCropGhost, run, onKey, isDragging: () => !!drag, finishCrop, hideMenu };
}

// --- utilidades de espejo para recortar imágenes volteadas ---
function mirrorHandle(h) {
  return h.replace(/[ew]/g, (c) => (c === 'e' ? 'w' : 'e'));
}
function mirrorCrop(c) {
  return { ...c, x: 1 - c.x - c.w };
}
/** Refleja el puntero respecto al eje vertical del marco (en su sistema girado). */
function mirrorPoint(rect, p, flip) {
  if (!flip) return [p.x, p.y];
  const l = toLocal(p.x, p.y, rect);
  const lx = rect.w - l.x;
  const cx = rect.x + rect.w / 2;
  const cy = rect.y + rect.h / 2;
  const a = ((rect.rotation || 0) * Math.PI) / 180;
  const x = lx - rect.w / 2;
  const y = l.y - rect.h / 2;
  return [cx + x * Math.cos(a) - y * Math.sin(a), cy + x * Math.sin(a) + y * Math.cos(a)];
}
/** Con la imagen volteada, el resultado calculado en espejo se refleja de vuelta sobre el marco original. */
function mirrorResult(rect0, r) {
  const a = ((rect0.rotation || 0) * Math.PI) / 180;
  const c0x = rect0.x + rect0.w / 2;
  const c0y = rect0.y + rect0.h / 2;
  // centro nuevo en coords locales del marco original, reflejado en x
  const dx = r.x + r.w / 2 - c0x;
  const dy = r.y + r.h / 2 - c0y;
  const lx = dx * Math.cos(-a) - dy * Math.sin(-a);
  const ly = dx * Math.sin(-a) + dy * Math.cos(-a);
  const mx = -lx;
  const wx = c0x + mx * Math.cos(a) - ly * Math.sin(a);
  const wy = c0y + mx * Math.sin(a) + ly * Math.cos(a);
  return { ...r, x: wx - r.w / 2, y: wy - r.h / 2 };
}
