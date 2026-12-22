import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const { createUpdater, downloadVerified } = createRequire(import.meta.url)('../src/main/updater.cjs');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cg-upd-'));
const sha = (b) => crypto.createHash('sha512').update(b).digest('base64');

function setup({ platform = 'win32', check, download = async () => {}, safe = true, bytes = Buffer.from('dmg'), sha512 = sha(bytes) } = {}) {
  const log = [];
  const auto = new EventEmitter();
  Object.assign(auto, {
    checkForUpdates: check || (async () => ({ isUpdateAvailable: true, updateInfo: { version: '2.0.0' } })),
    downloadUpdate: () => download(auto),
    quitAndInstall: (...a) => log.push(['install', ...a]),
    updateInfoAndProvider: {
      info: {},
      provider: { resolveFiles: () => [{ url: new URL('https://x/a.zip'), info: {} }, { url: new URL('https://x/v2/App-2.0.0-mac.dmg'), info: { sha512 } }] },
    },
  });
  const states = [];
  const updater = createUpdater({
    autoUpdater: auto,
    platform,
    dir: path.join(tmp(), 'u'),
    notify: (s) => states.push(s),
    fetchImpl: async () => new Response(bytes, { headers: { 'content-length': String(bytes.length) } }),
    openFile: async (f, v) => log.push(['open', path.basename(f), v, fs.readFileSync(f, 'utf8')]),
    beforeInstall: async () => safe,
  });
  return { updater, auto, states, log };
}

test('Windows: detecta, descarga con progreso e instala solo cuando se pide', async () => {
  const t = setup({ download: async (a) => a.emit('download-progress', { percent: 42.7 }) });
  assert.equal(t.auto.autoDownload, false);
  assert.equal(t.auto.autoInstallOnAppQuit, true);
  await t.updater.check();
  assert.equal(t.updater.state.status, 'available');
  assert.equal(t.updater.state.version, '2.0.0');
  await t.updater.act();
  assert.ok(t.states.some((s) => s.status === 'downloading' && s.percent === 42));
  assert.equal(t.updater.state.status, 'ready');
  assert.deepEqual(t.log, []);
  await t.updater.act();
  assert.deepEqual(t.log, [['install', true, true]]);
  t.auto.emit('error', new Error('instalador bloqueado'));
  assert.match(t.updater.state.error, /bloqueado/);
});

test('Windows: si el usuario cancela por cambios sin guardar no se instala', async () => {
  const t = setup({ safe: false });
  await t.updater.check();
  await t.updater.act();
  await t.updater.act();
  assert.deepEqual(t.log, []);
  assert.equal(t.updater.state.status, 'ready');
});

test('sin versión nueva o sin conexión', async () => {
  const none = setup({ check: async () => ({ isUpdateAvailable: false, updateInfo: { version: '1.0.0' } }) });
  await none.updater.check({ manual: true });
  assert.deepEqual([none.updater.state.status, none.updater.state.manual], ['none', true]);

  const off = setup({ check: async () => { throw new Error('net::ERR_INTERNET_DISCONNECTED\n detalle'); } });
  await off.updater.check();
  assert.deepEqual([off.updater.state.status, off.updater.state.manual, off.updater.state.error], ['error', false, 'net::ERR_INTERNET_DISCONNECTED']);
});

test('si falla la descarga se puede reintentar', async () => {
  let n = 0;
  const t = setup({ download: async () => { if (!n++) throw new Error('corte'); } });
  await t.updater.check();
  await t.updater.act();
  assert.deepEqual([t.updater.state.status, t.updater.state.error], ['available', 'corte']);
  await t.updater.act();
  assert.equal(t.updater.state.status, 'ready');
});

test('macOS: descarga el .dmg, lo verifica y lo abre', async () => {
  const t = setup({ platform: 'darwin' });
  await t.updater.check();
  await t.updater.act();
  assert.deepEqual(t.log, [['open', 'App-2.0.0-mac.dmg', '2.0.0', 'dmg']]);
  await t.updater.act();
  assert.equal(t.log.length, 2, 'el botón vuelve a abrirlo');
});

test('un archivo alterado no se abre ni se queda en disco', async () => {
  const t = setup({ platform: 'darwin', sha512: sha('otro') });
  await t.updater.check();
  await t.updater.act();
  assert.deepEqual(t.log, []);
  assert.match(t.updater.state.error, /no coincide/);
  const file = path.join(tmp(), 'x.dmg');
  await assert.rejects(downloadVerified(async () => new Response('a'), 'u', file, undefined), /no coincide/);
  assert.equal(fs.existsSync(file), false);
});
