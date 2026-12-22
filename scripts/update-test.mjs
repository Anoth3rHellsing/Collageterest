// Prueba de actualización real para la CI (modifica la instalación de prueba; no usar en tu equipo).
//  Windows: instala dist/, le ofrece la versión 99.0.0 de dist-next/ y comprueba que se instala sola y se reabre.
//  macOS:   ofrece el .dmg de dist/ como versión 99.0.0 y comprueba que se detecta, descarga y verifica.
import { spawn, execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const NEXT = '99.0.0';
const isWin = process.platform === 'win32';
if (!process.env.CI) throw new Error('Solo para la CI.');

const find = (dir, re) => path.resolve(dir, fs.readdirSync(dir).find((f) => re.test(f)) ?? `falta ${re} en ${dir}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const run = (file, args) =>
  new Promise((resolve, reject) => {
    const p = spawn(file, args, { stdio: 'inherit' });
    p.on('error', reject);
    p.on('exit', resolve);
  });

let app;
let resources;
const feed = path.resolve(isWin ? 'dist-next' : 'dist');
if (isWin) {
  const dir = path.join(os.tmpdir(), 'cg-update-test');
  const code = await run(find('dist', /Setup.*\.exe$/), ['/S', '/currentuser', `/D=${dir}`]);
  if (code !== 0) throw new Error(`El instalador terminó con código ${code}`);
  app = path.join(dir, 'Collageterest.exe');
  resources = path.join(dir, 'resources');
} else {
  app = path.resolve('dist/mac-universal/Collageterest.app/Contents/MacOS/Collageterest');
  resources = path.resolve('dist/mac-universal/Collageterest.app/Contents/Resources');
}

const server = createServer((req, res) => {
  const name = path.basename(new URL(req.url, 'http://x').pathname);
  const file = path.join(feed, name);
  console.log('GET', name);
  if (!fs.existsSync(file)) return res.writeHead(404).end();
  if (name === 'latest-mac.yml') return res.end(fs.readFileSync(file, 'utf8').replace(/^version: .*/m, `version: ${NEXT}`));
  res.writeHead(200, { 'Content-Length': fs.statSync(file).size });
  fs.createReadStream(file).pipe(res);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));

const config = path.join(resources, 'app-update.yml');
console.log('Configuración publicada:\n' + fs.readFileSync(config, 'utf8'));
if (!/owner: Anoth3rHellsing/.test(fs.readFileSync(config, 'utf8'))) throw new Error('app-update.yml no apunta al repositorio');
fs.writeFileSync(config, `provider: generic\nurl: http://127.0.0.1:${server.address().port}\nupdaterCacheDirName: collageterest-updater\n`);

const code = await run(app, ['--update-test']);
if (code !== 0) throw new Error(`La app terminó con código ${code}`);

if (isWin) {
  const { extractFile, uncache } = createRequire(import.meta.url)('@electron/asar');
  const asar = path.join(resources, 'app.asar');
  const version = () => {
    try {
      uncache(asar);
      return JSON.parse(extractFile(asar, 'package.json')).version;
    } catch {
      return null; // el instalador está sustituyendo los archivos
    }
  };
  const running = () => execFileSync('tasklist', ['/FI', 'IMAGENAME eq Collageterest.exe'], { encoding: 'utf8' }).includes('Collageterest.exe');
  let ok = false;
  for (let i = 0; i < 90 && !ok; i++) {
    await sleep(1000);
    ok = version() === NEXT && running();
  }
  console.log(`versión instalada: ${version()}, reabierta: ${running()}`);
  if (!ok) throw new Error('La actualización no se instaló o la app no se reabrió');
  execFileSync('taskkill', ['/F', '/IM', 'Collageterest.exe']);
}
console.log('UPDATE TEST OK');
process.exit(0);
