import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { chooseUnits, fillPass, readFleet } from '../src/machines/queue.mjs';

const runners = [
  { id: 'render', machine: 'NODE-A', host: 'a.example', gpu: true },
  { id: 'build', machine: 'NODE-B', host: 'b.example' },
  { id: 'spare', machine: 'NODE-C', host: 'c.example' },
];
const unit = { id: 'job', name: 'job', base: 'project@main' };
const loads = (running) => Object.fromEntries(runners.map(({ id }, i) => [id, {
  running: running[i], freeGB: 20, diskFreeGB: 1000, names: [],
}]));
const select = async ({ row, running, place }) => (await chooseUnits({
  units: [{ ...unit, ...row }], runners, loads: loads(running), cap: 6, minFreeGB: 3, ciSeatCost: 0, place,
  state: { launched: {} }, hasCheckout: () => true, wantsOf: () => [], commitOf: async () => 'a'.repeat(40),
})).picks.map(({ runner }) => runner);

for (const { name, row, running, place, expected } of [
  { name: 'a machineClass pin waits when its runner is full', row: { machineClass: 'node-b' }, running: [0, 6, 3], expected: [] },
  { name: 'a machineClass pin uses its runner once it has a seat', row: { machineClass: 'node-b' }, running: [0, 5, 3], expected: ['build'] },
  { name: 'a machineClass list uses a listed runner even when an unlisted runner has more seats', row: { machineClass: 'render or NODE-B' }, running: [6, 5, 0], expected: ['build'] },
  { name: 'notOn prevents a start when only the excluded runner has a seat', row: { notOn: ['NODE-A'] }, running: [0, 6, 6], expected: [] },
  { name: 'notOn removes a runner from a machineClass list', row: { machineClass: 'render or NODE-B', notOn: ['RENDER'] }, running: [0, 5, 2], expected: ['build'] },
  { name: 'notOn still applies when --place names the excluded runner', row: { notOn: ['NODE-A'] }, running: [0, 5, 6], place: { job: 'render' }, expected: [] },
  { name: '--place can override machineClass on a non-excluded runner', row: { machineClass: 'NODE-B' }, running: [0, 5, 6], place: { job: 'render' }, expected: ['render'] },
]) {
  test(name, async () => assert.deepEqual(await select({ row, running, place }), expected));
}

test('a full machineClass pin is logged once across passes and counted only for its runner', async (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'agenv-queue-placement-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const queueFile = path.join(dir, 'queue.json'), fleetFile = path.join(dir, 'fleet.json');
  mkdirSync(path.join(dir, 'project', '.git'), { recursive: true });
  writeFileSync(queueFile, JSON.stringify({ units: [{ ...unit, machineClass: 'NODE-B' }] }));
  writeFileSync(fleetFile, JSON.stringify({ runners, workspace: dir, runnerRoot: 'C:/runner', agentCli: 'agent.exe', routes: { claude: 'http://route.example' } }));
  const fleet = readFleet(fleetFile, { queueFile, home: dir });
  const io = { readLoads: async () => loads([6, 6, 6]), roster: () => ({ names: new Set(), spaces: new Set() }), doneSessions: async () => [] };

  await fillPass({ fleet, queueFile, io });
  await fillPass({ fleet, queueFile, io });

  const lines = readFileSync(fleet.log, 'utf8').split('\n').filter((line) => /\bjob\b.*machineClass.*build.*no free slot/.test(line));
  assert.equal(lines.length, 1);
  const { lastPass } = JSON.parse(readFileSync(fleet.state, 'utf8'));
  assert.equal(lastPass.waiting, 1);
  assert.deepEqual(lastPass.waitingFor, { render: 0, build: 1, spare: 0 });
});
