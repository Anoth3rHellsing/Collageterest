import test from 'node:test';
import assert from 'node:assert/strict';
import pinterest from '../src/main/pinterest.cjs';

const { parseBoardInput, parseRss, upgradeImageUrl, fetchBoard } = pinterest;

test('parseBoardInput acepta URLs, rutas y secciones', () => {
  assert.deepEqual(parseBoardInput('https://www.pinterest.com/janedoe/ui-inspo/'), { username: 'janedoe', board: 'ui-inspo', section: undefined });
  assert.deepEqual(parseBoardInput('es.pinterest.com/janedoe/ui-inspo/onboarding'), { username: 'janedoe', board: 'ui-inspo', section: 'onboarding' });
  assert.deepEqual(parseBoardInput('janedoe/dark-mode'), { username: 'janedoe', board: 'dark-mode', section: undefined });
  assert.deepEqual(parseBoardInput('https://pinterest.co.uk/janedoe/web.rss'), { username: 'janedoe', board: 'web', section: undefined });
  assert.ok(parseBoardInput('https://pin.it/abc123').shortLink);
  assert.throws(() => parseBoardInput('https://www.pinterest.com/pin/123456/'), /pin suelto/);
  assert.throws(() => parseBoardInput('https://example.com/a/b'), /no es de Pinterest/);
  assert.throws(() => parseBoardInput('janedoe'), /No se reconoce/);
});

test('upgradeImageUrl sube la resolución', () => {
  assert.equal(upgradeImageUrl('https://i.pinimg.com/236x/aa/bb/cc.jpg'), 'https://i.pinimg.com/736x/aa/bb/cc.jpg');
  assert.equal(upgradeImageUrl('https://i.pinimg.com/originals/aa/bb.png', '736x'), 'https://i.pinimg.com/736x/aa/bb.png');
});

const RSS = `<?xml version="1.0"?><rss><channel><title>UI Inspo</title>
<item><title>Fintech dashboard dark mode</title><link>https://www.pinterest.com/pin/111/</link>
<description>&lt;a href="/pin/111/"&gt;&lt;img src="https://i.pinimg.com/236x/11/22/33.jpg"&gt;&lt;/a&gt;Clean analytics UI</description><pubDate>Mon, 01 Jan 2026</pubDate></item>
<item><title><![CDATA[Onboarding & login]]></title><link>https://www.pinterest.com/pin/222/</link>
<description><![CDATA[<a href="/pin/222/"><img src="https://i.pinimg.com/236x/44/55/66.png"></a>Mobile app]]></description></item>
<item><title>Sin imagen</title><link>https://www.pinterest.com/pin/333/</link><description>texto</description></item>
</channel></rss>`;

test('parseRss extrae pines con imagen', () => {
  const r = parseRss(RSS, 'ui-inspo');
  assert.equal(r.title, 'UI Inspo');
  assert.equal(r.pins.length, 2);
  assert.equal(r.pins[0].id, '111');
  assert.equal(r.pins[0].imageUrl, 'https://i.pinimg.com/736x/11/22/33.jpg');
  assert.equal(r.pins[0].fallbackUrl, 'https://i.pinimg.com/236x/11/22/33.jpg');
  assert.equal(r.pins[1].title, 'Onboarding & login');
  assert.match(r.pins[1].description, /Mobile app/);
});

const json = (body, status = 200) => ({ ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body), url: '' });

test('fetchBoard (public) pagina con bookmarks', async () => {
  const calls = [];
  const fakeFetch = async (url) => {
    calls.push(url);
    const data = JSON.parse(decodeURIComponent(new URL(url).searchParams.get('data')));
    if (url.includes('/BoardResource/')) return json({ resource_response: { data: { id: 'B1', name: 'UI Inspo', pin_count: 3, url: '/u/ui/' } } });
    const page = data.options.bookmarks ? 2 : 1;
    const pins = page === 1
      ? [{ id: '1', type: 'pin', grid_title: 'A', images: { orig: { url: 'https://i.pinimg.com/originals/a.jpg', width: 800, height: 1200 }, '736x': { url: 'https://i.pinimg.com/736x/a.jpg' } } },
         { id: '2', type: 'pin', title: 'B', images: { '736x': { url: 'https://i.pinimg.com/736x/b.jpg', width: 736, height: 500 } } }]
      : [{ id: '3', type: 'pin', images: { '236x': { url: 'https://i.pinimg.com/236x/c.jpg' } } }, { id: 'x', type: 'story' }];
    return json({ resource_response: { data: pins, bookmark: page === 1 ? 'BM2' : '-end-' } });
  };
  const r = await fetchBoard(fakeFetch, 'https://www.pinterest.com/u/ui/', { mode: 'public' });
  assert.equal(r.mode, 'public');
  assert.equal(r.title, 'UI Inspo');
  assert.deepEqual(r.pins.map((p) => p.id), ['1', '2', '3']);
  assert.equal(r.pins[0].imageUrl, 'https://i.pinimg.com/736x/a.jpg');
  assert.equal(r.pins[0].width, 800);
  assert.equal(calls.length, 3);
});

test('fetchBoard (auto) cae al RSS si la web falla', async () => {
  const fakeFetch = async (url) => {
    if (url.includes('/resource/')) return json({}, 403);
    return { ok: true, status: 200, text: async () => RSS };
  };
  const r = await fetchBoard(fakeFetch, 'u/ui', { mode: 'auto' });
  assert.equal(r.mode, 'rss');
  assert.equal(r.pins.length, 2);
  assert.match(r.warning, /RSS/);
});

