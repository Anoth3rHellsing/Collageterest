// Algoritmos de maquetación. Todos son puros: reciben relaciones de aspecto y un área,
// y devuelven rectángulos { index, x, y, w, h, rotation }.
import { rng } from './color.js';

export const LAYOUTS = [
  { id: 'auto', label: 'Auto (recomendado)', hint: 'Elige la maqueta según las proporciones y el número de imágenes.' },
  { id: 'grid', label: 'Cuadrícula', hint: 'Celdas idénticas. Ideal para comparar pantallas lado a lado.' },
  { id: 'masonry', label: 'Masonry', hint: 'Columnas tipo Pinterest. Respeta la proporción de cada imagen.' },
  { id: 'justified', label: 'Filas justificadas', hint: 'Filas de altura uniforme que llenan todo el ancho.' },
  { id: 'hero', label: 'Mosaico con destacado', hint: 'Una imagen protagonista y el resto alrededor.' },
  { id: 'bento', label: 'Bento', hint: 'Bloques de distintos tamaños, estilo bento grid.' },
  { id: 'moodboard', label: 'Moodboard libre', hint: 'Composición orgánica con ligera rotación y solapes.' },
  { id: 'free', label: 'A mano', hint: 'Arrastra, escala, gira, recorta y quita el fondo de cada imagen con el ratón.' },
];

const safeAspect = (a) => (Number.isFinite(a) && a > 0.05 ? Math.min(Math.max(a, 0.2), 5) : 1);

/** Columnas por defecto para que las celdas se parezcan a las imágenes. */
export function autoColumns(n, area, avgAspect = 1) {
  if (n <= 1) return 1;
  let best = 1;
  let bestScore = Infinity;
  for (let c = 1; c <= Math.min(n, 24); c++) {
    const rows = Math.ceil(n / c);
    const cellAspect = area.w / c / (area.h / rows);
    const empty = (c * rows - n) / (c * rows);
    const score = Math.abs(Math.log(cellAspect / avgAspect)) + empty * 1.5;
    if (score < bestScore) {
      bestScore = score;
      best = c;
    }
  }
  return best;
}

export function layoutGrid(aspects, area, { gap = 0, columns } = {}) {
  const n = aspects.length;
  if (!n) return [];
  const avg = aspects.reduce((s, a) => s + safeAspect(a), 0) / n;
  const cols = Math.max(1, Math.min(n, columns || autoColumns(n, area, avg)));
  const rows = Math.ceil(n / cols);
  const cw = (area.w - gap * (cols - 1)) / cols;
  const ch = (area.h - gap * (rows - 1)) / rows;
  const out = [];
  for (let i = 0; i < n; i++) {
    const r = Math.floor(i / cols);
    const c = i % cols;
    // centra la última fila si está incompleta
    const inRow = r === rows - 1 ? n - r * cols : cols;
    const offset = ((cols - inRow) * (cw + gap)) / 2;
    out.push({ index: i, x: area.x + offset + c * (cw + gap), y: area.y + r * (ch + gap), w: cw, h: ch, rotation: 0 });
  }
  return out;
}

function masonryPass(aspects, cols, colW, gap) {
  const heights = new Array(cols).fill(0);
  const counts = new Array(cols).fill(0);
  const items = [];
  aspects.forEach((a, i) => {
    let c = 0;
    for (let k = 1; k < cols; k++) if (heights[k] < heights[c] - 0.5) c = k;
    const h = colW / safeAspect(a);
    items.push({ index: i, col: c, y: heights[c] + (counts[c] ? gap : 0), h });
    heights[c] += h + (counts[c] ? gap : 0);
    counts[c]++;
  });
  return { items, heights };
}

