import test from 'node:test';
import assert from 'node:assert/strict';
import { parseRanges, formatRanges, inRanges, clampRanges, stepRanges, missingIn, chunkRanges, countChunks } from '../src/renderer/lib/ranges.js';

test('parseRanges entiende las formas habituales de escribir un tramo', () => {
  assert.deepEqual(parseRanges('50-120'), [{ from: 50, to: 120 }]);
  assert.deepEqual(parseRanges(' 50 – 120 '), [{ from: 50, to: 120 }]);
  assert.deepEqual(parseRanges('50 al 120'), [{ from: 50, to: 120 }]);
  assert.deepEqual(parseRanges('120-50'), [{ from: 50, to: 120 }]);
  assert.deepEqual(parseRanges('45'), [{ from: 45, to: 45 }]);
  assert.deepEqual(parseRanges('80-'), [{ from: 80, to: Infinity }]);
  assert.deepEqual(parseRanges('30-40, 1-10, 8-20'), [{ from: 1, to: 20 }, { from: 30, to: 40 }]);
  for (const bad of ['', 'abc', '0-10', '-5', '1-2-3']) assert.throws(() => parseRanges(bad), Error, bad);
});

test('formatRanges es reversible e inRanges incluye los extremos', () => {
  for (const t of ['50-120', '1-20, 45', '80-']) assert.equal(formatRanges(parseRanges(t)), t);
  const r = parseRanges('50-120');
  assert.deepEqual([49, 50, 120, 121].map((p) => inRanges(r, p)), [false, true, true, false]);
});

test('stepRanges avanza y retrocede con el mismo tamaño y se para en los extremos', () => {
  const r = parseRanges('50-120');
  assert.deepEqual(stepRanges(r, 1), [{ from: 121, to: 191 }]);
  assert.deepEqual(stepRanges(r, 1, 150), [{ from: 121, to: 150 }]);
  assert.equal(stepRanges(r, 1, 120), null);
  assert.deepEqual(stepRanges(r, -1), [{ from: 1, to: 49 }]);
  assert.equal(stepRanges(parseRanges('1-49'), -1), null);
  // desde el último tramo, más corto, se vuelve al anterior completo
  assert.deepEqual(stepRanges([{ from: 121, to: 150 }], -1, 150, 71), [{ from: 50, to: 120 }]);
});

test('clampRanges y missingIn', () => {
  assert.deepEqual(clampRanges(parseRanges('50-120, 200-300'), 100), [{ from: 50, to: 100 }]);
  assert.deepEqual(clampRanges(parseRanges('200-'), 100), []);
  const have = new Set([1, 2, 3, 4]);
  assert.equal(missingIn(parseRanges('1-4'), have), false);
  assert.equal(missingIn(parseRanges('3-6'), have), true);
  assert.equal(missingIn(parseRanges('3-6'), have, 4), false);
  assert.equal(missingIn(parseRanges('3-'), have), true);
  assert.equal(missingIn(parseRanges('3-'), have, 4), false);
});

test('trocea un tablero en series y se adapta al final real', () => {
  const list = (...a) => [...chunkRanges(...a)].map((r) => `${r.from}-${r.to}`);
  const all = [{ from: 1, to: Infinity }];
  assert.deepEqual(list(all, 50, () => 130), ['1-50', '51-100', '101-130']);
  assert.deepEqual(list([{ from: 50, to: 120 }], 30, () => 130), ['50-79', '80-109', '110-120']);
  assert.deepEqual(list([{ from: 1, to: 20 }, { from: 45, to: 45 }], 15), ['1-15', '16-20', '45-45']);
  // Pinterest decía 130 pero solo hay 70: se descubre al cargar el segundo grupo
  let end = 130;
  const seen = [];
  for (const r of chunkRanges(all, 50, () => end)) {
    seen.push(r.from);
    if (r.from === 51) end = 70;
  }
  assert.deepEqual(seen, [1, 51]);
  assert.equal(countChunks(all, 50, 130), 3);
  assert.equal(countChunks(all, 50, null), null);
  assert.equal(countChunks([{ from: 200, to: 220 }], 50, 130), 0);
});
