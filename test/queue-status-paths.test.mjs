import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fillPass } from '../src/machines/queue.mjs';
import { load, unit, world } from './helpers/queue-world.mjs';

const ledgerEntry = 'project TODO.local.md entry U1';
const done = 'DONE u1 changes complete';
const blocked = 'BLOCKED u1 missing inputs';

async function reconcile(t, files, last = '') {
  const w = world(t), fleet = w.fleet();
  w.units([unit('U1', { ledgerEntry })]);
  writeFileSync(fleet.state, JSON.stringify({ launched: { U1: { name: 'u1', host: 'RUNNER-A' } } }));
  const io = w.io({
    readLoads: async () => ({ 'RUNNER-A': load(6), 'RUNNER-B': load(6) }),
    sessionStatus: async () => 'u1 | done exit 2, 1 turns, 2 s',
    fetchEnded: async (settings, runner, name) => {
      for (const [file, text] of Object.entries(files)) {
        const dest = path.join(settings.resultsDir, name, file);
        mkdirSync(path.dirname(dest), { recursive: true });
        writeFileSync(dest, text);
      }
      return { last, endRecord: { statusLine: last } };
    },
    carry: async () => ({ ok: false, error: 'fixture carry refused' }),
  });
  await fillPass({ fleet, queueFile: w.queueFile, io });
  return {
    state: JSON.parse(readFileSync(fleet.state, 'utf8')),
    row: JSON.parse(readFileSync(w.queueFile, 'utf8')).units[0],
    log: readFileSync(fleet.log, 'utf8'),
    published: existsSync(path.join(fleet.resultsDir, 'u1')),
  };
}

for (const [label, files, expected, wrapper] of [
  ['DONE only in session out', { 'out/STATUS.md': `In progress\r\n${done}\r\n\r\n` }, done],
  ['session out wins over both work files and the wrapper', { 'out/STATUS.md': blocked, 'work/STATUS.md': done, 'work/out/STATUS.md': done }, blocked, done],
  ['work root wins after a nonterminal session out last line', { 'out/STATUS.md': `${done}\nIn progress\n`, 'work/STATUS.md': blocked, 'work/out/STATUS.md': done }, blocked, done],
  ['work out wins after a nonterminal work root last line', { 'work/STATUS.md': 'In progress', 'work/out/STATUS.md': done }, done, 'In progress'],
  ['file DONE wins over a stale wrapper throttle', { 'out/STATUS.md': done }, done, 'BLOCKED u1 billing_exhausted account=fixture'],
]) {
  test(`watcher keeps ${label} ended even if carry fails`, async (t) => {
    const { state, row, log } = await reconcile(t, files, wrapper);
    assert.equal(state.launched.U1?.last, expected, log);
    assert.ok(state.launched.U1.ended);
    assert.equal(state.carried.u1.error, 'fixture carry refused');
    assert.deepEqual(state.retry, {});
    assert.equal(state.throttledScopes, undefined);
    assert.equal(row.ledgerEntry, ledgerEntry);
  });
}

test('watcher does not read an earlier DONE line as the terminal result', async (t) => {
  const { state } = await reconcile(t, { 'out/STATUS.md': `${done}\nIn progress\n` });
  assert.equal(state.cut.U1[0].why, 'exit 2');
  assert.deepEqual(state.retry, { U1: 1 });
});

test('watcher rejects a foreign DONE in session out before carry or publication', async (t) => {
  const { state, published } = await reconcile(t, { 'out/STATUS.md': 'DONE unit-other', 'work/STATUS.md': done }, done);
  assert.match(state.cut?.U1?.[0]?.why ?? '', /^result names another unit: unit-other/);
  assert.equal(state.carried?.u1, undefined);
  assert.equal(published, false);
});
