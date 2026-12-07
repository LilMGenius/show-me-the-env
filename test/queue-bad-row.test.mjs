import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { test } from 'node:test';
import { fillPass, watchQueue } from '../src/machines/queue.mjs';
import { load, unit, world } from './helpers/queue-world.mjs';

test('watch: a malformed row warns once per pass and does not stop a valid launch', async (t) => {
  const w = world(t), stop = new AbortController();
  const bad = unit('U1', { notOn: 'MACHINE-A' });
  w.units([bad, unit('U2')]);
  const fleet = w.fleet(), lines = [], passes = [];
  let firstAlert;
  await watchQueue({
    fleet, queueFile: w.queueFile, io: w.io(), onLine: (line) => {
      lines.push(line);
      if (/pass (?:done|error):/.test(line)) {
        passes.push(lines.splice(0));
        if (passes.length === 1 && existsSync(fleet.alertFile)) firstAlert = readFileSync(fleet.alertFile, 'utf8');
        if (passes.length === 2) stop.abort();
      }
    },
  }, { gapMs: 0, signal: AbortSignal.any([stop.signal, AbortSignal.timeout(5000)]), checkEvery: 2 });

  assert.deepEqual(w.calls.started.map((s) => s.name), ['u2'], passes.flat().join('\n'));
  for (const pass of passes) {
    assert.equal(pass.filter((line) => /warning:.*U1.*notOn must be an array/.test(line)).length, 1);
  }
  assert.match(firstAlert, /^- Queue wait U1 .*notOn must be an array/m);
  const { preflightHeld, lastPass } = JSON.parse(readFileSync(fleet.state, 'utf8'));
  assert.match(preflightHeld.U1, /notOn must be an array/);
  assert.equal(lastPass.waiting, 0);
  assert.deepEqual(lastPass.waitingFor, { 'RUNNER-A': 0, 'RUNNER-B': 0 });
  assert.equal(JSON.parse(readFileSync(w.queueFile, 'utf8')).units[0].notOn, 'MACHINE-A');

  w.units([{ ...bad, notOn: ['MACHINE-A'] }, unit('U2')]);
  await fillPass({ fleet, queueFile: w.queueFile, io: w.io() });
  assert.equal(JSON.parse(readFileSync(fleet.state, 'utf8')).preflightHeld.U1, undefined);
  assert.doesNotMatch(readFileSync(fleet.alertFile, 'utf8'), /Queue wait U1/);
});

test('pass: unreadable queue JSON stops the pass before probing or launching', async (t) => {
  const w = world(t);
  const fleet = w.fleet();
  w.units([unit('U1')]);
  writeFileSync(w.queueFile, readFileSync(w.queueFile, 'utf8').slice(0, -1));
  const io = w.io({ readLoads: async () => assert.fail('a broken queue must not probe runners') });

  await assert.rejects(fillPass({ fleet, queueFile: w.queueFile, io }), SyntaxError);
  assert.deepEqual(w.calls.started, []);
  assert.equal(existsSync(fleet.state), false);
});

test('pass: a row without an ID is reported by position and does not block its neighbor', async (t) => {
  const w = world(t);
  w.units([unit('U1')]);
  writeFileSync(w.queueFile, JSON.stringify({ units: [null, unit('U1')] }));
  const fleet = w.fleet();

  assert.deepEqual((await fillPass({ fleet, queueFile: w.queueFile, io: w.io() })).launched, ['U1']);
  assert.match(readFileSync(fleet.alertFile, 'utf8'), /^- Queue wait row #1 .*must be an object with a nonempty id/m);
});

test('pass: a malformed placement edit does not hide the write scope of a live unit', async (t) => {
  const w = world(t);
  const live = unit('U1', { notOn: ['MACHINE-A', 7] });
  w.units([live, unit('U2', { files: live.files }), unit('U3')]);
  const fleet = w.fleet();
  writeFileSync(fleet.state, JSON.stringify({ launched: { U1: { name: 'u1', host: 'RUNNER-A' } } }));
  const io = w.io({ readLoads: async () => ({ 'RUNNER-A': load(1, { names: ['u1'] }), 'RUNNER-B': load(0) }) });

  const result = await fillPass({ fleet, queueFile: w.queueFile, io });

  assert.deepEqual(result.running, ['U1']);
  assert.deepEqual(result.launched, ['U3'], 'the unrelated unit can start but the overlapping unit cannot');
});