test('fetchBoard (api) usa el token y pagina', async () => {
  const seen = [];
  const fakeFetch = async (url, opts) => {
    seen.push(opts.headers.Authorization);
    const u = new URL(url);
    if (u.pathname === '/v5/boards/42') return json({ id: '42', name: 'Privado' });
    const bm = u.searchParams.get('bookmark');
    return json({
      items: bm ? [{ id: 'p2', media: { images: { '600x': { url: 'https://i/600.jpg', width: 600, height: 900 } } } }] : [{ id: 'p1', title: 'T', media: { images: { '1200x': { url: 'https://i/1200.jpg' } } } }],
      bookmark: bm ? null : 'next',
    });
  };
  const r = await fetchBoard(fakeFetch, '', { mode: 'api', token: 'pina_x', boardId: '42' });
  assert.equal(r.title, 'Privado');
  assert.deepEqual(r.pins.map((p) => p.imageUrl), ['https://i/1200.jpg', 'https://i/600.jpg']);
  assert.ok(seen.every((h) => h === 'Bearer pina_x'));
  await assert.rejects(fetchBoard(fakeFetch, '', { mode: 'api', boardId: '42' }), /token/);
});

/** Tablero simulado de `total` pines servido en páginas de 25. */
function fakeBoard(total, { failAt } = {}) {
  const calls = [];
  const fetchImpl = async (url) => {
    if (!url.includes('/resource/')) return { ok: true, status: 200, text: async () => RSS };
    const data = JSON.parse(decodeURIComponent(new URL(url).searchParams.get('data')));
    if (url.includes('/BoardResource/')) return json({ resource_response: { data: { id: 'B1', name: 'Grande', pin_count: total } } });
    const start = Number(data.options.bookmarks?.[0] || 0);
    calls.push(start);
    if (failAt != null && start >= failAt && !fetchImpl.healed) return json({}, 429);
    const pins = Array.from({ length: Math.min(25, total - start) }, (_, i) => ({ id: String(start + i + 1), type: 'pin', images: { '736x': { url: `https://i.pinimg.com/736x/${start + i + 1}.jpg` } } }));
    return json({ resource_response: { data: pins, bookmark: start + 25 < total ? String(start + 25) : '-end-' } });
  };
  return { fetchImpl, calls };
}

test('fetchBoard carga un tramo (50-120) con la posición de cada pin', async () => {
  const { fetchImpl, calls } = fakeBoard(300);
  const r = await fetchBoard(fetchImpl, 'u/grande', { mode: 'public', from: 50, limit: 120 });
  assert.equal(r.pins.length, 71);
  assert.deepEqual([r.pins[0].id, r.pins[0].pos, r.pins.at(-1).id, r.pins.at(-1).pos], ['50', 50, '120', 120]);
  assert.equal(r.pinCount, 300);
  assert.equal(r.end, null);
  assert.equal(calls.length, 5);
});

test('fetchBoard continúa la lectura en caché al pasar al tramo siguiente', async () => {
  const { fetchImpl, calls } = fakeBoard(130);
  const cache = new Map();
  await fetchBoard(fetchImpl, 'u/grande', { mode: 'public', from: 1, limit: 50, cache });
  assert.deepEqual(calls, [0, 25]);
  const r = await fetchBoard(fetchImpl, 'u/grande', { mode: 'public', from: 51, limit: 150, cache });
  assert.deepEqual(calls, [0, 25, 50, 75, 100, 125]);
  assert.deepEqual([r.pins[0].pos, r.pins.at(-1).pos, r.end], [51, 130, 130]);
  await assert.rejects(fetchBoard(fetchImpl, 'u/grande', { mode: 'public', from: 131, limit: 200, cache }), /llega hasta el 130/);
  await fetchBoard(fetchImpl, 'u/grande', { mode: 'public', from: 1, limit: 25, cache, fresh: true });
  assert.equal(calls.at(-1), 0, 'fresh vuelve a leer desde el principio');
});

test('si Pinterest corta a mitad se entregan los pines leídos y se puede continuar', async () => {
  const { fetchImpl } = fakeBoard(200, { failAt: 75 });
  const cache = new Map();
  const r = await fetchBoard(fetchImpl, 'u/grande', { mode: 'auto', from: 50, limit: 120, cache });
  assert.equal(r.mode, 'public');
  assert.deepEqual([r.pins[0].pos, r.pins.at(-1).pos], [50, 75]);
  assert.match(r.warning, /pin 75/);
  fetchImpl.healed = true;
  const again = await fetchBoard(fetchImpl, 'u/grande', { mode: 'auto', from: 50, limit: 120, cache });
  assert.equal(again.pins.length, 71);
  assert.equal(again.warning, undefined);
});

test('un tramo fuera del alcance del RSS se explica en vez de devolver otros pines', async () => {
  const fetchImpl = async (url) => (url.includes('/resource/') ? json({}, 403) : { ok: true, status: 200, text: async () => RSS });
  await assert.rejects(fetchBoard(fetchImpl, 'u/ui', { mode: 'auto', from: 50, limit: 120 }), /RSS solo da los 2/);
});