export function layoutMasonry(aspects, area, { gap = 0, columns, evenBottom = true } = {}) {
  const n = aspects.length;
  if (!n) return [];
  const colsFor = (c) => {
    const colW = (area.w - gap * (c - 1)) / c;
    const { items, heights } = masonryPass(aspects, c, colW, gap);
    const counts = heights.map((_, k) => items.filter((it) => it.col === k).length);
    return { c, colW, items, heights, counts };
  };
  // Estiramiento vertical que sufre cada columna para llegar exactamente al alto del lienzo.
  const stretchOf = (p, k) => (area.h - gap * (p.counts[k] - 1)) / (p.heights[k] - gap * (p.counts[k] - 1));
  let plan;
  if (columns) plan = colsFor(Math.max(1, Math.min(columns, n)));
  else {
    let best = Infinity;
    for (let c = 1; c <= Math.min(n, 16); c++) {
      const p = colsFor(c);
      let score;
      if (evenBottom) {
        const used = p.heights.map((_, k) => k).filter((k) => p.counts[k] > 0);
        score = used.reduce((s, k) => s + Math.abs(Math.log(stretchOf(p, k))), 0) / used.length;
        score += (p.c - used.length) * 0.5;
      } else {
        const maxH = Math.max(...p.heights);
        const s = Math.min(1, area.h / maxH);
        score = 1 - (s * Math.min(maxH, area.h) * area.w * s) / (area.w * area.h);
      }
      if (score < best) {
        best = score;
        plan = p;
      }
    }
  }
  const { c: cols, items, heights, counts } = plan;
  let { colW } = plan;
  const out = [];
  if (evenBottom) {
    for (let k = 0; k < cols; k++) {
      if (!counts[k]) continue;
      const s = stretchOf(plan, k);
      let y = area.y;
      items
        .filter((it) => it.col === k)
        .forEach((it) => {
          const h = it.h * s;
          out.push({ index: it.index, x: area.x + k * (colW + gap), y, w: colW, h, rotation: 0 });
          y += h + gap;
        });
    }
  } else {
    // escala uniforme para que la columna más alta quepa; se centra el bloque
    const maxH = Math.max(...heights);
    let scale = 1;
    if (maxH > area.h) {
      let newColW = Infinity;
      for (let k = 0; k < cols; k++) {
        if (!counts[k]) continue;
        const inv = (heights[k] - gap * (counts[k] - 1)) / colW;
        newColW = Math.min(newColW, (area.h - gap * (counts[k] - 1)) / inv);
      }
      scale = newColW / colW;
      colW = newColW;
    }
    const totalW = colW * cols + gap * (cols - 1);
    const ox = area.x + (area.w - totalW) / 2;
    const colHeights = [];
    for (let k = 0; k < cols; k++) {
      let y = 0;
      items
        .filter((it) => it.col === k)
        .forEach((it) => {
          const h = it.h * scale;
          out.push({ index: it.index, x: ox + k * (colW + gap), y, w: colW, h, rotation: 0 });
          y += h + gap;
        });
      colHeights.push(y - gap);
    }
    const oy = area.y + Math.max(0, (area.h - Math.max(...colHeights)) / 2);
    out.forEach((r) => (r.y += oy));
  }
  return out.sort((a, b) => a.index - b.index);
}

/** Filas justificadas: todas las filas ocupan el ancho y el conjunto llena exactamente el alto. */
export function layoutJustified(aspects, area, { gap = 0 } = {}) {
  const n = aspects.length;
  if (!n) return [];
  const as = aspects.map(safeAspect);
  const buildRows = (targetH) => {
    const rows = [];
    let row = [];
    let sum = 0;
    as.forEach((a, i) => {
      row.push(i);
      sum += a;
      const rowW = sum * targetH + gap * (row.length - 1);
      if (rowW >= area.w) {
        rows.push(row);
        row = [];
        sum = 0;
      }
    });
    if (row.length) {
      // fusiona una última fila corta con la anterior si queda muy vacía
      const lastW = row.reduce((s, i) => s + as[i], 0) * targetH;
      if (rows.length && lastW < area.w * 0.45) rows[rows.length - 1].push(...row);
      else rows.push(row);
    }
    return rows;
  };
  const heightFor = (rows) =>
    rows.reduce((s, r) => s + (area.w - gap * (r.length - 1)) / r.reduce((t, i) => t + as[i], 0), 0) + gap * (rows.length - 1);

  // búsqueda binaria de la altura de fila objetivo para llenar el alto
  let lo = 10;
  let hi = area.h;
  let rows = buildRows(hi);
  for (let it = 0; it < 30; it++) {
    const mid = (lo + hi) / 2;
    const r = buildRows(mid);
    if (heightFor(r) > area.h) hi = mid;
    else lo = mid;
  }
  rows = buildRows(lo);
  if (heightFor(rows) > area.h * 1.001 || rows.length === 0) rows = buildRows(hi);
  const natural = rows.map((r) => (area.w - gap * (r.length - 1)) / r.reduce((t, i) => t + as[i], 0));
  const scaleY = (area.h - gap * (rows.length - 1)) / natural.reduce((s, v) => s + v, 0);
  const out = [];
  let y = area.y;
  rows.forEach((r, ri) => {
    const rh = natural[ri] * scaleY;
    const nat = natural[ri];
    let x = area.x;
    r.forEach((i) => {
      const w = as[i] * nat;
      out.push({ index: i, x, y, w, h: rh, rotation: 0 });
      x += w + gap;
    });
    y += rh + gap;
  });
  return out.sort((a, b) => a.index - b.index);
}

