import { test } from 'node:test';
import assert from 'node:assert/strict';
import childProcess, { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs, { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { RuntimeError, createRuntime, expandTokens, procStat, run, selectDataRoot, uniqueRoots } from '../src/runtime.mjs';

const node = process.execPath;
const code = (c) => (e) => e instanceof RuntimeError && e.code === c;

function tmp(t, label) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'agenv runtime ' + label + ' '));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function profile(t) {
  const dir = tmp(t, 'profile');
  writeFileSync(path.join(dir, 'manifest.json'), '{}');
  return dir;
}

test('roots are explicit absolute directories', (t) => {
  assert.throws(() => createRuntime({}), code('root-missing'));
  assert.throws(() => createRuntime({ applicationRoot: 'relative/app' }), code('root-relative'));
  assert.throws(() => createRuntime({ applicationRoot: path.join(tmp(t, 'x'), 'absent') }), code('root-absent'));
  assert.throws(() => createRuntime({ applicationRoot: tmp(t, 'app') }).profilePath('manifest.json'), code('root-missing'));
});

test('the working directory and home never change the selected resource, spaces included', (t) => {
  const app = tmp(t, 'app');
  const data = profile(t);
  const rt = createRuntime({ applicationRoot: app, dataRoot: data });
  const before = [rt.resource('schemas/profile.schema.json'), rt.profilePath('configs/codex/config.toml')];
  const cwd = process.cwd();
  const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  try {
    process.chdir(tmp(t, 'elsewhere'));
    process.env.HOME = process.env.USERPROFILE = tmp(t, 'other home');
    const again = createRuntime({ applicationRoot: app, dataRoot: data });
    assert.deepEqual([again.resource('schemas/profile.schema.json'), again.profilePath('configs/codex/config.toml')], before);
  } finally {
    process.chdir(cwd);
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
  assert.ok(before[0].startsWith(rt.applicationRoot) && before[0].includes(' '));
});

test('a resource path cannot leave its root', (t) => {
  const rt = createRuntime({ applicationRoot: tmp(t, 'app'), dataRoot: profile(t) });
  for (const bad of ['../outside', 'a/../../outside', '/etc/passwd', 'C:/Windows', '', '.']) {
    assert.throws(() => rt.resource(bad), code('path-escape'), bad);
    assert.throws(() => rt.profilePath(bad), code('path-escape'), bad);
  }
});

test('the data root comes from the flag, else the variable, else the run stops', (t) => {
  const a = profile(t);
  const b = profile(t);
  const real = (d) => createRuntime({ applicationRoot: d }).applicationRoot;
  assert.equal(selectDataRoot({ flag: a, env: { AGENV_DATA_ROOT: b } }), real(a));
  assert.equal(selectDataRoot({ env: { AGENV_DATA_ROOT: b } }), real(b));
  assert.throws(() => selectDataRoot({ env: {} }), code('root-missing'));
  assert.throws(() => selectDataRoot({ env: { AGENV_DATA_ROOT: 'relative' } }), code('root-relative'));
  assert.throws(() => selectDataRoot({ flag: tmp(t, 'empty') }), code('root-not-profile'));
});

test('one directory named twice, through a link or another spelling, is kept once', (t) => {
  const a = profile(t);
  const b = profile(t);
  const link = path.join(tmp(t, 'links'), 'alias');
  symlinkSync(a, link, 'junction');
  const real = (d) => createRuntime({ applicationRoot: d }).applicationRoot;
  assert.deepEqual(uniqueRoots([a, link, a + path.sep, b]), [real(a), real(b)]);
});

test('arguments reach the process literally, with numeric exit and closed-stream hashes', async () => {
  const args = ['a & echo pwned', '$(whoami)', '"; rm -rf /', '| more', '%PATH%', 'with space', "it's", '\u0060tick\u0060', ''];
  const r = await run({ executable: node, args: ['-e', 'process.stdout.write(JSON.stringify(process.argv.slice(1))); process.exit(7)', ...args] });
  assert.equal(r.exit, 7);
  assert.equal(r.status, 'failed');
  assert.deepEqual(JSON.parse(r.stdout.text), args);
  assert.equal(r.stdout.sha256, createHash('sha256').update(r.stdout.text).digest('hex'));
  assert.equal(r.stdout.bytes, Buffer.byteLength(r.stdout.text));
  assert.equal(r.stderr.bytes, 0);
});

test('a missing executable is a failed result, not a crash', async (t) => {
  const r = await run({ executable: path.join(tmp(t, 'bin'), 'missing.exe') });
  assert.equal(r.status, 'failed');
  assert.equal(r.error, 'ENOENT');
  assert.equal(r.exit, null);
});

test('only an absolute executable with string arguments starts, and never a batch file', () => {
  assert.throws(() => run({ executable: 'node', args: [] }), code('executable-relative'));
  assert.throws(() => run({ executable: node, args: 'a b' }), code('args-invalid'));
  assert.throws(() => run({ executable: path.resolve('tool.cmd') }), code('shell-required'));
});

function survivingProcesses(pids) {
  if (!pids.length) return [];
  // A zombie still answers signal 0. macOS has no procfs, so use one ps snapshot for all PIDs.
  const states = new Map();
  if (process.platform === 'darwin') {
    const table = childProcess.execFileSync('/bin/ps', ['-A', '-o', 'pid=,ppid=,stat='], { encoding: 'utf8' });
    for (const row of table.trim().split('\n')) {
      const [pid, , state] = row.trim().split(/\s+/);
      states.set(Number(pid), state);
    }
  }
  return pids.flatMap((pid) => {
    let state = states.get(pid) ?? null;
    if (process.platform === 'linux') {
      try { state = readFileSync('/proc/' + pid + '/stat', 'utf8').replace(/^.*\) /s, '')[0]; } catch {}
    }
    if (state?.startsWith('Z') || state === 'X') return [];
    // A missing state is not proof of exit. Windows also uses this existence check.
    try { process.kill(pid, 0); } catch (e) { if (e.code !== 'EPERM') return []; }
    return [{ pid, state }];
  });
}

