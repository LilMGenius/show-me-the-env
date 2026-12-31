import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { EXIT } from '../exit-codes.mjs';
import { RETIRED_TASK_NAME, RETIRED_WATCHER, RETIRED_WATCH_DIR } from '../hooks/retired.mjs';
import { WATCH_INSTALL_FILE } from '../hooks/watch-install.mjs';
import { isOwnHome, realHome, underTemp } from '../platform/own-user.mjs';
import { commands, definition, layout, shimText, windowsTaskAction } from '../platform/startup.mjs';
import { prepareVersion, watcherVersion } from './hook-watch-version.mjs';

const statusLog = (home, host) => join(home, '.' + host, 'agenv-hooks', 'root-watch.log');
const WATCHER_COMMAND = '*\\src\\hooks\\cli.mjs* watch*';
const WATCHER_SCRIPT = /\s+"([^"]+\\src\\hooks\\cli\.mjs)"\s+watch\s*$/i;
const WATCHER_REVISION = /^([0-9a-f]{64})\\src\\hooks\\cli\.mjs$/i;

// The scheduler and the process table answered no call within 10 s on a machine at full load (three installs in a row, 2026-12-25), and
// a person waits on this command, so each call gets a minute.
function run([file, ...args]) {
  const result = spawnSync(file, args, { windowsHide: true, timeout: 60_000 });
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
    + "atLogon=$task.Settings.Enabled -and @($task.Triggers | Where-Object { $_.Enabled -and $_.CimClass.CimClassName -eq 'MSFT_TaskLogonTrigger' }).Count -gt 0; "
    + "actions=@($task.Actions | ForEach-Object { @{execute=$_.Execute; arguments=$_.Arguments} })} | ConvertTo-Json -Depth 4 -Compress");
}

// Windows hides the command line of a process that runs with more rights than the reader: the task of
// the built-in Administrator account runs with full rights while a terminal of that account does not
// (2026-12-31: a watcher that had finished its first scan read as never started, and the install was
// undone). Such a node process is the watcher when it wrote its own receipt to root-watch.log after it
// started, and its version is the one the pointer named by then, which the task reads as it starts.
export function hiddenWatcher({ ProcessId, started }, { receipts, pointer }) {
  const wrote = receipts.some((line) => receiptPid(line) === ProcessId && Date.parse(line.split('\t')[0] + 'Z') >= started - 1000);
  return wrote ? [{ pid: ProcessId, revision: pointer.at <= started ? pointer.revision : null }] : [];
}

// The watchers whose command line names a version tree under paths.versionsDir: this release's by
// default, or an earlier release's by the three patterns that describe its command.
function watcherProcesses(paths, { like = WATCHER_COMMAND, script = WATCHER_SCRIPT, revision = WATCHER_REVISION } = {}) {
  const rows = readWindowsState("$watchers = @(Get-CimInstance Win32_Process -Filter \"Name = 'node.exe'\" "
    + "| Where-Object { $null -eq $_.CommandLine -or $_.CommandLine -like '" + like + "' } "
    + "| ForEach-Object { [pscustomobject]@{ ProcessId=$_.ProcessId; CommandLine=$_.CommandLine; started=[DateTimeOffset]::new($_.CreationDate).ToUnixTimeMilliseconds() } }); ConvertTo-Json -InputObject $watchers -Compress");
  const known = paths.logs && { receipts: paths.logs.flatMap(readLog), pointer: { revision: readText(paths.pointer).trim(), at: statSync(paths.pointer, { throwIfNoEntry: false })?.mtimeMs ?? Infinity } };
  return rows.flatMap((row) => {
    const { ProcessId, CommandLine } = row;
    if (CommandLine === null) return known ? hiddenWatcher(row, known) : [];
    const file = CommandLine.match(script)?.[1];
    const found = file && relative(paths.versionsDir, file).match(revision)?.[1];
    return found ? [{ pid: ProcessId, revision: found }] : [];
  });
}

function stopWatchers(watchers) {
  // schtasks /End may leave the Node child of the headless console alive.
  // Only terminate a watcher whose command names our installed version tree.
  for (const { pid } of watchers) {
    try { process.kill(pid); } catch (error) {
      if (error.code === 'EPERM') throw new Error('the watcher ' + pid + ' runs with more rights than this terminal; run the same command from an elevated terminal');
      if (error.code !== 'ESRCH') throw error;
    }
  }
}