/** Treemap squarified (Bruls et al.). weights > 0. */
export function squarify(weights, area) {
  const total = weights.reduce((s, w) => s + w, 0) || 1;
  const scaled = weights.map((w, i) => ({ i, v: (w / total) * area.w * area.h }));
  const out = [];
  let rect = { ...area };
  let row = [];
  const worst = (r, side) => {
    const s = r.reduce((a, b) => a + b.v, 0);
    const max = Math.max(...r.map((x) => x.v));
    const min = Math.min(...r.map((x) => x.v));
    return Math.max((side * side * max) / (s * s), (s * s) / (side * side * min));
  };
  const layoutRow = (r) => {
    const s = r.reduce((a, b) => a + b.v, 0);
    if (rect.w >= rect.h) {
      const w = s / rect.h;
      let y = rect.y;
      r.forEach((it) => {
        const h = it.v / w;
        out.push({ index: it.i, x: rect.x, y, w, h });
        y += h;
      });
      rect = { x: rect.x + w, y: rect.y, w: rect.w - w, h: rect.h };
    } else {
      const h = s / rect.w;
      let x = rect.x;
      r.forEach((it) => {
        const w = it.v / h;
        out.push({ index: it.i, x, y: rect.y, w, h });
        x += w;
      });
      rect = { x: rect.x, y: rect.y + h, w: rect.w, h: rect.h - h };
    }
  };
  const items = [...scaled];
  while (items.length) {
    const side = Math.min(rect.w, rect.h);
    const next = items[0];
    if (!row.length || worst([...row, next], side) <= worst(row, side)) {
      row.push(items.shift());
    } else {
      layoutRow(row);
      row = [];
    }
  }
  if (row.length) layoutRow(row);
  return out;
}

function insetRects(rects, area, gap) {
  // aplica el gap como medio gap por lado interior (los bordes exteriores quedan alineados)
  const h = gap / 2;
  const eps = 0.5;
  return rects.map((r) => {
    const left = r.x <= area.x + eps ? 0 : h;
    const top = r.y <= area.y + eps ? 0 : h;
    const right = r.x + r.w >= area.x + area.w - eps ? 0 : h;
    const bottom = r.y + r.h >= area.y + area.h - eps ? 0 : h;
    return { ...r, x: r.x + left, y: r.y + top, w: Math.max(1, r.w - left - right), h: Math.max(1, r.h - top - bottom), rotation: 0 };
  });
}

/** Bento: pesos decrecientes con algunas piezas grandes; los pesos se pueden fijar. */
export function layoutBento(aspects, area, { gap = 0, seed = 3, weights } = {}) {
  const n = aspects.length;
  if (!n) return [];
  const rand = rng(seed);
  const w = weights || aspects.map((_, i) => (i === 0 ? 4 : i < 3 ? 2.2 : 1 + rand() * 0.8));
  const rects = squarify(w, area);
  return insetRects(rects, area, gap).sort((a, b) => a.index - b.index);
}

/** Mosaico: una imagen destacada (index 0) y el resto en filas justificadas. */
export function layoutHero(aspects, area, { gap = 0, heroRatio = 0.5 } = {}) {
  const n = aspects.length;
  if (!n) return [];
  if (n === 1) return [{ index: 0, ...area, rotation: 0 }];
  const landscape = area.w >= area.h;
  let hero;
  let rest;
  if (landscape) {
    const hw = Math.round(area.w * heroRatio);
    hero = { x: area.x, y: area.y, w: hw - gap / 2, h: area.h };
    rest = { x: area.x + hw + gap / 2, y: area.y, w: area.w - hw - gap / 2, h: area.h };
  } else {
    const hh = Math.round(area.h * heroRatio);
    hero = { x: area.x, y: area.y, w: area.w, h: hh - gap / 2 };
    rest = { x: area.x, y: area.y + hh + gap / 2, w: area.w, h: area.h - hh - gap / 2 };
  }
  const others = layoutJustified(aspects.slice(1), rest, { gap }).map((r) => ({ ...r, index: r.index + 1 }));
  return [{ index: 0, ...hero, rotation: 0 }, ...others];
}

