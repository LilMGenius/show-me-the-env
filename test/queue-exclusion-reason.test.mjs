import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chooseUnits, runnableBy } from '../src/machines/queue.mjs';

const runners = [{ id: 'build', machine: 'NODE-A' }, { id: 'spare', machine: 'NODE-B' }, { id: 'render', machine: 'NODE-C' }];
const unit = { id: 'J1', base: 'project@main' };
const load = { running: 0, freeGB: 20, diskFreeGB: 1000 };
const loads = { build: load, spare: { ...load, running: 2 }, render: { ...load, running: 2 } };
const choose = (row, overrides = {}) => chooseUnits({
  units: [{ ...unit, ...row }], runners, loads, cap: 2, minFreeGB: 3, ciSeatCost: 0,
  state: { launched: {} }, hasCheckout: () => true, wantsOf: () => [], commitOf: async () => 'a'.repeat(40), ...overrides,
});

for (const [label, row, message] of [
  ['legacy name', { notOn: ['NODE-A'] }, /notOn.*NODE-A.*reason.*release condition/],
  ['no reason', { notOn: [{ runner: 'NODE-A', until: { healthy: true } }] }, /notOn.*NODE-A.*reason/],
  ['no release', { notOn: [{ runner: 'NODE-A', reason: 'incident EX-1' }] }, /notOn.*NODE-A.*release condition/],
  ['negated machine class', { machineClass: 'any runner except NODE-A' }, /machineClass.*notOn/],
  ['negated start note', { startNow: 'NODE-A 제외' }, /startNow.*notOn/],
  ['positive list that omits another runner', { machineClass: 'spare or NODE-C' }, /machineClass.*build.*notOn/],
]) {
  test(`exclusion: warns about ${label} without starting on the excluded runner`, async () => {
    const result = await choose(row);
    assert.deepEqual(result.picks, []);
    assert.match(result.notes.join('\n'), message);
  });
}

test('a start note with an unrelated negation still permits its preferred runner', async () => {
  const result = await choose({ startNow: 'Prefer NODE-A; do not push' });
  assert.deepEqual(result.picks.map((pick) => pick.runner), ['build']);
  assert.deepEqual(result.notes, []);
});

test('an incident exclusion releases on a readable, undrained runner, including in the waiting-for count', async () => {
  const row = { notOn: [{ runner: 'node-a', reason: 'incident EX-1', until: { healthy: true } }] };
  const down = runners.map((runner) => runner.id === 'build' ? { ...runner, drain: true } : runner);
  assert.deepEqual((await choose(row, { runners: down, place: { J1: 'build' } })).picks, []);
  assert.deepEqual((await choose(row, { loads: { ...loads, build: null } })).picks, []);
  const recovered = await choose(row, { place: { J1: 'build' } });
  assert.deepEqual(recovered.picks.map((pick) => pick.runner), ['build']);
  assert.deepEqual(recovered.notes, []);
  const unitRow = { ...unit, ...row };
  assert.equal(runnableBy([unitRow], { runners, loads, units: [unitRow], running: [], wantsOf: () => [] }).build, 1);
});

test('missing-tool exclusion blocks placement until the runner reports the required skill', async () => {
  const row = { notOn: [{ runner: 'BUILD', reason: 'missing tool skill', until: { skill: 'fixture-tool' } }] };
  const blocked = await choose(row, { place: { J1: 'build' } });
  assert.deepEqual(blocked.picks, []);
  assert.match(blocked.notes.join('\n'), /WAIT.*excluded by notOn/);
  const recovered = await choose(row, { loads: { ...loads, build: { ...load, skills: new Set(['fixture-tool']) } } });
  assert.deepEqual(recovered.picks.map((pick) => pick.runner), ['build']);
});
