import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { chooseUnits, fillPass, readFleet } from '../src/machines/queue.mjs';

const runner = { id: 'RUNNER-A', host: 'runner-a.example' };
const units = ['one', 'two', 'three'].map((id) => ({ id, base: 'project@main' }));

for (const { name, freeGB, reserve, seats } of [
  { name: 'default leaves a runner with 4 GiB free alone', freeGB: 4, seats: 0 },
  { name: 'one exact reservation leaves only one pick in the pass', freeGB: 4, reserve: 1, seats: 1 },
  { name: 'fractional reservation admits an exact fit', freeGB: 3.3, reserve: 0.1, seats: 3 },
  { name: 'a reading just below the next reservation cannot start it', freeGB: 3.299, reserve: 0.1, seats: 2 },
  { name: 'floor with no headroom', freeGB: 3, reserve: 1, seats: 0 },
  { name: 'zero reserve keeps the base floor', freeGB: 2.9, reserve: 0, seats: 0 },
  { name: 'zero reserve does not limit starts at the base floor', freeGB: 3, reserve: 0, seats: 3 },
  { name: 'unread memory cannot admit any sessions even with no reserve', freeGB: null, reserve: 0, seats: 0 },
]) {
  test('queue memory admission: ' + name, async () => {
    const result = await chooseUnits({
      units, state: { launched: {} }, runners: [runner], loads: { [runner.id]: { running: 2, freeGB, diskFreeGB: 1000 } },
      cap: 6, minFreeGB: 3, sessionReserveMemGB: reserve, hasCheckout: () => true, commitOf: async () => 'a'.repeat(40), wantsOf: () => [],
    });
    assert.deepEqual(result.picks.map((p) => p.unit.id), units.slice(0, seats).map((u) => u.id));
  });
}

test('a watch pass uses memory-limited seats for autofill and logs the limit', async (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'agenv-memory-reserve-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const [queueFile, fleetFile, register, source, request] = ['queue.json', 'fleet.json', 'register.json', 'autofill.mjs', 'request.json'].map((name) => path.join(dir, name));
  const runners = [runner, { id: 'RUNNER-B', host: 'runner-b.example', sessionReserveMemGB: 0.5 }, { id: 'RUNNER-C', host: 'runner-c.example', sessionReserveMemGB: 4 }];
  writeFileSync(queueFile, JSON.stringify({ units: [] }));
  writeFileSync(register, JSON.stringify({ machines: [{ host: 'RUNNER-C', sessionReserveMemGB: 0 }] }));
  writeFileSync(source, `import fs from 'node:fs'; fs.writeFileSync(process.argv[2], fs.readFileSync(0)); console.log('{"candidates":[]}');`);
  const settings = { runners, register, ciSeatCost: 0, sessionReserveMemGB: 1, runnerRoot: 'C:/runner', workspace: dir,
    agentCli: 'agent.exe', routes: { claude: 'http://127.0.0.1:9' }, autofill: { command: ['node', source, request] } };
  writeFileSync(fleetFile, JSON.stringify(settings));
  const fleet = readFleet(fleetFile, { queueFile, home: dir });
  const load = { running: 2, freeGB: 4, diskFreeGB: 1000, names: [], ciJobs: 0 };
  const io = {
    readLoads: async () => Object.fromEntries(runners.map((r) => [r.id, load])),
    roster: () => ({ names: new Set(), spaces: new Set() }),
    doneSessions: async () => [],
  };

  const result = await fillPass({ fleet, queueFile, io, autofill: true });

  assert.deepEqual(result.free, { 'RUNNER-A': 1, 'RUNNER-B': 2, 'RUNNER-C': 4 });
  assert.equal(JSON.parse(readFileSync(request, 'utf8')).freeSeats, 7);
  const log = readFileSync(fleet.log, 'utf8');
  assert.equal((log.match(/memory reserve:/g) ?? []).length, 2);
  assert.match(log, /RUNNER-A [^|\n]+memory reserve: 1 new seat\b/);
  assert.match(log, /RUNNER-B [^|\n]+memory reserve: 2 new seats\b/);

  for (const value of [-1, '2', null]) {
    writeFileSync(fleetFile, JSON.stringify({ ...settings, sessionReserveMemGB: value }));
    assert.throws(() => readFleet(fleetFile, { queueFile, home: dir }), /sessionReserveMemGB/);
  }
  writeFileSync(fleetFile, JSON.stringify({ ...settings, runners: [{ ...runner, sessionReserveMemGB: -1 }] }));
  assert.throws(() => readFleet(fleetFile, { queueFile, home: dir }), /sessionReserveMemGB/);
});
