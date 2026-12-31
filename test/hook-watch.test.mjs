// The earlier release of the root watcher registered its job as a task of another name, from a
// version tree of its own. Installing this release retires all of it (CASE-42); every effect is
// handed in, so the steps run against a stand-in machine and never touch a real scheduler.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { hiddenWatcher, readTask, watchHealth } from '../src/commands/hook-watch-state.mjs';
import { retireEarlierWatcher, watchResult } from '../src/commands/hook-watch.mjs';
import { RETIRED_TASK_NAME } from '../src/hooks/retired.mjs';

test('a task needs its current watcher and receipt, with no previous task left behind', () => {
  const live = { task: { running: true, atLogon: true }, revision: 'new', pointer: 'new', watchers: [{ pid: 23, revision: 'new' }], receipt: 'time\tpid=23\tstate=watching', retired: false };
  assert.equal(watchHealth(live).healthy, true);
  for (const change of [{ task: null }, { task: { running: true, atLogon: false } }, { intact: false }, { pointer: 'old' }, { watchers: [] }, { watchers: [{ pid: 23, revision: 'old' }] }, { receipt: 'time\tpid=42\tstate=watching' }]) {
    assert.equal(watchHealth({ ...live, ...change }).healthy, false);
  }
  assert.deepEqual(watchHealth({ ...live, retired: true }), { running: true, current: true, retired: true, healthy: false });
  const result = watchResult('replacement is watching', { error: 'access denied' });
  assert.equal(result.exitCode, 3);
  assert.equal(result.code, 'watch-retirement-pending');
  assert.match(result.text, /replacement is watching[\s\S]*access denied/);
});

test('a watcher whose command line Windows hides is known by its own receipt, and its version by the pointer it started from', () => {
  const at = (time) => Date.parse(time + 'Z');
  const receipts = ['2026-01-02T03:04:00\tpid=23\tstate=watching', '2026-01-02T03:04:10\tpid=42\tstate=starting'];
  const pointer = { revision: 'new', at: at('2026-01-02T03:04:05') };
  const seen = (ProcessId, started) => hiddenWatcher({ ProcessId, started: at(started) }, { receipts, pointer });
  assert.deepEqual(seen(42, '2026-01-02T03:04:09'), [{ pid: 42, revision: 'new' }]);
  assert.deepEqual(seen(23, '2026-01-02T03:03:59'), [{ pid: 23, revision: null }], 'it started before the pointer moved, so its version is not known');
  assert.deepEqual(seen(42, '2026-01-02T03:05:00'), [], 'a process that took the number of an ended watcher is not one');
  assert.deepEqual(seen(7, '2026-01-02T03:04:09'), [], 'a node process that wrote no receipt belongs to somebody else');
});

// Stands in for the scheduler of a machine by a module of its name, which Windows PowerShell finds first. As the
// real one does, it answers an unfiltered list with what is there and a folder that holds no task with an error.
function scheduler(t, tasks) {
  const modules = mkdtempSync(path.join(os.tmpdir(), 'agenv-scheduler-'));
  mkdirSync(path.join(modules, 'ScheduledTasks'));
  writeFileSync(path.join(modules, 'ScheduledTasks', 'ScheduledTasks.psm1'), `function Get-ScheduledTask { [CmdletBinding()]param($TaskPath)
  $found = @(${tasks}) | Where-Object { -not $TaskPath -or $_.TaskPath -eq $TaskPath }
  if ($TaskPath -and -not $found) { Write-Error "No MSFT_ScheduledTask objects found with property 'TaskPath' equal to '$TaskPath'." -Category ObjectNotFound }
  $found }
Export-ModuleMember -Function Get-ScheduledTask`);
  const had = process.env.PSModulePath;
  process.env.PSModulePath = [modules, path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/Modules')].join(';');
  t.after(() => {
    if (had === undefined) delete process.env.PSModulePath; else process.env.PSModulePath = had;
    rmSync(modules, { recursive: true, force: true });
  });
}

const TASK = `[pscustomobject]@{ TaskName = 'agenv-hook-watch'; TaskPath = '\\'; State = 'Running'; Principal = @{ UserId = 'S-1-5-21-1-2-3-1001'; LogonType = 'Interactive'; RunLevel = 0 }
  Settings = @{ Enabled = $true }; Triggers = @([pscustomobject]@{ Enabled = $true; CimClass = @{ CimClassName = 'MSFT_TaskLogonTrigger' } }); Actions = @(@{ Execute = 'conhost.exe'; Arguments = '--headless' }) }`;
const ELSEWHERE = "[pscustomobject]@{ TaskName = 'agenv-hook-watch'; TaskPath = '\\Vendor\\' }";

test('a root task folder that holds no task means the watcher is not registered', { skip: process.platform !== 'win32' }, (t) => {
  scheduler(t, ELSEWHERE);
  assert.equal(readTask('agenv-hook-watch'), null);
});

test('the registered watcher is read from the root task folder', { skip: process.platform !== 'win32' }, (t) => {
  scheduler(t, TASK + ', ' + ELSEWHERE);
  assert.deepEqual(readTask('agenv-hook-watch'), { sid: 'S-1-5-21-1-2-3-1001', logon: 'Interactive', runLevel: 0, running: true, atLogon: true, actions: [{ execute: 'conhost.exe', arguments: '--headless' }] });
  assert.equal(readTask('agenv-other'), null);
});

test('a scheduler that refuses the read is a failure, never a watcher that is not registered', { skip: process.platform !== 'win32' }, (t) => {
  scheduler(t, "(Write-Error 'Access is denied.' -Category PermissionDenied)");
  assert.throws(() => readTask('agenv-hook-watch'), /Access is denied/);
});

function machine({ task = null, watchers = [], tree = true } = {}) {
  const calls = [];
  return {
    calls,
    io: {
      root: 'C:/tools/earlier-watch',
      task: (name) => { calls.push('read ' + name); return task; },
      stopTask: (name) => calls.push('stop ' + name),
      deleteTask: (name) => calls.push('delete ' + name),
      watchers: () => watchers,
      kill: (pids) => calls.push('kill ' + pids.join(',')),
      exists: () => tree,
      remove: (dir) => calls.push('remove ' + dir),
    },
  };
}

test('the earlier task is stopped and deleted, its watcher processes end and its tree goes', () => {
  const m = machine({ task: { running: true }, watchers: [{ pid: 41 }, { pid: 42 }] });
  const done = retireEarlierWatcher(m.io);
  assert.deepEqual(m.calls, ['read ' + RETIRED_TASK_NAME, 'stop ' + RETIRED_TASK_NAME, 'kill 41,42', 'delete ' + RETIRED_TASK_NAME, 'remove C:/tools/earlier-watch']);
  assert.equal(done.length, 3);
});

test('a task that is registered but not running is deleted without being stopped', () => {
  const m = machine({ task: { running: false } });
  retireEarlierWatcher(m.io);
  assert.deepEqual(m.calls, ['read ' + RETIRED_TASK_NAME, 'delete ' + RETIRED_TASK_NAME, 'remove C:/tools/earlier-watch']);
});

test('a machine that never had the earlier watcher is left untouched', () => {
  const m = machine({ tree: false });
  assert.deepEqual(retireEarlierWatcher(m.io), []);
  assert.deepEqual(m.calls, ['read ' + RETIRED_TASK_NAME]);
});
