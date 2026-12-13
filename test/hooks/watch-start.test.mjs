import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { awaitFirstScan } from '../../src/commands/hook-watch.mjs';
import { watchPass } from '../../src/hooks/heal.mjs';

// On the leader's 0.127.0 update install-watch rolled back a healthy watcher: the first scan after an
// update that emptied 41 roots took 49 s against a 20 s deadline (CASE-49). A stand-in machine plays the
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
  await assert.rejects(awaitFirstScan(effects), /it exited/);
});

test('a watcher that never appears in the process table is rolled back after 20 s', async () => {
  const { effects, elapsed } = machine([]);
  await assert.rejects(awaitFirstScan(effects), /did not start within 20 s/);
  assert.ok(elapsed() < 21, 'rolled back after ' + elapsed() + ' s');
});

test('a watcher that is alive but stops writing is rolled back 60 s after its last line', async () => {
  const { effects, elapsed } = machine([[1, 'up'], [1, 'state=starting'], [6, 'state=starting']]);
  await assert.rejects(awaitFirstScan(effects), /wrote nothing to root-watch\.log for 60 s/);
  assert.ok(elapsed() >= 66 && elapsed() < 67, 'rolled back after ' + elapsed() + ' s');
});

test('a watcher of an earlier release, silent until state=watching 49 s after it starts, is waited for', async () => {
  const { effects, elapsed } = machine([[1, 'up'], [49, 'state=watching']]);
  await awaitFirstScan(effects);
  assert.ok(elapsed() >= 49, 'it waited for the line: ' + elapsed() + ' s');
});

test('a watcher still writing at the 150 s cap is rolled back', async () => {
  const { effects, elapsed } = machine([[1, 'up'], ...Array.from({ length: 40 }, (_, i) => [1 + 5 * i, 'state=starting'])]);
  await assert.rejects(awaitFirstScan(effects), /still scanning after 150 s/);
  assert.ok(elapsed() < 151, 'rolled back after ' + elapsed() + ' s');
});

test('the watcher writes state=starting as its first scan begins and state=watching once it ends', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'agenv-hooks-start-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const host = { label: 'Codex', loadsHighestVersion: true, manifestDir: '.codex-plugin', cacheDir: join(home, 'cache'), stateDir: join(home, 'state') };
  watchPass(host, { starting: true, reap: false });
  watchPass(host, { reap: false, changed: new Set() });
  const states = readFileSync(join(host.stateDir, 'root-watch.log'), 'utf8').trim().split('\n').map((line) => line.split('\t').slice(1).join('\t'));
  assert.deepEqual(states, ['pid=' + process.pid + '\tstate=starting', 'pid=' + process.pid + '\tstate=watching']);
});

