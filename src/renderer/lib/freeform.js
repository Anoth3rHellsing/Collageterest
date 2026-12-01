// Geometría del modo libre: posiciones a mano, escalado con rotación, recorte y alineado.
// Funciones puras (testeables en Node).
//
// Una entrada libre guarda la posición de una imagen independientemente del tamaño del lienzo:
//   { cx, cy }  centro, en fracción del ancho/alto del lienzo
//   w           ancho, en fracción del ancho del lienzo
//   ar          proporción del marco (ancho/alto en px)
//   rot         rotación en grados
//   z           orden de apilado
// El recorte (crop) vive en el item y está normalizado a la imagen original: { x, y, w, h } en 0..1.

export const FULL_CROP = Object.freeze({ x: 0, y: 0, w: 1, h: 1 });
const DEG = Math.PI / 180;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

export function cropOf(item) {
  const c = item?.edit?.crop;
  return c && c.w > 0 && c.h > 0 ? c : FULL_CROP;
}

/** Proporción (ancho/alto) de la parte recortada de una imagen, en píxeles. */
export function cropAspect(item) {
  const c = cropOf(item);
  return ((item.w || 1) * c.w) / ((item.h || 1) * c.h);
}

/** Rectángulo en px del lienzo (x, y = esquina superior izquierda sin rotar). */
export function frameRect(entry, W, H) {
  const w = entry.w * W;
  const h = w / entry.ar;
  return { x: entry.cx * W - w / 2, y: entry.cy * H - h / 2, w, h, rotation: entry.rot || 0, z: entry.z || 0 };
}

export function entryFromRect(rect, W, H, z = 0) {
  return { cx: (rect.x + rect.w / 2) / W, cy: (rect.y + rect.h / 2) / H, w: rect.w / W, ar: rect.w / rect.h, rot: rect.rotation || 0, z };
}

function rotate(x, y, deg) {
  const c = Math.cos(deg * DEG);
  const s = Math.sin(deg * DEG);
  return { x: x * c - y * s, y: x * s + y * c };
}

/** Punto del lienzo → coordenadas locales del rectángulo (origen en su esquina superior izquierda). */
export function toLocal(px, py, rect) {
  const cx = rect.x + rect.w / 2;
  const cy = rect.y + rect.h / 2;
  const p = rotate(px - cx, py - cy, -(rect.rotation || 0));
  return { x: p.x + rect.w / 2, y: p.y + rect.h / 2 };
}

/** Punto local del rectángulo → lienzo. */
export function toWorld(lx, ly, rect) {
  const cx = rect.x + rect.w / 2;
  const cy = rect.y + rect.h / 2;
  const p = rotate(lx - rect.w / 2, ly - rect.h / 2, rect.rotation || 0);
  return { x: p.x + cx, y: p.y + cy };
}

export function hitRect(px, py, rect, pad = 0) {
  const l = toLocal(px, py, rect);
  return l.x >= -pad && l.y >= -pad && l.x <= rect.w + pad && l.y <= rect.h + pad;
}

