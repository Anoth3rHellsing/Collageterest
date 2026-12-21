'use strict';
/**
 * Obtención de pines desde Pinterest.
 *
 * Tres estrategias, de más a menos cómoda:
 *  - "public": endpoints web públicos de Pinterest (tablero completo, sin login).
 *              No es una API documentada: puede cambiar sin aviso.
 *  - "rss":    feed RSS público del tablero (estable, pero solo los ~25-50 pines más recientes).
 *  - "api":    API oficial v5 con token de acceso (tableros propios, también privados).
 *
 * Todas las funciones reciben un `fetchImpl` compatible con fetch() para poder testearlas.
 */

const PIN_HOSTS = /(^|\.)pinterest\.[a-z.]+$/i;

/** Normaliza lo que pegue el usuario a { username, board, section }. */
function parseBoardInput(input) {
  if (!input || typeof input !== 'string') throw new Error('Introduce la URL de un tablero de Pinterest.');
  let s = input.trim();
  let path;
  if (/^https?:\/\//i.test(s) || /^(www\.)?[a-z]{0,3}\.?pinterest\./i.test(s)) {
    const url = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`);
    if (/^pin\.it$/i.test(url.hostname)) {
      return { shortLink: url.toString() };
    }
    if (!PIN_HOSTS.test(url.hostname)) throw new Error('La URL no es de Pinterest.');
    path = url.pathname;
  } else if (/^pin\.it\//i.test(s)) {
    return { shortLink: `https://${s}` };
  } else {
    path = s;
  }
  const parts = path
    .split('/')
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => decodeURIComponent(p));
  if (parts[parts.length - 1] && /\.rss$/i.test(parts[parts.length - 1])) {
    parts[parts.length - 1] = parts[parts.length - 1].replace(/\.rss$/i, '');
  }
  if (parts.length < 2) throw new Error('No se reconoce el tablero. Usa el formato pinterest.com/usuario/tablero');
  if (parts[0] === 'pin') throw new Error('Esa URL es de un pin suelto, no de un tablero.');
  const [username, board, section] = parts;
  if (['search', 'ideas', 'today', 'business', 'settings'].includes(username)) {
    throw new Error('Esa URL no corresponde a un tablero.');
  }
  return { username, board, section: section && !['_saved', '_created', 'more_ideas'].includes(section) ? section : undefined };
}

/** Sube la resolución de una URL de i.pinimg.com (236x → 736x / originals). */
function upgradeImageUrl(url, size = '736x') {
  if (!url) return url;
  return url.replace(/\/(\d+x\d*|originals)\//, `/${size}/`);
}

function decodeEntities(str) {
  return String(str || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&amp;/g, '&');
}

function stripTags(html) {
  return decodeEntities(html).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
}

/** Parsea el RSS de un tablero. Devuelve pines normalizados. */
function parseRss(xml, boardName) {
  const items = [];
  const itemRe = /<item>([\s\S]*?)<\/item>/g;
  let m;
  while ((m = itemRe.exec(xml))) {
    const block = m[1];
    const tag = (name) => {
      const r = new RegExp(`<${name}>([\\s\\S]*?)<\\/${name}>`).exec(block);
      return r ? r[1] : '';
    };
    const descRaw = decodeEntities(tag('description'));
    const img = /<img[^>]+src="([^"]+)"/i.exec(descRaw);
    if (!img) continue;
    const link = decodeEntities(tag('link')).trim();
    const idMatch = /\/pin\/(\d+)/.exec(link);
    items.push({
      id: idMatch ? idMatch[1] : link || img[1],
      title: stripTags(tag('title')),
      description: stripTags(descRaw),
      pinUrl: link,
      link: '',
      imageUrl: upgradeImageUrl(img[1], '736x'),
      fallbackUrl: img[1],
      dominantColor: null,
      board: boardName,
      createdAt: tag('pubDate') || null,
    });
  }
  const channelTitle = /<channel>[\s\S]*?<title>([\s\S]*?)<\/title>/.exec(xml);
  return { title: channelTitle ? stripTags(channelTitle[1]) : boardName, pins: items };
}

