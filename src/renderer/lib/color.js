// Utilidades de color y análisis de píxeles (funciones puras, testeables en Node).

export function clamp(v, a, b) {
  return Math.min(b, Math.max(a, v));
}

export function hexToRgb(hex) {
  let h = String(hex || '').replace('#', '').trim();
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  const n = parseInt(h.slice(0, 6), 16);
  if (Number.isNaN(n)) return [0, 0, 0];
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function rgbToHex([r, g, b]) {
  return `#${[r, g, b].map((v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0')).join('')}`;
}

function srgbToLinear(c) {
  c /= 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

export function rgbToLab([r, g, b]) {
  const R = srgbToLinear(r);
  const G = srgbToLinear(g);
  const B = srgbToLinear(b);
  let x = (R * 0.4124564 + G * 0.3575761 + B * 0.1804375) / 0.95047;
  let y = R * 0.2126729 + G * 0.7151522 + B * 0.072175;
  let z = (R * 0.0193339 + G * 0.119192 + B * 0.9503041) / 1.08883;
  const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  x = f(x);
  y = f(y);
  z = f(z);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}

export function labToRgb([L, a, bb]) {
  let y = (L + 16) / 116;
  let x = a / 500 + y;
  let z = y - bb / 200;
  const f = (t) => (t ** 3 > 0.008856 ? t ** 3 : (t - 16 / 116) / 7.787);
  x = f(x) * 0.95047;
  y = f(y);
  z = f(z) * 1.08883;
  const lin = [
    x * 3.2404542 - y * 1.5371385 - z * 0.4985314,
    -x * 0.969266 + y * 1.8760108 + z * 0.041556,
    x * 0.0556434 - y * 0.2040259 + z * 1.0572252,
  ];
  return lin.map((c) => {
    const v = c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055;
    return clamp(Math.round(v * 255), 0, 255);
  });
}

export function labDistance(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

/** Croma y tono (grados) en LCh. */
export function labToLch([L, a, b]) {
  const C = Math.hypot(a, b);
  let H = (Math.atan2(b, a) * 180) / Math.PI;
  if (H < 0) H += 360;
  return [L, C, H];
}

export function rgbToHsl([r, g, b]) {
  r /= 255;
  g /= 255;
  b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
  }
  return [h, s, l];
}

export function relativeLuminance(rgb) {
  const [r, g, b] = rgb.map(srgbToLinear);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(rgbA, rgbB) {
  const la = relativeLuminance(rgbA);
  const lb = relativeLuminance(rgbB);
  const [hi, lo] = la > lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
}

export function wcagLevel(ratio) {
  if (ratio >= 7) return 'AAA';
  if (ratio >= 4.5) return 'AA';
  if (ratio >= 3) return 'AA grande';
  return 'No pasa';
}

/** Generador pseudoaleatorio determinista (mulberry32). */
export function rng(seed = 1) {
  let t = seed >>> 0;
  return () => {
    t += 0x6d2b79f5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * k-means en espacio Lab. points: array de [L,a,b]. weights opcional.
 * Devuelve clusters ordenados por peso: [{ lab, weight }]
 */
export function kmeans(points, k, { iterations = 12, seed = 7, weights } = {}) {
  if (!points.length) return [];
  k = Math.min(k, points.length);
  const rand = rng(seed);
  const w = weights || points.map(() => 1);
  // k-means++ para la inicialización
  const centers = [points[Math.floor(rand() * points.length)].slice()];
  const d2 = new Float64Array(points.length);
  while (centers.length < k) {
    let sum = 0;
    for (let i = 0; i < points.length; i++) {
      let best = Infinity;
      for (const c of centers) best = Math.min(best, labDistance(points[i], c) ** 2);
      d2[i] = best * w[i];
      sum += d2[i];
    }
    if (sum === 0) break;
    let r = rand() * sum;
    let idx = 0;
    for (; idx < points.length - 1; idx++) {
      r -= d2[idx];
      if (r <= 0) break;
    }
    centers.push(points[idx].slice());
  }
  const assign = new Int32Array(points.length);
  for (let it = 0; it < iterations; it++) {
    let changed = false;
    for (let i = 0; i < points.length; i++) {
      let best = 0;
      let bestD = Infinity;
      for (let c = 0; c < centers.length; c++) {
        const d = labDistance(points[i], centers[c]);
        if (d < bestD) {
          bestD = d;
          best = c;
        }
      }
      if (assign[i] !== best || it === 0) {
        changed = changed || assign[i] !== best;
        assign[i] = best;
      }
    }
    const sums = centers.map(() => [0, 0, 0, 0]);
    for (let i = 0; i < points.length; i++) {
      const s = sums[assign[i]];
      s[0] += points[i][0] * w[i];
      s[1] += points[i][1] * w[i];
      s[2] += points[i][2] * w[i];
      s[3] += w[i];
    }
    sums.forEach((s, c) => {
      if (s[3] > 0) centers[c] = [s[0] / s[3], s[1] / s[3], s[2] / s[3]];
    });
    if (!changed && it > 0) break;
  }
  const totals = centers.map(() => 0);
  let total = 0;
  for (let i = 0; i < points.length; i++) {
    totals[assign[i]] += w[i];
    total += w[i];
  }
  return centers
    .map((lab, c) => ({ lab, weight: total ? totals[c] / total : 0 }))
    .filter((c) => c.weight > 0)
    .sort((a, b) => b.weight - a.weight);
}

/** Une clusters casi idénticos (ΔE < threshold). */
export function mergeSimilar(clusters, threshold = 10) {
  const out = [];
  for (const c of clusters) {
    const hit = out.find((o) => labDistance(o.lab, c.lab) < threshold);
    if (hit) {
      const tw = hit.weight + c.weight;
      hit.lab = hit.lab.map((v, i) => (v * hit.weight + c.lab[i] * c.weight) / tw);
      hit.weight = tw;
    } else out.push({ lab: c.lab.slice(), weight: c.weight });
  }
  return out.sort((a, b) => b.weight - a.weight);
}

export function swatch(lab, weight = 0) {
  const rgb = labToRgb(lab);
  const [L, C, H] = labToLch(lab);
  return { hex: rgbToHex(rgb), rgb, lab, L, C, H, weight };
}

/** dHash 64 bits a partir de una matriz de grises 9×8. Devuelve string hex de 16 chars. */
export function dHashFromGray(gray9x8) {
  let bits = '';
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) bits += gray9x8[y * 9 + x] > gray9x8[y * 9 + x + 1] ? '1' : '0';
  }
  let hex = '';
  for (let i = 0; i < 64; i += 4) hex += parseInt(bits.slice(i, i + 4), 2).toString(16);
  return hex;
}

export function hammingHex(a, b) {
  if (!a || !b || a.length !== b.length) return 64;
  let d = 0;
  for (let i = 0; i < a.length; i++) {
    let x = parseInt(a[i], 16) ^ parseInt(b[i], 16);
    while (x) {
      d += x & 1;
      x >>= 1;
    }
  }
  return d;
}

/** Reduce RGBA a una matriz de grises (w2×h2) por promedio de cajas. */
export function resampleGray(data, w, h, w2, h2) {
  const out = new Float64Array(w2 * h2);
  for (let y2 = 0; y2 < h2; y2++) {
    const y0 = Math.floor((y2 * h) / h2);
    const y1 = Math.max(y0 + 1, Math.floor(((y2 + 1) * h) / h2));
    for (let x2 = 0; x2 < w2; x2++) {
      const x0 = Math.floor((x2 * w) / w2);
      const x1 = Math.max(x0 + 1, Math.floor(((x2 + 1) * w) / w2));
      let s = 0;
      let n = 0;
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const i = (y * w + x) * 4;
          s += 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
          n++;
        }
      }
      out[y2 * w2 + x2] = n ? s / n : 0;
    }
  }
  return out;
}

/**
 * Análisis completo de una imagen a partir de sus píxeles RGBA (idealmente ≤ 96 px de lado).
 */
export function analyzePixels(data, w, h, { k = 5 } = {}) {
  const labs = [];
  let sumL = 0;
  let sumL2 = 0;
  let sumC = 0;
  let warm = 0;
  let cool = 0;
  let rg = [];
  let yb = [];
  const n = w * h;
  const step = n > 4096 ? Math.ceil(n / 4096) : 1;
  const L = new Float64Array(n);
  for (let p = 0; p < n; p++) {
    const i = p * 4;
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const a = data[i + 3];
    if (a < 16) {
      L[p] = 100;
      continue;
    }
    const lab = rgbToLab([r, g, b]);
    L[p] = lab[0];
    if (p % step === 0) labs.push(lab);
    sumL += lab[0];
    sumL2 += lab[0] * lab[0];
    const C = Math.hypot(lab[1], lab[2]);
    sumC += C;
    if (C > 12) {
      const H = ((Math.atan2(lab[2], lab[1]) * 180) / Math.PI + 360) % 360;
      // tonos cálidos aprox: rojos, naranjas, amarillos (Lab hue ~ 0-100 y >330)
      if (H < 100 || H > 330) warm++;
      else cool++;
    }
    rg.push(r - g);
    yb.push(0.5 * (r + g) - b);
  }
  const count = Math.max(1, rg.length);
  const meanL = sumL / count;
  const stdL = Math.sqrt(Math.max(0, sumL2 / count - meanL * meanL));
  const meanC = sumC / count;

  // colorfulness (Hasler & Süsstrunk 2003)
  const mean = (arr) => arr.reduce((s, v) => s + v, 0) / (arr.length || 1);
  const std = (arr, m) => Math.sqrt(arr.reduce((s, v) => s + (v - m) ** 2, 0) / (arr.length || 1));
  const mrg = mean(rg);
  const myb = mean(yb);
  const colorfulness = Math.hypot(std(rg, mrg), std(yb, myb)) + 0.3 * Math.hypot(mrg, myb);
  rg = yb = null;

  // complejidad visual: densidad de bordes (gradiente de luminancia)
  let edges = 0;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const p = y * w + x;
      const gx = L[p + 1] - L[p - 1];
      const gy = L[p + w] - L[p - w];
      if (Math.hypot(gx, gy) > 12) edges++;
    }
  }
  const edgeDensity = edges / Math.max(1, (w - 2) * (h - 2));

  const clusters = mergeSimilar(kmeans(labs, k + 2, { iterations: 10 }), 8).slice(0, k);
  const palette = clusters.map((c) => swatch(c.lab, c.weight));
  // espacio en blanco / fondo uniforme: peso del cluster dominante si es poco saturado
  const dominant = palette[0];
  const whitespace = dominant && dominant.C < 14 ? dominant.weight : dominant ? dominant.weight * 0.5 : 0;

  const avgLab = labs.length
    ? labs.reduce((s, l) => [s[0] + l[0], s[1] + l[1], s[2] + l[2]], [0, 0, 0]).map((v) => v / labs.length)
    : [50, 0, 0];

  return {
    palette,
    avgLab,
    brightness: meanL, // 0-100
    contrast: stdL, // desviación de L
    saturation: meanC, // croma medio
    colorfulness,
    warmth: warm + cool ? (warm - cool) / (warm + cool) : 0, // -1 frío … 1 cálido
    edgeDensity, // 0-1
    whitespace, // 0-1
    hash: dHashFromGray(resampleGray(data, w, h, 9, 8)),
  };
}

