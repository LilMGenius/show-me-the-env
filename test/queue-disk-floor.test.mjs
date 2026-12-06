import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { chooseUnits, fillPass, readFleet } from '../src/machines/queue.mjs';

const runner = { id: 'RUNNER-A', machine: 'MACHINE-A' };
const units = ['one', 'two', 'three'].map((id) => ({ id, base: 'project@main' }));

for (const { name, diskFreeGB, sessionReserveGB = 12, seats } of [
  { name: 'free disk above the base floor but below the next reservation', diskFreeGB: 33.4, seats: 0 },
  { name: 'free disk exactly at the next reservation', diskFreeGB: 39, seats: 1 },
  { name: 'a fractional reserve also admits an exact fit', diskFreeGB: 3.3, sessionReserveGB: 0.1, seats: 1 },
  { name: 'each pick in the same pass needs its own reservation', diskFreeGB: 51, seats: 2 },
  { name: 'unread disk', diskFreeGB: null, seats: 0 },
  { name: 'zero reserve still enforces the base floor', diskFreeGB: 2, sessionReserveGB: 0, seats: 0 },
  { name: 'zero reserve does not limit starts at the base floor', diskFreeGB: 3, sessionReserveGB: 0, seats: 3 },
]) {
  test('queue disk admission: ' + name, async () => {
    const result = await chooseUnits({
      units, state: { launched: {} }, runners: [runner], loads: { [runner.id]: { running: 2, freeGB: 20, diskFreeGB } },
      cap: 6, minFreeGB: 3, sessionReserveGB, hasCheckout: () => true, commitOf: async () => 'a'.repeat(40), wantsOf: () => [],
    });
    assert.deepEqual(result.picks.map((p) => p.unit.id), units.slice(0, seats).map((u) => u.id));
  });
}

test('the default disk reserve leaves at least ten seats at 250 GiB free', async (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'agenv-default-disk-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const queueFile = path.join(dir, 'queue.json');
  const fleetFile = path.join(dir, 'fleet.json');
  const loads = { [runner.id]: { running: 0, freeGB: 20, diskFreeGB: 250, names: [], ciJobs: 0 } };
  writeFileSync(queueFile, JSON.stringify({ units: [] }));
  writeFileSync(fleetFile, JSON.stringify({ runners: [{ ...runner, host: 'runner-a.example' }], cap: 10, minFreeGB: 3,
    runnerRoot: 'C:/runner', workspace: dir, agentCli: 'agent.exe', routes: { claude: 'http://127.0.0.1:9' } }));
  const fleet = readFleet(fleetFile, { queueFile, home: dir });

  const result = await fillPass({ fleet, queueFile, io: {
    readLoads: async () => loads,
    roster: () => ({ names: new Set(), spaces: new Set() }),
    doneSessions: async () => [],
  } });

  assert.equal(result.free[runner.id], 10);
});

test('a pass uses fleet, runner and register reservations and logs each disk reduction once', async (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'agenv-disk-floor-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const [queueFile, fleetFile, register] = ['queue.json', 'fleet.json', 'register.json'].map((name) => path.join(dir, name));
  const runners = [
    { ...runner, host: 'runner-a.example' },
    { id: 'RUNNER-B', host: 'runner-b.example', sessionReserveGB: 6 },
    { id: 'RUNNER-C', host: 'runner-c.example', sessionReserveGB: 20 },
  ];
  writeFileSync(queueFile, JSON.stringify({ units: [] }));
  writeFileSync(register, JSON.stringify({ machines: [{ host: 'RUNNER-C', sessionReserveGB: 0 }] }));
  writeFileSync(fleetFile, JSON.stringify({ runners, register, sessionReserveGB: 12,
    runnerRoot: 'C:/runner', workspace: dir, agentCli: 'agent.exe', routes: { claude: 'http://127.0.0.1:9' } }));
  const fleet = readFleet(fleetFile, { queueFile, home: dir });
  const load = { running: 2, freeGB: 20, diskFreeGB: 33.4, names: [], ciJobs: 0 };
  const io = {
    readLoads: async () => Object.fromEntries(runners.map((r) => [r.id, load])),
    roster: () => ({ names: new Set(), spaces: new Set() }),
    doneSessions: async () => [],
  };

  const result = await fillPass({ fleet, queueFile, io });

  assert.deepEqual(result.free, { 'RUNNER-A': 0, 'RUNNER-B': 3, 'RUNNER-C': 4 });
  const log = readFileSync(fleet.log, 'utf8');
  assert.equal((log.match(/disk floor:/g) ?? []).length, 2);
  assert.match(log, /RUNNER-A [^|\n]+disk floor: 33\.4 GB free, 0 new seats/);
  assert.match(log, /RUNNER-B [^|\n]+disk floor: 33\.4 GB free, 3 new seats/);
});
