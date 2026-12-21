import test from 'node:test';
import assert from 'node:assert/strict';
import { applyMask, cleanMask } from '../src/renderer/lib/cutout.js';

test('cleanMask borra motas y conserva el objeto y sus partes grandes', () => {
  const w = 40;
  const m = new Uint8Array(w * w);
  for (let y = 5; y < 30; y++) for (let x = 5; x < 25; x++) m[y * w + x] = 255; // objeto (500 px)
  for (let y = 10; y < 14; y++) for (let x = 32; x < 36; x++) m[y * w + x] = 200; // parte separada (16 px)
  m[38 * w + 38] = 255; // mota
  m[2] = 20; // ruido tenue
  cleanMask(m, w, w);
  assert.equal(m[10 * w + 10], 255);
  assert.equal(m[11 * w + 33], 200);
  assert.equal(m[38 * w + 38], 0);
  assert.equal(m[2], 0);
});

test('applyMask escala la máscara, calcula la silueta y respeta «Conservar»', () => {
  const w = 100;
  const h = 60;
  const src = new Uint8ClampedArray(w * h * 4).fill(255);
  const mask = new Uint8Array(10 * 10);
  for (let y = 0; y < 10; y++) for (let x = 5; x < 10; x++) mask[y * 10 + x] = 255; // mitad derecha
  const r = applyMask(src, w, h, mask, 10, 10, 50);
  assert.equal(r.data[(30 * w + 90) * 4 + 3], 255);
  assert.equal(r.data[(30 * w + 10) * 4 + 3], 0);
  assert.ok(Math.abs(r.removed - 0.5) < 0.02, `removed ${r.removed}`);
  assert.ok(Math.abs(r.bbox.x - 50) <= 5 && r.bbox.x + r.bbox.w === w && r.bbox.h === h);
  assert.equal(src[3], 255, 'no modifica el original');

  const doubtful = new Uint8Array(100).fill(115); // 45 %: zona dudosa
  const strict = applyMask(src, w, h, doubtful, 10, 10, 10).data[3];
  const generous = applyMask(src, w, h, doubtful, 10, 10, 90).data[3];
  assert.ok(strict < 20 && generous > 235, `${strict} / ${generous}`);
});