/** Moodboard: cuadrícula con jitter, rotación leve y escalas variables. */
export function layoutMoodboard(aspects, area, { gap = 0, seed = 11, rotation = 6, overlap = 0.12 } = {}) {
  const n = aspects.length;
  if (!n) return [];
  const rand = rng(seed);
  const avg = aspects.reduce((s, a) => s + safeAspect(a), 0) / n;
  const cols = autoColumns(n, area, avg);
  const rows = Math.ceil(n / cols);
  const cw = area.w / cols;
  const ch = area.h / rows;
  return aspects.map((a, i) => {
    const r = Math.floor(i / cols);
    const c = i % cols;
    const inRow = r === rows - 1 ? n - r * cols : cols;
    const rowOffset = ((cols - inRow) * cw) / 2;
    const s = 1 + overlap + (rand() - 0.5) * 0.2;
    const asp = safeAspect(a);
    let w = cw * s - gap;
    let h = w / asp;
    if (h > ch * s - gap) {
      h = ch * s - gap;
      w = h * asp;
    }
    const cx = area.x + rowOffset + c * cw + cw / 2 + (rand() - 0.5) * cw * 0.18;
    const cy = area.y + r * ch + ch / 2 + (rand() - 0.5) * ch * 0.18;
    // mantiene dentro del lienzo
    const x = Math.min(Math.max(cx - w / 2, area.x), area.x + area.w - w);
    const y = Math.min(Math.max(cy - h / 2, area.y), area.y + area.h - h);
    return { index: i, x, y, w, h, rotation: (rand() - 0.5) * 2 * rotation, z: rand() };
  });
}

/** Decide una maqueta automáticamente. */
export function pickAutoLayout(aspects, area) {
  const n = aspects.length;
  if (n === 0) return { layout: 'grid', reason: 'Sin imágenes.' };
  const portrait = aspects.filter((a) => a < 0.85).length / n;
  const landscape = aspects.filter((a) => a > 1.15).length / n;
  const mean = aspects.reduce((s, a) => s + Math.log(safeAspect(a)), 0) / n;
  const spread = Math.sqrt(aspects.reduce((s, a) => s + (Math.log(safeAspect(a)) - mean) ** 2, 0) / n);
  if (n <= 5) return { layout: 'hero', reason: 'Pocas imágenes: una protagonista da jerarquía a la composición.' };
  if (spread < 0.12) return { layout: 'grid', reason: 'Proporciones casi idénticas: la cuadrícula no recorta y facilita comparar.' };
  if (portrait > 0.6) return { layout: 'masonry', reason: 'Mayoría de imágenes verticales: masonry respeta su proporción.' };
  if (landscape > 0.6) return { layout: 'justified', reason: 'Mayoría de imágenes horizontales: las filas justificadas aprovechan el ancho.' };
  if (n >= 30 && area.w * area.h > 4e6) return { layout: 'justified', reason: 'Muchas imágenes con proporciones mixtas: filas justificadas minimizan recortes.' };
  return { layout: 'masonry', reason: 'Proporciones mixtas: masonry mantiene cada imagen completa.' };
}

export function computeLayout(layoutId, aspects, area, opts = {}) {
  switch (layoutId) {
    case 'grid':
      return layoutGrid(aspects, area, opts);
    case 'masonry':
      return layoutMasonry(aspects, area, opts);
    case 'justified':
      return layoutJustified(aspects, area, opts);
    case 'hero':
      return layoutHero(aspects, area, opts);
    case 'bento':
      return layoutBento(aspects, area, opts);
    case 'moodboard':
      return layoutMoodboard(aspects, area, opts);
    default:
      return computeLayout(pickAutoLayout(aspects, area).layout, aspects, area, opts);
  }
}
