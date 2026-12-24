// CASE-51: a plugin version an update replaced was kept for a week after the last session that could run from it had ended. On
// 2026-12-24 a machine restarted at 15:58 still held 12 earlier versions of one plugin and 13 of another at 22:00, and the update at
// 22:03 made the watcher copy every one of them back. Run by test/hooks/run.mjs.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { HOSTS } from '../../src/hooks/hosts.mjs';
import * as processes from '../../src/hooks/processes.mjs';
import { restoreStaleRoots } from '../../src/hooks/stale.mjs';
import { watchRoots } from '../../src/hooks/watch.mjs';

const MINUTE = 60_000;

function install(host, version) {
  const root = join(host.cacheDir, 'mkt/demo', version);
  mkdirSync(join(root, '.codex-plugin'), { recursive: true });
  mkdirSync(join(root, 'skills/look'), { recursive: true });
  writeFileSync(join(root, '.codex-plugin/plugin.json'), JSON.stringify({ name: 'demo', version, skills: './skills' }));
  writeFileSync(join(root, 'skills/look/SKILL.md'), '---\nname: look\n---\n' + version + '\n');
  return root;
}

// A Codex plugin cache in a folder of its own, where 1.0.0 was installed, ran in a session and was replaced by 1.1.0.
function replaced(t) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'agenv-retired-')));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const host = { ...HOSTS.codex, cacheDir: join(home, '.codex/plugins/cache'), stateDir: join(home, '.codex/agenv-hooks') };
  const updatedAt = Date.now();
  const sessionStart = updatedAt - 10 * MINUTE;
  const pass = (now, startedAt, commands = []) => restoreStaleRoots(host, { now, processes: () => ({ at: Infinity, oldest: startedAt, commands }) }).lines;
  const old = install(host, '1.0.0');
  pass(updatedAt - MINUTE, sessionStart);
  rmSync(old, { recursive: true, force: true });
  const current = install(host, '1.1.0');
  pass(updatedAt, sessionStart);
  assert.ok(existsSync(join(old, 'skills/look/SKILL.md')), 'the running session gets its version back');
  return { host, old, current, updatedAt, sessionStart, pass };
}

test('CASE-51: a replaced version goes at the first pass after every session from before the update has ended', (t) => {
  const { old, current, updatedAt, sessionStart, pass } = replaced(t);
  pass(updatedAt + MINUTE, sessionStart);
  assert.ok(existsSync(old), 'a session that started before the update still holds it');
  const lines = pass(updatedAt + 2 * MINUTE, updatedAt + MINUTE);
  assert.ok(!existsSync(old), 'only sessions that started after the update are left: ' + lines.join(' | '));
  assert.match(lines.join('\n'), /removed demo\/1\.0\.0/);
  assert.ok(existsSync(join(current, 'skills/look/SKILL.md')), 'the installed version stays whole');
  assert.deepEqual(readdirSync(join(current, '..')), ['1.1.0'], 'nothing is left beside it');
  assert.deepEqual(pass(updatedAt + 3 * MINUTE, updatedAt + MINUTE), [], 'a second pass changes nothing');
});

test('CASE-51: a process whose command line names the version keeps it, and one naming a longer version does not', (t) => {
  const { old, updatedAt, pass } = replaced(t);
  const worker = (root) => 'node "' + root.replaceAll('/', '\\') + '\\worker.js" run';
  pass(updatedAt + MINUTE, Infinity, [worker(old)]);
  assert.ok(existsSync(old), 'a worker that outlived its session still runs from it');
  pass(updatedAt + 2 * MINUTE, Infinity, [worker(old + '1')]);
  assert.ok(!existsSync(old), '1.0.01 is another version');
});

test('CASE-51: an unreadable process table keeps every version', (t) => {
  const { host, old, updatedAt } = replaced(t);
  restoreStaleRoots(host, { now: updatedAt + MINUTE, processes: () => null });
  assert.ok(existsSync(old));
});

