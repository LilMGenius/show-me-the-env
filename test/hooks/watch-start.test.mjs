import assert from 'node:assert/strict';
import { test } from 'node:test';
import { awaitFirstScan } from '../../src/commands/hook-watch.mjs';

// On the leader's 0.127.0 update install-watch rolled back a healthy watcher: the first scan after an
// update of 22 roots took 49 s against a 20 s deadline (CASE-49). A stand-in machine plays the
// scheduler, the process table and root-watch.log on a clock the wait itself moves.
const REVISION = 'a'.repeat(64);
const PID = 4242;

// events: [seconds after /Run, what happens]; 'up' and 'down' move the watcher in the process table,
// any other text is a line it writes.
function machine(events) {
  let clock = 0, started = null;
  const at = () => (started === null ? -1 : (clock - started) / 1000);
  const happened = () => events.filter(([s]) => s <= at());
  const stamp = (s) => new Date(Date.UTC(2026, 11, 14, 4, 0, 0) + s * 1000).toISOString().replace(/\.\d+Z$/, '');
  return {
    effects: {
      start: () => { started = clock; },
      readLog: () => ['2026-12-13T19:02:55\tpid=352\tstate=watching',
        ...happened().filter(([, what]) => what !== 'up' && what !== 'down').map(([s, what]) => stamp(s) + '\tpid=' + PID + '\t' + what), ''],
      watchers: () => (happened().filter(([, what]) => what === 'up' || what === 'down').at(-1)?.[1] === 'up' ? [{ pid: PID, revision: REVISION }] : []),
      revision: REVISION,
      now: () => clock,
      sleep: async (ms) => { clock += ms; },
    },
    elapsed: () => at(),
  };
}

test('a watcher still writing its first scan is waited for until its state=watching line 30 s after it starts', async () => {
  const { effects, elapsed } = machine([[1, 'up'], [1, 'state=starting'], [8, 'event=restored original plugin bundle agenv/0.109.0 (show-me-the-env)'],
    [15, 'state=starting'], [22, 'state=starting'], [29, 'state=starting'], [30, 'state=watching']]);
  await awaitFirstScan(effects);
  assert.ok(elapsed() >= 30, 'it waited for the line: ' + elapsed() + ' s');
});

test('a watcher that exits at once is still rolled back', async () => {
  const { effects } = machine([[1, 'up'], [2, 'down']]);
  await assert.rejects(awaitFirstScan(effects));
});

