import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { chooseUnits, readFleet } from '../src/machines/queue.mjs';

const runner = { id: 'RUNNER-A', host: 'runner-a.example' };
const units = Array.from({ length: 6 }, (_, i) => ({ id: `unit-${i}`, base: 'project@main' }));

for (const [name, ciJobs, settings, seats] of [
  ['leaves a seat before any CI job starts', 0, {}, 5],
  ['uses the floor when running jobs cost less', 1, { ciReserve: 3, ciSeatCost: 2 }, 3],
  ['uses the running job cost when it exceeds the floor', 2, { ciReserve: 3, ciSeatCost: 2 }, 2],
  ['keeps the floor when the per-job cost is disabled', null, { ciReserve: 2, ciSeatCost: 0 }, 4],
  ['never offers negative seats when the floor exceeds the cap', 0, { ciReserve: 7 }, 0],
]) {
  test(`CI reserve ${name}`, async () => {
    const choice = await chooseUnits({
      units, state: { launched: {} }, runners: [runner],
      loads: { [runner.id]: { running: 0, ciJobs, freeGB: 64, diskFreeGB: 1000 } },
      cap: 6, minFreeGB: 3, hasCheckout: () => true,
      commitOf: async () => 'a'.repeat(40), wantsOf: () => [], ...settings,
    });
    assert.equal(choice.picks.length, seats);
    assert.equal(choice.free[runner.id], 0);
  });
}

function fleetFile(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'agenv-ci-reserve-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'fleet.json');
  return (settings) => {
    writeFileSync(file, JSON.stringify({
      runners: [runner], runnerRoot: 'C:/runner', workspace: dir,
      agentCli: 'agent.exe', routes: { claude: 'http://127.0.0.1:9' }, ...settings,
    }));
    return readFleet(file);
  };
}

test('a machine can opt out of the fleet CI floor without disabling running job costs', async (t) => {
  const read = fleetFile(t);
  const fleet = read({ ciReserve: 3, runners: [runner, { id: 'RUNNER-B', host: 'runner-b.example', ciReserve: 0 }] });
  const { free } = await chooseUnits({
    ...fleet, units: [], state: { launched: {} },
    loads: {
      'RUNNER-A': { running: 0, ciJobs: 0, freeGB: 64, diskFreeGB: 1000 },
      'RUNNER-B': { running: 0, ciJobs: 1, freeGB: 64, diskFreeGB: 1000 },
    },
  });
  assert.deepEqual(free, { 'RUNNER-A': 3, 'RUNNER-B': 5 });
});

test('fleet and machine CI floors must be nonnegative whole numbers', (t) => {
  const read = fleetFile(t);
  for (const ciReserve of [-1, 1.5, '2', null]) {
    assert.throws(() => read({ ciReserve }), /ciReserve/);
    assert.throws(() => read({ runners: [{ ...runner, ciReserve }] }), /runner RUNNER-A: ciReserve/);
  }
});
