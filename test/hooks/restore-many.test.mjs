import assert from 'node:assert/strict';
import fs from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { watchPass } from '../../src/hooks/heal.mjs';
import { readySpare, retainedBundle } from '../../src/hooks/retention.mjs';

// On 2026-12-13 a Codex plugin add emptied 45 earlier agenv versions at once, each with a ready
// spare. The watcher put them back one after another: the newest 0.8 s and the last 17.1 s after
// its scan found them gone, and a session still running from one late in that order failed every
// hook meanwhile (CASE-47). A restore that puts the roots of one scan back together has the last
// of 45 back within a few times one root restored alone, where one after another it is about 20
// times. The bound allows two rounds of restores for every eight roots, as many as the watcher
// restores at once, or for every thread the machine has when it has fewer, since each restore
// slows while the others share the disk.
const ROOTS = 45;
const THREADS = 8;
const ROUNDS = Math.ceil(ROOTS / Math.min(THREADS, availableParallelism()));
const BOUND = 2 * ROUNDS + 2;
const TOP = ['.codex-plugin', 'hook-dispatch', 'adapters', 'docs', 'scripts', 'skills', 'src', 'test'];
const FILES = 200, DIRS = 40;

function populate(target, version) {
  const dirs = TOP.map((name) => join(target, name));
  for (let i = 0; dirs.length < DIRS; i++) dirs.push(join(dirs[2 + (i % (dirs.length - 2))], 'd' + i));
  for (const dir of dirs) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(join(target, '.codex-plugin', 'plugin.json'), JSON.stringify({ name: 'example', version, hooks: './hook-dispatch/hooks.json' }));
  fs.writeFileSync(join(target, 'hook-dispatch', 'hooks.json'), JSON.stringify({ hooks: { PostToolUse: [] }, version }));
  fs.writeFileSync(join(target, 'package.json'), JSON.stringify({ name: 'example', version }));
  for (let i = 0; i < FILES - 3; i++) fs.writeFileSync(join(dirs[2 + (i % (dirs.length - 2))], 'f' + i + '.mjs'), version + ' file ' + i + '\n');
}

test('the last of 45 roots an update empties at once is back within a few times one root restored alone', (t) => {
  const home = fs.mkdtempSync(join(tmpdir(), 'agenv-hooks-many-'));
  try {
    const host = { label: 'Codex', loadsHighestVersion: true, manifestDir: '.codex-plugin',
      cacheDir: join(home, 'cache'), stateDir: join(home, 'state') };
    const base = join(host.cacheDir, 'test', 'example');
    const rootOf = (version) => join(base, version);
    const versions = Array.from({ length: ROOTS }, (_, i) => '1.' + Math.floor(i / 3) + '.' + (i % 3));
    for (const version of [...versions, '2.0.0']) {
      const staged = join(host.cacheDir, 'test', 'plugin-install-' + version);
      populate(staged, version);
      fs.mkdirSync(base, { recursive: true });
      fs.renameSync(staged, rootOf(version));
    }
    const ready = () => versions.every((v) => readySpare(host, rootOf(v), retainedBundle(host, rootOf(v))));
    const stage = () => { for (let i = 0; i < ROOTS + 4 && !ready(); i++) watchPass(host, { reap: false, changed: new Set() }); };
    watchPass(host, { starting: true, reap: false });
    stage();
    assert.ok(ready(), 'every root has a spare before the update');

    // The update empties the roots in place: a process holds each directory, so only its contents go.
    const empty = (version) => { for (const name of fs.readdirSync(rootOf(version))) fs.rmSync(join(rootOf(version), name), { recursive: true }); };
    const restore = () => {
      watchPass(host, { reap: false, changed: new Set(), capture: false });
      const log = fs.readFileSync(join(host.stateDir, 'root-watch.log'), 'utf8').split('\n');
      return Object.fromEntries(log.flatMap((line) => {
        const match = line.match(/event=restored original plugin bundle example\/(\S+) \(test\), (\d+) ms after this scan found it gone, from its spare; /);
        return match ? [[match[1], Number(match[2])]] : [];
      }));
    };

    // One root alone, three times, for the time a restore takes on this machine.
    const alone = [];
    for (let i = 0; i < 3; i++) {
      empty(versions.at(-1));
      fs.writeFileSync(join(host.stateDir, 'root-watch.log'), '');
      alone.push(restore()[versions.at(-1)]);
      stage();
    }
    const one = Math.max(alone.sort((a, b) => a - b)[1], 1);

    for (const version of versions) empty(version);
    fs.writeFileSync(join(host.stateDir, 'root-watch.log'), '');
    const back = restore();
    for (const version of versions) {
      assert.equal(fs.readFileSync(join(rootOf(version), 'hook-dispatch', 'hooks.json'), 'utf8'), JSON.stringify({ hooks: { PostToolUse: [] }, version }),
        'each root gets its own bytes back');
    }
    assert.equal(Object.keys(back).length, ROOTS, 'every restore says how long its root was gone');
    const last = Math.max(...Object.values(back));
    t.diagnostic('one root alone ' + alone.join('/') + ' ms; ' + ROOTS + ' at once: first ' + Math.min(...Object.values(back)) + ' ms, last ' + last
      + ' ms (' + (last / one).toFixed(1) + ' times); bound ' + BOUND + ' times ' + one + ' ms');
    assert.ok(last <= BOUND * one, 'the last of ' + ROOTS + ' roots was back ' + last + ' ms after the scan found it gone, ' + (last / one).toFixed(1)
      + ' times one root restored alone (' + one + ' ms); the bound is ' + BOUND + ' times, and a scan that restores the roots one after another makes the last wait for all the others');
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

