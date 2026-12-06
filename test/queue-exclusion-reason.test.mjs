import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { chooseUnits, fillPass, readFleet } from '../src/machines/queue.mjs';

const runners = [
  { id: 'build', machine: 'NODE-A', host: 'a.example' },
  { id: 'render', machine: 'NODE-B', host: 'b.example' },
  { id: 'spare', machine: 'NODE-C', host: 'c.example' },
];

function watcher(t, row, settings = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'agenv-exclusion-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const queueFile = path.join(dir, 'queue.json'), fleetFile = path.join(dir, 'fleet.json');
  mkdirSync(path.join(dir, 'project', '.git'), { recursive: true });
  writeFileSync(queueFile, JSON.stringify({ units: [{ id: 'job', name: 'job', base: 'project@main', ...row }] }));
  const configure = (changes = {}) => writeFileSync(fleetFile, JSON.stringify({
    runners, workspace: dir, runnerRoot: 'C:/runner', agentCli: 'agent.exe', routes: { claude: 'http://route.example' }, ...settings, ...changes,
  }));
  configure();
  const io = {
    readLoads: async () => Object.fromEntries(runners.map(({ id }) => [id, {
      running: 6, freeGB: 20, diskFreeGB: 1000, ciJobs: 0, names: [],
    }])),
    roster: () => ({ names: new Set(), spaces: new Set() }),
    doneSessions: async () => [],
  };
  const fleet = () => readFleet(fleetFile, { queueFile, home: dir });
  return {
    configure,
    pass: (args = {}) => fillPass({ fleet: fleet(), queueFile, io, ...args }),
    warnings: () => readFileSync(fleet().log, 'utf8').split('\n').filter((line) => line.includes('launch WARN job:')),
    waitingFor: () => JSON.parse(readFileSync(fleet().state, 'utf8')).lastPass.waitingFor,
  };
}

for (const { name, row, reasons } of [
  { name: 'an unreasoned legacy notOn', row: { notOn: ['NODE-A'] }, reasons: [/notOn.*\bwhy\b.*\buntil\b/] },
  { name: 'a disguised machineClass exclusion', row: { machineClass: 'node-a or RENDER' }, reasons: [/machineClass.*spare/] },
  { name: 'an English prose exclusion', row: { startNow: 'any runner, not node-a' }, reasons: [/startNow.*build/] },
  { name: 'a Korean prose exclusion', row: { startNow: 'NODE-B 제외' }, reasons: [/startNow.*render/] },
  { name: 'several exclusion defects on one row', row: { notOn: [{ machine: 'NODE-C', why: 'needs a build tool' }, { machine: 'NODE-B', until: '2099-01-01T00:00:00Z' }], startNow: 'not NODE-A' }, reasons: [/notOn.*NODE-C.*until/, /notOn.*NODE-B.*why/, /startNow.*build/] },
]) {
  test(`${name} produces one warning across repeated watcher passes`, async (t) => {
    const w = watcher(t, row);
    await w.pass();
    await w.pass();
    const lines = w.warnings();
    assert.equal(lines.length, 1, lines.join('\n'));
    for (const reason of reasons) assert.match(lines[0], reason);
  });
}

test('a single pin and a longer hostname in prose do not warn', async (t) => {
  const w = watcher(t, { machineClass: 'NODE-A', startNow: 'not NODE-C.example; NODE-B-extra 제외' });
  await w.pass();
  assert.deepEqual(w.warnings(), []);
});

test('a legacy notOn still excludes its runner', async (t) => {
  const w = watcher(t, { notOn: ['NODE-A'] });
  await w.pass();
  assert.deepEqual(w.waitingFor(), { build: 0, render: 1, spare: 1 });
});

for (const { name, until, expected } of [
  { name: 'a past time releases', until: '2000-01-01T00:00:00Z', expected: ['build'] },
  { name: 'a future time preserves', until: '2099-01-01T00:00:00Z', expected: [] },
]) {
  test(`${name} a reasoned exclusion even when using --place`, async () => {
    const { picks } = await chooseUnits({
      units: [{ id: 'job', base: 'project@main', notOn: [{ machine: 'node-a', why: 'incident-example', until }] }],
      state: { launched: {} }, runners, loads: { build: { running: 0, freeGB: 20, diskFreeGB: 1000 } },
      cap: 6, minFreeGB: 3, exclusions: { now: Date.parse('2026-12-07T00:00:00Z') },
      place: { job: 'build' }, hasCheckout: () => true, wantsOf: () => [], commitOf: async () => 'a'.repeat(40),
    });
    assert.deepEqual(picks.map(({ runner }) => runner), expected);
  });
}

test('clearing a fleet incident releases the exclusion without editing the queue row', async (t) => {
  const w = watcher(t, { notOn: [{ machine: 'build', why: 'incident-example', until: 'incident-example' }] }, { incidents: { 'incident-example': true } });
  await w.pass();
  assert.deepEqual(w.waitingFor(), { build: 0, render: 1, spare: 1 });

  w.configure({ incidents: {} });
  await w.pass();
  assert.deepEqual(w.waitingFor(), { build: 1, render: 1, spare: 1 });
  assert.deepEqual(w.warnings(), []);
});

test('clearing a named fleet drain releases the exclusion on the next pass', async (t) => {
  const w = watcher(t, { notOn: [{ machine: 'build', why: 'incident-example', until: 'drain:NODE-B' }] }, {
    runners: runners.map((r) => r.id === 'render' ? { ...r, drain: true } : r),
  });
  await w.pass();
  assert.deepEqual(w.waitingFor(), { build: 0, render: 0, spare: 1 });

  w.configure({ runners });
  await w.pass();
  assert.deepEqual(w.waitingFor(), { build: 1, render: 1, spare: 1 });
});
