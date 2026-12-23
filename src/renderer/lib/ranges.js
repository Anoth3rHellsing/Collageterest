// Tramos de pines por su posición en el tablero (desde 1): «50-120», «1-20, 45», «80-» (hasta el final).

/** Convierte el texto en tramos ordenados y sin solapes. Lanza un Error con un mensaje para el usuario. */
export function parseRanges(text) {
  const s = String(text ?? '')
    .replace(/[–—−]/g, '-')
    .replace(/\s+(?:a|al|hasta)\s+/gi, '-');
  const parts = s.split(/[,;]/).map((p) => p.replace(/\s+/g, '')).filter(Boolean);
  if (!parts.length) throw new Error('Escribe un tramo de pines, por ejemplo 50-120.');
  const out = parts.map((p) => {
    const m = /^(\d+)(?:(-)(\d*))?$/.exec(p);
    if (!m) throw new Error(`No entiendo «${p}». Usa un tramo como 50-120.`);
    const from = Number(m[1]);
    const to = !m[2] ? from : m[3] ? Number(m[3]) : Infinity;
    if (from < 1 || to < 1) throw new Error('Los pines se cuentan desde el 1.');
    return { from: Math.min(from, to), to: Math.max(from, to) };
  });
  out.sort((a, b) => a.from - b.from);
  const merged = [out[0]];
  for (const r of out.slice(1)) {
    const last = merged[merged.length - 1];
    if (r.from <= last.to + 1) last.to = Math.max(last.to, r.to);
    else merged.push(r);
  }
  return merged;
}

export function formatRanges(ranges, sep = '-') {
  return ranges.map((r) => (r.from === r.to ? `${r.from}` : `${r.from}${sep}${r.to === Infinity ? '' : r.to}`)).join(', ');
}

export const inRanges = (ranges, pos) => ranges.some((r) => pos >= r.from && pos <= r.to);

/** Primer y último pin que abarcan los tramos. */
export const spanOf = (ranges) => ({ from: ranges[0].from, to: ranges[ranges.length - 1].to });

/** Recorta los tramos al final del tablero, si se conoce. Puede devolver una lista vacía. */
export function clampRanges(ranges, end) {
  if (!end) return ranges;
  return ranges.filter((r) => r.from <= end).map((r) => ({ from: r.from, to: Math.min(r.to, end) }));
}

/**
 * Tramo siguiente (dir 1) o anterior (dir -1), del mismo tamaño. null si no hay más pines.
 * size: tamaño que se quiere conservar (el último tramo del tablero puede ser más corto).
 */
export function stepRanges(ranges, dir, end = null, size = null) {
  const { from, to } = spanOf(ranges);
  if (dir > 0) {
    if (to === Infinity || (end && to >= end)) return null;
    const n = size || to - from + 1;
    return clampRanges([{ from: to + 1, to: to + n }], end);
  }
  if (from <= 1) return null;
  const n = size || (to === Infinity ? from - 1 : to - from + 1);
  return [{ from: Math.max(1, from - n), to: from - 1 }];
}

/** Posiciones de los tramos que faltan en `have` (Set). Con tramos abiertos necesita conocer el final. */
export function missingIn(ranges, have, end = null) {
  for (const r of clampRanges(ranges, end)) {
    if (r.to === Infinity) return true;
    for (let p = r.from; p <= r.to; p++) if (!have.has(p)) return true;
  }
  return false;
}

/**
 * Trocea los tramos en grupos de `size` pines. getEnd() da el último pin conocido (null si no se sabe) y se consulta
 * en cada paso, porque el final real puede descubrirse al cargar.
 */
export function* chunkRanges(ranges, size, getEnd = () => null) {
  for (const r of ranges) {
    for (let from = r.from; from <= Math.min(r.to, getEnd() || Infinity); from += size) {
      yield { from, to: Math.min(from + size - 1, r.to, getEnd() || Infinity) };
    }
  }
}

/** Número de grupos que saldrán, o null si no se conoce el final del tablero. */
export function countChunks(ranges, size, end = null) {
  let n = 0;
  for (const r of clampRanges(ranges, end)) {
    if (r.to === Infinity) return null;
    n += Math.ceil((r.to - r.from + 1) / size);
  }
  return n;
}
