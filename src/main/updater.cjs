'use strict';
/**
 * Actualizaciones desde las releases de GitHub.
 *  - Windows: electron-updater descarga el instalador, comprueba su SHA-512, lo ejecuta en silencio y reabre la app.
 *  - macOS: la actualización automática exige una firma de Apple Developer que la app no tiene. Se descarga el .dmg,
 *    se comprueba su SHA-512 y se abre para que el usuario arrastre la app a Aplicaciones.
 *
 * Estado que ve la interfaz: { status, version, percent, manual, error }
 *   idle | checking | none | available | downloading | ready | error
 */
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');

const FIRST_CHECK_MS = 5_000;
const CHECK_EVERY_MS = 4 * 60 * 60 * 1000;

/** Descarga `url` en `file` y comprueba el SHA-512 (base64). Si no coincide, borra el archivo y lanza un error. */
async function downloadVerified(fetchImpl, url, file, sha512, onPercent) {
  const res = await fetchImpl(url);
  if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
  const total = Number(res.headers.get('content-length')) || 0;
  await fs.promises.mkdir(path.dirname(file), { recursive: true });
  const hash = crypto.createHash('sha512');
  const out = await fs.promises.open(file, 'w');
  try {
    let done = 0;
    for await (const chunk of res.body) {
      hash.update(chunk);
      await out.writeFile(chunk);
      done += chunk.length;
      if (total) onPercent?.((done / total) * 100);
    }
  } catch (err) {
    await out.close();
    await fs.promises.rm(file, { force: true });
    throw err;
  }
  await out.close();
  if (!sha512 || hash.digest('base64') !== sha512) {
    await fs.promises.rm(file, { force: true });
    throw new Error('La descarga no coincide con la versión publicada. Vuelve a intentarlo.');
  }
  return file;
}

/**
 * autoUpdater: el de electron-updater. notify(state): avisa a la interfaz. fetchImpl: net.fetch.
 * dir: carpeta de descargas (macOS). openFile(file): abre el .dmg. beforeInstall(): resuelve true si se puede cerrar la app.
 */
function createUpdater({ autoUpdater, platform, notify, fetchImpl, dir, openFile, beforeInstall }) {
  const isMac = platform === 'darwin';
  let state = { status: 'idle', version: null, percent: 0, manual: false, error: null };
  let dmg = null;
  let installing = false;

  autoUpdater.autoDownload = false;
  // si ya está descargada y el usuario cierra sin reiniciar, se instala al salir (solo Windows)
  autoUpdater.autoInstallOnAppQuit = !isMac;

  function set(patch) {
    state = { ...state, ...patch };
    notify(state);
  }
  const fail = (err) => {
    // sin conexión, etc.: en las comprobaciones automáticas no se molesta al usuario
    const known = state.version;
    set({ status: known ? 'available' : 'error', percent: 0, error: String(err?.message || err).split('\n')[0] });
  };

  // al buscar y descargar, los errores llegan también como rechazo de la promesa y se tratan allí;
  // los del instalador solo llegan por aquí. Sin oyente, 'error' tumbaría la app.
  autoUpdater.on('error', (err) => {
    if (!installing) return;
    installing = false;
    fail(err);
  });
  autoUpdater.on('download-progress', (p) => {
    const percent = Math.floor(p.percent);
    if (state.status === 'downloading' && percent !== state.percent) set({ percent });
  });

  async function check({ manual = false } = {}) {
    if (['checking', 'downloading', 'ready'].includes(state.status)) return notify({ ...state, manual });
    set({ status: 'checking', manual, error: null });
    try {
      const r = await autoUpdater.checkForUpdates();
      if (r?.isUpdateAvailable) set({ status: 'available', version: r.updateInfo.version });
      else set({ status: 'none', version: null });
    } catch (err) {
      fail(err);
    }
  }

  async function downloadDmg() {
    const { info, provider } = autoUpdater.updateInfoAndProvider;
    const file = provider.resolveFiles(info).find((f) => f.url.pathname.endsWith('.dmg'));
    if (!file) throw new Error('Esta versión no tiene instalador para macOS.');
    await fs.promises.rm(dir, { recursive: true, force: true });
    dmg = await downloadVerified(fetchImpl, file.url.href, path.join(dir, path.posix.basename(file.url.pathname)), file.info.sha512, (p) => {
      const percent = Math.floor(p);
      if (percent !== state.percent) set({ percent });
    });
  }

  async function download() {
    set({ status: 'downloading', percent: 0, manual: true, error: null });
    try {
      if (isMac) await downloadDmg();
      else await autoUpdater.downloadUpdate();
      set({ status: 'ready', percent: 100 });
    } catch (err) {
      return fail(err);
    }
    if (isMac) await install();
  }

  async function install() {
    if (isMac) {
      if (!fs.existsSync(dmg)) return set({ status: 'available', error: null });
      return openFile(dmg, state.version);
    }
    // el instalador cierra la app: antes hay que resolver los cambios sin guardar
    if (!(await beforeInstall())) return;
    installing = true;
    autoUpdater.quitAndInstall(true, true);
  }

  return {
    check,
    get state() {
      return state;
    },
    /** Botón de la interfaz: hace lo que toque según el estado. */
    async act() {
      if (state.status === 'available') return download();
      if (state.status === 'ready') return install();
    },
    start() {
      setTimeout(check, FIRST_CHECK_MS);
      setInterval(check, CHECK_EVERY_MS);
    },
  };
}

module.exports = { createUpdater, downloadVerified };
