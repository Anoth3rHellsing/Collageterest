import test from 'node:test';
import assert from 'node:assert/strict';
import { hexToRgb, rgbToHex, rgbToLab, labToRgb, contrastRatio, wcagLevel, kmeans, analyzePixels, hammingHex, detectHarmony, swatch } from '../src/renderer/lib/color.js';

test('conversiones hex/rgb/lab ida y vuelta', () => {
  for (const hex of ['#000000', '#ffffff', '#e60023', '#4f8cff', '#34c37a']) {
    assert.equal(rgbToHex(hexToRgb(hex)), hex);
    const back = labToRgb(rgbToLab(hexToRgb(hex)));
    hexToRgb(hex).forEach((v, i) => assert.ok(Math.abs(v - back[i]) <= 1));
  }
  assert.deepEqual(hexToRgb('#fff'), [255, 255, 255]);
});

test('contraste WCAG', () => {
  assert.ok(Math.abs(contrastRatio([0, 0, 0], [255, 255, 255]) - 21) < 0.01);
  assert.equal(wcagLevel(7.2), 'AAA');
  assert.equal(wcagLevel(4.6), 'AA');
  assert.equal(wcagLevel(3.2), 'AA grande');
  assert.equal(wcagLevel(2), 'No pasa');
});

test('kmeans separa dos grupos', () => {
  const pts = [...Array(50)].map(() => [20, 40, 30]).concat([...Array(30)].map(() => [90, -5, 5]));
  const c = kmeans(pts, 2);
  assert.equal(c.length, 2);
  assert.ok(Math.abs(c[0].weight - 50 / 80) < 0.01);
});

function imageData(w, h, fn) {
  const d = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const [r, g, b] = fn(x, y);
    const i = (y * w + x) * 4;
    d[i] = r; d[i + 1] = g; d[i + 2] = b; d[i + 3] = 255;
  }
  return d;
}

test('analyzePixels: imagen oscura vs clara y hash', () => {
  const dark = analyzePixels(imageData(40, 40, () => [15, 18, 25]), 40, 40);
  const light = analyzePixels(imageData(40, 40, (x) => (x < 30 ? [250, 250, 248] : [230, 0, 35])), 40, 40);
  assert.ok(dark.brightness < 15);
  assert.ok(light.brightness > 70);
  assert.ok(light.whitespace > 0.5, 'fondo uniforme claro → mucho espacio en blanco');
  assert.equal(light.palette[0].hex.slice(0, 3), '#fa');
  assert.equal(dark.hash.length, 16);
  const grad = analyzePixels(imageData(40, 40, (x) => [x * 6, x * 6, x * 6]), 40, 40);
  const grad2 = analyzePixels(imageData(40, 40, (x) => [x * 6 + 3, x * 6, x * 6]), 40, 40);
  assert.ok(hammingHex(grad.hash, grad2.hash) <= 4, 'imágenes casi iguales → hash parecido');
  assert.ok(hammingHex(grad.hash, analyzePixels(imageData(40, 40, (x) => [240 - x * 6, 0, 0]), 40, 40).hash) > 20);
});

test('detectHarmony', () => {
  const s = (hex, w = 0.25) => swatch(rgbToLab(hexToRgb(hex)), w);
  assert.equal(detectHarmony([s('#ffffff', 0.6), s('#111111', 0.3), s('#888888', 0.1)]).id, 'neutral');
  assert.equal(detectHarmony([s('#1d4ed8'), s('#2563eb'), s('#60a5fa'), s('#ffffff')]).id, 'monochrome');
  assert.equal(detectHarmony([s('#1d4ed8', 0.4), s('#f97316', 0.4), s('#ffffff', 0.2)]).id, 'complementary');
});