test('the macOS deadline check does not count zombies as surviving processes', (t) => {
  t.mock.method(fs, 'readFileSync', () => { throw Object.assign(new Error('no procfs'), { code: 'ENOENT' }); });
  t.mock.method(childProcess, 'execFileSync', (executable, args) => {
    assert.equal(executable, '/bin/ps');
    assert.deepEqual(args, ['-A', '-o', 'pid=,ppid=,stat=']);
    return '  10001     1 Z\n  10002 10001 Z+\n  10003     1 S+\n  10004 10003 T\n';
  });
  t.mock.method(process, 'kill', (pid, signal) => {
    assert.equal(signal, 0);
    if (pid === 10005) throw Object.assign(new Error('no such process'), { code: 'ESRCH' });
    return true; // A zombie still answers signal 0.
  });
  const platform = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value: 'darwin' });
  syncBuiltinESMExports();
  try {
    const survivors = survivingProcesses([10001, 10002, 10003, 10004, 10005]);
    assert.deepEqual(survivors.map(({ pid }) => pid), [10003, 10004]);
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
    Object.defineProperty(process, 'platform', platform);
  }
});

test('the deadline ends the whole process tree', async (t) => {
  const dir = tmp(t, 'tree');
  const started = path.join(dir, 'grandchild-started');
  const marker = path.join(dir, 'grandchild-survived');
  // A parent that cannot start the grandchild ends at once, which once read as a run that returned in
  // 563 ms with no timeout (Windows verify run 47132869435); it writes the error here so the next one says why.
  const parentError = path.join(dir, 'parent-error');
  // The grandchild is detached so it leaves Node's own kill-on-close job on Windows and its
  // process group on POSIX: only a tree kill by the runtime can end it.
  const grandchild = 'require("fs").writeFileSync(' + JSON.stringify(started) + ', String(process.pid)); setTimeout(() => require("fs").writeFileSync(' + JSON.stringify(marker) + ', "x"), 30000)';
  const parent = 'const fail = (e) => { require("fs").writeFileSync(' + JSON.stringify(parentError) + ', String((e && e.stack) || e)); process.exit(3) }; try { require("child_process").spawn(process.execPath, ["-e", ' + JSON.stringify(grandchild) + '], { stdio: "ignore", detached: true, windowsHide: true }).on("error", fail) } catch (e) { fail(e) } setInterval(() => {}, 1000)';
  const begun = Date.now();
  const r = await run({ executable: node, args: ['-e', parent], timeoutMs: 2000 });
  const why = existsSync(parentError) ? 'the parent could not start the grandchild: ' + readFileSync(parentError, 'utf8') : 'the parent ended before the deadline: exit ' + r.exit + ', stderr ' + String(r.stderr?.text ?? '').slice(-400);
  assert.equal(r.timedOut, true, why);
  assert.equal(r.status, 'failed');
  assert.equal(r.error, 'timeout');
  assert.ok(Date.now() - begun < 20_000);
  assert.equal(existsSync(started), true);
  // The run reports only once the tree is gone, so the grandchild is already dead here.
  const pid = Number(readFileSync(started, 'utf8'));
  const survivors = survivingProcesses([pid]);
  if (survivors.length) try { process.kill(pid, 'SIGKILL'); } catch {}
  assert.deepEqual(survivors, [], 'the grandchild outlived the deadline: ' + JSON.stringify(survivors));
  assert.equal(existsSync(marker), false);
});

