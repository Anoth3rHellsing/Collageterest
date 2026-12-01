// Dibuja el collage sobre un contexto 2D. Sirve tanto para la vista previa (escalada)
// como para la exportación a tamaño real.
import { computeLayout, pickAutoLayout } from './layouts.js';
import { bestTextOn, hexToRgb } from './color.js';
import { sortItems } from './recommend.js';
import { cropOf, frameRect, defaultEntry, toLocal, FULL_CROP } from './freeform.js';

export const FONT_STACK = '"Inter", "Segoe UI", -apple-system, BlinkMacSystemFont, Roboto, "Helvetica Neue", Arial, sans-serif';

export const DEFAULT_SETTINGS = {
  formatId: 'a3',
  orientation: 'landscape',
  dpi: 150,
  customW: 1920,
  customH: 1080,
  customUnit: 'px',
  layout: 'auto',
  columns: 0,
  gap: 8,
  padding: 24,
  radius: 6,
  shadow: false,
  frame: 0,
  fit: 'cover',
  background: '#f4f2ee',
  sort: 'original',
  seed: 7,
  rotation: 5,
  evenBottom: true,
  heroId: null,
  title: '',
  subtitle: '',
  titleAlign: 'left',
  showPalette: false,
  paletteCount: 6,
  paletteHex: true,
  showCaptions: false,
  showCredits: false,
  showNumbers: false,
};

/** Unidad relativa: 1/1000 del lado corto del lienzo. */
export function unitFor(width, height) {
  return Math.min(width, height) / 1000;
}

/**
 * Calcula la composición (sin dibujar). Devuelve áreas y rectángulos.
 */
export function planCollage(items, settings, size, palette = [], free = null) {
  const W = size.width;
  const H = size.height;
  const u = unitFor(W, H);
  const pad = settings.padding * u;
  const textColor = bestTextOn(hexToRgb(settings.background)).hex;

  let top = pad;
  let bottom = H - pad;
  const header = {};
  if (settings.title || settings.subtitle) {
    header.titleSize = 34 * u;
    header.subtitleSize = 17 * u;
    header.y = top;
    let h = 0;
    if (settings.title) h += header.titleSize * 1.15;
    if (settings.subtitle) h += header.subtitleSize * 1.7;
    header.height = h;
    top += h + Math.max(18 * u, settings.gap * u * 1.5);
  }
  let credits = null;
  if (settings.showCredits) {
    const boards = [...new Set(items.map((it) => it.board).filter(Boolean))];
    const text = `Fuentes: ${boards.length ? boards.join(' · ') : 'imágenes locales'} — ${items.length} referencias`;
    const cs = 12 * u;
    credits = { text, size: cs, y: bottom };
    bottom -= cs * 2.4;
  }
  let paletteBox = null;
  if (settings.showPalette && palette.length) {
    const ph = 46 * u;
    const labelH = settings.paletteHex ? 20 * u : 0;
    paletteBox = { x: pad, y: bottom - ph - labelH, w: W - pad * 2, h: ph, labelH, colors: palette.slice(0, settings.paletteCount) };
    bottom = paletteBox.y - Math.max(16 * u, settings.gap * u * 1.5);
  }

  const area = { x: pad, y: top, w: W - pad * 2, h: Math.max(10, bottom - top) };
  let ordered = sortItems(items, settings.sort, settings.seed);
  let layoutId = settings.layout;
  const captionH = settings.showCaptions ? 13 * u * 1.9 : 0;
  if (layoutId === 'free') {
    // Modo libre: cada imagen en la posición que el usuario le dio con el ratón.
    const entries = free || {};
    let maxZ = Object.values(entries).reduce((m, e) => Math.max(m, e.z || 0), 0);
    const cells = ordered.map((it, i) => {
      const entry = entries[it.id] || defaultEntry(it, W, H, i, ++maxZ);
      const r = frameRect(entry, W, H);
      return { item: it, rect: r, img: { x: r.x, y: r.y, w: r.w, h: Math.max(4, r.h - captionH) }, number: i + 1, free: true };
    });
    cells.sort((a, b) => a.rect.z - b.rect.z);
    return { W, H, u, area, header, paletteBox, credits, cells, layoutId, autoReason: null, textColor, captionH };
  }
  const aspectsRaw = ordered.map((it) => (it.w && it.h ? it.w / it.h : 1));
  let autoReason = null;
  if (layoutId === 'auto') {
    const pick = pickAutoLayout(aspectsRaw, area);
    layoutId = pick.layout;
    autoReason = pick.reason;
  }
  if ((layoutId === 'hero' || layoutId === 'bento') && settings.heroId) {
    const i = ordered.findIndex((it) => it.id === settings.heroId);
    if (i > 0) ordered = [ordered[i], ...ordered.slice(0, i), ...ordered.slice(i + 1)];
  }
  const aspects = ordered.map((it) => (it.w && it.h ? it.w / it.h : 1));
  const gap = settings.gap * u;
  const rects = computeLayout(layoutId, aspects, area, {
    gap,
    columns: settings.columns || undefined,
    seed: settings.seed,
    rotation: settings.rotation,
    evenBottom: settings.evenBottom,
  });
  const cells = rects.map((r) => {
    const it = ordered[r.index];
    const img = { x: r.x, y: r.y, w: r.w, h: Math.max(4, r.h - captionH) };
    return { item: it, rect: r, img, number: r.index + 1 };
  });
  if (layoutId === 'moodboard') cells.sort((a, b) => (a.rect.z ?? 0) - (b.rect.z ?? 0));
  return { W, H, u, area, header, paletteBox, credits, cells, layoutId, autoReason, textColor, captionH };
}