test('CASE-51: a version some process works in is left whole until that process ends', { skip: process.platform !== 'win32' && 'only Windows refuses to rename a folder in use' }, async (t) => {
  const { old, updatedAt, pass } = replaced(t);
  const holder = spawn(process.execPath, ['-e', "console.log('in'); setInterval(() => {}, 1000)"], { cwd: join(old, 'skills'), stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
  try {
    await once(holder.stdout, 'data');
    const lines = pass(updatedAt + MINUTE, Infinity);
    assert.ok(existsSync(join(old, 'skills/look/SKILL.md')) && existsSync(join(old, '.codex-plugin/plugin.json')), 'no file of a version in use is deleted');
    assert.match(lines.join('\n'), /kept demo\/1\.0\.0 .*a process still has a file/);
    assert.deepEqual(pass(updatedAt + 2 * MINUTE, Infinity), [], 'the next pass does not say it again');
  } finally {
    const ended = once(holder, 'exit');
    holder.kill();
    await ended;
  }
  pass(updatedAt + 3 * MINUTE, Infinity);
  assert.ok(!existsSync(old), 'it goes once the process has ended');
});

test('CASE-51: a session that started while the scan ran still counts as one that could hold the version', (t) => {
  const { host, old, current } = replaced(t);
  rmSync(old, { recursive: true, force: true });
  rmSync(join(host.stateDir, 'retired-roots.json'));
  const scanStart = Date.now();
  let slow = true;
  // The first read of the cache takes 80 ms; the session starts 20 ms into the scan and the version is found gone after both.
  const slowHost = { ...host, get cacheDir() { if (slow) { slow = false; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 80); } return host.cacheDir; } };
  restoreStaleRoots(slowHost, { processes: () => ({ at: Date.now(), oldest: scanStart + 20, commands: [] }) });
  assert.ok(existsSync(old), 'that session may have resolved the version before it was removed');
  assert.ok(existsSync(current));
});

test('CASE-51: a version stops being one before its files are deleted, and what a crash left of it goes at the next pass', (t) => {
  const { host, old, current, updatedAt } = replaced(t);
  const put = [], base = join(current, '..');
  const pass = (dispose) => restoreStaleRoots(host, { now: updatedAt + MINUTE, processes: () => ({ at: Infinity, oldest: Infinity, commands: [] }), dispose });
  pass((dir) => put.push(dir));
  assert.ok(!existsSync(old) && put.length === 1 && existsSync(join(put[0], 'skills/look/SKILL.md')), 'renamed whole, for the caller to delete');
  pass();
  assert.deepEqual(readdirSync(base), ['1.1.0']);
});

test('CASE-51: a repair that began before a version went cannot bring it back for good', (t) => {
  const { host, old, current, updatedAt, sessionStart, pass } = replaced(t);
  const state = (name) => join(host.stateDir, name), files = ['roots.json', 'retired-roots.json'];
  // The flag is what a repair wrote that took an older put-back for the install.
  const held = files.map((name) => readFileSync(state(name), 'utf8').replace('"shadowed": false', '"shadowed": true'));
  pass(updatedAt + MINUTE, Infinity);
  assert.ok(!existsSync(old));
  // It writes back the records it read at its start, and the copy it made from them.
  const late = () => {
    files.forEach((name, i) => writeFileSync(state(name), held[i]));
    cpSync(current, old, { recursive: true });
    writeFileSync(join(old, '.agenv-restored'), '1.1.0\n');
  };
  late();
  // The scan that restores roots asks no process table, and a session has started since.
  const scan = (now) => restoreStaleRoots(host, { now, reap: false }).lines;
  scan(updatedAt + 2 * MINUTE);
  assert.ok(!existsSync(old), 'the next scan takes it away again');
  assert.ok(!readFileSync(state('retired-roots.json'), 'utf8').includes('1.0.0'));
  assert.deepEqual(scan(updatedAt + 3 * MINUTE), []);
  // From its original bytes it carries no mark, and must not pass for the install.
  install(host, '1.0.0');
  scan(Date.now());
  assert.ok(existsSync(old), 'the host may be installing it again');
  scan(Date.now() + 11 * MINUTE);
  assert.ok(!existsSync(old) && existsSync(current));
  assert.ok(sessionStart);
});

test('CASE-51: a version that went and stands above the install again waits for every session, since any may have loaded it', (t) => {
  const { host, old, current, updatedAt, pass } = replaced(t);
  pass(updatedAt + MINUTE, Infinity);
  // The host moves the plugin back below it, and a late repair puts it back.
  rmSync(current, { recursive: true, force: true });
  const lower = install(host, '0.9.0');
  cpSync(lower, old, { recursive: true });
  writeFileSync(join(old, '.agenv-restored'), '0.9.0\n');
  pass(updatedAt + 2 * MINUTE, updatedAt + 90_000);
  assert.ok(existsSync(old), 'a session that started after it went can have loaded it');
  pass(updatedAt + 3 * MINUTE, Infinity);
  assert.ok(!existsSync(old) && existsSync(lower));
});

test('CASE-51: a version that went and is installed again is an install', (t) => {
  const { host, old, current, updatedAt, pass } = replaced(t);
  pass(updatedAt + MINUTE, Infinity);
  install(host, '1.0.0');
  rmSync(current, { recursive: true, force: true });
  const later = Date.now() + 11 * MINUTE;
  pass(later, later - MINUTE);
  assert.ok(existsSync(join(old, 'skills/look/SKILL.md')) && !existsSync(join(old, '.agenv-restored')));
  assert.ok(!readFileSync(join(host.stateDir, 'gone-roots.json'), 'utf8').includes('1.0.0'), 'it is no longer written down as gone');
});

test('CASE-51: a table read before the version was replaced says nothing of the sessions that started since', (t) => {
  const { host, old, updatedAt } = replaced(t);
  const read = (at) => restoreStaleRoots(host, { now: updatedAt + MINUTE, processes: () => ({ at, oldest: Infinity, commands: [] }) });
  read(updatedAt - 1);
  assert.ok(existsSync(old));
  read(updatedAt + 1);
  assert.ok(!existsSync(old));
});

test('CASE-51: the watcher asks for the process table beside its scans and retires what the answer frees', { skip: process.platform !== 'win32' && 'the watcher reads the Windows process table', timeout: 180_000 }, async (t) => {
  const { host, old, current } = replaced(t);
  // Replaced long before any process of this machine started.
  const file = join(host.stateDir, 'retired-roots.json'), records = JSON.parse(readFileSync(file, 'utf8'));
  for (const record of Object.values(records)) record.retiredAt = '2020-01-01T00:00:00.000Z';
  writeFileSync(file, JSON.stringify(records));
  const started = Date.now(), stop = watchRoots(host, { reapMs: 1000 });
  try {
    assert.ok(Date.now() - started < 5000 && existsSync(old), 'the first scan does not wait for the table');
    while (existsSync(old) && Date.now() - started < 150_000) await delay(200);
    assert.ok(!existsSync(old), 'the version goes once the table has answered');
    const left = () => readdirSync(join(current, '..')).filter((name) => name !== '1.1.0');
    while (left().length && Date.now() - started < 150_000) await delay(200);
    assert.deepEqual(left(), [], 'and its files after it');
    assert.ok(existsSync(current));
  } finally { stop(); }
});

test('CASE-51: a copy left by an uninstalled plugin goes too', (t) => {
  const { old, current, updatedAt, sessionStart, pass } = replaced(t);
  rmSync(current, { recursive: true, force: true });
  pass(updatedAt + MINUTE, sessionStart);
  assert.ok(existsSync(old), 'the running session keeps it after the uninstall');
  pass(updatedAt + 2 * MINUTE, Infinity);
  assert.ok(!existsSync(old));
});

test('CASE-51: a helper that starts with Windows is no session', () => {
  const row = (name, born, command = name) => ({ name, born, command });
  const boot = '2026-12-24T06:58:00.000Z', session = '2026-12-24T07:07:00.000Z';
  const table = [row('codex-windows-sandbox-service.exe', boot, null), row('node.exe', boot, null), row('codex-command-runner.exe', boot),
    row('codex-code-mode-host.exe', boot), row('codex.exe', session)];
  assert.equal(processes.oldestSession(table, 'codex'), Date.parse(session));
  assert.equal(processes.oldestSession(table.slice(0, -1), 'codex'), Infinity, 'none of the helpers alone holds a version');
  assert.equal(processes.oldestSession([row('codex-x86_64-pc-windows-msvc.exe', session)], 'codex'), Date.parse(session));
  assert.equal(processes.oldestSession([row('node.exe', session, null)], 'claude'), Date.parse(session), 'Claude Code can be a node process nobody may read');
  assert.equal(processes.oldestSession([row('codex.exe', null)], 'codex'), -Infinity, 'a session with no readable start is an old one');
});
