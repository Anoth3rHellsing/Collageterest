// Decodificación y análisis de imágenes en el navegador (usa OffscreenCanvas).
import { analyzePixels } from './color.js';

const SAMPLE = 72;

export async function decodeImage(blob) {
  const bitmap = await createImageBitmap(blob);
  return { bitmap, width: bitmap.width, height: bitmap.height };
}

export function analyzeBitmap(bitmap) {
  const s = Math.min(1, SAMPLE / Math.max(bitmap.width, bitmap.height));
  const w = Math.max(2, Math.round(bitmap.width * s));
  const h = Math.max(2, Math.round(bitmap.height * s));
  const canvas = new OffscreenCanvas(w, h);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'medium';
  ctx.drawImage(bitmap, 0, 0, w, h);
  const { data } = ctx.getImageData(0, 0, w, h);
  return analyzePixels(data, w, h, { k: 5 });
}

/** Cede el hilo para no bloquear la interfaz en lotes grandes. */
export const nextFrame = () => new Promise((r) => setTimeout(r, 0));
