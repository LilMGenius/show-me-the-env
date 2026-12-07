import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import { test } from 'node:test';
import { pass } from '../scripts/quota-guard.mjs';
import { claudeAdmission } from '../src/machines/claude-budget.mjs';
import { pick } from '../src/machines/model-pick.mjs';
import { fillPass } from '../src/machines/queue.mjs';
import { captureRows, capturedAt, seat } from './fixtures/cpa-0847.mjs';
import { unit, world } from './helpers/queue-world.mjs';

const minute = 60_000;
const fable = 'claude-fable-9-2', sol = 'gpt-6.2-sol';
const creative = unit('Creative', { kind: 'creative-design' });
const ordinary = unit('Ordinary', { kind: 'engineering' });
const seen = (fleet) => new Map([[JSON.stringify([fleet.routes.gpt, fleet.token, null]), { ids: [sol, fable], status: 200 }]]);

test('the picker quotes Claude at the placement time, not the caller’s wall clock', t => {
  const { models } = world(t).fleet();
  const { state } = pass({ rows: captureRows(), now: new Date(capturedAt), servesFable: () => true });
  writeFileSync(models.shareFile, JSON.stringify(state));
  const result = pick(creative, models, {
    now: capturedAt, admission: (model, now = capturedAt + 31 * minute) => claudeAdmission({ shareFile: models.shareFile, model, now, minutes: creative.minutes, pacing: false }),
  });
  assert.deepEqual([result.model, result.held], [fable, false]);
});

test('08:47 shadow placement: a measured weekly burn holds Fable and yields its runner slot to ordinary work', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: capturedAt });
  const w = world(t), fleet = w.fleet();
  fleet.models.claudePacing = false;
  w.units([creative, ordinary]);
  const rows = captureRows(), b = rows[seat('b')], reset = Date.parse(b.resetAt);
  // Only a and b can serve Fable in the replay. Positive-balance a is still all-blocked in the counterfactual.
  const read = (entries, now, state) => pass({ rows: entries, state, now: new Date(now), servesFable: (id) => [seat('a'), seat('b')].includes(id) }).state;
  const positiveBlocked = { ...rows, [seat('a')]: { ...rows[seat('a')], weekly: 80 } };
  const earlier = read({ ...positiveBlocked, [seat('b')]: { ...b, weekly: 18 } }, capturedAt - 30 * minute);
  const beforeReset = JSON.stringify(read(rows, reset - minute));
  const recovered = { ...rows, [seat('b')]: { ...b, weekly: 100, resetAt: '2026-12-17T12:59:00Z' } };

  for (const [label, at, telemetry, id, model] of [
    ['exact capture, no earlier rate', capturedAt, JSON.stringify(read(rows, capturedAt)), 'Creative', fable],
    ['8 points at 20 points/hour, 24 minutes to empty', capturedAt, JSON.stringify(read(positiveBlocked, capturedAt, earlier)), 'Ordinary', sol],
    ['unreadable latest telemetry', capturedAt, '{', 'Ordinary', sol],
    ['before the scheduled reset', reset - minute, beforeReset, 'Creative', fable],
    ['reset time without a new observation', reset, beforeReset, 'Ordinary', sol],
    ['post-reset capacity observed', reset, JSON.stringify(read(recovered, reset)), 'Creative', fable],
  ]) {
    t.mock.timers.setTime(at);
    writeFileSync(fleet.models.shareFile, telemetry);
    const lines = [];
    const result = await fillPass({ fleet, queueFile: w.queueFile, io: w.io(), shadow: true, routeReads: seen(fleet), onLine: (line) => lines.push(line) });
    assert.deepEqual(result.picks, [{ id, runner: 'RUNNER-A' }], label);
    assert.ok(lines.some((line) => line.includes(`pick ${id} -> ${model} high`)), lines.join('\n'));
    if (id === 'Ordinary') assert.ok(lines.some((line) => line.includes('launch HELD Creative:')), lines.join('\n'));
  }
  assert.deepEqual(w.calls.started, []);
  assert.equal(existsSync(fleet.models.shareFile + '.dispatch.json'), false);
});

test('dispatch rechecks the guard after planning and holds if its latest file is unreadable', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: capturedAt });
  const w = world(t), fleet = w.fleet();
  fleet.models.claudePacing = false;
  w.units([creative]);
  const { state } = pass({ rows: captureRows(), now: new Date(capturedAt), servesFable: () => true });
  writeFileSync(fleet.models.shareFile, JSON.stringify(state));
  const io = w.io();
  const gather = io.gatherInputs;
  io.gatherInputs = async (...args) => { writeFileSync(fleet.models.shareFile, '{'); return gather(...args); };

  const result = await fillPass({ fleet, queueFile: w.queueFile, io, routeReads: seen(fleet) });
  assert.deepEqual(result.picks, [{ id: 'Creative', runner: 'RUNNER-A' }]);
  assert.deepEqual(result.launched, []);
  assert.deepEqual(w.calls.started, []);
});
