import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPdf, jpegSize, buildTokens, buildMarkdownReport } from '../src/renderer/lib/exporters.js';
import { resolveSize, pdfPageSize, toPx } from '../src/renderer/lib/formats.js';

// JPEG mínimo: SOI + SOF0 (alto 20, ancho 30) + EOI
const fakeJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 11, 8, 0, 20, 0, 30, 3, 1, 0x11, 0, 0xff, 0xd9]);

test('jpegSize y PDF válido', () => {
  assert.deepEqual(jpegSize(fakeJpeg), { width: 30, height: 20 });
  const pdf = buildPdf(fakeJpeg, 595.28, 841.89, { title: 'Título (prueba)' });
  const text = new TextDecoder('latin1').decode(pdf);
  assert.ok(text.startsWith('%PDF-1.4'));
  assert.ok(text.trimEnd().endsWith('%%EOF'));
  assert.match(text, /\/MediaBox \[0 0 595\.28 841\.89\]/);
  assert.match(text, /\/Width 30 \/Height 20/);
  // la tabla xref apunta al inicio real de cada objeto
  const xrefPos = Number(/startxref\n(\d+)/.exec(text)[1]);
  assert.equal(text.slice(xrefPos, xrefPos + 4), 'xref');
  const offsets = [...text.slice(xrefPos).matchAll(/^(\d{10}) 00000 n/gm)].map((m) => Number(m[1]));
  offsets.forEach((o, i) => assert.equal(text.slice(o, o + `${i + 1} 0 obj`.length), `${i + 1} 0 obj`));
});

test('formatos: mm → px según DPI y orientación', () => {
  assert.equal(toPx(210, 'mm', 300), 2480);
  const a4 = resolveSize({ formatId: 'a4', orientation: 'portrait', dpi: 300 });
  assert.deepEqual([a4.width, a4.height], [2480, 3508]);
  const a4l = resolveSize({ formatId: 'a4', orientation: 'landscape', dpi: 300 });
  assert.deepEqual([a4l.width, a4l.height], [3508, 2480]);
  const page = pdfPageSize(a4);
  assert.ok(Math.abs(page.w - 595.28) < 0.1 && Math.abs(page.h - 841.89) < 0.1);
  const big = resolveSize({ formatId: 'custom', customW: 2000, customH: 2000, customUnit: 'mm', dpi: 300 });
  assert.ok(big.clamped && big.width * big.height <= 16384 * 16384 * 0.5);
  const custom = resolveSize({ formatId: 'custom', customW: 10, customH: 5, customUnit: 'cm', dpi: 254 });
  assert.deepEqual([custom.width, custom.height], [1000, 500]);
});

test('tokens e informe', () => {
  const summary = { selected: 2, palette: [{ hex: '#112233', weight: 0.6 }, { hex: '#ddeeff', weight: 0.4 }], roles: { background: '#ddeeff', primaryText: '#112233', textContrast: 12 }, boards: ['A'], tags: [{ label: 'Oscuro' }] };
  const t = buildTokens(summary);
  assert.equal(JSON.parse(t.json).color.palette['1'].$value, '#112233');
  assert.match(t.css, /--palette-2: #ddeeff;/);
  assert.match(t.css, /--color-primary-text: #112233;/);
  const md = buildMarkdownReport({ summary, recs: [{ severity: 'tip', title: 'X', detail: 'Y' }], items: [{ title: 'Pin', pinUrl: 'https://p/1', board: 'A' }], settings: { title: 'Bench' }, sizeLabel: '1×1' });
  assert.match(md, /# Bench/);
  assert.match(md, /\[Pin\]\(https:\/\/p\/1\)/);
});