function roundRectPath(ctx, x, y, w, h, r) {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(x, y, w, h, rr);
  else ctx.rect(x, y, w, h);
}

/**
 * Dibuja la región recortada de una imagen dentro de un rectángulo.
 * crop: recorte normalizado del item. flip: espejo horizontal.
 */
export function drawImageFit(ctx, bitmap, srcW, srcH, x, y, w, h, fit, crop = FULL_CROP, flip = false) {
  const rx = crop.x * srcW;
  const ry = crop.y * srcH;
  const rw = crop.w * srcW;
  const rh = crop.h * srcH;
  if (flip) {
    ctx.save();
    ctx.translate(x * 2 + w, 0);
    ctx.scale(-1, 1);
  }
  if (fit === 'contain') {
    const s = Math.min(w / rw, h / rh);
    const dw = rw * s;
    const dh = rh * s;
    ctx.drawImage(bitmap, rx, ry, rw, rh, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
  } else {
    const s = Math.max(w / rw, h / rh);
    const sw = w / s;
    const sh = h / s;
    // sin recorte manual: centrado y algo sesgado hacia arriba (donde suele estar el contenido en capturas UI)
    const bias = crop === FULL_CROP && rh > rw ? 0.3 : 0.5;
    ctx.drawImage(bitmap, rx + (rw - sw) / 2, ry + (rh - sh) * bias, sw, sh, x, y, w, h);
  }
  if (flip) ctx.restore();
}

function ellipsize(ctx, text, maxW) {
  if (ctx.measureText(text).width <= maxW) return text;
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (ctx.measureText(`${text.slice(0, mid)}…`).width <= maxW) lo = mid;
    else hi = mid - 1;
  }
  return `${text.slice(0, lo)}…`;
}

/**
 * Dibuja el collage.
 * ctx: CanvasRenderingContext2D ya escalado (ctx.scale) al tamaño destino.
 */
