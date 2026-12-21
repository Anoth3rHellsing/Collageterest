// Cliente del worker de IA. El modelo se carga la primera vez y se libera tras un rato sin uso.
const IDLE_MS = 90_000;

let worker = null;
let idleTimer = null;
let seq = 0;
const pending = new Map();

function stop(error) {
  worker?.terminate();
  worker = null;
  for (const { reject } of pending.values()) reject(error || new Error('Proceso de IA detenido.'));
  pending.clear();
}

function start() {
  worker = new Worker(new URL('./segment-worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = ({ data }) => {
    const job = pending.get(data.id);
    if (!job) return;
    pending.delete(data.id);
    if (data.error) job.reject(new Error(data.error));
    else job.resolve({ data: data.mask, w: data.w, h: data.h, peak: data.peak });
    if (!pending.size) idleTimer = setTimeout(stop, IDLE_MS);
  };
  worker.onerror = (e) => stop(new Error(e.message || 'No se pudo iniciar la IA.'));
}

/** Separa el objeto principal del fondo. Devuelve { data: Uint8Array 0-255, w, h, peak (0-1) }. */
export async function segment(bitmap) {
  const copy = await createImageBitmap(bitmap);
  clearTimeout(idleTimer);
  if (!worker) start();
  const id = ++seq;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    worker.postMessage({ id, bitmap: copy }, [copy]);
  });
}
