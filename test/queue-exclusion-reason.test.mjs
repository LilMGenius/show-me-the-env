import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { test } from 'node:test';
import { chooseUnits, fillPass } from '../src/machines/queue.mjs';
import { load, RUNNERS, unit, world } from './helpers/queue-world.mjs';

const [build, render] = RUNNERS;
const spare = { id: 'RUNNER-C', machine: 'MACHINE-C', host: 'runner-c.example', ciReserve: 0 };
const runners = [...RUNNERS, spare];
const runnerCounts = (first, second, third) => ({ [build.id]: first, [render.id]: second, [spare.id]: third });
const exclusion = (until) => ({ machine: 'machine-a', why: 'incident-example', until });

function watcher(t, row) {
  const w = world(t);
  const settings = { ...JSON.parse(readFileSync(w.fleetFile, 'utf8')), runners };
  const configure = (changes = {}) => writeFileSync(w.fleetFile, JSON.stringify({ ...settings, ...changes }));
  const pass = (freeOn = []) => fillPass({ fleet: w.fleet(), queueFile: w.queueFile, home: w.home, io: w.io({
    readLoads: async () => Object.fromEntries(runners.map(({ id }) => [id, load(freeOn.includes(id) ? 5 : 6)])),
  }) });
  configure();
  w.units([unit('JOB', row)]);
  return {
    ...w, configure, pass,
    warnings: () => readFileSync(w.fleet().log, 'utf8').split('\n').filter((line) => line.includes('launch WARN JOB:')),
    waitingFor: () => JSON.parse(readFileSync(w.fleet().state, 'utf8')).lastPass.waitingFor,
  };
}

for (const { name, row, reasons } of [
  { name: 'a legacy notOn with neither field', row: { notOn: ['MACHINE-A'] }, reasons: [/notOn.*\bwhy\b.*\buntil\b/] },
  { name: 'a machineClass list omitting one runner', row: { machineClass: 'machine-a or RUNNER-B' }, reasons: [/machineClass.*RUNNER-C/] },
  { name: 'an English prose exclusion', row: { startNow: 'any runner, not on machine-a' }, reasons: [/startNow.*RUNNER-A/] },
  { name: 'a Korean prose exclusion', row: { startNow: 'MACHINE-B 제외' }, reasons: [/startNow.*RUNNER-B/] },
  { name: 'several exclusion defects on one row', row: {
    notOn: [{ machine: 'MACHINE-C', why: 'needs a build tool' }, { machine: 'MACHINE-B', until: '2099-01-01' }], startNow: 'not MACHINE-A',
  }, reasons: [/notOn.*MACHINE-C.*until/, /notOn.*MACHINE-B.*why/, /startNow.*RUNNER-A/] },
]) {
  test(`${name} warns once across consecutive passes`, async (t) => {
    const w = watcher(t, row);
    await w.pass();
    await w.pass();

    const lines = w.warnings();
    assert.equal(lines.length, 1, lines.join('\n'));
    for (const reason of reasons) assert.match(lines[0], reason);
  });
}

test('a single pin and near-matches in a start note do not warn', async (t) => {
  const w = watcher(t, { machineClass: 'MACHINE-A', startNow: 'not MACHINE-C.example; MACHINE-B-extra 제외' });
  await w.pass();

  assert.deepEqual(w.warnings(), []);
  assert.deepEqual(w.waitingFor(), runnerCounts(1, 0, 0));
});

test('a legacy notOn still excludes its runner', async (t) => {
  const w = watcher(t, { notOn: ['MACHINE-A'] });
  await w.pass();

  assert.deepEqual(w.waitingFor(), runnerCounts(0, 1, 1));
});

test('a negated name in a start note neither prefers nor excludes a runner', async (t) => {
  const w = watcher(t, { startNow: 'not MACHINE-B' });
  await w.pass();

  assert.deepEqual(w.waitingFor(), runnerCounts(1, 1, 1));
});

for (const { name, until, expected, warning } of [
  { name: 'releases an exclusion at its timestamp', until: '2026-12-07T09:00:00+09:00', expected: [build.id] },
  { name: 'preserves an exclusion before its date', until: '2026-12-08', expected: [] },
  { name: 'preserves an exclusion with an invalid calendar date', until: '2026-11-31', expected: [], warning: /valid until/ },
  { name: 'preserves an exclusion naming an unknown drain', until: 'drain:unknown', expected: [], warning: /configured drain/ },
]) {
  test(`--place ${name}`, async () => {
    const { picks, notes } = await chooseUnits({
      units: [unit('JOB', { notOn: [exclusion(until)] })], state: { launched: {} },
      runners, loads: { [build.id]: load(0) }, cap: 6, minFreeGB: 3,
      exclusions: { now: Date.parse('2026-12-07T00:00:00Z') }, place: { JOB: build.id },
      hasCheckout: () => true, wantsOf: () => [], commitOf: async () => 'a'.repeat(40),
    });

    assert.deepEqual(picks.map(({ runner }) => runner), expected);
    const warnings = notes.filter((line) => line.startsWith('launch WARN '));
    if (warning) assert.match(warnings.join('\n'), warning);
    else assert.deepEqual(warnings, []);
  });
}

for (const { name, until, active, cleared, waiting } of [
  { name: 'removing an incident flag', until: 'incident-example', active: { incidents: { 'incident-example': true } },
    cleared: { incidents: {} }, waiting: runnerCounts(0, 1, 1) },
  { name: 'setting an incident flag to false', until: 'incident-example', active: { incidents: { 'incident-example': true } },
    cleared: { incidents: { 'incident-example': false } }, waiting: runnerCounts(0, 1, 1) },
  { name: 'clearing a drain on another runner', until: 'drain:machine-b', active: { runners: [build, { ...render, drain: true }, spare] },
    cleared: {}, waiting: runnerCounts(0, 0, 1) },
]) {
  test(`${name} lets the next pass launch without editing the queue`, async (t) => {
    const w = watcher(t, { notOn: [exclusion(until)] });
    const original = readFileSync(w.queueFile, 'utf8');
    w.configure(active);
    assert.deepEqual((await w.pass([build.id])).launched, []);
    assert.deepEqual(w.waitingFor(), waiting);

    w.configure(cleared);
    assert.deepEqual((await w.pass([build.id])).launched, ['JOB']);
    assert.deepEqual(w.calls.started.map(({ runner }) => runner), [build.id]);
    assert.equal(readFileSync(w.queueFile, 'utf8'), original);
    assert.deepEqual(w.warnings(), []);
  });
}

test('an exclusion object without a machine is a row fault, not a pass fault', async (t) => {
  const w = watcher(t, {});
  w.units([unit('BAD', { notOn: [{ why: 'incident-example', until: 'incident-example' }] }), unit('GOOD')]);
  const result = await w.pass([build.id]);

  assert.deepEqual(result.launched, ['GOOD']);
  assert.match(readFileSync(w.fleet().alertFile, 'utf8'), /^- Queue wait BAD .*notOn must be an array/m);
});
