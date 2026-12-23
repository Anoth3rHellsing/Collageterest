import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { NEWS, newsSince } from '../src/renderer/lib/news.js';

const { version } = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const versions = (...a) => newsSince(...a).map((n) => n.version);

test('la versión actual tiene sus novedades escritas', () => {
  assert.equal(NEWS[0].version, version);
  assert.ok(NEWS[0].items.length);
});

test('las novedades salen al actualizar, una vez, y no en una instalación nueva', () => {
  const news = [{ version: '1.10.0' }, { version: '1.3.1' }, { version: '1.3.0' }];
  assert.deepEqual(versions('1.3.1', null, true, news), ['1.3.1'], 'viene de una versión que no guardaba cuál era');
  assert.deepEqual(versions('1.3.1', null, false, news), [], 'instalación nueva');
  assert.deepEqual(versions('1.3.1', '1.3.1', true, news), []);
  assert.deepEqual(versions('1.10.0', '1.3.0', true, news), ['1.10.0', '1.3.1'], 'se saltó una versión');
  assert.deepEqual(versions('1.3.0', '1.3.1', true, news), [], 'volver atrás no anuncia nada');
});