/** Normaliza un pin del recurso web público. */
function normalizeWebPin(p, boardName) {
  if (!p || p.type && p.type !== 'pin') return null;
  const imgs = p.images || {};
  const best = imgs.orig || imgs['736x'] || imgs['474x'] || imgs['236x'];
  if (!best || !best.url) return null;
  const mid = imgs['736x'] || best;
  return {
    id: String(p.id),
    title: (p.grid_title || p.title || '').trim(),
    description: (p.description || p.closeup_unified_description || '').trim(),
    pinUrl: `https://www.pinterest.com/pin/${p.id}/`,
    link: p.link || '',
    imageUrl: mid.url,
    originalUrl: best.url,
    width: best.width || null,
    height: best.height || null,
    dominantColor: p.dominant_color || null,
    board: boardName,
    createdAt: p.created_at || null,
  };
}

/** Normaliza un pin de la API v5 oficial. */
function normalizeApiPin(p, boardName) {
  const imgs = (p.media && p.media.images) || {};
  const best = imgs['1200x'] || imgs['600x'] || imgs['400x300'] || imgs['150x150'];
  if (!best || !best.url) return null;
  return {
    id: String(p.id),
    title: (p.title || '').trim(),
    description: (p.description || p.alt_text || '').trim(),
    pinUrl: `https://www.pinterest.com/pin/${p.id}/`,
    link: p.link || '',
    imageUrl: best.url,
    width: best.width || null,
    height: best.height || null,
    dominantColor: p.dominant_color || null,
    board: boardName,
    createdAt: p.created_at || null,
  };
}

const WEB_HEADERS = {
  Accept: 'application/json, text/javascript, */*; q=0.01',
  'X-Requested-With': 'XMLHttpRequest',
  'X-Pinterest-AppState': 'active',
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36',
};

async function callWebResource(fetchImpl, resource, options, sourceUrl) {
  const url =
    `https://www.pinterest.com/resource/${resource}Resource/get/?source_url=${encodeURIComponent(sourceUrl || '')}` +
    `&data=${encodeURIComponent(JSON.stringify({ options, context: {} }))}`;
  const res = await fetchImpl(url, { headers: WEB_HEADERS });
  if (!res.ok) throw new Error(`Pinterest respondió ${res.status} (${resource})`);
  const json = await res.json();
  if (!json || !json.resource_response) throw new Error('Respuesta inesperada de Pinterest.');
  if (json.resource_response.error) {
    throw new Error(json.resource_response.error.message || 'Pinterest devolvió un error.');
  }
  return json;
}

const FEED_TTL = 30 * 60 * 1000;
const MAX_PAGES = 400;

/** Numera los pines por su posición en el tablero (desde 1) y devuelve solo los de from a limit. */
function windowPins(pins, from = 1, limit = Infinity) {
  return pins.map((p, i) => ({ ...p, pos: i + 1 })).slice(Math.max(0, from - 1), limit);
}

/** Localiza el tablero (y la sección) y prepara la lectura por páginas. */
async function openFeed(fetchImpl, ref) {
  const sourceUrl = `/${ref.username}/${ref.board}/`;
  const boardJson = await callWebResource(
    fetchImpl,
    'Board',
    { username: ref.username, slug: ref.board, field_set_key: 'detailed' },
    sourceUrl
  );
  const board = boardJson.resource_response.data;
  if (!board || !board.id) throw new Error('Tablero no encontrado o privado.');
  const boardName = board.name || ref.board;
  const feed = {
    at: Date.now(),
    title: boardName,
    total: board.pin_count || null,
    sourceUrl,
    resource: 'BoardFeed',
    options: { board_id: board.id, board_url: board.url || sourceUrl, page_size: 25, field_set_key: 'react_grid_pin' },
    pins: [],
    seen: new Set(),
    done: false,
  };
  if (ref.section) {
    const sec = await callWebResource(
      fetchImpl,
      'BoardSection',
      { username: ref.username, board_slug: ref.board, section_slug: ref.section },
      `${sourceUrl}${ref.section}/`
    );
    const section = sec.resource_response.data;
    if (!section || !section.id) throw new Error('Sección no encontrada.');
    feed.resource = 'BoardSectionPins';
    feed.options = { section_id: section.id, page_size: 25 };
    feed.title = `${boardName} › ${section.title || ref.section}`;
    feed.total = section.pin_count || null;
  }
  return feed;
}

