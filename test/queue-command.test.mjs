import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../bin/agenv.mjs', import.meta.url));

function fixture(t, original) {
  const dir = mkdtempSync(path.join(tmpdir(), 'agenv-queue-command-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'QUEUE.json');
  const input = path.join(dir, 'input.json');
  writeFileSync(file, JSON.stringify(original) + '\n');
  const run = (action, args, payload) => {
    if (payload !== undefined) writeFileSync(input, JSON.stringify(payload));
    const result = spawnSync(process.execPath, [cli, 'queue', action, '--queue', file, ...args, ...(payload === undefined ? [] : ['--from', input]), '--json'], { encoding: 'utf8', timeout: 10_000 });
    if (result.error) throw result.error;
    return { code: result.status, ...JSON.parse(result.stdout || result.stderr) };
  };
  return { file, run };
}

test('agenv queue applies add, shallow edit, and remove by ID and records only changed snapshots', (t) => {
  const original = { marker: { keep: true }, units: [{ id: 'KEEP', note: 'unrelated' }, { id: 'OLD', notOn: 'malformed placement' }] };
  const { file, run } = fixture(t, original);
  const target = { id: 'NEW', title: 'Example', effort: 'medium', files: ['example.txt'] };

  const added = run('add', [], target);
  const edited = run('edit', ['--id', 'NEW'], { effort: 'high' });
  const noOp = run('edit', ['--id', 'NEW'], { effort: 'high' });
  const removed = run('remove', ['--id', 'OLD']);

  assert.deepEqual([added, edited, noOp, removed].map(({ code, id, action }) => [code, id, action]), [
    [0, 'NEW', 'add'], [0, 'NEW', 'edit'], [0, 'NEW', 'edit'], [0, 'OLD', 'remove'],
  ]);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { marker: original.marker, units: [original.units[0], { ...target, effort: 'high' }] });
  const records = readFileSync(file + '.writes.jsonl', 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  assert.deepEqual(records.map(({ writer }) => writer), ['operator:add', 'operator:edit', 'operator:remove']);
});

for (const { reason, act, args, payload, expected } of [
  { reason: 'duplicate add', act: 'add', args: [], payload: { id: 'KEEP' }, expected: /already contains ID/ },
  { reason: 'missing edit target', act: 'edit', args: ['--id', 'MISSING'], payload: { effort: 'high' }, expected: /no row with ID/ },
  { reason: 'ID change', act: 'edit', args: ['--id', 'KEEP'], payload: { id: 'OTHER' }, expected: /ID cannot be edited/ },
  { reason: 'invalid placement', act: 'edit', args: ['--id', 'KEEP'], payload: { notOn: 'MACHINE-A' }, expected: /notOn must be an array/ },
]) {
  test('agenv queue refuses ' + reason + ' without changing the file', (t) => {
    const original = { units: [{ id: 'KEEP' }] };
    const { file, run } = fixture(t, original);

    const result = run(act, args, payload);

    assert.equal(result.code, 2, JSON.stringify(result));
    assert.match(result.error, expected);
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), original);
  });
}
