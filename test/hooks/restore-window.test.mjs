import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { spawn } from 'node:child_process';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { watchPass } from '../../src/hooks/heal.mjs';

// What a Codex update does to its plugin cache (remove_old_plugin_versions in codex-rs/core-plugins):
// the next version appears whole, then every other version directory is removed one after another.
// A session still running from a removed version fails every hook until its directory is back.
function fixture(t) {
  const home = fs.mkdtempSync(join(tmpdir(), 'agenv-hooks-window-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const host = { label: 'Codex', loadsHighestVersion: true, manifestDir: '.codex-plugin',
    cacheDir: join(home, 'cache'), stateDir: join(home, 'state') };
  const base = join(host.cacheDir, 'test', 'example');
  const rootOf = (version) => join(base, version);
  const hooksOf = (version) => JSON.stringify({ hooks: { SessionStart: [] }, version });
  const install = (version) => {
    const staged = join(host.cacheDir, 'test', 'plugin-install-' + version);
    fs.mkdirSync(join(staged, host.manifestDir), { recursive: true });
    fs.writeFileSync(join(staged, host.manifestDir, 'plugin.json'), JSON.stringify({ name: 'example', version, hooks: './hooks.json' }));
    fs.writeFileSync(join(staged, 'hooks.json'), hooksOf(version));
    fs.mkdirSync(join(staged, 'src'));
    for (let i = 0; i < 20; i++) fs.writeFileSync(join(staged, 'src', 'part' + i + '.mjs'), version + ' part ' + i + '\n');
    fs.mkdirSync(base, { recursive: true });
    fs.renameSync(staged, rootOf(version));
  };
  const pass = () => watchPass(host, { reap: false, changed: new Set() });
  const settle = () => { for (let i = 0; i < 6; i++) pass(); };
  const log = () => fs.readFileSync(join(host.stateDir, 'root-watch.log'), 'utf8');
  return { home, host, rootOf, hooksOf, install, pass, settle, log };
}

test('every root an update removes is back before the watcher copies a byte', (t) => {
  const { host, rootOf, hooksOf, install, pass, settle, log } = fixture(t);
  install('1.0.0');
  watchPass(host, { starting: true, reap: false });
  settle();
  install('1.0.1');
  fs.rmSync(rootOf('1.0.0'), { recursive: true });
  pass();
  settle();
  assert.equal(fs.readFileSync(join(rootOf('1.0.0'), 'hooks.json'), 'utf8'), hooksOf('1.0.0'));

  // The next update: a process still holds 1.0.0, so only its contents go; 1.0.1 goes whole.
  install('1.0.2');
  const held = fs.lstatSync(rootOf('1.0.0'), { bigint: true }).ino;
  for (const name of fs.readdirSync(rootOf('1.0.0'))) fs.rmSync(join(rootOf('1.0.0'), name), { recursive: true });
  fs.rmSync(rootOf('1.0.1'), { recursive: true });

  const removed = ['1.0.0', '1.0.1'].map(rootOf);
  const back = () => removed.every((root) => fs.existsSync(join(root, host.manifestDir, 'plugin.json')));
  const copies = [];
  const copyFileSync = fs.copyFileSync;
  fs.copyFileSync = (from, to, mode) => {
    copies.push({ to, back: back() });
    return copyFileSync(from, to, mode);
  };
  syncBuiltinESMExports();
  try {
    pass();
    settle();
  } finally {
    fs.copyFileSync = copyFileSync;
    syncBuiltinESMExports();
  }
  assert.ok(copies.length > 0, 'the new version must still be retained afterwards');
  const early = copies.filter((copy) => !copy.back);
  assert.equal(early.length, 0, early.length + ' file(s) copied while a removed root was still missing, the first ' + early[0]?.to);
  for (const version of ['1.0.0', '1.0.1']) {
    assert.equal(fs.readFileSync(join(rootOf(version), 'hooks.json'), 'utf8'), hooksOf(version), 'each root gets its own bytes back');
    assert.match(log(), new RegExp('event=restored original plugin bundle example/' + version.replaceAll('.', '\\.')));
  }
  assert.equal(fs.lstatSync(rootOf('1.0.0'), { bigint: true }).ino, held, 'a held directory is filled in place');
});

test('when a copy cannot be avoided, the root replaced last is restored first', (t) => {
  const { host, rootOf, install, pass, log } = fixture(t);
  install('1.0.0');
  watchPass(host, { starting: true, reap: false });
  install('1.0.1');
  fs.rmSync(rootOf('1.0.0'), { recursive: true });
  pass();
  // A second update lands before any quiet scan could retain 1.0.1 or prepare anything for 1.0.0.
  install('1.0.2');
  fs.rmSync(rootOf('1.0.0'), { recursive: true });
  fs.rmSync(rootOf('1.0.1'), { recursive: true });
  pass();
  const lines = log().split('\n').filter((line) => /event=restored .*example\/1\.0\.[01]\b/.test(line)).slice(-2);
  const order = lines.map((line) => line.match(/example\/(1\.0\.[01])/)[1]);
  assert.deepEqual(order, ['1.0.1', '1.0.0'], 'the version most sessions opened last comes back first');
  // 1.0.1 was never retained, so it comes back as a copy of the install; 1.0.0's spare went into the first restore.
  assert.match(lines[1], /original plugin bundle example\/1\.0\.0 .*found it gone, by a copy of its bundle; found \S+Z, started/,
    'a restore with no spare says it copied, which is why it took longer (CASE-46)');
});

// This one runs the watcher CLI, which exits at once off Windows, as test/hooks/watch-upgrade.test.mjs notes.
test('a long run of cache changes does not hold back the restore of a removed root', { skip: process.platform !== 'win32' && 'the hook watcher runs on Windows only' }, async (t) => {
  const { home } = fixture(t);
  const base = join(home, '.codex/plugins/cache/test/example');
  const write = (version) => {
    fs.mkdirSync(join(base, version, '.codex-plugin'), { recursive: true });
    fs.writeFileSync(join(base, version, '.codex-plugin/plugin.json'), JSON.stringify({ name: 'example', hooks: './hooks.json' }));
    fs.writeFileSync(join(base, version, 'hooks.json'), JSON.stringify({ hooks: { SessionStart: [] }, version }));
  };
  write('1.0.0');
  const cli = fileURLToPath(new URL('../../src/hooks/cli.mjs', import.meta.url));
  const child = spawn(process.execPath, [cli, 'watch', 'codex'], {
    env: { ...process.env, HOME: home, USERPROFILE: home }, stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true,
  });
  const closed = once(child, 'close');
  // The watcher stops here, before the fixture removes its home: after hooks run in the order they were added, and a
  // removal that races the watcher's writes fails and skips every later hook, which left the watcher and this file running.
  try {
    // The first scan may wait up to 5 s on the process table (src/hooks/processes.mjs), so 10 s bounds the first line.
    const first = once(createInterface({ input: child.stdout }), 'line', { signal: AbortSignal.timeout(10_000) });
    const [line] = await Promise.race([first, closed.then(([code]) => ['exited ' + code])]);
    assert.match(line, /watching Codex plugin roots/);

    // Another version is installed and the cache keeps changing for six seconds, as it does while
    // Codex removes several old versions; 1.0.0 is removed early in that run.
    write('1.1.0');
    const noise = join(home, '.codex/plugins/cache/test/other/1.0.0');
    fs.mkdirSync(noise, { recursive: true });
    const started = Date.now();
    let removedAt, restoredAt;
    while (Date.now() - started < 6_000) {
      fs.writeFileSync(join(noise, 'noise.txt'), String(Date.now()));
      if (!removedAt && Date.now() - started >= 200) {
        fs.rmSync(join(base, '1.0.0'), { recursive: true });
        removedAt = Date.now();
      }
      if (removedAt && !restoredAt && fs.existsSync(join(base, '1.0.0', 'hooks.json'))) restoredAt = Date.now();
      await delay(10);
    }
    assert.ok(restoredAt, 'the removed root must be restored while the cache is still changing');
    t.diagnostic('restored ' + (restoredAt - removedAt) + ' ms after its removal');
    assert.ok(restoredAt - removedAt < 3_000, 'restored ' + (restoredAt - removedAt) + ' ms after its removal; the cache must not have to go quiet first');
  } finally {
    child.kill();
    await closed;
  }
});
