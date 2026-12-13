import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { watchPass } from '../../src/hooks/heal.mjs';
import { isRetainedRoot, readySpare, retainedBundle } from '../../src/hooks/retention.mjs';

// On 2026-12-14 (KST) a Codex plugin add emptied 40 earlier agenv roots one after another for several
// seconds, and the watcher's restore of agenv/0.109.3, which ran with the others on its threads, ended
// "restored entry does not match its source": the root changed between going back in and being checked.
// The root then waited for a copy of its bundle until 42.4 s after its scan found it gone (CASE-48).
// Here the scan thread's own root, the first in order, loses a file the moment the check after its
// restore reads it, as when Codex empties it again: a top-level file, which the spare it came from still
// holds, or a file inside a folder the spare moved in, which goes with it.
const ROOTS = 6;
const FILES = 20;

function populate(target, version) {
  for (const dir of ['.codex-plugin', 'hooks', 'src']) fs.mkdirSync(join(target, dir), { recursive: true });
  fs.writeFileSync(join(target, '.codex-plugin', 'plugin.json'), JSON.stringify({ name: 'example', version, hooks: './hooks/hooks.json' }));
  fs.writeFileSync(join(target, 'hooks', 'hooks.json'), JSON.stringify({ hooks: { PostToolUse: [] }, version }));
  fs.writeFileSync(join(target, 'package.json'), JSON.stringify({ name: 'example', version }));
  for (let i = 0; i < FILES; i++) fs.writeFileSync(join(target, 'src', 'f' + i + '.mjs'), version + ' file ' + i + '\n');
}

const listing = (dir) => fs.readdirSync(dir, { recursive: true }).map(String).sort();

// Every root has a ready spare, then the update empties them all in place; the scan that follows has
// the first root lose the file named by lose each time the check after its restore reads the root,
// up to times times.
function scenario(t, lose, times) {
  const home = fs.mkdtempSync(join(tmpdir(), 'agenv-hooks-mismatch-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const host = { label: 'Codex', loadsHighestVersion: true, manifestDir: '.codex-plugin',
    cacheDir: join(home, 'cache'), stateDir: join(home, 'state') };
  const base = join(host.cacheDir, 'test', 'example');
  const rootOf = (version) => join(base, version);
  const versions = Array.from({ length: ROOTS }, (_, i) => '1.0.' + i);
  for (const version of [...versions, '2.0.0']) {
    const staged = join(host.cacheDir, 'test', 'plugin-install-' + version);
    populate(staged, version);
    fs.mkdirSync(base, { recursive: true });
    fs.renameSync(staged, rootOf(version));
  }
  const ready = () => versions.every((v) => readySpare(host, rootOf(v), retainedBundle(host, rootOf(v))));
  watchPass(host, { starting: true, reap: false });
  for (let i = 0; i < ROOTS + 4 && !ready(); i++) watchPass(host, { reap: false, changed: new Set() });
  assert.ok(ready(), 'every root has a spare before the update');
  const bundles = Object.fromEntries(versions.map((v) => [v, listing(retainedBundle(host, rootOf(v)))]));

  for (const version of versions) for (const name of fs.readdirSync(rootOf(version))) fs.rmSync(join(rootOf(version), name), { recursive: true });
  const first = rootOf(versions.at(-1));
  const { readdirSync, rmSync } = fs;
  let lost = 0;
  fs.readdirSync = function (path, ...rest) {
    if (lost < times && String(path) === first && readdirSync(first).length && fs.existsSync(join(first, lose))) {
      rmSync(join(first, lose));
      lost++;
    }
    return readdirSync.call(this, path, ...rest);
  };
  syncBuiltinESMExports();
  try {
    watchPass(host, { reap: false, changed: new Set(), capture: false });
  } finally {
    fs.readdirSync = readdirSync;
    syncBuiltinESMExports();
  }
  const log = () => fs.readFileSync(join(host.stateDir, 'root-watch.log'), 'utf8');
  t.diagnostic(log().split('\n').filter((line) => line.includes('example/' + versions.at(-1) + ' ')).map((line) => line.split('event=')[1]).join('\n'));
  return { host, versions, rootOf, first, bundles, lost: () => lost, log };
}

const whole = (s, version) => assert.deepEqual(listing(s.rootOf(version)), s.bundles[version], version + ' holds every file of its bundle');

test('a root that loses a file its spare still holds right after its restore goes back from that spare in the same scan', (t) => {
  const s = scenario(t, 'package.json', 1);
  assert.equal(s.lost(), 1, 'the root lost its file once');
  for (const version of s.versions) whole(s, version);
  assert.ok(isRetainedRoot(s.host, s.first), 'the root has its receipt');
  assert.match(s.log(), /event=took back example\/1\.0\.5 \(test\) - restored entry does not match its source/, 'the line says the root was taken back out');
  assert.match(s.log(), /event=restored original plugin bundle example\/1\.0\.5 \(test\), \d+ ms after this scan found it gone, from its spare/,
    'the spare it came from puts it back once more, without a copy');
});

test('a root that loses a file of a folder its spare moved in comes back by a copy in the same scan', (t) => {
  const s = scenario(t, join('src', 'f7.mjs'), 1);
  assert.equal(s.lost(), 1, 'the root lost its file once');
  for (const version of s.versions) whole(s, version);
  assert.ok(isRetainedRoot(s.host, s.first), 'the root has its receipt');
  assert.match(s.log(), /event=restored original plugin bundle example\/1\.0\.5 \(test\), \d+ ms after this scan found it gone, by a copy of its bundle/,
    'with its spare short of a file, the copies of the same scan put it back');
});

test('a root that keeps losing a file while it is restored is never left short of it, and the next scan puts it back from its spare', (t) => {
  const s = scenario(t, 'package.json', 2);
  assert.equal(s.lost(), 2, 'the root lost its file on both tries');
  assert.deepEqual(fs.readdirSync(s.first), [], 'a root that did not match is taken back out, so no host runs from it');
  assert.ok(readySpare(s.host, s.first, retainedBundle(s.host, s.first)), 'its spare, still whole, is ready again');
  for (const version of s.versions.slice(0, -1)) whole(s, version);
  watchPass(s.host, { reap: false, changed: new Set(), capture: false });
  whole(s, s.versions.at(-1));
  assert.match(s.log(), /event=restored original plugin bundle example\/1\.0\.5 \(test\), \d+ ms after this scan found it gone, from its spare/);
});
