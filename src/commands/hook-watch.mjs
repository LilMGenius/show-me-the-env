import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { EXIT } from '../exit-codes.mjs';
import { RETIRED_TASK_NAME, RETIRED_WATCHER, RETIRED_WATCH_DIR } from '../hooks/retired.mjs';
import { WATCH_INSTALL_FILE } from '../hooks/watch-install.mjs';
import { isOwnHome, realHome, underTemp } from '../platform/own-user.mjs';
import { commands, definition, layout, shimText, windowsTaskAction } from '../platform/startup.mjs';

// The watcher runs from a copy of these folders of the package, so its code outlives the plugin cache.
const payload = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const statusLog = (home) => join(home, '.codex', 'agenv-hooks', 'root-watch.log');
const WATCHER_COMMAND = '*\\src\\hooks\\cli.mjs* watch*';
const WATCHER_SCRIPT = /\s+"([^"]+\\src\\hooks\\cli\.mjs)"\s+watch\s*$/i;
const WATCHER_REVISION = /^([0-9a-f]{64})\\src\\hooks\\cli\.mjs$/i;

function collect(dir, parents = []) {
  return readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)).flatMap((entry) => {
    const file = join(dir, entry.name);
    const name = [...parents, entry.name];
    if (entry.isDirectory()) return collect(file, name);
    if (entry.isFile()) return [[name.join('/'), readFileSync(file)]];
    throw new Error('unexpected entry in hook repair code: ' + file);
  });
}

function prepareVersion(paths, node) {
  const files = [['hook-dispatch'], ['src', 'hooks']].flatMap((parts) => collect(join(payload, ...parts), parts));
  const packageRoot = payload;
  const { version } = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'));
  const source = packageRoot.split(/[\\/]/).includes('_npx') || underTemp(packageRoot) ? null : packageRoot;
  files.push([WATCH_INSTALL_FILE, Buffer.from(JSON.stringify({ source, version }))]);
  const app = '@echo off\r\nsetlocal DisableDelayedExpansion\r\nset "HOME=%USERPROFILE%"\r\n"'
    + node.replaceAll('%', '%%') + '" "%~dp0src\\hooks\\cli.mjs" watch\r\n';
  files.push([paths.executable, Buffer.from(app)]);
  const ids = files.map(([name, bytes]) => [name, createHash('sha256').update(bytes).digest('hex')]);
  const revision = createHash('sha256').update(JSON.stringify(ids)).digest('hex');
  const target = join(paths.versionsDir, revision);
  if (existsSync(target)) {
    for (const [name, bytes] of files) {
      if (!readFileSync(join(target, name)).equals(bytes)) throw new Error('installed watcher file differs: ' + name);
    }
    return revision;
  }
  mkdirSync(paths.versionsDir, { recursive: true });
  const stage = mkdtempSync(join(paths.versionsDir, '.install-'));
  try {
    for (const [name, bytes] of files) {
      const file = join(stage, name);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, bytes);
    }
    renameSync(stage, target);
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
  return revision;
}

function run([file, ...args]) {
  const result = spawnSync(file, args, { windowsHide: true, timeout: 10_000 });
  if (result.error) throw result.error;
  const decode = (bytes) => (bytes.includes(0) ? bytes.toString('utf16le') : bytes.toString('utf8')).trim();
  return { code: result.status, out: decode(result.stdout), err: decode(result.stderr) };
}

function requireSuccess(command) {
  const { code, out, err } = run(command);
  if (code !== 0) throw new Error(command.slice(0, 2).join(' ') + ' failed: ' + (err || out || code));
  return out;
}

