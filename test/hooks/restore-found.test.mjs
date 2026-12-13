import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { test } from 'node:test';
import { watchPass } from '../../src/hooks/heal.mjs';
import { readySpare, retainedBundle } from '../../src/hooks/retention.mjs';

// On 2026-12-14 (KST) a Codex plugin add emptied 40 earlier agenv roots, and the watcher's lines say
// each came back 9.4 to 17.3 s after its scan found it gone. A scan that looks up every vacant
// root's retained bundle and spare before it restores any makes the first root wait for all of
// those lookups, which on a loaded disk add up to seconds (CASE-48). Here the lookup of every root
// but the first is slowed by 150 ms, so a scan that finishes it before restoring has spent at least
// 11 times that before the first root's spare is claimed.
const ROOTS = 12;
const DELAY_MS = 150;
const FILES = 30;

function populate(target, version) {
  for (const dir of ['.codex-plugin', 'hooks', 'src', 'src/lib']) fs.mkdirSync(join(target, dir), { recursive: true });
  fs.writeFileSync(join(target, '.codex-plugin', 'plugin.json'), JSON.stringify({ name: 'example', version, hooks: './hooks/hooks.json' }));
  fs.writeFileSync(join(target, 'hooks', 'hooks.json'), JSON.stringify({ hooks: { PostToolUse: [] }, version }));
  for (let i = 0; i < FILES; i++) fs.writeFileSync(join(target, i % 2 ? 'src' : 'src/lib', 'f' + i + '.mjs'), version + ' file ' + i + '\n');
}

test('the first root a scan finds vacant is claimed before the scan has looked up every other root', (t) => {
  const home = fs.mkdtempSync(join(tmpdir(), 'agenv-hooks-found-'));
  try {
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

    // The update empties every root in place; the one with the highest version goes back first.
    for (const version of versions) for (const name of fs.readdirSync(rootOf(version))) fs.rmSync(join(rootOf(version), name), { recursive: true });
    const first = versions.at(-1);
    const retained = join(host.stateDir, 'retained') + sep;
    const firstShelf = join(host.stateDir, 'retained', 'test', 'example', first, 'spare') + sep;

    const pause = new Int32Array(new SharedArrayBuffer(4));
    const { readFileSync, renameSync } = fs;
    let slowed = 0, claimed;
    fs.readFileSync = function (path, ...rest) {
      const name = String(path);
      if (name.startsWith(retained) && name.endsWith(sep + 'current') && !name.includes(sep + first + sep)) {
        Atomics.wait(pause, 0, 0, DELAY_MS);
        slowed++;
      }
      return readFileSync.call(this, path, ...rest);
    };
    fs.renameSync = function (from, ...rest) {
      if (claimed === undefined && String(from).startsWith(firstShelf)) claimed = Date.now();
      return renameSync.call(this, from, ...rest);
    };
    syncBuiltinESMExports();
    let started;
    try {
      started = Date.now();
      watchPass(host, { reap: false, changed: new Set(), capture: false });
    } finally {
      Object.assign(fs, { readFileSync, renameSync });
      syncBuiltinESMExports();
    }

    for (const version of versions) {
      assert.equal(fs.readFileSync(join(rootOf(version), 'hooks', 'hooks.json'), 'utf8'), JSON.stringify({ hooks: { PostToolUse: [] }, version }),
        'each root gets its own bytes back');
    }
    assert.ok(claimed !== undefined, 'the first root goes back from its spare');
    const lookups = (ROOTS - 1) * DELAY_MS;
    t.diagnostic('first root claimed ' + (claimed - started) + ' ms after the scan started; ' + slowed + ' slowed lookups on the scan thread');
    assert.ok(claimed - started < lookups / 2, 'the first root\'s spare was claimed ' + (claimed - started) + ' ms after the scan started; looking up the other '
      + (ROOTS - 1) + ' roots takes at least ' + lookups + ' ms, and the first root must not wait for it');
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