/**
 * Clasifica la armonía cromática de un conjunto de tonos con croma suficiente.
 * hues: array de { H, weight }.
 */
export function detectHarmony(swatches) {
  const chromatic = swatches.filter((s) => s.C > 15 && s.weight > 0.02);
  const achromaticWeight = swatches.filter((s) => s.C <= 15).reduce((a, s) => a + s.weight, 0);
  const totalWeight = swatches.reduce((a, s) => a + s.weight, 0) || 1;
  if (!chromatic.length || achromaticWeight / totalWeight > 0.75) {
    return { id: 'neutral', label: 'Neutra / acromática', detail: 'Predominan blancos, negros y grises.' };
  }
  const hues = chromatic.map((s) => s.H).sort((a, b) => a - b);
  const diff = (a, b) => {
    const d = Math.abs(a - b) % 360;
    return d > 180 ? 360 - d : d;
  };
  let maxGap = 0;
  for (let i = 0; i < hues.length; i++) {
    const next = i === hues.length - 1 ? hues[0] + 360 : hues[i + 1];
    maxGap = Math.max(maxGap, next - hues[i]);
  }
  const span = hues.length > 1 ? 360 - maxGap : 0;
  if (span <= 30) return { id: 'monochrome', label: 'Monocromática', detail: 'Un único tono dominante con variaciones de luz y saturación.' };
  if (span <= 75) return { id: 'analogous', label: 'Análoga', detail: 'Tonos vecinos en el círculo cromático: sensación cohesiva y tranquila.' };
  // ¿dos grupos opuestos?
  const groups = [];
  for (const h of hues) {
    const g = groups.find((gr) => diff(gr[0], h) < 40);
    if (g) g.push(h);
    else groups.push([h]);
  }
  const centers = groups.map((g) => g[0]);
  if (centers.length === 2 && diff(centers[0], centers[1]) > 105) {
    return { id: 'complementary', label: 'Complementaria', detail: 'Dos familias de tono opuestas: alto contraste y energía.' };
  }
  if (centers.length === 3) {
    const ds = [diff(centers[0], centers[1]), diff(centers[1], centers[2]), diff(centers[0], centers[2])];
    if (ds.every((d) => d > 90)) return { id: 'triadic', label: 'Triádica', detail: 'Tres tonos repartidos por el círculo: viva y equilibrada.' };
    if (ds.some((d) => d > 105)) return { id: 'split', label: 'Complementaria dividida', detail: 'Un tono base y dos vecinos de su opuesto.' };
  }
  return { id: 'diverse', label: 'Diversa / policromática', detail: 'Muchos tonos sin una relación clara: poca coherencia cromática.' };
}

/** Elige el mejor color de texto (oscuro/claro) para un fondo dado. */
export function bestTextOn(bgRgb, candidates = [[17, 17, 17], [255, 255, 255]]) {
  let best = candidates[0];
  let bestR = 0;
  for (const c of candidates) {
    const r = contrastRatio(bgRgb, c);
    if (r > bestR) {
      bestR = r;
      best = c;
    }
  }
  return { rgb: best, hex: rgbToHex(best), ratio: bestR };
}
