import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { chooseUnits, fillPass, readFleet } from '../src/machines/queue.mjs';
import { parseLoad } from '../src/machines/session.mjs';

const runner = { id: 'RUNNER-A', machine: 'MACHINE-A' };
const units = Array.from({ length: 6 }, (_, i) => ({ id: 'unit-' + i, base: 'project@main' }));
const choose = (load, options = {}) => chooseUnits({
  units, state: { launched: {} }, runners: [runner], loads: { [runner.id]: { running: 0, freeGB: 20, diskFreeGB: 1000, ...load } },
  cap: 6, minFreeGB: 3, hasCheckout: () => true, commitOf: async () => 'a'.repeat(40), wantsOf: () => [], ...options,
});

test('two CI jobs reserve two seats on their runner, while an idle CI runner gets the full cap', async () => {
  const idle = await choose({ ciJobs: 0 });
  assert.equal(idle.picks.length, 6);
  const busy = await choose({ ciJobs: 2 });
  assert.equal(busy.picks.length, 4, 'two running CI jobs must leave four of six seats for sessions');
});

for (const { name, load, options, seats } of [
  { name: 'per-runner cap, configured cost and live sessions', load: { ciJobs: 2, running: 1 }, options: { runners: [{ ...runner, cap: 8 }], ciSeatCost: 2 }, seats: 3 },
  { name: 'CLI cap override before CI reservation', load: { ciJobs: 2 }, options: { capOverride: 4 }, seats: 2 },
  { name: 'reservation above the cap', load: { ciJobs: 7 }, seats: 0 },
  { name: 'existing sessions above the adjusted cap', load: { ciJobs: 2, running: 5 }, seats: 0 },
  { name: 'runner memory below its floor', load: { ciJobs: 1, freeGB: 5 }, options: { runners: [{ ...runner, minFreeGB: 6 }] }, seats: 0 },
  { name: 'failed CI read', load: { ciJobs: null }, seats: 0 },
  { name: 'reservation disabled', load: { ciJobs: 2 }, options: { ciSeatCost: 0 }, seats: 6 },
]) {
  test('CI capacity: ' + name, async () => {
    const choice = await choose(load, options);
    assert.equal(choice.picks.length, seats);
    assert.equal(choice.free[runner.id], 0);
  });
}

function fleetFixture(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'agenv-ci-cap-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const queueFile = path.join(dir, 'queue.json');
  const fleetFile = path.join(dir, 'fleet.json');
  const settings = {
    runners: [{ ...runner, host: 'runner-a.example', ciWsl: 'ci-linux' }, { id: 'RUNNER-B', host: 'runner-b.example' }],
    runnerRoot: 'C:/runner', workspace: dir, agentCli: 'agent.exe', routes: { claude: 'http://127.0.0.1:9' },
  };
  const fleetOf = (overrides = {}) => {
    writeFileSync(fleetFile, JSON.stringify({ ...settings, ...overrides }));
    return readFleet(fleetFile, { queueFile, home: dir });
  };
  return { dir, queueFile, settings, fleetOf };
}

test('fleet settings reject invalid CI seat costs and WSL distribution names', (t) => {
  const { fleetOf, settings } = fleetFixture(t);
  for (const value of [-1, 1.5, '2', null]) assert.throws(() => fleetOf({ ciSeatCost: value }), /ciSeatCost/);
  assert.throws(() => fleetOf({ runners: [{ ...settings.runners[0], ciWsl: 'ci;linux' }] }), /ciWsl/);
  assert.equal(fleetOf().runners[0].ciWsl, 'ci-linux');
});

test('watch pass uses CI-adjusted seats for replenishment, keeps live sessions, and logs the reduction once', async (t) => {
  const { dir, queueFile, fleetOf } = fleetFixture(t);
  const source = path.join(dir, 'autofill.mjs');
  const request = path.join(dir, 'request.json');
  writeFileSync(source, `import fs from 'node:fs'; fs.writeFileSync(process.argv[2], fs.readFileSync(0)); console.log('{"candidates":[]}');`);
  const fleet = fleetOf({ ciSeatCost: 2, autofill: { command: ['node', source, request] } });
  const running = { name: 'existing', host: runner.id, model: 'opus' };
  writeFileSync(queueFile, JSON.stringify({ units: [] }));
  writeFileSync(fleet.state, JSON.stringify({ launched: { active: running } }));
  const io = {
    readLoads: async () => ({ [runner.id]: parseLoad('1 20 existing\nDISK 1073741824000\nCI 2\n'), 'RUNNER-B': parseLoad('0 20\nDISK 1073741824000\nCI 0\n') }),
    roster: () => ({ names: new Set(), spaces: new Set() }),
    doneSessions: async () => [],
  };
  const result = await fillPass({ fleet, queueFile, io, autofill: true });
  assert.deepEqual(result.free, { [runner.id]: 1, 'RUNNER-B': 6 });
  assert.equal(JSON.parse(readFileSync(request, 'utf8')).freeSeats, 7);
  assert.deepEqual(result.running, ['active']);
  assert.deepEqual(JSON.parse(readFileSync(fleet.state, 'utf8')).launched.active, running);
  const reductions = readFileSync(fleet.log, 'utf8').split(/\r?\n/).filter((line) => line.includes('CI jobs'));
  assert.equal(reductions.length, 1);
  assert.match(reductions[0], /RUNNER-A 1\/2 sessions.*CI jobs 2: cap 6 -> 2 \| RUNNER-B 0\/6 sessions/);
});