function point(paths, revision) {
  if (!revision) { rmSync(paths.pointer, { force: true }); return; }
  const pending = paths.pointer + '.' + process.pid;
  writeFileSync(pending, revision + '\r\n');
  try { renameSync(pending, paths.pointer); } finally { rmSync(pending, { force: true }); }
}

const WATCHING = /\tpid=\d+\tstate=watching\b/;
const readLog = (file) => readText(file).split('\n');

function readiness(file) {
  return readLog(file).findLast((line) => WATCHING.test(line));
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

function startWatcher(scheduler, paths, log, revision) {
  return awaitFirstScan({
    start: () => requireSuccess(scheduler.start),
    readLog: () => readLog(log),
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

function retireEarlier(watchRoot, user) {
  const root = join(dirname(watchRoot), RETIRED_WATCH_DIR);
  const earlierPaths = { versionsDir: join(root, 'versions') };
  const scheduler = commands('win32', { name: RETIRED_TASK_NAME, file: join(root, RETIRED_TASK_NAME + '.xml') });
  // Keep a replacement that already passed its first scan even if cleanup needs more rights.
  try {
    const done = retireEarlierWatcher({
      root,
      task: (name) => {
        const task = readTask(name);
        if (task && !ownsTask(task, user, join(root, name + '.cmd'))) throw new Error('task belongs to a different account or command: ' + name);
        return task;
      },
      stopTask: () => requireSuccess(scheduler.stop),
      deleteTask: () => requireSuccess(scheduler.unregister),
      watchers: () => watcherProcesses(earlierPaths, RETIRED_WATCHER),
      kill: (pids) => stopWatchers(pids.map((pid) => ({ pid }))),
      exists: existsSync,
      remove: (dir) => rmSync(dir, { recursive: true, force: true }),
    });
    return { done };
  } catch (error) {
    return { error: error.message };
  }
}

function ownsTask(task, user, shim) {
  const action = windowsTaskAction(shim);
  return task.sid === user && task.logon === 'Interactive' && task.runLevel === 0
    && task.actions.length === 1 && task.actions[0].execute === action.execute
    && task.actions[0].arguments === action.arguments;
}

function registration() {
  const home = realHome();
  const { tasks } = JSON.parse(readFileSync(new URL('../../manifest.json', import.meta.url), 'utf8'));
  const name = tasks.hookWatch.taskName;
  const whoami = join(process.env.SystemRoot, 'System32', 'whoami.exe');
  const user = requireSuccess([whoami, '/user', '/fo', 'csv', '/nh']).match(/S-1-(?:\d+-)*\d+/)?.[0];
  if (!user) throw new Error('could not resolve the Windows account SID');
  const paths = { ...layout({ root: join(home, '.local', 'share', 'show-me-the-env', 'hook-watch'), name, platform: 'win32' }), logs: ['claude', 'codex'].map((host) => statusLog(home, host)) };
  return { home, name, user, paths, existing: readTask(name) };
}

export function watchHealth({ task, revision, pointer, watchers, receipt, retired, intact = true }) {
  const running = Boolean(task?.running && WATCHING.test(receipt) && watchers.some((w) => w.pid === receiptPid(receipt)));
  const current = running && task.atLogon && intact && watchers.length === 1 && watchers[0].revision === revision && pointer === revision;
  return { running, current, retired, healthy: current && !retired };
}

function selectedHosts(hosts = ['claude', 'codex']) {
  if (!Array.isArray(hosts) || !hosts.length || hosts.some((host) => !['claude', 'codex'].includes(host))) {
    throw new Error('the hook watcher needs claude or codex');
  }
  return [...new Set(hosts)].sort();
}

export function watchStatus(node, hosts) {
  const { home, paths, user, name, existing } = registration();
  const pointer = readText(paths.pointer).trim();
  const earlier = readTask(RETIRED_TASK_NAME);
  const older = join(dirname(paths.root), RETIRED_WATCH_DIR);
  const retired = Boolean(earlier || watcherProcesses({ versionsDir: join(older, 'versions') }, RETIRED_WATCHER).length);
  const installed = /^[a-f0-9]{64}$/.test(pointer) && readText(join(paths.versionsDir, pointer, WATCH_INSTALL_FILE));
  const selected = selectedHosts(hosts ?? (installed ? JSON.parse(installed).hosts : undefined));
  const { revision, files, target } = watcherVersion(paths, node, selected);
  const intact = readText(paths.shim) === shimText('win32', paths, name)
    && revision === pointer && files.every(([file, bytes]) => existsSync(join(target, file)) && readFileSync(join(target, file)).equals(bytes));
  const task = existing && ownsTask(existing, user, paths.shim) && existing;
  return watchHealth({ task, revision, pointer, intact, watchers: watcherProcesses(paths),
    receipt: readiness(statusLog(home, selected.at(-1))), retired });
}

export function watchCurrent(node, hosts) {
  return watchStatus(node, hosts).healthy;
}

export function watchResult(message, cleanup) {
  if (cleanup.error) return { exitCode: EXIT.userAction, code: 'watch-retirement-pending',
    text: message + '\nCould not retire the earlier watcher - ' + cleanup.error };
  return { exitCode: EXIT.ok, text: [message, ...cleanup.done].join('\n') };
}

export async function installWatch(node, selection) {
  if (process.platform !== 'win32') return { exitCode: EXIT.ok, text: 'agenv hooks: plugin root watch is for Windows.' };
  try {
    const home = realHome();
    if (!isOwnHome(process.env.HOME || process.env.USERPROFILE) || underTemp(home) || underTemp(node)) {
      throw new Error('run the installer directly from your Windows account with a permanent Node install');
    }
    const hosts = selectedHosts(selection);
    const { name, user, paths, existing } = registration();
    const scheduler = commands('win32', { name, file: paths.definitionFile });
    if (existing && !ownsTask(existing, user, paths.shim)) {
      throw new Error('the existing task does not run the scheduled watcher for this account: ' + name);
    }
    const previous = readText(paths.pointer).trim();
    if (previous && !/^[a-f0-9]{64}$/.test(previous)) throw new Error('invalid hook watcher version pointer');
    const revision = prepareVersion(paths, watcherVersion(paths, node, hosts));
    const shim = shimText('win32', paths, name);
    if (readText(paths.shim) !== shim) writeFileSync(paths.shim, shim);
    if (!existing?.atLogon) {
      writeFileSync(paths.definitionFile, definition('win32', { name, shim: paths.shim, user, restart: true }).bytes);
      requireSuccess(scheduler.register);
    }
    const log = statusLog(home, hosts.at(-1));
    const last = readiness(log);
    const watchers = watcherProcesses(paths);
    const current = watchers.find((w) => w.revision === revision && w.pid === receiptPid(last));
    if (previous === revision && existing?.running && current) {
      stopWatchers(watchers.filter((w) => w.pid !== current.pid));
      return watchResult('agenv hooks: ' + name + ' is already watching\nObserver log: ' + log, retireEarlier(paths.root, user));
    }
    let stopped = false;
    try {
      if (previous !== revision) point(paths, revision);
      if (existing?.running) { requireSuccess(scheduler.stop); stopped = true; }
      stopWatchers(watcherProcesses(paths));
      await startWatcher(scheduler, paths, log, revision);
    } catch (error) {
      try {
        if (readTask(name)?.running) requireSuccess(scheduler.stop);
        stopWatchers(watcherProcesses(paths));
        if (!existing) requireSuccess(scheduler.unregister);
        if (previous !== revision) point(paths, previous);
        if (stopped && previous) {
          const old = JSON.parse(readText(join(paths.versionsDir, previous, WATCH_INSTALL_FILE)) || '{}');
          await startWatcher(scheduler, paths, statusLog(home, selectedHosts(old.hosts).at(-1)), previous);
        }
      } catch (rollback) { throw new Error(error.message + '; restoring the old watcher failed: ' + rollback.message); }
      throw error;
    }
    return watchResult('agenv hooks: ' + name + ' is watching\nObserver log: ' + log, retireEarlier(paths.root, user));
  } catch (error) {
    return { exitCode: EXIT.failure, text: 'agenv hooks: watcher installation failed - ' + error.message };
  }
}
