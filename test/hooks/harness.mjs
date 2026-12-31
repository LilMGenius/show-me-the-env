// Sandbox helpers. Every test gets a private $HOME and its own copy of a
// fixture plugin, so a run never touches real machine state.
//
// Coverage is derived, never asserted: a test name carries the CASE-NN it
// covers, docs/hook-cases/ carries the CASEs that exist, and `summarize` compares the
// two. Adding a CASE section without a test fails the suite.

import { copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { materialize } from './fixtures.mjs';
import { MAP_FILE } from '../../src/hooks/rules.mjs';

export const REPO = fileURLToPath(new URL('../..', import.meta.url)).replace(/\\/g, '/').replace(/\/$/, '');
const CLI = join(REPO, 'src/hooks/cli.mjs');
const SYSTEM32 = join(process.env.SystemRoot || 'C:\\Windows', 'System32');

const results = [];
const CASE = /CASE-\d\d/g;

// This node under another program's name, for a test that needs that program to exist and start.
function nodeNamed(exe) {
  try { linkSync(process.execPath, exe); } catch { copyFileSync(process.execPath, exe); }
  return exe;
}

// -- Open sessions -----------------------------------------------------

// A replaced version is kept for the sessions that were open before it was replaced (CASE-51), so a suite about what those sessions
// get back needs one of each host running before its first test. These are node under the hosts' own program names, which is all
// the process table shows of a session; without them the tests passed only on a machine where someone had Codex open. Each ends when
// this process does, since its input closes then.
export function openSessions() {
  const dir = mkdtempSync(join(tmpdir(), 'agenv-sessions-'));
  const sessions = ['codex', 'claude'].map((host) => {
    return spawn(nodeNamed(join(dir, host + '.exe')), ['-e', "process.stdin.resume(); process.stdin.on('end', () => process.exit())"], { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true });
  });
  for (const session of sessions) assert(session.pid, 'the stand-in session did not start: ' + session.spawnfile);
  process.on('exit', () => {
    for (const session of sessions) session.kill();
    try { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch { /* a scanner can hold a program that just ended; it is in the temporary folder */ }
  });
}

// -- Running tests -----------------------------------------------------

// Run one test in a fresh sandbox. `body` throws (via the assertions below) on
// failure; a throw is a failed test, not a crash.
export function test(name, body) {
  const sandbox = makeSandbox();
  try {
    body(sandbox);
    results.push({ name, ok: true });
  } catch (e) {
    results.push({ name, ok: false, why: e.message });
  } finally {
    rmSync(sandbox.dir, { recursive: true, force: true });
  }
}

// `waived` maps a CASE to why no test can prove it. A reason is mandatory: an
// untestable CASE is a claim about the world, and a claim has to be written
// down where the next person will read it.
export function summarize(title, waived = {}) {
  const covered = new Set(results.filter((r) => r.ok).flatMap((r) => r.name.match(CASE) || []));
  const catalogue = join(REPO, 'docs/hook-cases');
  const cases = readdirSync(catalogue).filter((file) => file.endsWith('.md')).sort()
    .flatMap((file) => [...read(join(catalogue, file)).matchAll(/^#{1,6} (CASE-\d\d):/gm)].map((m) => m[1]));
  const testable = cases.filter((c) => !waived[c]);
  const uncovered = testable.filter((c) => !covered.has(c));
  const stale = Object.keys(waived).filter((c) => !cases.includes(c) || covered.has(c));
  const failed = results.filter((r) => !r.ok);

  console.log(title + '\n' + '='.repeat(title.length) + '\n');
  for (const r of results) {
    console.log('  ' + (r.ok ? 'PASS' : 'FAIL') + '  ' + r.name);
    if (!r.ok) console.log('        ' + r.why);
  }

  const pct = Math.round((covered.size / testable.length) * 100);
  console.log('\n  ' + results.length + ' tests, ' + failed.length + ' failed');
  console.log('  coverage ' + covered.size + '/' + testable.length + ' testable CASEs ('
    + pct + '%), ' + Object.keys(waived).length + ' waived of ' + cases.length + ' documented');
  for (const c of uncovered) console.log('  UNCOVERED     ' + c + ' is documented but no test names it');
  for (const c of stale) {
    console.log('  STALE WAIVER  ' + c + ' is waived but '
      + (covered.has(c) ? 'now covered' : 'no longer documented'));
  }

  process.exit(failed.length + uncovered.length + stale.length ? 1 : 0);
}

// -- Assertions --------------------------------------------------------

export function assert(condition, message) {
  if (!condition) throw new Error(message);
}

export const read = (file) => readFileSync(file, 'utf8');

export const assertContains = (file, text) =>
  assert(read(file).includes(text), file + ' should contain: ' + text);

export const assertLacks = (file, text) =>
  assert(!read(file).includes(text), file + ' should NOT contain: ' + text);

// The descriptor file a patched plugin carries: one entry per patched hook.
export const hookMap = (pluginRoot, dir = '_hooks') =>
  JSON.parse(read(join(pluginRoot, dir, MAP_FILE)));

// -- Dispatchers -------------------------------------------------------

// How to hand one command line to each shell a Windows host might dispatch a
// hook through.
//
// cmd.exe wants the line verbatim: node's default argument escaping turns an
// embedded quote into a backslash-quote pair, which cmd.exe reads as a literal
// backslash and then cannot find the program. Wrapping the whole line in
// quotes is what /s strips back off.
//
// "powershell" names a language, not a binary. Windows ships Windows
// PowerShell 5.1 as powershell.exe and always has it; PowerShell 7+ installs
// alongside under a different name, pwsh.exe, and may be absent. Both are
// probed - a first-match fallback would let the gate pass on a machine whose
// user drives the edition it never reached - and the optional one contributes
// nothing when it is not installed, so the gate does not depend on which
// editions a particular machine happens to have.
const PS_ARGS = (command) => ['-NoProfile', '-NonInteractive', '-Command', command];

const EDITIONS = {
  cmd: [{
    name: 'cmd.exe',
    exe: join(SYSTEM32, 'cmd.exe'),
    args: (command) => ['/d', '/s', '/c', '"' + command + '"'],
    verbatim: true,
  }],
  powershell: [
    { name: 'powershell 5.1', exe: join(SYSTEM32, 'WindowsPowerShell/v1.0/powershell.exe') },
    { name: 'pwsh 7+', exe: 'pwsh.exe', optional: true },
  ],
};

// Run a command line through every edition of one shell this machine has.
export function dispatchThrough(shell, command) {
  const editions = EDITIONS[shell];
  assert(editions, 'no dispatcher model for shell: ' + shell);

  return editions.flatMap(({ name, exe, args = PS_ARGS, verbatim = false, optional }) => {
    const r = spawnSync(exe, args(command), {
      encoding: 'utf8', windowsHide: true, windowsVerbatimArguments: verbatim,
    });
    if (r.error && r.error.code === 'ENOENT' && optional) return [];
    return [{ name, status: r.status, out: ((r.stdout || '') + (r.stderr || '')).trim() }];
  });
}

// -- Fixture corruption ------------------------------------------------

export const addBom = (file) => writeFileSync(file, '\uFEFF' + read(file), 'utf8');
export const toCrlf = (file) => writeFileSync(file, read(file).replace(/\n/g, '\r\n'), 'utf8');

// -- Hook dispatch -----------------------------------------------------

// The two steps a real Windows host takes: cmd.exe runs run-hook.cmd, which
// starts the run.mjs beside it. node is handed over in the environment rather
// than looked up, because a caller narrowing PATH is narrowing it to control
// which bash is reachable, and losing node with it would prove nothing.
function runHook(hookDir, hook, path) {
  const r = spawnSync(join(SYSTEM32, 'cmd.exe'),
    ['/d', '/s', '/c', join(hookDir, 'run-hook.cmd'), hook],
    { encoding: 'utf8',
      windowsHide: true,
      env: { SystemRoot: process.env.SystemRoot, PATH: path, WH_NODE_EXE: process.execPath } });
  return { status: r.status, out: (r.stdout || '').trim(), err: (r.stderr || '').trim() };
}

// -- Sandbox -----------------------------------------------------------

// A stand-in for the real `codex` CLI, which hook repair enumerates by shelling
// out to `codex plugin list --json`. The .cmd is a one-line PATHEXT shim and
// nothing more - cmd.exe's PATH search is the only reason it exists - so all of
// the behaviour stays in node, including the call counter that proves the
// --changed-only hot path enumerates nothing (CASE-26).
const CODEX_STUB = [
  "import { appendFileSync, readFileSync } from 'node:fs';",
  "const here = new URL('.', import.meta.url);","",
  "appendFileSync(new URL('codex-calls.log', here), 'call\\n');",
  "// A stalled remote catalogue request (CASE-44): codex-stall.txt holds the milliseconds to wait.",
  "try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(readFileSync(new URL('codex-stall.txt', here), 'utf8'))); } catch {}",
  "try { process.stdout.write(readFileSync(new URL('codex-broken.txt', here), 'utf8')); process.exit(1); } catch {}",
  "process.stdout.write(readFileSync(new URL('codex-plugins.json', here), 'utf8'));",
].join('\n') + '\n';

function makeSandbox() {
  const dir = mkdtempSync(join(tmpdir(), 'agenv-hooks-'));
  const home = join(dir, 'home');
  const installed = join(home, '.claude/plugins/installed_plugins.json');
  mkdirSync(join(home, '.claude/plugins'), { recursive: true });
  writeFileSync(installed, JSON.stringify({ version: 2, plugins: {} }));

  const codexPlugins = [];
  // Every sandbox answers `codex plugin list` itself, an empty list until a test installs a Codex plugin, since
  // a heal of every host otherwise ran the machine's own codex, whose answer follows its version: on 2026-12-15 a runner's
  // codex 0.173.0 printed no list, so CASE-32 read "plugin list unread" there and failed, while the leader's 0.177.4 passed.
  writeFileSync(join(dir, 'codex-plugins.json'), JSON.stringify({ installed: codexPlugins }));
  writeFileSync(join(dir, 'codex.mjs'), CODEX_STUB);
  writeFileSync(join(dir, 'codex.cmd'), '@"' + process.execPath + '" "' + join(dir, 'codex.mjs') + '" %*\r\n');
  let searchPath = dir + ';' + process.env.PATH;
  // The per-prompt guard hands its heal to a background worker (CASE-44); a
  // test reads what the heal did once every worker it started has ended.
  const stateDirs = [join(home, '.claude/agenv-hooks'), join(home, '.codex/agenv-hooks')];
  const settle = () => {
    const deadline = Date.now() + 60000;
    while (stateDirs.some((d) => existsSync(join(d, 'heal.lock')))) {
      assert(Date.now() < deadline, 'a background heal did not finish within 60 s');
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
    return stateDirs.map((d) => { try { return read(join(d, 'last-heal.txt')); } catch { return ''; } }).join('');
  };
  const cli = (args, path, script = CLI, { wait = true } = {}) => {
    const started = Date.now();
    const r = spawnSync(process.execPath, [script, ...args], {
      encoding: 'utf8',
      windowsHide: true,
      env: { ...process.env, HOME: home, USERPROFILE: home, PATH: path },
    });
    const ms = Date.now() - started;
    const report = wait && args.includes('--changed-only') && !args.includes('--announce') ? settle() : '';
    // Kept apart as well as merged: which stream a line came out of is itself
    // behaviour, since a host injects a hook's stdout into the model's context
    // and drops its stderr (CASE-32).
    return {
      status: r.status,
      ms,
      stdout: r.stdout || '',
      stderr: (r.stderr || '') + report,
      out: (r.stdout || '') + (r.stderr || '') + report,
    };
  };

  return {
    dir,
    home,
    settle,
    settingsFile: join(home, '.claude/settings.json'),

    // A file in the Claude state directory: root, stamp, seen.json, last-run.log.
    state: (name) => join(home, '.claude/agenv-hooks', name),

    // Write a fixture out WITHOUT registering it: a stale cached version
    // directory, which enumeration must ignore (CASE-12).
    stage: (fixture, name) => materialize(fixture, join(dir, 'plugins', name)),

    // Write a fixture out as an installed plugin of the given host, registering
    // it the way that host really enumerates plugins.
    install(fixture, name, host = 'claude') {
      const path = this.stage(fixture, name);
      if (host === 'claude') {
        const data = JSON.parse(read(installed));
        data.plugins[name + '@test'] = [{ installPath: path }];
        writeFileSync(installed, JSON.stringify(data, null, 2));
        return path;
      }

      mkdirSync(join(path, '.codex-plugin'), { recursive: true });
      writeFileSync(join(path, '.codex-plugin/plugin.json'),
        JSON.stringify({ name, hooks: './hooks/hooks.json' }));
      codexPlugins.push({
        pluginId: name + '@test', name, installed: true, enabled: true, source: { path },
      });
      writeFileSync(join(dir, 'codex-plugins.json'), JSON.stringify({ installed: codexPlugins }));
      return path;
    },

    // Re-express the registry in the v1 layout: a bare id -> entries map, with
    // no version field and no plugins wrapper (CASE-06).
    downgradeRegistry() {
      writeFileSync(installed, JSON.stringify(JSON.parse(read(installed)).plugins));
    },

    // How many times Codex plugin enumeration shelled out.
    codexCalls() {
      try {
        return read(join(dir, 'codex-calls.log')).split('\n').filter(Boolean).length;
      } catch {
        return 0;
      }
    },

    // Make `codex plugin list` wait before it answers, as it does while its
    // remote catalogue request hangs (CASE-44), or answer with an error.
    stallCodex: (ms) => writeFileSync(join(dir, 'codex-stall.txt'), String(ms)),
    breakCodex: () => writeFileSync(join(dir, 'codex-broken.txt'), 'Error: failed to load plugins\n'),

    // Put two python3 programs ahead of the machine's own and return the one that runs. The first is there but fails when it is
    // started, as the Microsoft Store alias does and as a uv launcher does once its Python is removed (CASE-09). Which Python the
    // machine has decides nothing then: on 2026-12-31 a PC whose every python3 was one of those two failed CASE-09 and CASE-28.
    // The other is node, which answers the probe's `-c ""` with exit 0 as Python does.
    installPython() {
      const [dead, live] = ['python-dead', 'python-live'].map((name) => join(dir, name));
      for (const folder of [dead, live]) mkdirSync(folder);
      copyFileSync(join(SYSTEM32, 'where.exe'), join(dead, 'python3.exe'));
      searchPath = [dead, live, searchPath].join(';');
      return realpathSync.native(nodeNamed(join(live, 'python3.exe'))).replace(/\\/g, '/'); // where.exe answers with the long path when TEMP is a short one
    },

    // Dispatch a hook over a synthetic plugin layout with PATH under the
    // test's control. The hardcoded Git for Windows paths are redirected to a
    // drive that cannot exist, so what is left is exactly the PATH resolution
    // under test (CASE-29).
    dispatch(hook, { path = SYSTEM32, body = '#!/bin/bash\necho ran\n' } = {}) {
      const pluginRoot = join(dir, 'dispatch');
      const hookDir = join(pluginRoot, '_hooks');
      mkdirSync(hookDir, { recursive: true });
      mkdirSync(join(pluginRoot, 'hooks'), { recursive: true });
      const noGit = (text) => text.replace(/C:\/Program Files[^']*?bash\.exe/g, 'X:/no-git/bash.exe');
      writeFileSync(join(hookDir, 'run-hook.cmd'), read(join(REPO, 'hook-dispatch/run-hook.cmd')));
      writeFileSync(join(hookDir, 'run.mjs'), noGit(read(join(REPO, 'hook-dispatch/run.mjs'))));
      writeFileSync(join(hookDir, MAP_FILE),
        JSON.stringify({ [hook]: { exec: 'bash', target: 'hooks/' + hook } }));
      writeFileSync(join(pluginRoot, 'hooks', hook), body);
      return runHook(hookDir, hook, path);
    },

    // Dispatch a hook of a plugin hook repair really patched, over the machine's
    // own PATH: the end-to-end proof that a patch produces something that runs.
    exec: (pluginRoot, hook, hookDir = '_hooks') =>
      runHook(join(pluginRoot, hookDir), hook, process.env.PATH),

    // Run the real CLI against this sandbox.
    run: (...args) => cli(args, searchPath),

    // The same, returning as the host sees it, before any background heal ends.
    prompt: (...args) => cli(args, searchPath, CLI, { wait: false }),

    // The same, from a copy of the engine installed elsewhere: a host's plugin
    // cache, where the root it runs from is itself under test (CASE-36).
    runAt: (root, ...args) => cli(args, searchPath, join(root, 'src/hooks/cli.mjs')),

    // The same, with PATH cut down to the system directory: where.exe still
    // resolves, no interpreter does, so no working Python exists (CASE-21).
    runWithoutPython: (...args) => cli(args, SYSTEM32),
  };
}
