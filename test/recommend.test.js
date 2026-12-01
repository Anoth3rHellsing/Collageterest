import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeCollection, findDuplicates, sortItems } from '../src/renderer/lib/recommend.js';
import { analyzePixels } from '../src/renderer/lib/color.js';
import { topKeywords, detectPatterns } from '../src/renderer/lib/keywords.js';

function solid(rgb, accent) {
  const w = 32, h = 32, d = new Uint8ClampedArray(w * h * 4);
  for (let p = 0; p < w * h; p++) {
    const c = accent && p % w > 20 ? accent : rgb;
    d.set([...c, 255], p * 4);
  }
  return analyzePixels(d, w, h);
}

const mk = (i, rgb, extra = {}) => ({ id: `i${i}`, w: 600, h: 900, title: '', description: '', board: 'A', selected: true, order: i, analysis: solid(rgb, extra.accent), ...extra });

test('detecta duplicados, outliers, tendencia dark y patrones', () => {
  const items = [];
  for (let i = 0; i < 10; i++) items.push(mk(i, [18 + i, 20, 28], { accent: [60, 90, 200], title: i % 2 ? 'Dark mode dashboard analytics' : 'Fintech mobile app dark ui' }));
  items.push(mk(10, [18, 20, 28], { accent: [60, 90, 200], title: 'copia' })); // duplicado de i0
  items.push(mk(11, [255, 220, 0], { title: 'Logo branding' })); // outlier
  const { summary, recs } = analyzeCollection(items, { size: { width: 4961, height: 3508, dpi: 300, physical: { w: 420, h: 297, unit: 'mm' } }, settings: { layout: 'grid', background: '#ffffff', showPalette: false, formatId: 'a3' } });
  const ids = recs.map((r) => r.id);
  assert.ok(ids.includes('duplicates'), ids.join());
  assert.ok(ids.includes('outliers'), ids.join());
  assert.ok(ids.includes('insight-dark'));
  assert.ok(ids.includes('orientation'), 'imágenes verticales en lienzo horizontal');
  assert.ok(ids.includes('palette-strip'));
  assert.ok(summary.tags.some((t) => t.id === 'dark'));
  assert.ok(summary.patterns.some((p) => p.id === 'dashboard'));
  assert.ok(summary.patterns.some((p) => p.id === 'darkmode'));
  const dup = recs.find((r) => r.id === 'duplicates');
  assert.equal(dup.action.kind, 'deselect');
  assert.ok(summary.roles.background);
  assert.ok(summary.typography.pair.includes('Inter'));
});

test('baja resolución según el tamaño de celda', () => {
  const items = [mk(0, [200, 200, 200]), mk(1, [190, 190, 200]), mk(2, [210, 200, 190])];
  items[0].w = 200; items[0].h = 300;
  const cellSizes = new Map([['i0', { w: 1200, h: 1200 }], ['i1', { w: 500, h: 700 }], ['i2', { w: 500, h: 700 }]]);
  const { recs } = analyzeCollection(items, { size: { width: 3508, height: 4961, dpi: 300, physical: { w: 297, h: 420, unit: 'mm' } }, settings: { layout: 'auto', dpi: 300 }, cellSizes });
  const low = recs.find((r) => r.id === 'lowres');
  assert.deepEqual(low.ids, ['i0']);
  assert.equal(low.action.kind, 'setDpi');
});

test('findDuplicates agrupa hashes cercanos', () => {
  const g = findDuplicates([
    { id: 'a', analysis: { hash: 'ffff0000ffff0000' } },
    { id: 'b', analysis: { hash: 'ffff0000ffff0001' } },
    { id: 'c', analysis: { hash: '0000ffff0000ffff' } },
  ]);
  assert.deepEqual(g, [['a', 'b']]);
});

test('sortItems por tono deja los neutros al final', () => {
  const items = [mk(0, [128, 128, 128]), mk(1, [0, 90, 220]), mk(2, [230, 30, 30])];
  assert.deepEqual(sortItems(items, 'hue').map((i) => i.id), ['i2', 'i1', 'i0']);
  assert.deepEqual(sortItems(items, 'original').map((i) => i.id), ['i0', 'i1', 'i2']);
});

test('palabras clave y patrones', () => {
  const texts = ['Mobile onboarding screens', 'Onboarding flow mobile app', 'Landing page hero gradient', 'mobile onboarding illustration'];
  const kw = topKeywords(texts);
  assert.equal(kw[0].term, 'onboarding');
  assert.ok(kw.some((k) => k.term === 'mobile onboarding'));
  const pats = detectPatterns(texts).map((p) => p.id);
  assert.ok(pats.includes('onboarding') && pats.includes('mobile') && pats.includes('web'));
});

test('colección vacía', () => {
  const r = analyzeCollection([], {});
  assert.equal(r.recs[0].id, 'empty');
});
