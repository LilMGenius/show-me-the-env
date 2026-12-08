import assert from 'node:assert/strict';
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { test } from 'node:test';
import { fillPass } from '../src/machines/queue.mjs';
import { updateQueue } from '../src/machines/queue-rows.mjs';
import { unit, world } from './helpers/queue-world.mjs';

const read = (file) => JSON.parse(readFileSync(file, 'utf8'));
const quotaMaxAgeMs = 30 * 60_000;

for (const initial of ['missing', 'stale']) {
  test(`a ${initial} Claude quota reading is refreshed and reserved in the same pass`, async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2030-12-31T15:00:00Z') });
    const w = world(t), fleet = w.fleet(), { shareFile } = fleet.models;
    w.units([unit('Creative', { kind: 'creative-design' })]);
    const fresh = readFileSync(shareFile);
    if (initial === 'missing') unlinkSync(shareFile);
    else {
      const stale = read(shareFile);
      stale.hist.at(-1).at = new Date(Date.now() - quotaMaxAgeMs - 1).toISOString();
      writeFileSync(shareFile, JSON.stringify(stale));
    }
    const io = w.io({ refreshQuotaGuard: async () => { writeFileSync(shareFile, fresh); return null; } });

    assert.deepEqual((await fillPass({ fleet, queueFile: w.queueFile, io })).launched, ['Creative']);
    assert.deepEqual(w.calls.started.map(({ model }) => model), ['claude-fable-9-2']);
    assert.equal(read(shareFile + '.dispatch.json').length, 1);
  });
}

test('a failed quota refresh holds only Claude work with the new reason and is shared by the pass', async (t) => {
  const w = world(t), fleet = w.fleet();
  w.units([unit('Creative', { kind: 'creative-design' }), unit('Copy', { kind: 'brand-copy' }), unit('Bug', { kind: 'bug-fix' })]);
  unlinkSync(fleet.models.shareFile);
  let reads = 0;
  const io = w.io({ refreshQuotaGuard: async () => { reads++; return 'quota launcher exited without a reading'; } });

  assert.deepEqual((await fillPass({ fleet, queueFile: w.queueFile, io })).launched, ['Bug']);
  assert.equal(reads, 1);
  for (const id of ['Creative', 'Copy']) assert.match(readFileSync(fleet.log, 'utf8'), new RegExp(`launch HELD ${id}: .*quota launcher exited without a reading`));
});

test('a failed guard run that records an empty observation still reports its failure to each held row', async (t) => {
  const w = world(t), fleet = w.fleet(), { shareFile } = fleet.models;
  w.units([unit('Creative', { kind: 'creative-design' }), unit('Copy', { kind: 'brand-copy' })]);
  unlinkSync(shareFile);
  const io = w.io({ refreshQuotaGuard: async () => {
    // Like a failed guard pass: the attempt has a timestamp but observed no accounts.
    writeFileSync(shareFile, JSON.stringify({ hist: [{ at: new Date().toISOString(), w: {} }], last: {} }));
    return 'the quota guard task returned 1';
  } });

  assert.deepEqual((await fillPass({ fleet, queueFile: w.queueFile, io })).launched, []);
  for (const id of ['Creative', 'Copy']) assert.match(readFileSync(fleet.log, 'utf8'), new RegExp(`launch HELD ${id}: .*quota guard task returned 1`));
});

test('a reading that expires after selection is refreshed before making a launch reservation', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2030-12-31T15:00:00Z') });
  const w = world(t), fleet = w.fleet(), { shareFile } = fleet.models;
  w.units([unit('Creative', { kind: 'creative-design' })]);
  const io = w.io();
  const gatherInputs = io.gatherInputs;
  io.gatherInputs = async (...args) => {
    t.mock.timers.tick(quotaMaxAgeMs + 1);
    return gatherInputs(...args);
  };
  io.refreshQuotaGuard = async () => {
    const fresh = read(shareFile), at = new Date().toISOString();
    fresh.hist.at(-1).at = at;
    for (const seat of Object.values(fresh.last)) seat.at = at;
    writeFileSync(shareFile, JSON.stringify(fresh));
    return null;
  };

  assert.deepEqual((await fillPass({ fleet, queueFile: w.queueFile, io })).launched, ['Creative']);
  assert.equal(read(shareFile + '.dispatch.json').length, 1);
});

test('shadow plans a corrected pin without writing the queue or refreshing missing Claude quota', async (t) => {
  const w = world(t), fleet = w.fleet();
  const rows = [unit('Creative', { kind: 'creative-design' }), unit('Bug', { kind: 'bug-fix', model: 'fable' })];
  w.units(rows);
  unlinkSync(fleet.models.shareFile);
  const io = w.io({ refreshQuotaGuard: async () => { assert.fail('shadow started the quota guard'); } });

  assert.deepEqual((await fillPass({ fleet, queueFile: w.queueFile, io, shadow: true })).picks.map(({ id }) => id), ['Bug']);
  assert.deepEqual(read(w.queueFile).units, rows);
  assert.deepEqual(w.calls.started, []);
});

test('the pass writes a conflicting pin through the queue lock before launching on the kind model', async (t) => {
  const w = world(t), fleet = w.fleet();
  const row = unit('Bug', { kind: 'bug-fix', model: 'fable', modelPinned: true });
  const peer = unit('Held');
  w.units([row, peer]);
  fleet.runners[0].avoidVisual = true;
  writeFileSync(fleet.state, JSON.stringify({ hold: ['Held'] }));
  const io = w.io();
  const start = io.startSession;
  io.startSession = async (...args) => {
    assert.deepEqual(read(w.queueFile).units, [{ ...row, model: 'gpt-6.2-sol' }, peer]);
    assert.equal(read(w.queueFile + '.writes.jsonl').idsRemoved.length, 0);
    return start(...args);
  };

  const result = await fillPass({ fleet, queueFile: w.queueFile, io });

  assert.deepEqual(result.launched, ['Bug']);
  assert.deepEqual(w.calls.started.map(({ model, runner }) => [model, runner]), [['gpt-6.2-sol', 'RUNNER-A']]);
  const warnings = readFileSync(fleet.log, 'utf8').split('\n').filter((line) => /WARN.*Bug/.test(line));
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /Bug.*fable.*gpt-6\.2-sol/);
});

test('model repair does not overwrite or launch a row changed by an operator after selection began', async (t) => {
  const w = world(t), fleet = w.fleet();
  const row = unit('Target', { kind: 'source-tidy', model: 'gpt-6.2-sol' });
  w.units([row]);
  const updated = { ...row, kind: 'bug-fix', title: 'Operator changed the deliverable' };
  const io = w.io({ git: async (_dir, args) => {
    if (args[0] === 'rev-parse') await updateQueue(w.queueFile, (queue) => { queue.units[0] = updated; }, 'operator');
    return 'd'.repeat(40);
  } });

  assert.deepEqual((await fillPass({ fleet, queueFile: w.queueFile, io })).launched, []);
  assert.deepEqual(read(w.queueFile).units, [updated]);
  assert.match(readFileSync(fleet.log, 'utf8'), /launch HELD Target: .*row changed/);
});
