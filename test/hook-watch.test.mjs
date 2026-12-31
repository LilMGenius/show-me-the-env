// The earlier release of the root watcher registered its job as a task of another name, from a
// version tree of its own. Installing this release retires all of it (CASE-42); every effect is
// handed in, so the steps run against a stand-in machine and never touch a real scheduler.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hiddenWatcher, watchHealth } from '../src/commands/hook-watch-state.mjs';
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
