// Quitar fondo: elimina el fondo uniforme conectado con los bordes (flood fill desde el borde).
// Funciona bien con productos, muebles o capturas sobre fondo liso; no es segmentación por IA.

/**
 * data: Uint8ClampedArray RGBA (se modifica una copia). tolerance: 0-120 (distancia RGB).
 * Devuelve { data, removed (0-1), bbox: {x,y,w,h} en px, bgColor }.
 */
export function removeBackground(src, width, height, { tolerance = 38, feather = true } = {}) {
  const data = new Uint8ClampedArray(src);
  const n = width * height;
  const bg = borderColor(data, width, height);
  const tol2 = tolerance * tolerance * 3;
  const near = (p) => {
    const i = p * 4;
    if (data[i + 3] < 20) return true; // ya transparente
    const dr = data[i] - bg[0];
    const dg = data[i + 1] - bg[1];
    const db = data[i + 2] - bg[2];
    return dr * dr + dg * dg + db * db <= tol2;
  };
  const removed = new Uint8Array(n);
  const queue = new Int32Array(n);
  let qh = 0;
  let qt = 0;
  const push = (p) => {
    if (!removed[p] && near(p)) {
      removed[p] = 1;
      queue[qt++] = p;
    }
  };
  for (let x = 0; x < width; x++) {
    push(x);
    push((height - 1) * width + x);
  }
  for (let y = 0; y < height; y++) {
    push(y * width);
    push(y * width + width - 1);
  }
  while (qh < qt) {
    const p = queue[qh++];
    const x = p % width;
    const y = (p - x) / width;
    if (x > 0) push(p - 1);
    if (x < width - 1) push(p + 1);
    if (y > 0) push(p - width);
    if (y < height - 1) push(p + width);
  }
  let count = 0;
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let p = 0; p < n; p++) {
    if (removed[p]) {
      data[p * 4 + 3] = 0;
      count++;
      continue;
    }
    const x = p % width;
    const y = (p - x) / width;
    if (feather) {
      // borde suave: píxeles pegados al fondo quedan semitransparentes
      const edge = (x > 0 && removed[p - 1]) || (x < width - 1 && removed[p + 1]) || (y > 0 && removed[p - width]) || (y < height - 1 && removed[p + width]);
      if (edge) data[p * 4 + 3] = Math.min(data[p * 4 + 3], 170);
    }
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const bbox = maxX < 0 ? { x: 0, y: 0, w: width, h: height } : { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
  return { data, removed: count / n, bbox, bgColor: bg };
}

/** Color más frecuente del borde (cuantizado), que se toma como fondo. */
export function borderColor(data, width, height) {
  const counts = new Map();
  const add = (p) => {
    const i = p * 4;
    if (data[i + 3] < 20) return;
    const key = ((data[i] >> 4) << 8) | ((data[i + 1] >> 4) << 4) | (data[i + 2] >> 4);
    const e = counts.get(key) || [0, 0, 0, 0];
    e[0] += data[i];
    e[1] += data[i + 1];
    e[2] += data[i + 2];
    e[3]++;
    counts.set(key, e);
  };
  for (let x = 0; x < width; x++) {
    add(x);
    add((height - 1) * width + x);
  }
  for (let y = 1; y < height - 1; y++) {
    add(y * width);
    add(y * width + width - 1);
  }
  let best = null;
  for (const e of counts.values()) if (!best || e[3] > best[3]) best = e;
  if (!best) return [255, 255, 255];
  return [best[0] / best[3], best[1] / best[3], best[2] / best[3]];
}
