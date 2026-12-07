import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { chooseUnits, fillPass } from '../src/machines/queue.mjs';
import { load, unit, world } from './helpers/queue-world.mjs';

const runners = [{ id: 'build', machine: 'NODE-A' }, { id: 'spare', machine: 'NODE-B' }, { id: 'render', machine: 'NODE-C' }];
const loads = { build: load(0), spare: load(2), render: load(2) };
const choose = (row, overrides = {}) => chooseUnits({
  units: [unit('J1', row)], runners, loads, cap: 2, minFreeGB: 3, ciReserve: 0,
  state: { launched: {} }, hasCheckout: () => true, wantsOf: () => [], commitOf: async () => 'a'.repeat(40), ...overrides,
});

for (const [label, row, message] of [
  ['legacy name', { notOn: ['NODE-A'] }, /notOn.*NODE-A.*reason.*release condition/],
  ['no reason', { notOn: [{ runner: 'NODE-A', until: { healthy: true } }] }, /notOn.*NODE-A.*reason/],
  ['no release', { notOn: [{ runner: 'NODE-A', why: 'incident EX-1' }] }, /notOn.*NODE-A.*release condition/],
  ['ambiguous release', { notOn: [{ runner: 'NODE-A', why: 'incident EX-1', until: { healthy: true, skill: 'fixture-tool' } }] }, /notOn.*NODE-A.*release condition/],
  ['negated machine class', { machineClass: 'any runner except NODE-A' }, /machineClass.*notOn/],
  ['negated start note', { startNow: 'NODE-A 제외' }, /startNow.*notOn/],
  ['positive list that omits another runner', { machineClass: 'spare or NODE-C' }, /machineClass.*build.*notOn/],
]) {
  test(`exclusion warns about ${label} without starting on the excluded runner`, async () => {
    const { picks, notes } = await choose(row);
    assert.deepEqual(picks, []);
    assert.match(notes.join('\n'), message);
  });
}

test('a start note with an unrelated negation still permits its preferred runner', async () => {
  const result = await choose({ startNow: 'Prefer NODE-A; do not push' }, { loads: { ...loads, spare: load(0), build: load(1) } });
  assert.deepEqual(result.picks.map((pick) => pick.runner), ['build']);
  assert.deepEqual(result.notes, []);
});

test('an incident exclusion releases only on a readable runner that is not drained or down', async () => {
  const row = { notOn: [{ runner: 'node-a', why: 'incident EX-1', until: { healthy: true } }] };
  const place = { J1: 'build' };
  for (const flag of ['drain', 'down']) {
    assert.deepEqual((await choose(row, { place, runners: [{ ...runners[0], [flag]: true }, ...runners.slice(1)] })).picks, []);
  }
  assert.deepEqual((await choose(row, { loads: { ...loads, build: null }, place })).picks, []);
  assert.deepEqual((await choose(row, { place })).picks.map((pick) => pick.runner), ['build']);
});

test('a missing-tool exclusion blocks --place until the runner reports the skill', async () => {
  const row = { notOn: [{ runner: 'BUILD', reason: 'missing tool', until: { skill: 'fixture-tool' } }] };
  const place = { J1: 'build' };
  const blocked = await choose(row, { place });
  assert.deepEqual(blocked.picks, []);
  assert.match(blocked.notes.join('\n'), /WAIT.*excluded by notOn/);
  const recovered = await choose(row, { place, loads: { ...loads, build: load(0, { skills: new Set(['fixture-tool']) }) } });
  assert.deepEqual(recovered.picks.map((pick) => pick.runner), ['build']);
});

test('the watcher counts a recovered row for its runner even before a seat opens', async (t) => {
  const w = world(t);
  w.units([unit('U1', { machineClass: 'MACHINE-A', notOn: [{ runner: 'MACHINE-A', why: 'incident EX-1', until: { healthy: true } }] })]);
  const fleet = w.fleet(), io = w.io({ readLoads: async () => ({ 'RUNNER-A': load(6), 'RUNNER-B': load(6) }) });

  await fillPass({ fleet, queueFile: w.queueFile, io });

  const { lastPass } = JSON.parse(readFileSync(fleet.state, 'utf8'));
  assert.deepEqual(lastPass.waitingFor, { 'RUNNER-A': 1, 'RUNNER-B': 0 });
});

test('autofill requests no extra work when a recovered row can take the last free seat', async (t) => {
  const w = world(t);
  w.units([unit('U1', { notOn: [{ runner: 'MACHINE-A', why: 'missing tool', until: { skill: 'known-skill' } }] })]);
  const command = path.join(w.base, 'autofill.mjs');
  writeFileSync(command, 'console.log(\'{"candidates":[]}\');\n');
  const fleet = { ...w.fleet(), autofill: { command: [process.execPath, command] } };

  const result = await fillPass({ fleet, queueFile: w.queueFile, io: w.io(), autofill: true });

  assert.doesNotMatch(readFileSync(fleet.log, 'utf8'), /autofill/);
  assert.deepEqual(result.launched, ['U1']);
});

test('the watcher logs a legacy exclusion warning once across unchanged passes', async (t) => {
  const w = world(t);
  w.units([unit('U1', { notOn: ['MACHINE-A'] })]);
  const fleet = w.fleet(), args = { fleet, queueFile: w.queueFile, io: w.io() };

  await fillPass(args);
  await fillPass(args);

  const warnings = readFileSync(fleet.log, 'utf8').split('\n').filter((line) => /warning.*U1.*notOn/i.test(line));
  assert.equal(warnings.length, 1);
  assert.deepEqual(w.calls.started, []);
});
