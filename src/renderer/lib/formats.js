// Formatos de salida. Los de impresión se definen en mm y dependen del DPI.

export const FORMAT_GROUPS = [
  {
    id: 'print',
    label: 'Impresión',
    formats: [
      { id: 'a5', label: 'A5', w: 148, h: 210, unit: 'mm' },
      { id: 'a4', label: 'A4', w: 210, h: 297, unit: 'mm' },
      { id: 'a3', label: 'A3', w: 297, h: 420, unit: 'mm' },
      { id: 'a2', label: 'A2', w: 420, h: 594, unit: 'mm' },
      { id: 'a1', label: 'A1', w: 594, h: 841, unit: 'mm' },
      { id: 'letter', label: 'Carta (Letter)', w: 215.9, h: 279.4, unit: 'mm' },
      { id: 'tabloid', label: 'Tabloide (11×17")', w: 279.4, h: 431.8, unit: 'mm' },
    ],
  },
  {
    id: 'screen',
    label: 'Pantalla / presentación',
    formats: [
      { id: 'slide169', label: 'Slide 16:9 (1920×1080)', w: 1920, h: 1080, unit: 'px' },
      { id: 'slide43', label: 'Slide 4:3 (1600×1200)', w: 1600, h: 1200, unit: 'px' },
      { id: 'qhd', label: 'QHD (2560×1440)', w: 2560, h: 1440, unit: 'px' },
      { id: '4k', label: '4K UHD (3840×2160)', w: 3840, h: 2160, unit: 'px' },
      { id: 'wallpaper-mac', label: 'Fondo MacBook (2880×1864)', w: 2880, h: 1864, unit: 'px' },
    ],
  },
  {
    id: 'design',
    label: 'Diseño UX/UI',
    formats: [
      { id: 'figma-desktop', label: 'Frame Desktop (1440×1024)', w: 1440, h: 1024, unit: 'px' },
      { id: 'figma-laptop', label: 'Frame Laptop (1280×832)', w: 1280, h: 832, unit: 'px' },
      { id: 'figma-tablet', label: 'Frame Tablet (834×1194)', w: 834, h: 1194, unit: 'px' },
      { id: 'figma-mobile', label: 'Frame Mobile (390×844 @3x)', w: 1170, h: 2532, unit: 'px' },
      { id: 'figjam-board', label: 'Tablero FigJam/Miro (4000×3000)', w: 4000, h: 3000, unit: 'px' },
      { id: 'dribbble', label: 'Shot Dribbble (1600×1200)', w: 1600, h: 1200, unit: 'px' },
      { id: 'behance', label: 'Portada Behance (1400×1100)', w: 1400, h: 1100, unit: 'px' },
    ],
  },
  {
    id: 'social',
    label: 'Redes sociales',
    formats: [
      { id: 'ig-square', label: 'Instagram cuadrado (1080×1080)', w: 1080, h: 1080, unit: 'px' },
      { id: 'ig-portrait', label: 'Instagram vertical (1080×1350)', w: 1080, h: 1350, unit: 'px' },
      { id: 'ig-story', label: 'Story / Reel (1080×1920)', w: 1080, h: 1920, unit: 'px' },
      { id: 'pin', label: 'Pin de Pinterest (1000×1500)', w: 1000, h: 1500, unit: 'px' },
      { id: 'linkedin', label: 'LinkedIn post (1200×627)', w: 1200, h: 627, unit: 'px' },
      { id: 'x-post', label: 'X / Twitter (1600×900)', w: 1600, h: 900, unit: 'px' },
    ],
  },
];

export const ALL_FORMATS = FORMAT_GROUPS.flatMap((g) => g.formats.map((f) => ({ ...f, group: g.id })));

export function findFormat(id) {
  return ALL_FORMATS.find((f) => f.id === id) || null;
}

export const MM_PER_IN = 25.4;

export function toPx(value, unit, dpi) {
  switch (unit) {
    case 'mm':
      return Math.round((value / MM_PER_IN) * dpi);
    case 'cm':
      return Math.round(((value * 10) / MM_PER_IN) * dpi);
    case 'in':
      return Math.round(value * dpi);
    default:
      return Math.round(value);
  }
}

export function fromPx(px, unit, dpi) {
  switch (unit) {
    case 'mm':
      return (px / dpi) * MM_PER_IN;
    case 'cm':
      return ((px / dpi) * MM_PER_IN) / 10;
    case 'in':
      return px / dpi;
    default:
      return px;
  }
}

/** Límite seguro para un canvas de Chromium. */
export const MAX_SIDE = 16384;
export const MAX_AREA = 16384 * 16384 * 0.5;

/**
 * Resuelve el tamaño final en píxeles a partir de los ajustes.
 * settings: { formatId, orientation: 'portrait'|'landscape'|'auto', customW, customH, customUnit, dpi }
 */
export function resolveSize(settings) {
  const dpi = Number(settings.dpi) || 150;
  let w;
  let h;
  let physical = null;
  if (settings.formatId === 'custom') {
    const unit = settings.customUnit || 'px';
    w = toPx(Number(settings.customW) || 1000, unit, dpi);
    h = toPx(Number(settings.customH) || 1000, unit, dpi);
    if (unit !== 'px') physical = { w: Number(settings.customW), h: Number(settings.customH), unit };
  } else {
    const f = findFormat(settings.formatId) || findFormat('a4');
    w = toPx(f.w, f.unit, dpi);
    h = toPx(f.h, f.unit, dpi);
    if (f.unit !== 'px') physical = { w: f.w, h: f.h, unit: f.unit };
    const wantLandscape = settings.orientation === 'landscape';
    const wantPortrait = settings.orientation === 'portrait';
    if ((wantLandscape && h > w) || (wantPortrait && w > h)) {
      [w, h] = [h, w];
      if (physical) physical = { ...physical, w: physical.h, h: physical.w };
    }
  }
  let clamped = false;
  const scale = Math.min(1, MAX_SIDE / Math.max(w, h), Math.sqrt(MAX_AREA / (w * h)));
  if (scale < 1) {
    w = Math.floor(w * scale);
    h = Math.floor(h * scale);
    clamped = true;
  }
  return { width: Math.max(1, w), height: Math.max(1, h), dpi, physical, clamped };
}

/** Puntos PDF (1/72") para el tamaño de página. */
export function pdfPageSize(size) {
  if (size.physical) {
    const toPt = (v, unit) => (unit === 'mm' ? (v / MM_PER_IN) * 72 : unit === 'cm' ? ((v * 10) / MM_PER_IN) * 72 : unit === 'in' ? v * 72 : v);
    return { w: toPt(size.physical.w, size.physical.unit), h: toPt(size.physical.h, size.physical.unit) };
  }
  return { w: (size.width / size.dpi) * 72, h: (size.height / size.dpi) * 72 };
}

export function describeSize(size) {
  const px = `${size.width} × ${size.height} px`;
  if (size.physical) {
    const r = (v) => Math.round(v * 10) / 10;
    return `${r(size.physical.w)} × ${r(size.physical.h)} ${size.physical.unit} · ${size.dpi} ppp · ${px}`;
  }
  return px;
}