/**
 * Lee el tablero hasta el pin `limit` y devuelve los pines de `from` a `limit`.
 * Pinterest solo permite avanzar página a página: con `cache` se continúa donde se quedó la lectura anterior.
 */
async function fetchBoardWeb(fetchImpl, ref, { from = 1, limit = 500, onProgress, cache, fresh } = {}) {
  const key = [ref.username, ref.board, ref.section || ''].join('/').toLowerCase();
  let feed = fresh ? null : cache?.get(key);
  if (feed && Date.now() - feed.at > FEED_TTL) feed = null;
  if (!feed) {
    feed = await openFeed(fetchImpl, ref);
    cache?.set(key, feed);
  }
  let warning;
  try {
    for (let page = 0; page < MAX_PAGES && !feed.done && feed.pins.length < limit; page++) {
      const json = await callWebResource(fetchImpl, feed.resource, feed.options, feed.sourceUrl);
      const data = json.resource_response.data || [];
      for (const raw of data) {
        const pin = normalizeWebPin(raw, feed.title);
        if (pin && !feed.seen.has(pin.id)) {
          feed.seen.add(pin.id);
          feed.pins.push(pin);
        }
      }
      if (onProgress) onProgress({ loaded: feed.pins.length, total: Number.isFinite(limit) ? Math.min(limit, feed.total || limit) : feed.total });
      const bookmark =
        json.resource_response.bookmark ||
        (json.resource && json.resource.options && json.resource.options.bookmarks && json.resource.options.bookmarks[0]);
      if (!bookmark || bookmark === '-end-' || data.length === 0) feed.done = true;
      else feed.options = { ...feed.options, bookmarks: [bookmark] };
    }
  } catch (err) {
    // si ya hay pines del tramo pedido se aprovechan; lo leído queda en caché para reintentar
    if (feed.pins.length < from) throw err;
    warning = `Pinterest cortó la lectura en el pin ${feed.pins.length} (${err.message}). Vuelve a pedir el tramo para continuar.`;
  }
  return {
    title: feed.title,
    pinCount: feed.total || feed.pins.length,
    end: feed.done ? feed.pins.length : null,
    pins: windowPins(feed.pins, from, limit),
    warning,
  };
}

async function fetchBoardRss(fetchImpl, ref, { from, limit } = {}) {
  if (ref.section) throw new Error('El RSS no admite secciones de tablero.');
  const url = `https://www.pinterest.com/${encodeURIComponent(ref.username)}/${encodeURIComponent(ref.board)}.rss`;
  const res = await fetchImpl(url, { headers: { 'User-Agent': WEB_HEADERS['User-Agent'] } });
  if (!res.ok) throw new Error(`No se pudo leer el RSS (${res.status}). ¿El tablero es público?`);
  const xml = await res.text();
  const parsed = parseRss(xml, ref.board);
  if (!parsed.pins.length) throw new Error('El RSS no contiene pines.');
  return { title: parsed.title, pinCount: parsed.pins.length, end: parsed.pins.length, pins: windowPins(parsed.pins, from, limit) };
}

const API_BASE = 'https://api.pinterest.com/v5';

async function apiGet(fetchImpl, token, path, params = {}) {
  const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v != null)).toString();
  const res = await fetchImpl(`${API_BASE}${path}${qs ? `?${qs}` : ''}`, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
  });
  if (res.status === 401) throw new Error('Token de Pinterest no válido o caducado.');
  if (!res.ok) throw new Error(`API de Pinterest: error ${res.status}`);
  return res.json();
}

async function apiPaginate(fetchImpl, token, path, params, limit, onPage) {
  const out = [];
  let bookmark;
  do {
    const json = await apiGet(fetchImpl, token, path, { ...params, page_size: 100, bookmark });
    out.push(...(json.items || []));
    if (onPage) onPage(out.length);
    bookmark = json.bookmark;
  } while (bookmark && out.length < limit);
  return out.slice(0, limit);
}

