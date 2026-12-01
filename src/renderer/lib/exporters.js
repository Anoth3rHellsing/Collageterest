// Exportadores: PDF mínimo (JPEG incrustado), informe de research y design tokens.

const enc = new TextEncoder();

/** Lee ancho/alto de un JPEG (marcador SOFn). */
export function jpegSize(bytes) {
  let i = 2;
  while (i < bytes.length) {
    if (bytes[i] !== 0xff) {
      i++;
      continue;
    }
    const marker = bytes[i + 1];
    const len = (bytes[i + 2] << 8) | bytes[i + 3];
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { height: (bytes[i + 5] << 8) | bytes[i + 6], width: (bytes[i + 7] << 8) | bytes[i + 8] };
    }
    i += 2 + len;
  }
  throw new Error('JPEG no válido');
}

/**
 * Crea un PDF de una página con una imagen JPEG a sangre.
 * pageW/pageH en puntos (1/72").
 */
export function buildPdf(jpegBytes, pageW, pageH, { title = 'Collage', author = 'Collageterest' } = {}) {
  const { width, height } = jpegSize(jpegBytes);
  const chunks = [];
  const offsets = [];
  let length = 0;
  const push = (data) => {
    const b = typeof data === 'string' ? enc.encode(data) : data;
    chunks.push(b);
    length += b.length;
  };
  const obj = (n, body) => {
    offsets[n] = length;
    push(`${n} 0 obj\n`);
    if (Array.isArray(body)) body.forEach(push);
    else push(body);
    push('\nendobj\n');
  };
  const pdfStr = (s) => `(${String(s).replace(/[\\()]/g, (m) => `\\${m}`).replace(/[^\x20-\x7e]/g, '?')})`;
  const w = pageW.toFixed(2);
  const h = pageH.toFixed(2);
  const content = `q ${w} 0 0 ${h} 0 0 cm /Im0 Do Q`;

  push('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
  obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
  obj(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  obj(3, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>`);
  obj(4, [
    `<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpegBytes.length} >>\nstream\n`,
    jpegBytes,
    '\nendstream',
  ]);
  obj(5, `<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
  obj(6, `<< /Title ${pdfStr(title)} /Author ${pdfStr(author)} /Producer (Collageterest) >>`);
  const xref = length;
  let table = `xref\n0 7\n0000000000 65535 f \n`;
  for (let n = 1; n <= 6; n++) table += `${String(offsets[n]).padStart(10, '0')} 00000 n \n`;
  push(table);
  push(`trailer\n<< /Size 7 /Root 1 0 R /Info 6 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  const out = new Uint8Array(length);
  let p = 0;
  for (const c of chunks) {
    out.set(c, p);
    p += c.length;
  }
  return out;
}

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

/** Design tokens (formato W3C DTCG) + CSS. */
export function buildTokens(summary) {
  const palette = summary.palette || [];
  const tokens = { color: { palette: {}, role: {} } };
  palette.forEach((c, i) => {
    tokens.color.palette[`${i + 1}`] = { $type: 'color', $value: c.hex, $description: `peso ${Math.round(c.weight * 100)} %` };
  });
  if (summary.roles) {
    for (const [k, v] of Object.entries(summary.roles)) {
      if (typeof v === 'string') tokens.color.role[k] = { $type: 'color', $value: v };
    }
  }
  const cssLines = [':root {'];
  palette.forEach((c, i) => cssLines.push(`  --palette-${i + 1}: ${c.hex};`));
  if (summary.roles) {
    for (const [k, v] of Object.entries(summary.roles)) {
      if (typeof v === 'string') cssLines.push(`  --color-${k.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}: ${v};`);
    }
  }
  cssLines.push('}');
  return { json: JSON.stringify(tokens, null, 2), css: cssLines.join('\n') };
}

function recIcon(sev) {
  return { warn: '⚠️', tip: '💡', insight: '🔎', ok: '✅', info: 'ℹ️' }[sev] || '•';
}

/** Informe en Markdown. */
export function buildMarkdownReport({ summary, recs, items, settings, sizeLabel, date = new Date() }) {
  const L = [];
  L.push(`# ${settings.title || 'Research visual'}`);
  if (settings.subtitle) L.push(`_${settings.subtitle}_`);
  L.push('');
  L.push(`Generado con Collageterest el ${date.toLocaleDateString('es-ES')} · ${summary.selected} referencias · ${sizeLabel}`);
  if (summary.boards?.length) L.push(`\nTableros: ${summary.boards.join(', ')}`);
  L.push('\n## Dirección visual');
  if (summary.tags?.length) L.push(`- **Estilo:** ${summary.tags.map((t) => t.label).join(', ')}`);
  if (summary.harmony) L.push(`- **Armonía cromática:** ${summary.harmony.label} — ${summary.harmony.detail}`);
  if (summary.typography) L.push(`- **Tipografía sugerida:** ${summary.typography.pair} — ${summary.typography.why}`);
  if (summary.palette?.length) {
    L.push('\n## Paleta extraída\n');
    L.push('| # | HEX | Peso |');
    L.push('|---|-----|------|');
    summary.palette.forEach((c, i) => L.push(`| ${i + 1} | \`${c.hex}\` | ${Math.round(c.weight * 100)} % |`));
  }
  if (summary.roles) {
    L.push('\n### Roles propuestos');
    for (const [k, v] of Object.entries(summary.roles)) L.push(`- ${k}: \`${v}\``);
  }
  if (summary.contrastPairs?.length) {
    L.push('\n### Pares con contraste (WCAG)');
    summary.contrastPairs.forEach((p) => L.push(`- \`${p.fg}\` sobre \`${p.bg}\` → ${p.ratio}:1 (${p.level})`));
  }
  if (summary.patterns?.length) {
    L.push('\n## Patrones UX/UI detectados');
    summary.patterns.forEach((p) => L.push(`- ${p.label} — ${p.count} pines (${Math.round(p.share * 100)} %)`));
  }
  if (summary.keywords?.length) L.push(`\n## Palabras clave\n${summary.keywords.map((k) => `\`${k.term}\` (${k.count})`).join(' · ')}`);
  if (recs?.length) {
    L.push('\n## Recomendaciones');
    recs.forEach((r) => L.push(`- ${recIcon(r.severity)} **${r.title}.** ${r.detail}`));
  }
  L.push('\n## Referencias');
  items.forEach((it, i) => {
    const name = it.title || it.fileName || `Referencia ${i + 1}`;
    const link = it.pinUrl || it.link;
    L.push(`${i + 1}. ${link ? `[${name}](${link})` : name}${it.board ? ` — ${it.board}` : ''}${it.link && it.pinUrl ? ` · [fuente](${it.link})` : ''}`);
  });
  return L.join('\n');
}

/** Informe HTML autocontenido con el collage incrustado. */
export function buildHtmlReport({ summary, recs, items, settings, sizeLabel, collageDataUrl, date = new Date() }) {
  const sw = (summary.palette || [])
    .map((c) => `<figure><div class="sw" style="background:${c.hex}"></div><figcaption>${c.hex}<br><small>${Math.round(c.weight * 100)} %</small></figcaption></figure>`)
    .join('');
  const roles = summary.roles
    ? Object.entries(summary.roles)
        .filter(([, v]) => typeof v === 'string')
        .map(([k, v]) => `<li><span class="chip" style="background:${v}"></span><b>${esc(k)}</b> ${v}</li>`)
        .join('')
    : '';
  const pairs = (summary.contrastPairs || [])
    .map((p) => `<li><span class="pair" style="background:${p.bg};color:${p.fg}">Aa</span> ${p.fg} / ${p.bg} — ${p.ratio}:1 <em>${p.level}</em></li>`)
    .join('');
  const patterns = (summary.patterns || []).map((p) => `<li>${esc(p.label)} <span class="muted">${p.count} · ${Math.round(p.share * 100)} %</span></li>`).join('');
  const recList = (recs || []).map((r) => `<li class="${r.severity}"><b>${recIcon(r.severity)} ${esc(r.title)}.</b> ${esc(r.detail)}</li>`).join('');
  const refs = items
    .map((it, i) => {
      const name = esc(it.title || it.fileName || `Referencia ${i + 1}`);
      const link = it.pinUrl || it.link;
      return `<li>${link ? `<a href="${esc(link)}">${name}</a>` : name}${it.board ? ` <span class="muted">— ${esc(it.board)}</span>` : ''}</li>`;
    })
    .join('');
  return `<!doctype html>
<html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(settings.title || 'Research visual')}</title>
<style>
:root{--bg:#fafaf9;--fg:#18181b;--muted:#71717a;--card:#fff;--line:#e4e4e7}
@media (prefers-color-scheme:dark){:root{--bg:#111113;--fg:#f4f4f5;--muted:#a1a1aa;--card:#1a1a1d;--line:#2a2a2e}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.55 Inter,"Segoe UI",system-ui,sans-serif}
main{max-width:1100px;margin:0 auto;padding:40px 20px}h1{font-size:32px;margin:0 0 4px}h2{margin-top:40px;font-size:20px}
.muted{color:var(--muted)}img.collage{width:100%;border-radius:12px;border:1px solid var(--line);margin:20px 0}
.palette{display:flex;flex-wrap:wrap;gap:12px}.palette figure{margin:0;width:110px}.sw{height:70px;border-radius:10px;border:1px solid var(--line)}
figcaption{font:12px ui-monospace,monospace;margin-top:6px}.chip{display:inline-block;width:14px;height:14px;border-radius:4px;vertical-align:-2px;margin-right:8px;border:1px solid var(--line)}
.pair{display:inline-block;padding:2px 10px;border-radius:6px;font-weight:700;margin-right:8px}
ul{padding-left:20px}li{margin:6px 0}.tags span{display:inline-block;border:1px solid var(--line);border-radius:999px;padding:2px 12px;margin:0 6px 6px 0;background:var(--card)}
li.warn b{color:#d97706}li.insight b{color:#2563eb}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:24px}
</style></head><body><main>
<h1>${esc(settings.title || 'Research visual')}</h1>
${settings.subtitle ? `<p class="muted">${esc(settings.subtitle)}</p>` : ''}
<p class="muted">Generado el ${date.toLocaleDateString('es-ES')} · ${summary.selected} referencias · ${esc(sizeLabel)}${summary.boards?.length ? ` · ${esc(summary.boards.join(', '))}` : ''}</p>
${collageDataUrl ? `<img class="collage" src="${collageDataUrl}" alt="Collage de referencias">` : ''}
<h2>Dirección visual</h2>
<div class="tags">${(summary.tags || []).map((t) => `<span>${esc(t.label)}</span>`).join('')}</div>
${summary.harmony ? `<p><b>Armonía:</b> ${esc(summary.harmony.label)} — ${esc(summary.harmony.detail)}</p>` : ''}
${summary.typography ? `<p><b>Tipografía sugerida:</b> ${esc(summary.typography.pair)} — ${esc(summary.typography.why)}</p>` : ''}
<h2>Paleta</h2><div class="palette">${sw}</div>
<div class="grid"><div><h2>Roles propuestos</h2><ul style="list-style:none;padding:0">${roles}</ul></div>
<div><h2>Contraste WCAG</h2><ul style="list-style:none;padding:0">${pairs || '<li class="muted">Sin pares con contraste suficiente.</li>'}</ul></div></div>
${patterns ? `<h2>Patrones UX/UI</h2><ul>${patterns}</ul>` : ''}
${summary.keywords?.length ? `<h2>Palabras clave</h2><p>${summary.keywords.map((k) => `${esc(k.term)} <span class="muted">(${k.count})</span>`).join(' · ')}</p>` : ''}
<h2>Recomendaciones</h2><ul>${recList}</ul>
<h2>Referencias</h2><ol>${refs}</ol>
</main></body></html>`;
}
