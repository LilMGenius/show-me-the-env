import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createBundles } from '../../src/hooks/dispatch-bundles.mjs';

const wait = (ms) => new Promise((done) => setTimeout(done, ms));

// A plugin update deletes the folder and puts it back. On Windows Node then repeats the event of the deleted folder for ever: on
// 2026-12-25 each of 13 open sessions spent half a processor core to a whole one on it.
test('a folder an update replaced costs an idle server nothing, and its next change is still seen', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'agenv-bundles-'));
  t.after(() => rmSync(home, { recursive: true, force: true, maxRetries: 5 }));
  const root = join(home, 'plugin');
  const put = (text) => { mkdirSync(root, { recursive: true }); writeFileSync(join(root, 'hook.mjs'), text); };
  put('one');
  const bundles = createBundles({ stateDir: join(home, 'state') });
  t.after(() => bundles.close());
  const first = await bundles.hash(root);
  rmSync(root, { recursive: true, force: true });
  await wait(300);
  put('one');
  await wait(300);
  const before = process.cpuUsage();
  await wait(1000);
  const { user, system } = process.cpuUsage(before);
  assert.ok(user + system < 200_000, 'an idle second took ' + (user + system) / 1000 + ' ms of processor time');
  assert.equal(await bundles.hash(root), first);
  put('two');
  await wait(500);
  assert.notEqual(await bundles.hash(root), first);
});
