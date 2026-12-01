'use strict';
const { app, BrowserWindow, ipcMain, dialog, net, protocol, shell, clipboard, nativeImage, safeStorage, Menu } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const crypto = require('node:crypto');
const pinterest = require('./pinterest.cjs');

const isDev = process.argv.includes('--dev');
const isSmoke = process.argv.includes('--smoke-test');
const RENDERER_DIR = path.join(__dirname, '..', 'renderer');

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
]);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json',
  '.woff2': 'font/woff2',
};

let mainWindow;
let pendingOpenFile = null;

// ---------- utilidades ----------
const cacheDir = () => path.join(app.getPath('userData'), 'image-cache');
const settingsFile = () => path.join(app.getPath('userData'), 'secure-settings.json');

function fetchImpl(url, opts) {
  return net.fetch(url, opts);
}

async function readSecure() {
  try {
    const raw = JSON.parse(await fs.readFile(settingsFile(), 'utf8'));
    if (raw.token && raw.encrypted && safeStorage.isEncryptionAvailable()) {
      raw.token = safeStorage.decryptString(Buffer.from(raw.token, 'base64'));
    }
    return raw;
  } catch {
    return {};
  }
}

async function writeSecure(data) {
  const out = { ...data };
  if (out.token && safeStorage.isEncryptionAvailable()) {
    out.token = safeStorage.encryptString(out.token).toString('base64');
    out.encrypted = true;
  }
  await fs.mkdir(path.dirname(settingsFile()), { recursive: true });
  await fs.writeFile(settingsFile(), JSON.stringify(out));
}

async function runPool(items, size, fn) {
  const results = new Array(items.length);
  let i = 0;
  const workers = Array.from({ length: Math.min(size, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++;
      results[idx] = await fn(items[idx], idx);
    }
  });
  await Promise.all(workers);
  return results;
}

async function downloadImage(url, fallbackUrl) {
  const key = crypto.createHash('sha1').update(url).digest('hex');
  const file = path.join(cacheDir(), key);
  try {
    return await fs.readFile(file);
  } catch {
    /* no está en caché */
  }
  let res = await fetchImpl(url);
  if (!res.ok && fallbackUrl) res = await fetchImpl(fallbackUrl);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  await fs.mkdir(cacheDir(), { recursive: true });
  await fs.writeFile(file, buf).catch(() => {});
  return buf;
}

// ---------- ventana ----------
function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1480,
    height: 920,
    minWidth: 1100,
    minHeight: 700,
    title: 'Collageterest',
    backgroundColor: '#0f1115',
    show: !isSmoke,
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith('app://')) e.preventDefault();
  });

  mainWindow.loadURL('app://collageterest/index.html');
  if (isDev) mainWindow.webContents.openDevTools({ mode: 'detach' });

  if (isSmoke) runSmokeTest();
}

function runSmokeTest() {
  const errors = [];
  mainWindow.webContents.on('console-message', (event) => {
    const level = event.level ?? event.params?.level;
    const message = event.message ?? event.params?.message;
    if (level === 'error' || level === 3) errors.push(message);
  });
  mainWindow.webContents.on('preload-error', (_e, p, err) => errors.push(`preload: ${err.message}`));
  const fail = (msg) => {
    console.error(`SMOKE FAIL: ${msg}`);
    app.exit(1);
  };
  setTimeout(() => fail('timeout'), 45000);
  mainWindow.webContents.once('did-finish-load', async () => {
    try {
      for (let i = 0; i < 60; i++) {
        const ready = await mainWindow.webContents.executeJavaScript('window.__collageReady === true');
        if (ready) break;
        await new Promise((r) => setTimeout(r, 250));
      }
      const report = await mainWindow.webContents.executeJavaScript('window.__smokeCheck ? window.__smokeCheck() : null');
      if (!report || !report.ok) return fail(`renderer: ${JSON.stringify(report)} ${errors.join(' | ')}`);
      if (errors.length) return fail(errors.join(' | '));
      console.log(`SMOKE OK ${JSON.stringify(report)}`);
      app.exit(0);
    } catch (err) {
      fail(err.message);
    }
  });
}

function sendToRenderer(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload);
}