// A program that exits while a process it started keeps its output pipe open (an installer that
// leaves a helper running) must still end the run once it has exited.
test('a program that exits while a process it started holds its output still finishes', { timeout: 30_000 }, async (t) => {
  const dir = tmp(t, 'held');
  const pidFile = path.join(dir, 'grandchild.pid');
  t.after(() => { try { process.kill(Number(readFileSync(pidFile, 'utf8')), 'SIGKILL'); } catch {} });
  const grandchild = 'require("fs").writeFileSync(' + JSON.stringify(pidFile) + ', String(process.pid)); setTimeout(() => {}, 20000)';
  const parent = 'const c = require("child_process").spawn(process.execPath, ["-e", ' + JSON.stringify(grandchild) + '], { stdio: "inherit", detached: true, windowsHide: true }); c.unref(); const f = ' + JSON.stringify(pidFile) + '; const wait = () => require("fs").existsSync(f) ? (process.stdout.write("done"), process.exit(0)) : setTimeout(wait, 50); wait()';
  const begun = Date.now();
  const r = await run({ executable: node, args: ['-e', parent], timeoutMs: 60_000 });
  assert.ok(Date.now() - begun < 15_000, 'the run waited ' + (Date.now() - begun) + ' ms for a pipe the program no longer held');
  assert.deepEqual([r.status, r.exit, r.stdout.text, r.outputHeldOpen], ['satisfied', 0, 'done', true]);
});

// Measured 2026-11-04 in the local CI replay: under a Rust build loading every core, a detached
// grandchild outlived the deadline. The tree here keeps changing up to the deadline (a grandchild
// started just before it, which starts its own child), every core is busy, and the run must not
// report until each of them is gone.
test('the deadline ends a tree that is still growing on a loaded machine before the run reports', { timeout: 60_000 }, async (t) => {
  const dir = tmp(t, 'growing');
  const pids = path.join(dir, 'pids');
  const cores = os.availableParallelism();
  const busy = Array.from({ length: cores }, () => spawn(node, ['-e', 'for (;;) {}'], { stdio: 'ignore' }));
  t.after(() => { for (const b of busy) b.kill('SIGKILL'); });
  const leaf = 'require("fs").appendFileSync(' + JSON.stringify(pids) + ', process.pid + "\\n"); setInterval(() => {}, 1000)';
  const middle = 'require("fs").appendFileSync(' + JSON.stringify(pids) + ', process.pid + "\\n"); require("child_process").spawn(process.execPath, ["-e", ' + JSON.stringify(leaf) + '], { stdio: "ignore", detached: true, windowsHide: true }).unref(); setInterval(() => {}, 1000)';
  // The parent keeps starting detached children up to the moment it is killed, so some are being
  // created while the tree is ended; each child starts its own detached child too. It starts about
  // two per core before the deadline, so the tree is sized to the machine and the test files
  // running beside this one are not starved by hundreds of processes.
  const deadline = 1800;
  const every = Math.max(25, Math.floor(deadline / (2 * cores)));
  const parent = 'setInterval(() => require("child_process").spawn(process.execPath, ["-e", ' + JSON.stringify(middle) + '], { stdio: "ignore", detached: true, windowsHide: true }).unref(), ' + every + '); setInterval(() => {}, 1000)';
  const r = await run({ executable: node, args: ['-e', parent], timeoutMs: deadline });
  assert.equal(r.timedOut, true);
  const seen = existsSync(pids) ? readFileSync(pids, 'utf8').trim().split('\n').filter(Boolean).map(Number) : [];
  const survivors = survivingProcesses(seen);
  t.after(() => { for (const { pid } of survivors) try { process.kill(pid, 'SIGKILL'); } catch {} });
  assert.deepEqual(survivors, [], 'processes of the tree still running when the run reported: ' + JSON.stringify(survivors) + ' of ' + seen.join(', '));
});

