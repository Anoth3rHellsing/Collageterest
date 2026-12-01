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