async function listBoardsApi(fetchImpl, token) {
  const items = await apiPaginate(fetchImpl, token, '/boards', {}, 1000);
  return items.map((b) => ({
    id: b.id,
    name: b.name,
    description: b.description || '',
    pinCount: b.pin_count || null,
    privacy: b.privacy,
    cover: b.media && b.media.image_cover_url,
  }));
}

async function fetchBoardApi(fetchImpl, token, { boardId, ref, from, limit = 1000, onProgress }) {
  let id = boardId;
  let title = ref ? ref.board : 'Tablero';
  let total = null;
  if (!id) {
    const boards = await listBoardsApi(fetchImpl, token);
    const slug = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    const hit = boards.find((b) => slug(b.name) === slug(ref.board));
    if (!hit) throw new Error('Ese tablero no está en tu cuenta. Con la API solo se accede a tus propios tableros.');
    id = hit.id;
    title = hit.name;
    total = hit.pinCount;
  } else {
    const b = await apiGet(fetchImpl, token, `/boards/${id}`);
    title = b.name || title;
    total = b.pin_count || null;
  }
  const raw = await apiPaginate(fetchImpl, token, `/boards/${id}/pins`, {}, limit, (n) =>
    onProgress && onProgress({ loaded: n, total: null })
  );
  const pins = raw.map((p) => normalizeApiPin(p, title)).filter(Boolean);
  const end = raw.length < limit ? pins.length : null;
  return { title, pinCount: total || pins.length, end, pins: windowPins(pins, from, limit) };
}

async function resolveShortLink(fetchImpl, shortLink) {
  const res = await fetchImpl(shortLink, { redirect: 'follow', headers: { 'User-Agent': WEB_HEADERS['User-Agent'] } });
  return res.url;
}

/**
 * Punto de entrada: carga un tablero con la estrategia elegida.
 * mode: 'auto' | 'public' | 'rss' | 'api'. from/limit: primer y último pin (posición en el tablero, desde 1).
 * Devuelve { title, pinCount, end (último pin legible, si se llegó al final), pins: [{ ..., pos }], mode }.
 */
async function fetchBoard(fetchImpl, input, opts = {}) {
  const res = await fetchBoardAny(fetchImpl, input, opts);
  if (!res.pins.length) {
    const n = res.end ?? res.pinCount;
    throw new Error(
      `No hay pines a partir del ${opts.from || 1}: ${res.mode === 'rss' ? `el RSS solo da los ${n} más recientes` : `el tablero llega hasta el ${n}`}.`
    );
  }
  return res;
}

async function fetchBoardAny(fetchImpl, input, { mode = 'auto', token, boardId, from, limit, onProgress, cache, fresh } = {}) {
  if (mode === 'api' && boardId) {
    if (!token) throw new Error('Configura primero tu token de la API de Pinterest.');
    return { ...(await fetchBoardApi(fetchImpl, token, { boardId, from, limit, onProgress })), mode: 'api' };
  }
  let ref = parseBoardInput(input);
  if (ref.shortLink) ref = parseBoardInput(await resolveShortLink(fetchImpl, ref.shortLink));

  if (mode === 'api') {
    if (!token) throw new Error('Configura primero tu token de la API de Pinterest.');
    return { ...(await fetchBoardApi(fetchImpl, token, { ref, from, limit, onProgress })), mode: 'api', ref };
  }
  const web = async () => ({ ...(await fetchBoardWeb(fetchImpl, ref, { from, limit, onProgress, cache, fresh })), mode: 'public', ref });
  const rss = async () => ({ ...(await fetchBoardRss(fetchImpl, ref, { from, limit })), mode: 'rss', ref });
  if (mode === 'rss') return rss();
  if (mode === 'public') return web();

  // auto: completo vía web pública → RSS como respaldo
  try {
    return await web();
  } catch (webErr) {
    try {
      return { ...(await rss()), warning: `Modo completo no disponible (${webErr.message}). Se usó el RSS: solo los pines más recientes.` };
    } catch (rssErr) {
      throw new Error(`No se pudo cargar el tablero. Web: ${webErr.message} · RSS: ${rssErr.message}`);
    }
  }
}

module.exports = {
  parseBoardInput,
  upgradeImageUrl,
  parseRss,
  normalizeWebPin,
  normalizeApiPin,
  fetchBoard,
  listBoardsApi,
  stripTags,
};
