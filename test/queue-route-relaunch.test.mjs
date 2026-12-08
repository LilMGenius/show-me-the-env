import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fillPass } from '../src/machines/queue.mjs';
import { load, unit, world } from './helpers/queue-world.mjs';

const sol = 'gpt-6.2-sol', grok = 'xai/grok-4.7', sonnet = 'claude-sonnet-5-5', astra = 'gpt-6.2-astra';

function ended(t, { model = sol, kind = 'engineering', endRecord, last = '', status = 'done exit 1, 1 turns, 3 s', rowModel = model } = {}) {
  const w = world(t), fleet = w.fleet();
  const ids = [sol, grok, sonnet, astra, 'claude-fable-9-2'];
  writeFileSync(fleet.models.routes, JSON.stringify({ modelDiscovery: { knownModels: { relay: { ids } } } }));
  const row = unit('U1', { kind, ...(rowModel && { model: rowModel }), ledgerEntry: 'project TODO.local.md P1', effort: 'medium' });
  w.units([row]);
  writeFileSync(fleet.state, JSON.stringify({ launched: { U1: { name: 'u1', host: 'RUNNER-A', model } } }));
  const io = w.io({ sessionStatus: async () => `u1 | ${status}`, fetchEnded: async () => ({ last, endRecord }) });
  const pass = (options = {}, probe = new Map()) => {
    const key = (id) => JSON.stringify([fleet.routes.gpt, fleet.token, id]);
    const routeReads = new Map([[key(null), { ids, status: 200 }], ...ids.map(id => [key(id), probe.get(id) ?? { model: id, status: 200 }])]);
    return fillPass({ fleet, queueFile: w.queueFile, io, routeReads, ...options });
  };
  return { ...w, fleet, row, io, pass, state: () => JSON.parse(readFileSync(fleet.state, 'utf8')), log: () => readFileSync(fleet.log, 'utf8') };
}

for (const [label, input] of [
  ['HTTP 402 with a zero CLI exit', { endRecord: { error: 'API Error: 402 Payment Required' }, status: 'done exit 0, 1 turns, 3 s' }],
  ['a single HTTP 429', { endRecord: { error: 'API Error: 429 Too Many Requests' } }],
  ['Grok quota exhaustion', { model: grok, kind: 'source-tidy', endRecord: { error: 'quota_exceeded' } }],
  ['a relay quota denial in plain text', { endRecord: { error: 'You exceeded your current quota, please check your plan and billing details.' } }],
  ['an explicit credit BLOCKED', { last: 'BLOCKED u1: insufficient credits' }],
  ['an explicit exhausted credit balance', { endRecord: { error: 'credits exhausted' } }],
  ['the wrapper giving up on a failed route', { endRecord: { continueStop: 'the model route did not answer for 20 min (HTTP timeout)' } }],
]) {
  test(`route retry: ${label} relaunches the cut unit as Sonnet high`, async t => {
    const w = ended(t, input);
    const r = await w.pass();
    assert.deepEqual(r.launched, ['U1'], w.log());
    assert.deepEqual(w.calls.started.map(s => [s.name, s.model, s.effort]), [['u1-r1', sonnet, 'high']]);
    assert.equal(w.state().cut.U1[0].why, 'the model route failed');
    assert.equal(JSON.parse(readFileSync(w.queueFile, 'utf8')).units[0].model, w.row.model);
    assert.ok(existsSync(w.fleet.models.shareFile + '.dispatch.json'), 'the overflow uses Claude admission and reservation');
  });
}

test('route retry: refresh failure holds only the cut unit; a later pass reads quota again and uses the same retry name', async t => {
  const w = ended(t, { endRecord: { error: 'API Error: 429 account=sample-account' } });
  // Do not attach the failing account to the row: the relay can pick an account for unrelated work.
  w.units([w.row, unit('U2', { model: sol })]);
  const share = w.fleet.models.shareFile;
  const good = readFileSync(share, 'utf8');
  writeFileSync(share, '{}');
  let refreshes = 0;
  w.io.refreshQuotaGuard = async () => { refreshes++; return 'fixture unavailable'; };
  assert.deepEqual((await w.pass()).launched, ['U2'], w.log());
  assert.deepEqual(w.calls.started.map(s => [s.name, s.model]), [['u2', sol]]);
  assert.equal(refreshes, 1);
  assert.match(w.log(), /launch HELD U1: .*guard refresh failed: fixture unavailable/);
  assert.equal(w.state().throttled?.[sol], undefined);
  assert.equal(w.state().retry.U1, 1);
  writeFileSync(share, good);
  w.io.readLoads = async () => ({ 'RUNNER-A': load(5, { names: ['u2'] }), 'RUNNER-B': load(6) });
  assert.deepEqual((await w.pass({ shadow: true })).picks, [{ id: 'U1', runner: 'RUNNER-A' }]);
  assert.equal(refreshes, 1, 'shadow never refreshes or reserves');
  assert.deepEqual((await w.pass()).launched, ['U1']);
  assert.deepEqual(w.calls.started.map(s => [s.name, s.model]), [['u2', sol], ['u1-r1', sonnet]]);
});

test('route retry: a last-chosen Sonnet is not retried while Sol is held; the relay must answer before returning to Sol', async t => {
  const w = ended(t, { model: sonnet, rowModel: sol, endRecord: { error: 'API Error: 429' } });
  writeFileSync(w.fleet.state, JSON.stringify({ ...w.state(), throttled: { [sol]: Date.now() } }));
  assert.deepEqual((await w.pass()).launched, [], w.log());
  assert.equal(w.state().retry.U1, 1);
  writeFileSync(w.fleet.state, JSON.stringify({ ...w.state(), throttled: {} }));
  assert.deepEqual((await w.pass({}, new Map([[sol, { status: 402, error: 'request rejected' }]]))).launched, [], w.log());
  assert.deepEqual((await w.pass()).launched, ['U1'], w.log());
  assert.deepEqual(w.calls.started.map(s => [s.name, s.model]), [['u1-r1', sol]]);
});

test('route retry: a creative Astra pin does not authorize a different model outside that pin', async t => {
  const w = ended(t, { model: astra, kind: 'creative-design', endRecord: { error: 'API Error: 429' } });
  assert.deepEqual((await w.pass()).launched, [], w.log());
  assert.match(w.log(), /launch HELD U1: .*already failed/);
  assert.equal(w.state().retry.U1, 1);
});

for (const [label, input, expected] of [
  ['DONE wins over a provider error', { last: 'DONE u1', endRecord: { error: 'API Error: 429' } }, []],
  ['an ordinary BLOCKED report is terminal', { last: 'BLOCKED u1: the 429 regression still fails' }, []],
  ['a duration of 429 seconds is not HTTP 429', { status: 'done exit 0, 10 turns, 429 s, cli estimate $0.402' }, []],
  ['a time-limit cut keeps normal retry policy', { status: 'done exit 1, time limit, 1 turns, 3 s', endRecord: { error: 'API Error: 429' } }, [['u1-r1', sol]]],
]) {
  test(`route retry: ${label}`, async t => {
    const w = ended(t, input);
    await w.pass();
    assert.deepEqual(w.calls.started.map(s => [s.name, s.model]), expected);
    if (!expected.length) assert.equal(w.state().cut, undefined);
  });
}
