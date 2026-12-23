'use strict';
const { app, BrowserWindow, ipcMain, dialog, net, protocol, shell, clipboard, nativeImage, safeStorage, Menu } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const { existsSync } = require('node:fs');
const crypto = require('node:crypto');
const { autoUpdater } = require('electron-updater');
const pinterest = require('./pinterest.cjs');
const { createUpdater } = require('./updater.cjs');

const isDev = process.argv.includes('--dev');
const isSmoke = process.argv.includes('--smoke-test');
// prueba de la CI: busca, descarga e instala la actualización sin intervención
const isUpdateTest = process.argv.includes('--update-test');
const ROOT_DIR = path.join(__dirname, '..', '..');
const RENDERER_DIR = path.join(__dirname, '..', 'renderer');
// Motor y modelo de IA para quitar fondos: en la app empaquetada van fuera del asar (extraResources).
const ORT_DIR = app.isPackaged ? path.join(process.resourcesPath, 'ort') : path.join(ROOT_DIR, 'node_modules', 'onnxruntime-web', 'dist');
const MODELS_DIR = app.isPackaged ? path.join(process.resourcesPath, 'models') : path.join(ROOT_DIR, 'models');

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
]);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.wasm': 'application/wasm',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json',
  '.woff2': 'font/woff2',
};

let mainWindow;
let pendingOpenFile = null;
const feedCache = new Map(); // páginas de tableros ya leídas, para pasar de un tramo de pines al siguiente
let unsaved = false; // lo informa el renderer
let quitting = false; // el cierre viene de «Salir», no solo de cerrar la ventana
let closing = null; // cierre en curso a la espera de respuesta o de guardar: { proceed }
let exportDir = null; // carpeta elegida para exportar una serie de collages
let updater = null; // solo en la app instalada (Windows y macOS)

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
/** Cierra la ventana sin volver a preguntar. */
function closeWindow(win, quit) {
  closing = null;
  unsaved = false;
  if (!win.isDestroyed()) win.destroy();
  if (quit) app.quit();
}

/**
 * Ejecuta `proceed` cuando se puede cerrar la ventana sin perder nada. Con cambios sin guardar pregunta antes;
 * el aviso lo da el proceso principal para que siempre haya salida.
 */
async function whenSafeToClose(win, proceed, moment = 'cerrar') {
  if (!unsaved || !win) return proceed();
  if (closing?.asking) return;
  closing = { proceed, asking: true };
  const { response } = await dialog.showMessageBox(win, {
    type: 'warning',
    title: 'Collageterest',
    message: `¿Guardar los cambios antes de ${moment}?`,
    detail: 'Si no los guardas, se perderán.',
    buttons: ['Guardar', 'No guardar', 'Cancelar'],
    defaultId: 0,
    cancelId: 2,
    noLink: true,
  });
  if (response === 0) {
    closing = { proceed, asking: false };
    sendToRenderer('menu', 'save-close');
    return;
  }
  closing = null;
  if (response === 1) proceed();
}

function onWindowClose(e, win) {
  if (!unsaved || isSmoke) return;
  e.preventDefault();
  const quit = quitting;
  quitting = false;
  whenSafeToClose(win, () => closeWindow(win, quit));
}

async function reloadWindow() {
  if (!mainWindow) return;
  if (unsaved) {
    const { response } = await dialog.showMessageBox(mainWindow, {
      type: 'warning',
      message: '¿Recargar y perder los cambios sin guardar?',
      buttons: ['Recargar', 'Cancelar'],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    });
    if (response !== 0) return;
  }
  mainWindow?.reload();
}

function createWindow() {
  unsaved = false;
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
      backgroundThrottling: false, // las tareas largas (IA, series) siguen a su ritmo con la ventana minimizada
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });

  const win = mainWindow;
  win.on('close', (e) => onWindowClose(e, win));
  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null;
  });
  // si la interfaz se cae ya no hay nada que guardar: que no impida cerrar
  win.webContents.on('render-process-gone', () => (unsaved = false));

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
  setTimeout(() => fail('timeout'), 90000);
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

// ---------- actualizaciones ----------
function setupUpdater() {
  if (isSmoke || !app.isPackaged || !['win32', 'darwin'].includes(process.platform)) return;
  updater = createUpdater({
    autoUpdater,
    platform: process.platform,
    fetchImpl,
    dir: path.join(app.getPath('temp'), 'collageterest-update'),
    notify: isUpdateTest ? runUpdateTest : (state) => sendToRenderer('update', state),
    beforeInstall: () => new Promise((resolve) => {
      whenSafeToClose(mainWindow, () => {
        unsaved = false;
        resolve(true);
      }, 'actualizar');
    }),
    openFile: async (file, version) => {
      if (isUpdateTest) return;
      const error = await shell.openPath(file);
      if (error) return shell.showItemInFolder(file);
      const { response } = await dialog.showMessageBox({
        type: 'info',
        message: `Collageterest ${version} está lista para instalar`,
        detail: 'Cierra Collageterest y, en la ventana que se ha abierto, arrástrala a Aplicaciones y elige «Reemplazar».',
        buttons: ['Cerrar Collageterest', 'Más tarde'],
        defaultId: 0,
        cancelId: 1,
      });
      if (response === 0) app.quit();
    },
  });
  if (isUpdateTest) {
    setTimeout(() => app.exit(1), 180000);
    updater.check();
  } else updater.start();
}