export function drawCollage(ctx, plan, settings, { highlightId = null, flaggedIds = null } = {}) {
  const { W, H, u } = plan;
  ctx.save();
  ctx.fillStyle = settings.background;
  ctx.fillRect(0, 0, W, H);
  ctx.textBaseline = 'alphabetic';

  // cabecera
  if (plan.header.height) {
    const { titleSize, subtitleSize } = plan.header;
    let y = plan.header.y;
    const align = settings.titleAlign;
    const x = align === 'center' ? W / 2 : plan.area.x;
    ctx.textAlign = align === 'center' ? 'center' : 'left';
    ctx.fillStyle = plan.textColor;
    if (settings.title) {
      ctx.font = `700 ${titleSize}px ${FONT_STACK}`;
      y += titleSize;
      ctx.fillText(ellipsize(ctx, settings.title, plan.area.w), x, y);
      y += titleSize * 0.15;
    }
    if (settings.subtitle) {
      ctx.font = `400 ${subtitleSize}px ${FONT_STACK}`;
      ctx.globalAlpha = 0.7;
      y += subtitleSize * 1.5;
      ctx.fillText(ellipsize(ctx, settings.subtitle, plan.area.w), x, y);
      ctx.globalAlpha = 1;
    }
  }

  const radius = settings.radius * u;
  const frame = settings.frame * u;
  for (const cell of plan.cells) {
    const { item, rect, img } = cell;
    const cut = !!(item.edit?.cutout && item.cutBitmap);
    const bitmap = cut ? item.cutBitmap : item.bitmap;
    const crop = cropOf(item);
    const flip = !!item.edit?.flip;
    // en modo libre la imagen llena su marco tal cual (el usuario ya eligió el recorte)
    const fit = cell.free ? 'cover' : settings.fit;
    ctx.save();
    const cx = rect.x + rect.w / 2;
    const cy = rect.y + rect.h / 2;
    if (rect.rotation) {
      ctx.translate(cx, cy);
      ctx.rotate((rect.rotation * Math.PI) / 180);
      ctx.translate(-cx, -cy);
    }
    if (!cut && (settings.shadow || frame > 0)) {
      ctx.save();
      if (settings.shadow) {
        ctx.shadowColor = 'rgba(0,0,0,0.28)';
        ctx.shadowBlur = 18 * u;
        ctx.shadowOffsetY = 6 * u;
      }
      ctx.fillStyle = frame > 0 ? '#ffffff' : settings.background;
      roundRectPath(ctx, rect.x, rect.y, rect.w, rect.h, radius + (frame > 0 ? frame * 0.3 : 0));
      ctx.fill();
      ctx.restore();
    }
    const fr = cut ? 0 : frame;
    const ix = img.x + fr;
    const iy = img.y + fr;
    const iw = Math.max(1, img.w - fr * 2);
    const ih = Math.max(1, img.h - fr * (plan.captionH ? 1 : 2));
    ctx.save();
    if (cut) {
      // imagen recortada sin fondo: sin esquinas ni marco; la sombra sigue la silueta
      if (settings.shadow) {
        ctx.shadowColor = 'rgba(0,0,0,0.32)';
        ctx.shadowBlur = 16 * u;
        ctx.shadowOffsetY = 6 * u;
      }
      drawImageFit(ctx, bitmap, item.w, item.h, ix, iy, iw, ih, fit === 'cover' && !cell.free ? 'contain' : fit, crop, flip);
    } else if (bitmap) {
      roundRectPath(ctx, ix, iy, iw, ih, radius);
      ctx.clip();
      if (fit === 'contain') {
        ctx.fillStyle = 'rgba(127,127,127,0.08)';
        ctx.fillRect(ix, iy, iw, ih);
      }
      drawImageFit(ctx, bitmap, item.w, item.h, ix, iy, iw, ih, fit, crop, flip);
    } else {
      roundRectPath(ctx, ix, iy, iw, ih, radius);
      ctx.clip();
      ctx.fillStyle = item.analysis?.palette?.[0]?.hex || item.dominantColor || '#cccccc';
      ctx.fillRect(ix, iy, iw, ih);
    }
    ctx.restore();

    if (settings.showNumbers) {
      const r = 14 * u;
      ctx.fillStyle = 'rgba(0,0,0,0.72)';
      ctx.beginPath();
      ctx.arc(ix + r + 6 * u, iy + r + 6 * u, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#fff';
      ctx.font = `600 ${14 * u}px ${FONT_STACK}`;
      ctx.textAlign = 'center';
      ctx.fillText(String(cell.number), ix + r + 6 * u, iy + r + 6 * u + 5 * u);
    }
    if (plan.captionH) {
      ctx.font = `500 ${12 * u}px ${FONT_STACK}`;
      ctx.textAlign = 'left';
      ctx.fillStyle = frame > 0 ? '#222' : plan.textColor;
      ctx.globalAlpha = 0.85;
      const label = item.title || item.board || item.fileName || '';
      ctx.fillText(ellipsize(ctx, label, rect.w - fr * 2), rect.x + fr, img.y + img.h + 13 * u * 1.25);
      ctx.globalAlpha = 1;
    }
    if (highlightId === item.id || (flaggedIds && flaggedIds.has(item.id))) {
      ctx.lineWidth = Math.max(2, 4 * u);
      ctx.strokeStyle = highlightId === item.id ? '#4f8cff' : '#ff9f1a';
      roundRectPath(ctx, ix, iy, iw, ih, radius);
      ctx.stroke();
    }
    ctx.restore();
  }

  // paleta
  if (plan.paletteBox) {
    const p = plan.paletteBox;
    const n = p.colors.length;
    const g = 8 * u;
    const sw = (p.w - g * (n - 1)) / n;
    p.colors.forEach((c, i) => {
      const x = p.x + i * (sw + g);
      ctx.fillStyle = c.hex;
      roundRectPath(ctx, x, p.y, sw, p.h, radius);
      ctx.fill();
      // contorno sutil para que se vean los colores parecidos al fondo
      ctx.strokeStyle = plan.textColor;
      ctx.globalAlpha = 0.12;
      ctx.lineWidth = Math.max(1, u);
      ctx.stroke();
      ctx.globalAlpha = 1;
      if (settings.paletteHex) {
        ctx.fillStyle = plan.textColor;
        ctx.globalAlpha = 0.75;
        ctx.font = `500 ${13 * u}px ${FONT_STACK}`;
        ctx.textAlign = 'left';
        ctx.fillText(c.hex.toUpperCase(), x, p.y + p.h + 15 * u);
        ctx.globalAlpha = 1;
      }
    });
  }
  if (plan.credits) {
    ctx.font = `400 ${plan.credits.size}px ${FONT_STACK}`;
    ctx.fillStyle = plan.textColor;
    ctx.globalAlpha = 0.55;
    ctx.textAlign = 'right';
    ctx.fillText(ellipsize(ctx, plan.credits.text, plan.area.w), plan.area.x + plan.area.w, plan.credits.y);
    ctx.globalAlpha = 1;
  }
  ctx.restore();
}

/** Busca la celda bajo un punto (coordenadas del lienzo de salida), teniendo en cuenta la rotación. */
export function hitTest(plan, x, y) {
  for (let i = plan.cells.length - 1; i >= 0; i--) {
    const { rect } = plan.cells[i];
    const l = toLocal(x, y, rect);
    if (l.x >= 0 && l.y >= 0 && l.x <= rect.w && l.y <= rect.h) return plan.cells[i];
  }
  return null;
}
