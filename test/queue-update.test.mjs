import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { markLedger, QueueConflictError, updateQueue } from '../src/machines/queue-rows.mjs';

function queueFixture(t, units) {
  const dir = mkdtempSync(path.join(tmpdir(), 'agenv-queue-update-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'queue.json');
  writeFileSync(file, JSON.stringify({ units }) + '\n');
  return file;
}

const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const records = (file) => readFileSync(file + '.writes.jsonl', 'utf8').trim().split('\n').map((line) => JSON.parse(line));
const queueRows = new URL('../src/machines/queue-rows.mjs', import.meta.url).href;
const node = promisify(execFile);

function replaceRow(file, add, remove) {
  return node(process.execPath, ['--input-type=module', '-e', `
    import { updateQueue } from ${JSON.stringify(queueRows)};
    const [file, add, remove] = process.argv.slice(1);
    await updateQueue(file, (queue) => {
      queue.units = queue.units.filter(({ id }) => id !== remove);
      queue.units.push({ id: add });
    }, 'writer:' + add);
    console.log(process.pid);
  `, file, add, remove], { timeout: 10_000 });
}

test('two processes recover a dead writer lock and record an unbroken queue revision chain', async (t) => {
  const queueFile = queueFixture(t, [{ id: 'DROP-A' }, { id: 'DROP-B' }]);
  const before = digest(readFileSync(queueFile));
  const dead = Number(execFileSync(process.execPath, ['-p', 'process.pid'], { encoding: 'utf8' }));
  writeFileSync(queueFile + '.lock', JSON.stringify({ pid: dead, at: Date.now() }));

  const [a, b] = await Promise.all([replaceRow(queueFile, 'A', 'DROP-A'), replaceRow(queueFile, 'B', 'DROP-B')]);

  const after = readFileSync(queueFile);
  assert.deepEqual(JSON.parse(after).units.map(({ id }) => id).sort(), ['A', 'B']);
  const writes = records(queueFile);
  assert.deepEqual(writes.map(({ writer, pid, idsAdded, idsRemoved }) => ({ writer, pid, idsAdded, idsRemoved })).sort((x, y) => x.writer.localeCompare(y.writer)), [
    { writer: 'writer:A', pid: Number(a.stdout), idsAdded: ['A'], idsRemoved: ['DROP-A'] },
    { writer: 'writer:B', pid: Number(b.stdout), idsAdded: ['B'], idsRemoved: ['DROP-B'] },
  ]);
  assert.deepEqual(writes.map((w) => w.revisionBefore), [before, writes[0].revisionAfter]);
  assert.equal(writes[1].revisionAfter, digest(after));
  assert.equal(existsSync(queueFile + '.lock'), false);
});

test('an old lock with a live holder refuses edits without touching the queue or the holder', async (t) => {
  const queueFile = queueFixture(t, [{ id: 'A' }]);
  const before = readFileSync(queueFile);
  const lock = queueFile + '.lock';
  const holder = JSON.stringify({ pid: process.pid, at: 1 });
  writeFileSync(lock, holder);
  utimesSync(lock, 1, 1);

  await assert.rejects(updateQueue(queueFile, (queue) => { queue.units.push({ id: 'B' }); }), QueueConflictError);

  assert.deepEqual(readFileSync(queueFile), before);
  assert.equal(readFileSync(lock, 'utf8'), holder);
  assert.equal(existsSync(queueFile + '.writes.jsonl'), false);
});

test('a cut mark recovers an expired incomplete lock and records the in-place edit', async (t) => {
  const queueFile = queueFixture(t, [{ id: 'A', ledgerEntry: 'entry' }]);
  const before = digest(readFileSync(queueFile));
  writeFileSync(queueFile + '.lock', '');
  utimesSync(queueFile + '.lock', 1, 1);

  assert.equal(await markLedger(queueFile, 'A', 'cut: stopped'), 'entry; cut: stopped');

  const after = readFileSync(queueFile);
  assert.deepEqual(JSON.parse(after).units, [{ id: 'A', ledgerEntry: 'entry; cut: stopped' }]);
  const { at, ...record } = records(queueFile)[0];
  assert.ok(Number.isFinite(Date.parse(at)));
  assert.deepEqual(record, {
    writer: 'markLedger', pid: process.pid, idsAdded: [], idsRemoved: [], revisionBefore: before, revisionAfter: digest(after),
  });
});

test('a write record that cannot be opened prevents the queue rename', async (t) => {
  const queueFile = queueFixture(t, [{ id: 'A' }]);
  const before = readFileSync(queueFile);
  mkdirSync(queueFile + '.writes.jsonl');

  await assert.rejects(markLedger(queueFile, 'A', 'cut: stopped'), /EISDIR|EPERM|EACCES|Queue write record is not a file/);

  assert.deepEqual(readFileSync(queueFile), before);
  assert.equal(existsSync(queueFile + '.lock'), false);
});