function runUpdateTest(state) {
  if (state.percent % 25 === 0) console.log(`UPDATE ${JSON.stringify(state)}`);
  if (state.error || state.status === 'none') app.exit(1);
  else if (state.status === 'available') setImmediate(() => updater.act());
  else if (state.status === 'ready') {
    if (process.platform === 'darwin') app.exit(0);
    else setImmediate(() => updater.act());
  }
}

function checkUpdatesFromMenu() {
  if (updater) return updater.check({ manual: true });
  dialog.showMessageBox({ type: 'info', message: 'Las actualizaciones solo funcionan en la app instalada.' });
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
        { label: 'Recargar', accelerator: 'CmdOrCtrl+R', click: reloadWindow },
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
    {
      role: 'help',
      label: 'Ayuda',
      submenu: [
        { label: 'Buscar actualizaciones…', click: checkUpdatesFromMenu },
        { label: 'Novedades de esta versión', click: () => sendToRenderer('menu', 'news') },
        { label: 'Todas las versiones en GitHub', click: () => shell.openExternal('https://github.com/Anoth3rHellsing/Collageterest/releases') },
        { type: 'separator' },
        { label: `Versión ${app.getVersion()}`, enabled: false },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ---------- IPC ----------
function registerIpc() {
  ipcMain.handle('pinterest:fetchBoard', async (_e, { input, mode, boardId, from, limit, fresh }) => {
    const { token } = await readSecure();
    return pinterest.fetchBoard(fetchImpl, input, {
      mode,
      token,
      boardId,
      from,
      limit,
      fresh,
      cache: feedCache,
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

  ipcMain.handle('files:pickFolder', async () => {
    const r = await dialog.showOpenDialog(mainWindow, { title: 'Carpeta para los collages', properties: ['openDirectory', 'createDirectory'] });
    exportDir = r.canceled ? null : r.filePaths[0];
    return exportDir;
  });

  // Solo escribe en la carpeta que ha elegido el usuario y nunca sobrescribe: añade « (2)», « (3)»…
  ipcMain.handle('files:saveInFolder', async (_e, { name, data }) => {
    if (!exportDir) throw new Error('No hay carpeta elegida.');
    const { name: stem, ext } = path.parse(path.basename(name));
    for (let i = 1; ; i++) {
      const file = path.join(exportDir, `${stem}${i > 1 ? ` (${i})` : ''}${ext}`);
      try {
        await fs.writeFile(file, Buffer.from(data), { flag: 'wx' });
        return file;
      } catch (err) {
        if (err.code !== 'EEXIST') throw err;
      }
    }
  });

  ipcMain.handle('files:openFolder', () => exportDir && shell.openPath(exportDir));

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

  ipcMain.on('app:setUnsaved', (_e, value) => (unsaved = !!value));
  // tras «Guardar» en el aviso de cierre: ok = se guardó de verdad
  ipcMain.on('app:saveCloseDone', (_e, ok) => {
    const c = closing;
    closing = null;
    if (ok && c) c.proceed();
  });

  ipcMain.handle('update:get', () => updater?.state || null);
  ipcMain.handle('update:act', () => updater?.act());

  ipcMain.handle('app:info', () => ({
    version: app.getVersion(),
    platform: process.platform,
    test: isSmoke || isUpdateTest,
    returning: existsSync(cacheDir()), // ya se había usado: hay imágenes de tableros en caché
  }));
}

/** Traduce una ruta app:// a un archivo, sin salir de las carpetas permitidas. */
function resolveAppFile(pathname) {
  const mounts = [
    ['/ort/', ORT_DIR],
    ['/models/', MODELS_DIR],
    ['/', RENDERER_DIR],
  ];
  const [prefix, dir] = mounts.find(([p]) => pathname.startsWith(p)) || [];
  if (!dir) return null;
  const file = path.join(dir, pathname.slice(prefix.length));
  return file.startsWith(dir + path.sep) ? file : null;
}

// ---------- ciclo de vida ----------
app.on('before-quit', () => (quitting = true));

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
      const file = resolveAppFile(decodeURIComponent(pathname));
      if (!file) return new Response('Forbidden', { status: 403 });
      try {
        const body = await fs.readFile(file);
        return new Response(body, {
          headers: {
            'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
            // aislamiento de origen: permite usar varios hilos en el motor de IA
            'Cross-Origin-Opener-Policy': 'same-origin',
            'Cross-Origin-Embedder-Policy': 'require-corp',
            'Cross-Origin-Resource-Policy': 'same-origin',
          },
        });
      } catch {
        return new Response('Not found', { status: 404 });
      }
    });
    registerIpc();
    buildMenu();
    createWindow();
    setupUpdater();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