/** Caja envolvente (sin rotación) de un rectángulo girado. */
export function bounds(rect) {
  const pts = [
    [0, 0],
    [rect.w, 0],
    [rect.w, rect.h],
    [0, rect.h],
  ].map(([x, y]) => toWorld(x, y, rect));
  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  return { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
}

/** Convierte las celdas de una maqueta automática en entradas libres. */
export function seedFromCells(cells, W, H) {
  const out = {};
  cells.forEach((cell, i) => {
    const r = cell.img || cell.rect;
    out[cell.item.id] = entryFromRect({ ...r, rotation: cell.rect.rotation || 0 }, W, H, i);
  });
  return out;
}

/** Posición inicial para una imagen nueva en modo libre (cascada desde el centro). */
export function defaultEntry(item, W, H, index, z) {
  const ar = cropAspect(item);
  const targetArea = 0.12 * W * H;
  let w = Math.sqrt(targetArea * ar);
  w = Math.min(w, W * 0.45);
  const off = ((index % 8) - 3.5) * 0.035;
  return { cx: clamp(0.5 + off, 0.1, 0.9), cy: clamp(0.5 + off, 0.1, 0.9), w: w / W, ar, rot: 0, z };
}

export const HANDLES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
const HANDLE_DIR = { nw: [-1, -1], n: [0, -1], ne: [1, -1], e: [1, 0], se: [1, 1], s: [0, 1], sw: [-1, 1], w: [-1, 0] };

/**
 * Escala un rectángulo (posiblemente girado) arrastrando un tirador. La esquina/lado opuesto queda fijo.
 * px, py: puntero en coordenadas del lienzo. keepAspect: mantener proporción (tiradores de esquina).
 */
export function resizeRect(rect, handle, px, py, { keepAspect = true, min = 12 } = {}) {
  const [dx, dy] = HANDLE_DIR[handle];
  const l = toLocal(px, py, rect);
  // ancla: punto opuesto (en coords locales)
  const ax = dx === 0 ? rect.w / 2 : dx > 0 ? 0 : rect.w;
  const ay = dy === 0 ? rect.h / 2 : dy > 0 ? 0 : rect.h;
  let w = dx === 0 ? rect.w : Math.max(min, dx > 0 ? l.x - ax : ax - l.x);
  let h = dy === 0 ? rect.h : Math.max(min, dy > 0 ? l.y - ay : ay - l.y);
  if (keepAspect) {
    const ar = rect.w / rect.h;
    if (dx !== 0 && dy !== 0) {
      // proyecta sobre la diagonal para un escalado suave
      const s = Math.max(w / rect.w, h / rect.h);
      w = Math.max(min, rect.w * s);
      h = w / ar;
    } else if (dx !== 0) h = w / ar;
    else w = h * ar;
  }
  // nuevo centro = ancla (esquina o punto medio del lado opuesto) + medio tamaño hacia el tirador
  const anchorWorld = toWorld(ax, ay, rect);
  const off = rotate(dx === 0 ? 0 : (dx * w) / 2, dy === 0 ? 0 : (dy * h) / 2, rect.rotation || 0);
  const cx = anchorWorld.x + off.x;
  const cy = anchorWorld.y + off.y;
  return { x: cx - w / 2, y: cy - h / 2, w, h, rotation: rect.rotation || 0, z: rect.z };
}

/** Rotación arrastrando el tirador superior. Shift: pasos de 15°. */
export function rotationFromPointer(rect, px, py, { step = 0 } = {}) {
  const cx = rect.x + rect.w / 2;
  const cy = rect.y + rect.h / 2;
  let deg = (Math.atan2(py - cy, px - cx) / DEG) + 90;
  if (deg > 180) deg -= 360;
  if (step) deg = Math.round(deg / step) * step;
  if (Math.abs(deg) < 1.2 && !step) deg = 0; // imán al horizontal
  return deg;
}

/**
 * Recorte con tiradores (modo libre): mover un lado recorta la imagen sin escalarla.
 * Devuelve { rect, crop }.
 */
export function cropResize(rect, crop, handle, px, py, srcW, srcH, { min = 12 } = {}) {
  const [dx, dy] = HANDLE_DIR[handle];
  const l = toLocal(px, py, rect);
  const sx = rect.w / (crop.w * srcW); // px de lienzo por px de imagen
  const sy = rect.h / (crop.h * srcH);
  let left = 0;
  let top = 0;
  let right = rect.w;
  let bottom = rect.h;
  // límites: no salir de la imagen original
  const minLeft = -crop.x * srcW * sx;
  const maxRight = rect.w + (1 - crop.x - crop.w) * srcW * sx;
  const minTop = -crop.y * srcH * sy;
  const maxBottom = rect.h + (1 - crop.y - crop.h) * srcH * sy;
  if (dx < 0) left = clamp(l.x, minLeft, right - min);
  if (dx > 0) right = clamp(l.x, left + min, maxRight);
  if (dy < 0) top = clamp(l.y, minTop, bottom - min);
  if (dy > 0) bottom = clamp(l.y, top + min, maxBottom);
  const newCrop = {
    x: crop.x + left / sx / srcW,
    y: crop.y + top / sy / srcH,
    w: (right - left) / sx / srcW,
    h: (bottom - top) / sy / srcH,
  };
  const w = right - left;
  const h = bottom - top;
  const c = toWorld(left + w / 2, top + h / 2, rect);
  return { rect: { x: c.x - w / 2, y: c.y - h / 2, w, h, rotation: rect.rotation || 0, z: rect.z }, crop: newCrop };
}

/** Desplaza el recorte (mover la imagen dentro del marco). dx, dy en fracción de la imagen. */
export function panCrop(crop, dx, dy) {
  return { ...crop, x: clamp(crop.x + dx, 0, 1 - crop.w), y: clamp(crop.y + dy, 0, 1 - crop.h) };
}

/** Acerca/aleja dentro del marco manteniendo la proporción. factor > 1 = acercar. */
export function zoomCrop(crop, factor, ax = 0.5, ay = 0.5, minSize = 0.05) {
  let w = crop.w / factor;
  let h = crop.h / factor;
  const maxScale = Math.min(1 / w, 1 / h);
  if (maxScale < 1) {
    w *= maxScale;
    h *= maxScale;
  }
  if (w < minSize || h < minSize) {
    const k = Math.max(minSize / w, minSize / h);
    w *= k;
    h *= k;
  }
  const x = crop.x + (crop.w - w) * ax;
  const y = crop.y + (crop.h - h) * ay;
  return { x: clamp(x, 0, 1 - w), y: clamp(y, 0, 1 - h), w, h };
}

/** Recorte que reproduce el "cover" de una celda (útil al empezar a recortar en maquetas automáticas). */
export function coverCrop(srcW, srcH, frameAspect, base = FULL_CROP) {
  const bw = base.w * srcW;
  const bh = base.h * srcH;
  let w = bw;
  let h = bw / frameAspect;
  if (h > bh) {
    h = bh;
    w = bh * frameAspect;
  }
  const biasY = bh > bw ? 0.3 : 0.5;
  return {
    x: base.x + (bw - w) / 2 / srcW,
    y: base.y + ((bh - h) * biasY) / srcH,
    w: w / srcW,
    h: h / srcH,
  };
}

/**
 * Imán al mover: alinea bordes y centros con el lienzo y con otras imágenes.
 * rect: rectángulo propuesto. others: cajas envolventes de las demás. Devuelve { dx, dy, guides }.
 */
export function snapMove(rect, others, W, H, threshold) {
  const b = bounds(rect);
  const xs = [b.x, b.x + b.w / 2, b.x + b.w];
  const ys = [b.y, b.y + b.h / 2, b.y + b.h];
  const tx = [0, W / 2, W];
  const ty = [0, H / 2, H];
  for (const o of others) {
    tx.push(o.x, o.x + o.w / 2, o.x + o.w);
    ty.push(o.y, o.y + o.h / 2, o.y + o.h);
  }
  const best = (vals, targets) => {
    let r = null;
    for (const v of vals) {
      for (const t of targets) {
        const d = t - v;
        if (Math.abs(d) <= threshold && (!r || Math.abs(d) < Math.abs(r.d))) r = { d, pos: t };
      }
    }
    return r;
  };
  const sx = best(xs, tx);
  const sy = best(ys, ty);
  const guides = [];
  if (sx) guides.push({ type: 'v', pos: sx.pos });
  if (sy) guides.push({ type: 'h', pos: sy.pos });
  return { dx: sx ? sx.d : 0, dy: sy ? sy.d : 0, guides };
}
