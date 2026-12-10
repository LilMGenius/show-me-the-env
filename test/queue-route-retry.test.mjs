import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { test } from 'node:test';
import { fillPass } from '../src/machines/queue.mjs';
import { unit, world } from './helpers/queue-world.mjs';

const sol = 'gpt-6.2-sol', grok = 'xai/grok-4.7', sonnet = 'claude-sonnet-5-5';
const cutStatus = 'done exit 1, 1 turns, 3 s';

function scenario(t, {
  model = sol, status = cutStatus, error, continueStop, last = '', row = {}, state = {}, claudeIds = [sonnet],
} = {}) {
  const w = world(t), fleet = w.fleet();
  w.units([unit('U1', { model, effort: 'xhigh', ...row })]);
  writeFileSync(fleet.state, JSON.stringify({ launched: { U1: { name: 'u1', host: 'RUNNER-A', model } }, ...state }));
  const io = w.io({
    sessionStatus: async () => 'u1 | ' + status,
    fetchEnded: async () => ({ last, endRecord: { error, continueStop } }),
  });
  const observationKey = (base, probe = null) => JSON.stringify([base, fleet.token, probe]);
  const relayIds = [sol, 'grok-4.7', 'gpt-6.2-astra'];
  const routeReads = new Map([
    [observationKey(fleet.routes.gpt), { ids: relayIds, status: 200 }],
    [observationKey(fleet.routes.gpt, sol), { model: sol, status: 200 }],
    [observationKey(fleet.routes.gpt, 'gpt-6.2-astra'), { model: 'gpt-6.2-astra', status: 200 }],
    [observationKey(fleet.routes.claude), { ids: claudeIds, status: 200 }],
  ]);
  const run = () => fillPass({ fleet, queueFile: w.queueFile, io, routeReads });
  const readState = () => JSON.parse(readFileSync(fleet.state, 'utf8'));
  const starts = () => w.calls.started.map(({ name, model, effort }) => [name, model, effort]);
  return { run, readState, starts, fleet };
}

for (const [model, status, evidence] of [
  [sol, 'done exit 0, 1 turns, 3 s', { error: 'API Error: 402 Payment Required' }],
  [sol, cutStatus, { error: 'API Error 429 account=relay-a', row: { account: 'relay-a' } }],
  [grok, cutStatus, { error: 'API Error: quota_exceeded' }],
  [grok, cutStatus, { error: 'API Error: insufficient credits' }],
  [sol, cutStatus, { continueStop: 'the model route did not answer for 10 min (ECONNREFUSED)' }],
]) {
  test('a relay cut retries on Sonnet high: ' + (evidence.error ?? evidence.continueStop), async t => {
    const s = scenario(t, { model, status, ...evidence });
    await s.run();
    assert.deepEqual(s.starts(), [['u1-r1', sonnet, 'high']]);
  });
}

test('a Claude route cut retries on a permitted relay model', async t => {
  const s = scenario(t, { model: 'claude-fable-9-2', error: 'API Error: 429', row: { kind: 'creative-design' } });
  await s.run();
  assert.deepEqual(s.starts(), [['u1-r1', 'gpt-6.2-astra', 'xhigh']]);
});

for (const [name, options] of [
  ['Sonnet is not on the Claude route', { claudeIds: ['claude-sonnet-9-9', 'claude-opus-9-9'] }],
  ['Sonnet is cooling down', { state: { throttled: { sonnet: Date.now() } } }],
]) {
  test('a relay cut does not bounce back when ' + name, async t => {
    const s = scenario(t, { error: 'API Error: 429', ...options });
    await s.run();
    assert.deepEqual(s.starts(), []);
  });
}

test('a retry waits for a new quota observation and stays on the alternate route across passes', async t => {
  const s = scenario(t, { error: 'API Error: 429' });
  const share = s.fleet.models.shareFile, fresh = readFileSync(share, 'utf8'), stale = JSON.parse(fresh);
  stale.hist.at(-1).at = '2020-01-01T00:00:00.000Z';
  writeFileSync(share, JSON.stringify(stale));
  await s.run();
  assert.deepEqual(s.starts(), []);
  assert.equal(s.readState().retry.U1, 1);

  writeFileSync(share, fresh);
  await s.run();
  assert.deepEqual(s.starts(), [['u1-r1', sonnet, 'high']]);
});

test('a time-limit cut does not change routes because of a last API error', async t => {
  const s = scenario(t, { status: 'done exit , time limit, 2 turns, 30 s', error: 'API Error: 429' });
  await s.run();
  assert.deepEqual(s.starts(), [['u1-r1', sol, 'xhigh']]);
});

test('a terminal BLOCKED result is not turned into an automatic route retry', async t => {
  const s = scenario(t, { last: 'BLOCKED u1: waiting for an operator', error: 'API Error: 429' });
  await s.run();
  assert.equal(s.readState().launched.U1.last, 'BLOCKED u1: waiting for an operator');
  assert.deepEqual(s.starts(), []);
});

test('a progress note mentioning 429 tests is not evidence of a route cut', async t => {
  const s = scenario(t, { last: 'Wrote 429 and quota handling tests' });
  await s.run();
  assert.deepEqual(s.starts(), [['u1-r1', sol, 'xhigh']]);
});