function buildMenu() {
  const isMac = process.platform === 'darwin';
  const template = [
    ...(isMac ? [{ role: 'appMenu' }] : []),
    {
      label: 'Archivo',
      submenu: [
        { label: 'Nuevo proyecto', accelerator: 'CmdOrCtrl+N', click: () => sendToRenderer('menu', 'new') },
        { label: 'Abrir proyecto…', accelerator: 'CmdOrCtrl+O', click: () => sendToRenderer('menu', 'open') },
        { label: 'Guardar proyecto…', accelerator: 'CmdOrCtrl+S', click: () => sendToRenderer('menu', 'save') },
        { type: 'separator' },
        { label: 'Importar imágenes…', accelerator: 'CmdOrCtrl+I', click: () => sendToRenderer('menu', 'import') },
        { label: 'Exportar collage…', accelerator: 'CmdOrCtrl+E', click: () => sendToRenderer('menu', 'export') },
        { label: 'Copiar collage', accelerator: 'CmdOrCtrl+Shift+C', click: () => sendToRenderer('menu', 'copy') },
        { type: 'separator' },
        isMac ? { role: 'close', label: 'Cerrar' } : { role: 'quit', label: 'Salir' },
      ],
    },
    {
      label: 'Edición',
      submenu: [
        // deshacer/rehacer los gestiona el renderer (collage o campo de texto según el foco)
        { label: 'Deshacer', accelerator: 'CmdOrCtrl+Z', click: () => sendToRenderer('menu', 'undo') },
        { label: 'Rehacer', accelerator: isMac ? 'Cmd+Shift+Z' : 'Ctrl+Y', click: () => sendToRenderer('menu', 'redo') },
        { type: 'separator' },
        { role: 'cut', label: 'Cortar' },
        { role: 'copy', label: 'Copiar' },
        { role: 'paste', label: 'Pegar' },
        { role: 'selectAll', label: 'Seleccionar todo' },
      ],
    },
    {
      label: 'Ver',
      submenu: [
        { role: 'reload', label: 'Recargar' },
        { role: 'toggleDevTools', label: 'Herramientas de desarrollo' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen', label: 'Pantalla completa' },
      ],
    },
    { role: 'windowMenu', label: 'Ventana' },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ---------- IPC ----------
function registerIpc() {
  ipcMain.handle('pinterest:fetchBoard', async (_e, { input, mode, boardId, limit }) => {
    const { token } = await readSecure();
    return pinterest.fetchBoard(fetchImpl, input, {
      mode,
      token,
      boardId,
      limit,
      onProgress: (p) => sendToRenderer('progress', { stage: 'pins', ...p }),
    });
  });

  ipcMain.handle('pinterest:listBoards', async () => {
    const { token } = await readSecure();
    if (!token) throw new Error('No hay token configurado.');
    return pinterest.listBoardsApi(fetchImpl, token);
  });

  ipcMain.handle('settings:getToken', async () => {
    const { token } = await readSecure();
    return token ? { configured: true, preview: `${token.slice(0, 4)}…${token.slice(-4)}` } : { configured: false };
  });

  ipcMain.handle('settings:setToken', async (_e, token) => {
    const current = await readSecure();
    await writeSecure({ ...current, token: token ? String(token).trim() : undefined });
    return true;
  });

  ipcMain.handle('images:download', async (_e, list) => {
    let done = 0;
    return runPool(list, 6, async (item) => {
      try {
        const buf = await downloadImage(item.url, item.fallbackUrl);
        return { id: item.id, ok: true, data: new Uint8Array(buf) };
      } catch (err) {
        return { id: item.id, ok: false, error: err.message };
      } finally {
        done++;
        sendToRenderer('progress', { stage: 'images', loaded: done, total: list.length });
      }
    });
  });

  ipcMain.handle('files:readLocal', async (_e, paths) => {
    return Promise.all(
      paths.map(async (p) => {
        try {
          return { path: p, ok: true, data: new Uint8Array(await fs.readFile(p)) };
        } catch (err) {
          return { path: p, ok: false, error: err.message };
        }
      })
    );
  });

  ipcMain.handle('files:pickImages', async () => {
    const r = await dialog.showOpenDialog(mainWindow, {
      title: 'Importar imágenes',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Imágenes', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'avif', 'bmp'] }],
    });
    return r.canceled ? [] : r.filePaths;
  });

  ipcMain.handle('files:save', async (_e, { defaultName, filters, data, text }) => {
    const r = await dialog.showSaveDialog(mainWindow, { defaultPath: defaultName, filters });
    if (r.canceled || !r.filePath) return null;
    await fs.writeFile(r.filePath, text != null ? text : Buffer.from(data));
    return r.filePath;
  });

  ipcMain.handle('files:openProject', async () => {
    const r = await dialog.showOpenDialog(mainWindow, {
      title: 'Abrir proyecto',
      properties: ['openFile'],
      filters: [{ name: 'Proyecto Collageterest', extensions: ['collage', 'json'] }],
    });
    if (r.canceled || !r.filePaths[0]) return null;
    return { path: r.filePaths[0], text: await fs.readFile(r.filePaths[0], 'utf8') };
  });

  ipcMain.handle('files:consumePendingOpen', async () => {
    if (!pendingOpenFile) return null;
    const p = pendingOpenFile;
    pendingOpenFile = null;
    try {
      return { path: p, text: await fs.readFile(p, 'utf8') };
    } catch {
      return null;
    }
  });

  ipcMain.handle('clipboard:writeImage', async (_e, data) => {
    const img = nativeImage.createFromBuffer(Buffer.from(data));
    if (img.isEmpty()) throw new Error('No se pudo copiar la imagen.');
    clipboard.writeImage(img);
    return true;
  });

  ipcMain.handle('shell:openExternal', async (_e, url) => {
    if (/^https?:\/\//.test(url)) await shell.openExternal(url);
  });

  ipcMain.handle('cache:clear', async () => {
    await fs.rm(cacheDir(), { recursive: true, force: true });
    return true;
  });

  ipcMain.handle('app:info', () => ({ version: app.getVersion(), platform: process.platform }));
}

// ---------- ciclo de vida ----------
const projectArg = process.argv.find((a) => /\.collage$/i.test(a));
if (projectArg) pendingOpenFile = projectArg;

app.on('open-file', (e, file) => {
  e.preventDefault();
  pendingOpenFile = file;
  sendToRenderer('menu', 'open-pending');
});

const gotLock = isSmoke || app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv) => {
    const f = argv.find((a) => /\.collage$/i.test(a));
    if (f) {
      pendingOpenFile = f;
      sendToRenderer('menu', 'open-pending');
    }
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(() => {
    protocol.handle('app', async (request) => {
      const { pathname } = new URL(request.url);
      const rel = path.normalize(decodeURIComponent(pathname)).replace(/^([/\\])+/, '');
      const file = path.join(RENDERER_DIR, rel);
      if (!file.startsWith(RENDERER_DIR)) return new Response('Forbidden', { status: 403 });
      try {
        const body = await fs.readFile(file);
        return new Response(body, {
          headers: { 'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream' },
        });
      } catch {
        return new Response('Not found', { status: 404 });
      }
    });
    registerIpc();
    buildMenu();
    createWindow();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