function readText(file) {
  try { return readFileSync(file, 'utf8'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  return '';
}

function readWindowsState(script) {
  const exe = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const prefix = "$ErrorActionPreference = 'Stop'; [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); ";
  const result = requireSuccess([exe, '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(prefix + script, 'utf16le').toString('base64')]);
  return result ? JSON.parse(result) : null;
}

function readTask(name) {
  // Query the task folder so a missing task and a scheduler error are distinct.
  return readWindowsState("$task = Get-ScheduledTask -TaskPath '\\' | Where-Object TaskName -eq '" + name + "'; "
    + "if ($null -eq $task) { exit 0 }; $p = $task.Principal; $sid = $p.UserId; "
    + "if ($sid -notmatch '^S-1-') { $sid = ([Security.Principal.NTAccount] $sid).Translate([Security.Principal.SecurityIdentifier]).Value }; "
    + "[pscustomobject]@{sid=$sid; logon=$p.LogonType.ToString(); runLevel=[int]$p.RunLevel; running=$task.State -eq 'Running'; "
    + "actions=@($task.Actions | ForEach-Object { @{execute=$_.Execute; arguments=$_.Arguments} })} | ConvertTo-Json -Depth 4 -Compress");
}

// The watchers whose command line names a version tree under paths.versionsDir: this release's by
// default, or an earlier release's by the three patterns that describe its command.
function watcherProcesses(paths, { like = WATCHER_COMMAND, script = WATCHER_SCRIPT, revision = WATCHER_REVISION } = {}) {
  const rows = readWindowsState("$watchers = @(Get-CimInstance Win32_Process -Filter \"Name = 'node.exe'\" "
    + "| Where-Object { $_.CommandLine -like '" + like + "' } "
    + "| Select-Object ProcessId, CommandLine); ConvertTo-Json -InputObject $watchers -Compress");
  return rows.flatMap(({ ProcessId, CommandLine }) => {
    const file = CommandLine.match(script)?.[1];
    const found = file && relative(paths.versionsDir, file).match(revision)?.[1];
    return found ? [{ pid: ProcessId, revision: found }] : [];
  });
}

function stopWatchers(watchers) {
  // schtasks /End may leave the Node child of the headless console alive.
  // Only terminate a watcher whose command names our installed version tree.
  for (const { pid } of watchers) {
    try { process.kill(pid); } catch (error) { if (error.code !== 'ESRCH') throw error; }
  }
}

function point(paths, revision) {
  if (!revision) { rmSync(paths.pointer, { force: true }); return; }
  const pending = paths.pointer + '.' + process.pid;
  writeFileSync(pending, revision + '\r\n');
  try { renameSync(pending, paths.pointer); } finally { rmSync(pending, { force: true }); }
}

const WATCHING = /\tpid=\d+\tstate=watching\b/;
const readLog = (home) => readText(statusLog(home)).split('\n');

function readiness(home) {
  return readLog(home).findLast((line) => WATCHING.test(line));
}

const receiptPid = (receipt) => Number(receipt?.match(/\tpid=(\d+)\t/)?.[1]);

// How long install-watch waits for a new watcher's first scan (CASE-49). The cap is 150 s, about three
// times the 49 s the leader's first scan after an update of 41 roots took, the one measurement; a
// watcher that has written to the log and then writes nothing for 60 s, over three times the 18.1 s
// the slowest single restore of that update took (a copy of one agenv root read back byte for byte,
// the work of staging a spare), has stopped; one that is not in the process table 20 s after /Run,
// the deadline that covered whole first scans before, never started.
export const FIRST_SCAN = { capMs: 150_000, quietMs: 60_000, appearMs: 20_000, pollMs: 500 };

// Start the watcher and wait for its first scan: state=watching in the log, written by the one watcher
// running from revision. A real repair scan can include the Windows process table and copying the
// installed bundles, so this waits for the watcher, not just schtasks accepting /Run, and a watcher
// alive and writing its own lines is still starting: only one that exits, never starts, stops writing
// or passes the cap has failed. A watcher of an earlier release writes nothing before state=watching,
// so until its first line it is judged by the process table alone. Every effect is an argument, so the
// wait can be checked against a stand-in scheduler, process table, log and clock.
export async function awaitFirstScan({ start, readLog: lines, watchers, revision, now = Date.now, sleep = delay }) {
  const { capMs, quietMs, appearMs, pollMs } = FIRST_SCAN;
  const fail = (why) => new Error('the watcher did not record a successful first scan: ' + why);
  const earlier = new Set(lines());
  start();
  const began = now();
  let seen = false;
  let mark = '';
  let moved = began;
  for (;;) {
    const running = watchers();
    const ours = new Set(running.filter((w) => w.revision === revision).map((w) => w.pid));
    const own = lines().filter((line) => !earlier.has(line) && ours.has(receiptPid(line)));
    if (running.length === 1 && ours.size === 1 && own.some((line) => WATCHING.test(line))) return;
    if (ours.size) seen = true;
    else if (seen) throw fail('it exited');
    else if (now() - began >= appearMs) throw fail('it did not start within ' + appearMs / 1000 + ' s');
    if (own.length && own.length + own.at(-1) !== mark) {
      mark = own.length + own.at(-1);
      moved = now();
    }
    if (own.length && now() - moved >= quietMs) throw fail('it wrote nothing to root-watch.log for ' + quietMs / 1000 + ' s');
    if (now() - began >= capMs) throw fail('it was still scanning after ' + capMs / 1000 + ' s');
    await sleep(pollMs);
  }
}

function startWatcher(scheduler, paths, home, revision) {
  return awaitFirstScan({
    start: () => requireSuccess(scheduler.start),
    readLog: () => readLog(home),
    watchers: () => watcherProcesses(paths),
    revision,
  });
}

// The release before this one registered the job as another task, ran it from a version tree of its
// own and kept its state there. Once this release's watcher is up, that task is stopped and deleted,
// its watcher processes end and its tree is removed, so a machine that upgrades is left with one
// watcher. Every effect is an argument, so the steps can be checked against a stand-in machine.
export function retireEarlierWatcher({ task, stopTask, deleteTask, watchers, kill, exists, remove, root }) {
  const done = [];
  const earlier = task(RETIRED_TASK_NAME);
  if (earlier?.running) stopTask(RETIRED_TASK_NAME);
  const running = watchers();
  if (running.length) { kill(running.map((w) => w.pid)); done.push('stopped ' + running.length + ' watcher process(es) of the earlier task'); }
  if (earlier) { deleteTask(RETIRED_TASK_NAME); done.push('deleted the earlier task ' + RETIRED_TASK_NAME); }
  if (exists(root)) { remove(root); done.push('removed ' + root); }
  return done;
}

function retireEarlier(watchRoot) {
  const root = join(dirname(watchRoot), RETIRED_WATCH_DIR);
  const earlierPaths = { versionsDir: join(root, 'versions') };
  const scheduler = commands('win32', { name: RETIRED_TASK_NAME, file: join(root, RETIRED_TASK_NAME + '.xml') });
  // This release's watcher is already running, so a failure here is a note and not a failed install.
  try {
    return retireEarlierWatcher({
      root,
      task: readTask,
      stopTask: () => requireSuccess(scheduler.stop),
      deleteTask: () => requireSuccess(scheduler.unregister),
      watchers: () => watcherProcesses(earlierPaths, RETIRED_WATCHER),
      kill: (pids) => stopWatchers(pids.map((pid) => ({ pid }))),
      exists: existsSync,
      remove: (dir) => rmSync(dir, { recursive: true, force: true }),
    });
  } catch (error) {
    return ['could not retire the earlier watcher - ' + error.message];
  }
}

export async function installWatch(node) {
  if (process.platform !== 'win32') return { exitCode: EXIT.ok, text: 'agenv hooks: plugin root watch is for Windows.' };
  try {
    const home = realHome();
    if (!isOwnHome(process.env.HOME || process.env.USERPROFILE) || underTemp(home) || underTemp(node)) {
      throw new Error('run the installer directly from your Windows account with a permanent Node install');
    }
    const { tasks } = JSON.parse(readFileSync(new URL('../../manifest.json', import.meta.url), 'utf8'));
    const name = tasks.hookWatch.taskName;
    const whoami = join(process.env.SystemRoot, 'System32', 'whoami.exe');
    const user = requireSuccess([whoami, '/user', '/fo', 'csv', '/nh']).match(/S-1-(?:\d+-)*\d+/)?.[0];
    if (!user) throw new Error('could not resolve the Windows account SID');
    const paths = layout({ root: join(home, '.local', 'share', 'show-me-the-env', 'hook-watch'), name, platform: 'win32' });
    const scheduler = commands('win32', { name, file: paths.definitionFile });
    const existing = readTask(name);
    const action = windowsTaskAction(paths.shim);
    if (existing && (existing.sid !== user || existing.logon !== 'Interactive' || existing.runLevel !== 0
      || existing.actions.length !== 1 || existing.actions[0].execute !== action.execute
      || existing.actions[0].arguments !== action.arguments)) {
      throw new Error('the existing task does not run the scheduled watcher for this account: ' + name);
    }
    const previous = readText(paths.pointer).trim();
    const revision = prepareVersion(paths, node);
    const shim = shimText('win32', paths, name);
    if (readText(paths.shim) !== shim) writeFileSync(paths.shim, shim);
    if (!existing) {
      writeFileSync(paths.definitionFile, definition('win32', { name, shim: paths.shim, user, restart: true }).bytes);
      requireSuccess(scheduler.register);
    }
    const last = readiness(home);
    const watchers = watcherProcesses(paths);
    const current = watchers.find((w) => w.revision === revision && w.pid === receiptPid(last));
    if (previous === revision && existing?.running && current) {
      stopWatchers(watchers.filter((w) => w.pid !== current.pid));
      return { exitCode: EXIT.ok, text: [...retireEarlier(paths.root), 'agenv hooks: ' + name + ' is already watching', 'Codex observer log: ' + statusLog(home)].join('\n') };
    }
    let stopped = false;
    try {
      if (previous !== revision) point(paths, revision);
      if (existing?.running) { requireSuccess(scheduler.stop); stopped = true; }
      stopWatchers(watcherProcesses(paths));
      await startWatcher(scheduler, paths, home, revision);
    } catch (error) {
      try {
        if (readTask(name)?.running) requireSuccess(scheduler.stop);
        stopWatchers(watcherProcesses(paths));
        if (!existing) requireSuccess(scheduler.unregister);
        if (previous !== revision) point(paths, previous);
        if (stopped && previous) {
          await startWatcher(scheduler, paths, home, previous);
        }
      } catch (rollback) { throw new Error(error.message + '; restoring the old watcher failed: ' + rollback.message); }
      throw error;
    }
    return { exitCode: EXIT.ok, text: [...retireEarlier(paths.root), 'agenv hooks: ' + name + ' is watching', 'Codex observer log: ' + statusLog(home)].join('\n') };
  } catch (error) {
    return { exitCode: EXIT.failure, text: 'agenv hooks: watcher installation failed - ' + error.message };
  }
}
