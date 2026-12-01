// Motor de recomendaciones automáticas para research de UX/UI.
// Entrada: items con { id, w, h, title, description, board, analysis, selected }.
// Salida: { summary, recs } — cada rec puede llevar una acción aplicable desde la UI.
import {
  kmeans,
  mergeSimilar,
  swatch,
  labDistance,
  hammingHex,
  detectHarmony,
  contrastRatio,
  wcagLevel,
  bestTextOn,
  rgbToHex,
  labToRgb,
} from './color.js';
import { topKeywords, detectPatterns } from './keywords.js';
import { pickAutoLayout } from './layouts.js';

const pct = (v) => `${Math.round(v * 100)} %`;
const imgs = (n) => `${n} ${n === 1 ? 'imagen' : 'imágenes'}`;
const median = (arr) => {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/** Paleta global ponderada a partir de las paletas de cada imagen. */
export function aggregatePalette(items, k = 8) {
  const points = [];
  const weights = [];
  for (const it of items) {
    for (const s of it.analysis?.palette || []) {
      points.push(s.lab);
      weights.push(s.weight);
    }
  }
  if (!points.length) return [];
  return mergeSimilar(kmeans(points, k + 3, { weights, iterations: 20 }), 9)
    .slice(0, k)
    .map((c) => swatch(c.lab, c.weight));
}

/** Grupos de duplicados por dHash. Devuelve arrays de ids (el primero se conserva). */
// Además del hash, exige color medio y proporción parecidos: las capturas de UI comparten
// mucha estructura (sidebar + tarjetas) y el hash por sí solo daría falsos positivos.
function sameLook(a, b) {
  if (a.analysis.avgLab && b.analysis.avgLab && labDistance(a.analysis.avgLab, b.analysis.avgLab) > 6) return false;
  if (a.w && a.h && b.w && b.h && Math.abs(Math.log(a.w / a.h / (b.w / b.h))) > 0.1) return false;
  return true;
}

export function findDuplicates(items, threshold = 5) {
  const groups = [];
  const used = new Set();
  for (let i = 0; i < items.length; i++) {
    const a = items[i];
    if (used.has(a.id) || !a.analysis?.hash) continue;
    const group = [a.id];
    for (let j = i + 1; j < items.length; j++) {
      const b = items[j];
      if (used.has(b.id) || !b.analysis?.hash) continue;
      if (hammingHex(a.analysis.hash, b.analysis.hash) <= threshold && sameLook(a, b)) {
        group.push(b.id);
        used.add(b.id);
      }
    }
    if (group.length > 1) {
      used.add(a.id);
      groups.push(group);
    }
  }
  return groups;
}

/** Imágenes cromáticamente atípicas respecto a la mediana del conjunto. */
export function findOutliers(items) {
  const withA = items.filter((it) => it.analysis);
  if (withA.length < 6) return [];
  const med = [0, 1, 2].map((d) => median(withA.map((it) => it.analysis.avgLab[d])));
  const dists = withA.map((it) => ({ id: it.id, d: labDistance(it.analysis.avgLab, med) }));
  const md = median(dists.map((x) => x.d));
  const mad = median(dists.map((x) => Math.abs(x.d - md))) || 1;
  return dists.filter((x) => x.d > md + 3.2 * mad && x.d > 28).map((x) => x.id);
}

/** Descriptores de estilo visual a partir de métricas. */
export function moodTags(stats) {
  const tags = [];
  if (stats.darkShare > 0.5) tags.push({ id: 'dark', label: 'Oscuro', tone: 'dark' });
  else if (stats.brightness > 72) tags.push({ id: 'light', label: 'Luminoso', tone: 'light' });
  if (stats.saturation < 12) tags.push({ id: 'muted', label: 'Desaturado / neutro' });
  else if (stats.saturation > 32 || stats.colorfulness > 55) tags.push({ id: 'vibrant', label: 'Vibrante' });
  else if (stats.brightness > 65 && stats.saturation < 24) tags.push({ id: 'pastel', label: 'Pastel / suave' });
  if (stats.warmth > 0.3) tags.push({ id: 'warm', label: 'Cálido' });
  else if (stats.warmth < -0.3) tags.push({ id: 'cool', label: 'Frío' });
  if (stats.whitespace > 0.45 && stats.edgeDensity < 0.16) tags.push({ id: 'airy', label: 'Mucho espacio en blanco' });
  if (stats.edgeDensity > 0.28) tags.push({ id: 'dense', label: 'Denso / mucha información' });
  if (stats.contrast > 30) tags.push({ id: 'contrast', label: 'Alto contraste' });
  else if (stats.contrast < 14) tags.push({ id: 'lowcontrast', label: 'Bajo contraste' });
  return tags;
}

function typographyFor(tagIds, patternIds) {
  const has = (id) => tagIds.includes(id) || patternIds.includes(id);
  if (has('brutalism')) return { pair: 'Space Grotesk + IBM Plex Mono', why: 'Grotesca con carácter y monoespaciada para el tono crudo del brutalismo.' };
  if (has('dark') && (has('dashboard') || has('saas'))) return { pair: 'Inter + JetBrains Mono', why: 'Sans neutra muy legible en tamaños pequeños y mono para datos y cifras.' };
  if (has('dashboard') || has('dataviz')) return { pair: 'Inter / IBM Plex Sans (cifras tabulares)', why: 'Numerales tabulares y alta legibilidad para tablas y gráficos.' };
  if (has('warm') && has('airy')) return { pair: 'Fraunces + Inter', why: 'Serif editorial cálida para titulares y sans limpia para la interfaz.' };
  if (has('pastel') || has('wellness')) return { pair: 'DM Serif Display + DM Sans', why: 'Contraste suave entre serif y sans, cercano y amable.' };
  if (has('vibrant') || has('illustration')) return { pair: 'Clash Display / Poppins + Nunito', why: 'Formas geométricas y redondeadas que acompañan colores intensos.' };
  if (has('retro')) return { pair: 'Recoleta / Cooper + Work Sans', why: 'Serif con aire retro equilibrada con una sans de trabajo.' };
  if (has('minimal') || has('airy') || has('muted')) return { pair: 'Inter / Geist + Newsreader', why: 'Sans neutra que no compite con el espacio en blanco; serif opcional para acentos.' };
  return { pair: 'Inter + Source Serif', why: 'Combinación versátil y segura para explorar la dirección visual.' };
}

/** Pares de color con contraste suficiente para texto (de la paleta global). */
export function contrastPairs(palette) {
  const pairs = [];
  for (let i = 0; i < palette.length; i++) {
    for (let j = i + 1; j < palette.length; j++) {
      const ratio = contrastRatio(palette[i].rgb, palette[j].rgb);
      if (ratio >= 3) {
        const [bg, fg] = palette[i].L > palette[j].L ? [palette[i], palette[j]] : [palette[j], palette[i]];
        pairs.push({ bg: bg.hex, fg: fg.hex, ratio: Math.round(ratio * 100) / 100, level: wcagLevel(ratio) });
      }
    }
  }
  return pairs.sort((a, b) => b.ratio - a.ratio).slice(0, 6);
}

/** Paleta de rol (fondo, superficie, texto, primario, acento) derivada de la paleta global. */
export function rolePalette(palette, dark) {
  if (!palette.length) return null;
  const byL = [...palette].sort((a, b) => a.L - b.L);
  const chromatic = palette.filter((s) => s.C > 18).sort((a, b) => b.weight * b.C - a.weight * a.C);
  const bg = dark ? byL[0] : byL[byL.length - 1];
  const text = bestTextOn(bg.rgb, [byL[0].rgb, byL[byL.length - 1].rgb, [17, 17, 17], [250, 250, 250]]);
  const surfaceLab = [bg.L + (dark ? 6 : -4), bg.lab[1] * 0.8, bg.lab[2] * 0.8];
  const primary = chromatic[0] || byL[Math.floor(byL.length / 2)];
  const accent = chromatic.find((s) => Math.abs(s.H - primary.H) > 40 && s !== primary) || chromatic[1] || primary;
  const onPrimary = bestTextOn(primary.rgb);
  return {
    background: bg.hex,
    surface: rgbToHex(labToRgb(surfaceLab)),
    text: text.hex,
    textContrast: Math.round(text.ratio * 10) / 10,
    primary: primary.hex,
    onPrimary: onPrimary.hex,
    accent: accent.hex,
  };
}

/**
 * Calcula resumen + recomendaciones.
 * ctx: { size: {width,height,dpi,physical}, settings, cellSizes?: Map(id → {w,h}) }
 */
export function analyzeCollection(allItems, ctx = {}) {
  const items = allItems.filter((it) => it.selected !== false);
  const analyzed = items.filter((it) => it.analysis);
  const recs = [];
  const n = items.length;
  const summary = {
    total: allItems.length,
    selected: n,
    boards: [...new Set(allItems.map((it) => it.board).filter(Boolean))],
  };
  if (!n) {
    recs.push({ id: 'empty', type: 'curation', severity: 'info', title: 'Añade referencias', detail: 'Carga un tablero de Pinterest o importa imágenes para recibir recomendaciones.' });
    return { summary, recs };
  }

  // ---- métricas agregadas ----
  const avg = (f) => (analyzed.length ? analyzed.reduce((s, it) => s + f(it.analysis), 0) / analyzed.length : 0);
  const stats = {
    brightness: avg((a) => a.brightness),
    saturation: avg((a) => a.saturation),
    contrast: avg((a) => a.contrast),
    colorfulness: avg((a) => a.colorfulness),
    warmth: avg((a) => a.warmth),
    edgeDensity: avg((a) => a.edgeDensity),
    whitespace: avg((a) => a.whitespace),
    darkShare: analyzed.length ? analyzed.filter((it) => it.analysis.brightness < 38).length / analyzed.length : 0,
  };
  const palette = aggregatePalette(analyzed, 8);
  const harmony = detectHarmony(palette);
  const tags = moodTags(stats);
  const texts = items.map((it) => `${it.title || ''} ${it.description || ''}`.trim()).filter(Boolean);
  const keywords = topKeywords(texts, 14);
  const patterns = detectPatterns(texts);
  const roles = rolePalette(palette, stats.darkShare > 0.5);
  const typography = typographyFor(
    tags.map((t) => t.id),
    patterns.map((p) => p.id)
  );
  const aspects = items.map((it) => (it.w && it.h ? it.w / it.h : 1));
  const portraitShare = aspects.filter((a) => a < 0.85).length / n;
  const landscapeShare = aspects.filter((a) => a > 1.15).length / n;

  Object.assign(summary, { stats, palette, harmony, tags, keywords, patterns, roles, typography, contrastPairs: contrastPairs(palette), portraitShare, landscapeShare });

  // ---- maqueta ----
  const size = ctx.size || { width: 2480, height: 3508, dpi: 300 };
  const area = { x: 0, y: 0, w: size.width, h: size.height };
  const auto = pickAutoLayout(aspects, area);
  const currentLayout = ctx.settings?.layout;
  if (currentLayout === 'free') {
    // composición hecha a mano: no se sugiere cambiar de maqueta
  } else if (currentLayout && currentLayout !== 'auto' && currentLayout !== auto.layout) {
    recs.push({
      id: 'layout',
      type: 'layout',
      severity: 'tip',
      title: `Prueba la maqueta «${layoutName(auto.layout)}»`,
      detail: auto.reason,
      action: { kind: 'setLayout', value: auto.layout, label: 'Aplicar maqueta' },
    });
  } else {
    recs.push({ id: 'layout-ok', type: 'layout', severity: 'ok', title: `Maqueta adecuada: ${layoutName(auto.layout)}`, detail: auto.reason });
  }

  // ---- formato ----
  const canvasPortrait = size.height > size.width * 1.05;
  const canvasLandscape = size.width > size.height * 1.05;
  if (portraitShare > 0.65 && canvasLandscape) {
    recs.push({
      id: 'orientation',
      type: 'format',
      severity: 'tip',
      title: 'Usa orientación vertical',
      detail: `${pct(portraitShare)} de las imágenes son verticales; en un lienzo horizontal se recortan o quedan pequeñas.`,
      action: { kind: 'setOrientation', value: 'portrait', label: 'Poner en vertical' },
    });
  } else if (landscapeShare > 0.65 && canvasPortrait) {
    recs.push({
      id: 'orientation',
      type: 'format',
      severity: 'tip',
      title: 'Usa orientación horizontal',
      detail: `${pct(landscapeShare)} de las imágenes son horizontales (capturas de escritorio, webs…). Un lienzo apaisado las aprovecha mejor.`,
      action: { kind: 'setOrientation', value: 'landscape', label: 'Poner en horizontal' },
    });
  }
  const areaPerImage = (size.width * size.height) / n;
  const sidePerImage = Math.sqrt(areaPerImage);
  const minSide = size.physical ? 2.5 * (size.dpi / 2.54) : 160; // 2,5 cm en impresión o 160 px en pantalla
  if (sidePerImage < minSide) {
    const suggested = Math.max(4, Math.floor((size.width * size.height) / (minSide * minSide)));
    recs.push({
      id: 'too-many',
      type: 'format',
      severity: 'warn',
      title: 'Demasiadas imágenes para este tamaño',
      detail: `Cada imagen tendría ~${Math.round(sidePerImage)} px de lado. Usa un formato mayor o quédate con unas ${suggested} referencias clave.`,
      action: size.physical
        ? { kind: 'setFormat', value: biggerPrintFormat(ctx.settings?.formatId), label: 'Formato mayor' }
        : { kind: 'setFormat', value: '4k', label: 'Pasar a 4K' },
    });
  } else if (n <= 3 && size.width * size.height > 12e6) {
    recs.push({ id: 'too-few', type: 'format', severity: 'info', title: 'Pocas imágenes para un lienzo tan grande', detail: 'Con 1-3 referencias, un formato de slide o red social luce mejor y pesa menos.', action: { kind: 'setFormat', value: 'slide169', label: 'Usar slide 16:9' } });
  }

  // ---- curación ----
  const dups = findDuplicates(analyzed);
  if (dups.length) {
    const extra = dups.reduce((s, g) => s + g.length - 1, 0);
    recs.push({
      id: 'duplicates',
      type: 'curation',
      severity: 'warn',
      title: `${imgs(extra)} duplicada${extra > 1 ? 's' : ''}`,
      detail: 'Pines repetidos o casi idénticos (repins, recortes). Ocupan espacio sin aportar información nueva.',
      action: { kind: 'deselect', ids: dups.flatMap((g) => g.slice(1)), label: 'Quitar duplicados' },
      ids: dups.flat(),
    });
  }
  if (ctx.cellSizes) {
    const low = [];
    for (const it of items) {
      const cell = ctx.cellSizes.get(it.id);
      if (!cell || !it.w || !it.h) continue;
      const need = Math.max(cell.w / it.w, cell.h / it.h); // factor de ampliación con recorte "cover"
      if (need > 1.6) low.push(it.id);
    }
    if (low.length) {
      recs.push({
        id: 'lowres',
        type: 'curation',
        severity: 'warn',
        title: `${imgs(low.length)} con poca resolución`,
        detail: size.physical
          ? `Se ampliarían más de un 60 % y se verán pixeladas a ${size.dpi} ppp. Baja a 150 ppp, usa más columnas o descártalas.`
          : 'Se ampliarían más de un 60 % y se verán borrosas. Usa más columnas o descártalas.',
        action: size.physical && size.dpi > 150 ? { kind: 'setDpi', value: 150, label: 'Bajar a 150 ppp' } : { kind: 'deselect', ids: low, label: 'Descartarlas' },
        ids: low,
      });
    }
  }
  const outliers = findOutliers(analyzed);
  if (outliers.length && outliers.length <= Math.max(2, n * 0.2)) {
    recs.push({
      id: 'outliers',
      type: 'curation',
      severity: 'tip',
      title: `${imgs(outliers.length)} ${outliers.length > 1 ? 'rompen' : 'rompe'} la coherencia cromática`,
      detail: 'Su color medio se aleja mucho del resto. Revisa si representan una dirección distinta (sepáralas en otro collage) o si sobran.',
      action: { kind: 'deselect', ids: outliers, label: 'Quitarlas del collage' },
      ids: outliers,
    });
  }
  if (summary.boards.length > 1) {
    const counts = summary.boards.map((b) => items.filter((it) => it.board === b).length);
    const max = Math.max(...counts);
    if (max / n > 0.75) {
      recs.push({ id: 'balance', type: 'curation', severity: 'info', title: 'Fuentes desequilibradas', detail: `El ${pct(max / n)} de las imágenes viene de «${summary.boards[counts.indexOf(max)]}». Si comparas direcciones, equilibra el número de referencias por tablero.`, action: { kind: 'setSort', value: 'board', label: 'Agrupar por tablero' } });
    }
  }

  // ---- orden y color ----
  const hueSpread = palette.filter((s) => s.C > 15).length;
  if (hueSpread >= 4 && ctx.settings?.sort !== 'hue') {
    recs.push({ id: 'sort-hue', type: 'color', severity: 'tip', title: 'Ordena por color', detail: 'Hay muchos tonos distintos. Ordenarlos por tono crea un degradado que hace el collage más legible y ayuda a detectar familias cromáticas.', action: { kind: 'setSort', value: 'hue', label: 'Ordenar por tono' } });
  } else if (stats.darkShare > 0.2 && stats.darkShare < 0.8 && ctx.settings?.sort !== 'brightness') {
    recs.push({ id: 'sort-light', type: 'color', severity: 'tip', title: 'Ordena por luminosidad', detail: 'Mezclas de interfaces claras y oscuras: agruparlas por luminosidad evita un collage con "ruido" de contrastes.', action: { kind: 'setSort', value: 'brightness', label: 'Ordenar por luz' } });
  }
  if (roles) {
    const bgNow = ctx.settings?.background;
    const bgSuggest = stats.darkShare > 0.5 ? '#0e0f12' : softBackground(palette);
    if (bgNow && bgNow.toLowerCase() !== bgSuggest.toLowerCase()) {
      recs.push({ id: 'bg', type: 'color', severity: 'tip', title: 'Fondo armonizado con las referencias', detail: stats.darkShare > 0.5 ? 'La mayoría de referencias son oscuras: un fondo casi negro evita bordes brillantes que distraen.' : 'Un neutro tomado de la propia paleta integra las imágenes mejor que el blanco puro.', action: { kind: 'setBackground', value: bgSuggest, label: `Usar ${bgSuggest}` }, swatch: bgSuggest });
    }
  }
  if (!ctx.settings?.showPalette && palette.length) {
    recs.push({ id: 'palette-strip', type: 'color', severity: 'tip', title: 'Añade la paleta al collage', detail: `Armonía ${harmony.label.toLowerCase()}. Incluir la paleta extraída convierte el collage en un moodboard listo para presentar.`, action: { kind: 'toggle', key: 'showPalette', value: true, label: 'Mostrar paleta' } });
  }

  // ---- insights de research ----
  if (stats.darkShare > 0.5) recs.push({ id: 'insight-dark', type: 'research', severity: 'insight', title: `Tendencia dark (${pct(stats.darkShare)})`, detail: 'Predominan interfaces oscuras. Valida contraste de texto secundario (≥ 4,5:1) y define elevación con superficies, no con sombras.' });
  if (stats.whitespace > 0.45) recs.push({ id: 'insight-air', type: 'research', severity: 'insight', title: 'Composiciones aireadas', detail: 'Las referencias usan mucho espacio en blanco: apunta a una jerarquía basada en tipografía y espaciado más que en color.' });
  if (stats.edgeDensity > 0.28) recs.push({ id: 'insight-dense', type: 'research', severity: 'insight', title: 'Alta densidad de información', detail: 'Mucho detalle por pantalla (tablas, dashboards, listados). Revisa agrupación y ritmo vertical para no sobrecargar.' });
  if (patterns.length) {
    const top = patterns.slice(0, 3).map((p) => `${p.label} (${p.count})`).join(', ');
    recs.push({ id: 'insight-patterns', type: 'research', severity: 'insight', title: 'Patrones dominantes', detail: `${top}. Úsalos como etiquetas para agrupar el benchmark.` });
    const platforms = patterns.filter((p) => p.group === 'Plataforma').map((p) => p.id);
    if (platforms.length === 1) {
      recs.push({ id: 'gap-platform', type: 'research', severity: 'tip', title: `Solo referencias ${platforms[0] === 'mobile' ? 'móviles' : 'web'}`, detail: `Añade ejemplos ${platforms[0] === 'mobile' ? 'de escritorio/web' : 'móviles'} para cubrir la experiencia responsive.` });
    }
    const flows = patterns.filter((p) => p.group === 'Flujo' || p.group === 'Componentes');
    if (!flows.length && n >= 10) {
      recs.push({ id: 'gap-components', type: 'research', severity: 'tip', title: 'Faltan referencias de componentes', detail: 'El tablero es sobre todo estético. Para un benchmark accionable añade capturas de flujos (onboarding, checkout) y componentes (formularios, navegación).' });
    }
  } else if (texts.length < n * 0.3) {
    recs.push({ id: 'insight-notext', type: 'research', severity: 'info', title: 'Pines sin descripción', detail: 'Casi no hay títulos ni descripciones: los patrones se infieren solo por el análisis visual.' });
  }
  if (harmony.id === 'diverse' && n >= 8) {
    recs.push({ id: 'insight-diverse', type: 'research', severity: 'tip', title: 'Dirección visual poco definida', detail: 'Las referencias no comparten una armonía clara. Considera dividir el tablero en 2-3 direcciones y hacer un collage por cada una para presentarlas como opciones.' });
  }

  return { summary, recs };
}

function softBackground(palette) {
  const light = [...palette].sort((a, b) => b.L - a.L)[0];
  const lab = [Math.max(94, light.L), light.lab[1] * 0.15, light.lab[2] * 0.15];
  return rgbToHex(labToRgb(lab));
}

const PRINT_ORDER = ['a5', 'a4', 'a3', 'a2', 'a1'];
function biggerPrintFormat(id) {
  const i = PRINT_ORDER.indexOf(id);
  return i >= 0 && i < PRINT_ORDER.length - 1 ? PRINT_ORDER[i + 1] : 'a2';
}

const LAYOUT_NAMES = { grid: 'Cuadrícula', masonry: 'Masonry', justified: 'Filas justificadas', hero: 'Mosaico con destacado', bento: 'Bento', moodboard: 'Moodboard libre' };
function layoutName(id) {
  return LAYOUT_NAMES[id] || id;
}

/** Ordenaciones disponibles. */
export function sortItems(items, mode, seed = 1) {
  const arr = [...items];
  const a = (it) => it.analysis;
  switch (mode) {
    case 'hue':
      return arr.sort((x, y) => hueKey(a(x)) - hueKey(a(y)));
    case 'brightness':
      return arr.sort((x, y) => (a(y)?.brightness ?? 0) - (a(x)?.brightness ?? 0));
    case 'board':
      return arr.sort((x, y) => String(x.board).localeCompare(String(y.board)) || x.order - y.order);
    case 'aspect':
      return arr.sort((x, y) => x.w / x.h - y.w / y.h);
    case 'random': {
      let s = seed;
      const r = () => ((s = (s * 16807) % 2147483647) / 2147483647);
      return arr.map((it) => [r(), it]).sort((p, q) => p[0] - q[0]).map((p) => p[1]);
    }
    default:
      return arr.sort((x, y) => x.order - y.order);
  }
}

function hueKey(an) {
  if (!an) return 999;
  const dom = an.palette.find((s) => s.C > 15);
  if (!dom) return 400 + (100 - an.brightness); // neutros al final, de claro a oscuro
  return (dom.H + 330) % 360; // empieza en rojos/rosas
}
