// Registers, starts, replaces and retires this account's root watcher. src/commands/hook-watch-state.mjs
// reads what is there.
import { existsSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { EXIT } from '../exit-codes.mjs';
import { RETIRED_TASK_NAME, RETIRED_WATCHER, RETIRED_WATCH_DIR } from '../hooks/retired.mjs';
import { WATCH_INSTALL_FILE } from '../hooks/watch-install.mjs';
import { isOwnHome, realHome, underTemp } from '../platform/own-user.mjs';
import { commands, definition, shimText } from '../platform/startup.mjs';
import { ownsTask, readiness, readLog, readTask, readText, receiptPid, registration, requireSuccess, selectedHosts, statusLog, watcherProcesses, WATCHING } from './hook-watch-state.mjs';
import { prepareVersion, watcherVersion } from './hook-watch-version.mjs';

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
