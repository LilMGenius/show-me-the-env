// The earlier release of the root watcher registered its job as a task of another name, from a
// version tree of its own. Installing this release retires all of it (CASE-42); every effect is
// handed in, so the steps run against a stand-in machine and never touch a real scheduler.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { retireEarlierWatcher } from '../src/commands/hook-watch.mjs';
import { RETIRED_TASK_NAME } from '../src/hooks/retired.mjs';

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
