// Segmentación del objeto principal con IS-Net (ver models/README.md) sobre ONNX Runtime Web. Todo en local.
import * as ort from '/ort/ort.wasm.min.mjs';
import { cleanMask } from './cutout.js';

const SIZE = 1024; // tamaño de entrada fijo del modelo
const cores = navigator.hardwareConcurrency || 2;

ort.env.wasm.wasmPaths = new URL('/ort/', self.location.href).href;
// varios hilos solo si la página está aislada (cabeceras COOP/COEP del protocolo app://)
ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.max(1, Math.min(8, cores - 1)) : 1;

let session = null;
function getSession() {
  session ??= (async () => {
    const res = await fetch('/models/isnet-u8.onnx');
    if (!res.ok) throw new Error('No se encuentra el modelo de IA.');
    return ort.InferenceSession.create(await res.arrayBuffer(), { executionProviders: ['wasm'] });
  })();
  session.catch(() => (session = null));
  return session;
}

async function run(bitmap) {
  const canvas = new OffscreenCanvas(SIZE, SIZE);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#fff'; // los PNG con transparencia se evalúan sobre blanco
  ctx.fillRect(0, 0, SIZE, SIZE);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, 0, 0, SIZE, SIZE);
  bitmap.close();
  const { data } = ctx.getImageData(0, 0, SIZE, SIZE);
  const n = SIZE * SIZE;
  let max = 1;
  for (let i = 0; i < data.length; i += 4) max = Math.max(max, data[i], data[i + 1], data[i + 2]);
  const input = new Float32Array(n * 3);
  for (let p = 0; p < n; p++) for (let c = 0; c < 3; c++) input[c * n + p] = data[p * 4 + c] / max - 0.5;

  const s = await getSession();
  const output = s.outputNames[0];
  const res = await s.run({ [s.inputNames[0]]: new ort.Tensor('float32', input, [1, 3, SIZE, SIZE]) }, [output]);
  const y = res[output].data;
  let lo = Infinity;
  let hi = -Infinity;
  for (let p = 0; p < n; p++) {
    if (y[p] < lo) lo = y[p];
    if (y[p] > hi) hi = y[p];
  }
  const k = 255 / Math.max(1e-6, hi - lo);
  const mask = new Uint8Array(n);
  for (let p = 0; p < n; p++) mask[p] = Math.round((y[p] - lo) * k);
  return { mask: cleanMask(mask, SIZE, SIZE), peak: hi };
}

let queue = Promise.resolve();
self.onmessage = ({ data: { id, bitmap } }) => {
  queue = queue.then(async () => {
    try {
      const { mask, peak } = await run(bitmap);
      self.postMessage({ id, mask, w: SIZE, h: SIZE, peak }, [mask.buffer]);
    } catch (err) {
      self.postMessage({ id, error: String(err?.message || err) });
    }
  });
};