test('a Linux deadline waits for a fork on a thread other than the stopped leader', async (t) => {
  // Model the kernel schedule without depending on the host's OS or CPU load. Each child is
  // detached; signalling the root's group cannot reach either one.
  const root = 10000;
  const pids = new Map([[root, { state: 'S', parent: process.pid }]]);
  let worker = 'D';
  const finishFork = () => {
    if (worker === 'T') return;
    pids.set(root + 2, { state: 'S', parent: root });
    pids.set(root + 3, { state: 'S', parent: root + 2 });
    worker = 'T';
  };
  const stat = (pid, state, parent) => [state, parent, pid, pid, ...Array(18).fill(0)].join(' ');
  const descriptor = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value: 'linux' });
  try {
    const child = Object.assign(new EventEmitter(), { pid: root, stdout: new EventEmitter(), stderr: new EventEmitter() });
    t.mock.method(childProcess, 'spawn', () => child);
    t.mock.method(fs, 'existsSync', () => true);
    t.mock.method(fs, 'readdirSync', (file) => {
      if (file === '/proc') {
        const snapshot = [...pids.keys()].map(String);
        finishFork();
        return snapshot;
      }
      const pid = Number(file.split('/')[2]);
      return pid === root ? [String(root), String(root + 1)] : [String(pid)];
    });
    t.mock.method(fs, 'readFileSync', (file) => {
      const [, , id, , tid] = file.split('/');
      const pid = Number(id);
      const entry = pids.get(pid);
      if (Number(tid) === root + 1) {
        const state = entry.state === 'Z' ? 'Z' : worker;
        finishFork();
        return tid + ' (worker) ' + stat(root, state, entry.parent);
      }
      return id + ' (fixture) ' + stat(pid, entry.state, entry.parent);
    });
    t.mock.method(process, 'kill', (pid, signal) => {
      const entry = pids.get(Math.abs(pid));
      if (!entry) return false;
      entry.state = signal === 'SIGSTOP' ? 'T' : 'Z';
      if (pid === root && signal === 'SIGKILL') queueMicrotask(() => child.emit('close', null, signal));
      return true;
    });
    syncBuiltinESMExports();
    const r = await run({ executable: node, timeoutMs: 1 });
    assert.equal(r.timedOut, true);
    assert.deepEqual([...pids].filter(([, { state }]) => state !== 'Z').map(([pid]) => pid), []);
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
    Object.defineProperty(process, 'platform', descriptor);
  }
});

test('output that should be JSON and is not fails as invalid output', async () => {
  const bad = await run({ executable: node, args: ['-e', 'process.stdout.write("not json")'], parse: 'json' });
  assert.equal(bad.status, 'failed');
  assert.equal(bad.error, 'invalid-output');
  const good = await run({ executable: node, args: ['-e', 'process.stdout.write(JSON.stringify({ ok: 1 }))'], parse: 'json' });
  assert.deepEqual(good.parsed, { ok: 1 });
});

test('portable tokens expand from supplied values only', () => {
  assert.equal(expandTokens('{HOME}/.codex/config.toml', { home: 'D:/home dirs/Some One', windows: true }), 'D:\\home dirs\\Some One\\.codex\\config.toml');
  assert.equal(expandTokens('{CLI_PROXY_API_HOME}/config.yaml', { home: '/h', cliProxyApiHome: '/opt/cpa', windows: false }), '/opt/cpa/config.yaml');
  assert.throws(() => expandTokens('{CLI_PROXY_API_HOME}', { home: '/h', windows: false }), code('token-unresolved'));
});

test('a process that left /proc is gone, but an unreadable one is an error naming the file and its cause', () => {
  const stat = '123 (a b) T 1 123 123 0 -1 0 0 0 0 0 0 0 0 0 20 0 3 0 777 0 0';
  assert.deepEqual(procStat('/proc/123', () => stat), { state: 'T', parent: 1, session: 123, threads: 3, start: '777' });
  for (const code of ['ENOENT', 'ESRCH']) {
    assert.equal(procStat('/proc/123', () => { throw Object.assign(new Error(code), { code }); }), null, code);
  }
  const denied = Object.assign(new Error('permission denied'), { code: 'EACCES' });
  assert.throws(() => procStat('/proc/123', () => { throw denied; }), (e) => /\/proc\/123\/stat/.test(e.message) && /EACCES/.test(e.message) && e.cause === denied);
});
