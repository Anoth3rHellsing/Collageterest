import test from 'node:test';
import assert from 'node:assert/strict';
import { computeLayout, layoutJustified, layoutMasonry, squarify, pickAutoLayout, LAYOUTS } from '../src/renderer/lib/layouts.js';

const area = { x: 20, y: 30, w: 1000, h: 700 };
const aspects = [0.66, 1.5, 1, 0.75, 1.78, 0.56, 1.2, 0.8, 1.33, 0.7, 1.6, 1];
const inside = (r, a, tol = 0.6) => r.x >= a.x - tol && r.y >= a.y - tol && r.x + r.w <= a.x + a.w + tol && r.y + r.h <= a.y + a.h + tol;
const overlap = (a, b) => a.x < b.x + b.w - 0.5 && b.x < a.x + a.w - 0.5 && a.y < b.y + b.h - 0.5 && b.y < a.y + a.h - 0.5;

for (const { id } of LAYOUTS) {
  test(`maqueta ${id}: una celda por imagen, dentro del área`, () => {
    const rects = computeLayout(id, aspects, area, { gap: 8, seed: 3 });
    assert.equal(rects.length, aspects.length);
    assert.deepEqual([...new Set(rects.map((r) => r.index))].sort((a, b) => a - b), aspects.map((_, i) => i));
    for (const r of rects) {
      assert.ok(r.w > 0 && r.h > 0, `${id} tamaño positivo`);
      if (id !== 'moodboard') assert.ok(inside(r, area), `${id} dentro: ${JSON.stringify(r)}`);
    }
    if (id !== 'moodboard') {
      for (let i = 0; i < rects.length; i++) for (let j = i + 1; j < rects.length; j++) assert.ok(!overlap(rects[i], rects[j]), `${id} sin solapes ${i}/${j}`);
    }
  });
}

test('filas justificadas llenan exactamente el área', () => {
  const rects = layoutJustified(aspects, area, { gap: 10 });
  const bottom = Math.max(...rects.map((r) => r.y + r.h));
  assert.ok(Math.abs(bottom - (area.y + area.h)) < 1);
  const rows = new Map();
  rects.forEach((r) => rows.set(Math.round(r.y), [...(rows.get(Math.round(r.y)) || []), r]));
  for (const row of rows.values()) {
    const right = Math.max(...row.map((r) => r.x + r.w));
    assert.ok(Math.abs(right - (area.x + area.w)) < 1, 'cada fila llega al borde derecho');
  }
});

test('masonry con borde parejo llega al final del área', () => {
  const rects = layoutMasonry(aspects, area, { gap: 8, evenBottom: true });
  const bottoms = new Map();
  rects.forEach((r) => bottoms.set(Math.round(r.x), Math.max(bottoms.get(Math.round(r.x)) || 0, r.y + r.h)));
  for (const b of bottoms.values()) assert.ok(Math.abs(b - (area.y + area.h)) < 1);
});

test('masonry sin igualar respeta proporciones', () => {
  const rects = layoutMasonry(aspects, area, { gap: 8, evenBottom: false });
  rects.forEach((r) => assert.ok(Math.abs(r.w / r.h - aspects[r.index]) < 0.01));
});

test('squarify conserva el área total', () => {
  const rects = squarify([5, 3, 2, 1, 1], { x: 0, y: 0, w: 600, h: 400 });
  const total = rects.reduce((s, r) => s + r.w * r.h, 0);
  assert.ok(Math.abs(total - 240000) < 1);
});

test('pickAutoLayout', () => {
  assert.equal(pickAutoLayout([1, 1, 1], area).layout, 'hero');
  assert.equal(pickAutoLayout(new Array(12).fill(1.5), area).layout, 'grid');
  assert.equal(pickAutoLayout([0.6, 0.7, 0.5, 0.66, 0.75, 0.6, 1.4, 0.6], area).layout, 'masonry');
  assert.equal(pickAutoLayout([1.8, 1.5, 1.33, 2, 1.6, 1.4, 0.7, 1.7], area).layout, 'justified');
});

test('maquetas con una sola imagen o ninguna', () => {
  for (const { id } of LAYOUTS) {
    assert.equal(computeLayout(id, [], area).length, 0);
    assert.equal(computeLayout(id, [1.2], area, { gap: 5 }).length, 1);
  }
});

import { resizeRect, cropResize, panCrop, zoomCrop, coverCrop, snapMove, toLocal, toWorld, frameRect, entryFromRect, rotationFromPointer } from '../src/renderer/lib/freeform.js';
import { removeBackground } from '../src/renderer/lib/cutout.js';

const close = (a, b, eps = 0.5) => Math.abs(a - b) <= eps;

