import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { watchQueue } from '../src/machines/queue.mjs';
import { load, unit, world } from './helpers/queue-world.mjs';

const tip = 'c'.repeat(40);

function setup(t, { cut = false, verdict = 'Verdict: landed on main\n', runnerVerdict, preserved = 'carry', live = false, transcript = false } = {}) {
  const w = world(t), fleet = w.fleet(), name = cut ? 'u1-r2' : 'u1';
  const folder = path.join(w.base, 'runner', 'sessions', name);
  mkdirSync(folder, { recursive: true });
  if (runnerVerdict) writeFileSync(path.join(folder, 'VERDICT.md'), runnerVerdict);
  if (transcript) writeFileSync(path.join(folder, 'transcript.jsonl'), '{"type":"user","message":{"content":"Keep this uncollected request."}}\n');
  const result = path.join(fleet.resultsDir, name);
  mkdirSync(result, { recursive: true });
  if (verdict) writeFileSync(path.join(result, 'VERDICT.md'), verdict);
  const launch = { name, host: 'RUNNER-A', ended: '2026-12-08 11:00:00', tip };
  const state = cut ? { launched: {}, cut: { U1: [launch] }, skip: ['U1'] } : { launched: { U1: launch } };
  writeFileSync(fleet.state, JSON.stringify(state));
  w.units([unit('U1')]);
  const requests = [];
  const io = w.io({
    readLoads: async () => ({ 'RUNNER-A': load(5, { names: live ? [name] : [] }), 'RUNNER-B': load(6) }),
    gitResult: async (_dir, args) => {
      const ref = preserved === 'carry' ? `refs/agenv/carry/${name}` : preserved === 'rescue' ? `refs/rescue/${name}` : null;
      return args.at(-1) === `${ref}^{commit}` ? { ok: true, out: tip + '\n' } : { ok: false, out: '' };
    },
    ...(runnerVerdict && { runnerVerdict: async () => ({ verdict: readFileSync(path.join(folder, 'VERDICT.md'), 'utf8') }) }),
    scrubSession: async (_fleet, runner, request) => {
      requests.push({ runner: runner.id, ...request });
      if (runnerVerdict) assert.equal(readFileSync(path.join(result, 'VERDICT.md'), 'utf8'), runnerVerdict);
      if (transcript) return { kept: '1 uncaptured input(s)' };
      rmSync(folder, { recursive: true });
      return { removed: true };
    },
  });
  const pass = async ({ shadow = false } = {}) => {
    const abort = new AbortController();
    await watchQueue({ fleet, queueFile: w.queueFile, home: w.home, io, shadow, onLine: (line) => {
      if (line.includes('pass done:') || line.includes('pass error:')) abort.abort();
    } }, { signal: abort.signal });
    return existsSync(fleet.log) ? readFileSync(fleet.log, 'utf8') : '';
  };
  return { pass, requests, folder, result, fleet };
}

test('the watcher scrubs an ended landed session and keeps its leader result', async (t) => {
  const s = setup(t);
  const log = await s.pass();
  assert.equal(existsSync(s.folder), false, log);
  assert.deepEqual(s.requests, [{ runner: 'RUNNER-A', name: 'u1', tips: [tip] }]);
  assert.equal(existsSync(path.join(s.result, 'VERDICT.md')), true);
  assert.match(log, /scrubbed u1 on RUNNER-A/);
  await s.pass();
  assert.equal(s.requests.length, 1, 'a later watcher start does not repeat completed cleanup');
});

test('the watcher can use a local rescue for the actual retry name of a cut', async (t) => {
  const s = setup(t, { cut: true, preserved: 'rescue' });
  assert.equal(existsSync(s.folder), true);
  const log = await s.pass();
  assert.equal(existsSync(s.folder), false, log);
  assert.deepEqual(s.requests, [{ runner: 'RUNNER-A', name: 'u1-r2', tips: [tip] }]);
});

test('a landing stamp on the runner is saved on the leader before cleanup', async (t) => {
  const runnerVerdict = 'landed on main 1234567\n';
  const s = setup(t, { verdict: null, runnerVerdict });
  const log = await s.pass();
  assert.equal(existsSync(s.folder), false, log);
  assert.equal(readFileSync(path.join(s.result, 'VERDICT.md'), 'utf8'), runnerVerdict);
});

test('unstamped, dropped, unpreserved and still-live sessions never reach runner scrub', async (t) => {
  for (const options of [{ verdict: null }, { verdict: 'Waiting to land\n' }, { verdict: 'Verdict: dropped\n', runnerVerdict: 'landed\n' }, { verdict: null, runnerVerdict: 'Verdict: dropped\n' }, { preserved: null }, { live: true }]) {
    const s = setup(t, options);
    await s.pass();
    assert.equal(existsSync(s.folder), true, JSON.stringify(options));
    assert.deepEqual(s.requests, [], JSON.stringify(options));
  }
});

test('a shadow watcher never sends cleanup to a runner', async (t) => {
  const s = setup(t);
  await s.pass({ shadow: true });
  assert.deepEqual(s.requests, []);
  assert.equal(existsSync(s.folder), true);
});

test('a transcript hold from noise-scrub keeps the folder and is not recorded as removed', async (t) => {
  const s = setup(t, { transcript: true });
  const log = await s.pass();
  assert.equal(existsSync(path.join(s.folder, 'transcript.jsonl')), true);
  assert.equal(s.requests.length, 1, log);
  assert.match(log, /scrub kept u1 on RUNNER-A: 1 uncaptured input/);
  assert.doesNotMatch(log, /scrubbed u1/);
});