test('freeform: entrada ↔ rectángulo y coordenadas locales con rotación', () => {
  const r = { x: 100, y: 50, w: 200, h: 100, rotation: 30 };
  const e = entryFromRect(r, 1000, 800, 3);
  const back = frameRect(e, 1000, 800);
  ['x', 'y', 'w', 'h', 'rotation'].forEach((k) => assert.ok(close(back[k], r[k], 1e-6)));
  const w = toWorld(20, 10, r);
  const l = toLocal(w.x, w.y, r);
  assert.ok(close(l.x, 20, 1e-9) && close(l.y, 10, 1e-9));
});

test('freeform: escalar desde una esquina deja fija la opuesta (también girado)', () => {
  for (const rotation of [0, 37]) {
    const r = { x: 100, y: 100, w: 200, h: 100, rotation };
    const anchor = toWorld(0, 0, r); // esquina nw fija al tirar de se
    const target = toWorld(300, 150, r);
    const n = resizeRect(r, 'se', target.x, target.y, { keepAspect: true });
    assert.ok(close(n.w / n.h, 2, 1e-6), 'mantiene proporción');
    assert.ok(close(n.w, 300));
    const a2 = toWorld(0, 0, n);
    assert.ok(close(a2.x, anchor.x) && close(a2.y, anchor.y), `ancla fija (rot ${rotation})`);
  }
});

test('freeform: recortar un lado no escala la imagen', () => {
  const r = { x: 0, y: 0, w: 400, h: 300, rotation: 0 };
  const crop = { x: 0, y: 0, w: 1, h: 1 };
  const { rect, crop: c } = cropResize(r, crop, 'w', 100, 150, 800, 600);
  assert.ok(close(rect.w, 300) && close(rect.x, 100));
  assert.ok(close(c.x, 0.25, 1e-9) && close(c.w, 0.75, 1e-9));
  // escala px/px de imagen constante
  assert.ok(close(rect.w / (c.w * 800), 400 / 800, 1e-9));
  // no se puede ampliar más allá de la imagen
  const out = cropResize(r, crop, 'e', 900, 150, 800, 600);
  assert.ok(close(out.rect.w, 400) && close(out.crop.w, 1, 1e-9));
});

test('freeform: mover y acercar el recorte sin salir de la imagen', () => {
  const c = { x: 0.2, y: 0.2, w: 0.5, h: 0.5 };
  assert.deepEqual(panCrop(c, 1, -1), { x: 0.5, y: 0, w: 0.5, h: 0.5 });
  const z = zoomCrop(c, 2);
  assert.ok(close(z.w, 0.25, 1e-9) && close(z.x, 0.325, 1e-9));
  const zo = zoomCrop(c, 0.1);
  assert.ok(zo.w <= 1 && zo.h <= 1 && zo.x >= 0 && zo.y >= 0);
  const cov = coverCrop(1000, 500, 1); // imagen 2:1 en marco cuadrado
  assert.ok(close(cov.w, 0.5, 1e-9) && close(cov.h, 1, 1e-9) && close(cov.x, 0.25, 1e-9));
});

test('freeform: imán a bordes y centro', () => {
  const snap = snapMove({ x: 497, y: 10, w: 100, h: 50, rotation: 0 }, [], 1000, 800, 6);
  assert.equal(snap.dx, 3);
  assert.deepEqual(snap.guides[0], { type: 'v', pos: 500 });
  assert.equal(snapMove({ x: 300, y: 300, w: 100, h: 50, rotation: 0 }, [], 1000, 800, 6).guides.length, 0);
});

test('freeform: rotación con pasos', () => {
  const r = { x: 0, y: 0, w: 100, h: 100, rotation: 0 };
  assert.ok(close(rotationFromPointer(r, 150, 50), 90, 1e-9));
  assert.equal(rotationFromPointer(r, 150, 58, { step: 15 }), 90);
});

test('quitar fondo: elimina el fondo uniforme y conserva el objeto', () => {
  const w = 40;
  const h = 30;
  const d = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const inObj = x >= 10 && x < 30 && y >= 8 && y < 22;
    const i = (y * w + x) * 4;
    d.set(inObj ? [120, 60, 20, 255] : [245, 244, 240 + (x % 3), 255], i);
  }
  const res = removeBackground(d, w, h);
  assert.equal(res.data[3], 0, 'esquina transparente');
  assert.equal(res.data[(15 * w + 20) * 4 + 3], 255, 'centro del objeto opaco');
  assert.deepEqual(res.bbox, { x: 10, y: 8, w: 20, h: 14 });
  assert.ok(close(res.removed, 1 - (20 * 14) / (w * h), 1e-9));
});
