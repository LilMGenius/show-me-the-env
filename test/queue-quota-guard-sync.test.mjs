import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import product from '../manifest.json' with { type: 'json' };
import { watchQueue } from '../src/machines/queue.mjs';
import { unit, world } from './helpers/queue-world.mjs';

const now = '2030-12-31T15:00:00Z', reset = '2030-12-31T16:00:00Z';
const account = 'seat@example.com', model = 'claude-fable-9-2', sol = 'gpt-6.2-sol';
const oldGuard = '// old quota guard: no exhaustion forecast\n';

function legacyWorld(t) {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse(now) });
  const w = world(t), spec = product.tasks.quotaGuard;
  const installed = path.normalize(spec.runner.replace('{HOME}', () => w.home));
  const guardDir = path.normalize(spec.dir.replace('{HOME}', () => w.home));
  const settings = JSON.parse(readFileSync(w.fleetFile, 'utf8'));
  settings.models.shareFile = path.join(guardDir, 'state.json');
  settings.models.claudePacing = false;
  writeFileSync(w.fleetFile, JSON.stringify(settings));
  mkdirSync(guardDir, { recursive: true });
  const legacy = JSON.stringify({ hist: [{ at: now, w: { [account]: 80 } }], last: {
    [account]: { at: now, weekly: 80, pace: { opening: 80, fable: 80, ready: true, days: 1, until: Date.parse(reset), reset: Date.parse(reset) } },
  } });
  writeFileSync(settings.models.shareFile, legacy);
  w.units([unit('Creative', { kind: 'creative-design' })]);
  return { ...w, installed, guardDir, legacy };
}

function watch(w, { shadow = false, afterPass = () => true } = {}) {
  const fleet = w.fleet(), stop = new AbortController();
  const key = (id) => JSON.stringify([fleet.routes.gpt, fleet.token, id]);
  const routeReads = new Map([[key(null), { ids: [model, sol], status: 200 }], [key(sol), { model: sol, status: 200 }]]);
  return watchQueue({ fleet, fleetFile: w.fleetFile, home: w.home, queueFile: w.queueFile, io: w.io(), shadow, routeReads,
    onLine: (line) => { if (line.includes('pass done:') && afterPass()) stop.abort(); },
  }, { gapMs: 1, signal: AbortSignal.any([stop.signal, AbortSignal.timeout(5000)]) });
}

test('watch replaces the old installed guard, holds on its old sample and admits Claude after the next reading', async (t) => {
  const w = legacyWorld(t), fleet = w.fleet();
  writeFileSync(w.installed, oldGuard);
  const table = path.join(w.base, 'quota-table.txt'), authDir = path.join(w.base, 'auth');
  mkdirSync(authDir);
  writeFileSync(path.join(authDir, `claude-test-${account}.json`), '{}');
  writeFileSync(table, `${account} on 80% Fable 80% ${reset}\n`);
  const passes = [];
  let beforeReading, reading;

  await watch(w, { afterPass: () => {
    passes.push(JSON.parse(readFileSync(fleet.state, 'utf8')).lastPass.launched);
    if (passes.length > 1) return true;
    beforeReading = readFileSync(fleet.models.shareFile, 'utf8');
    reading = spawnSync(process.execPath, [w.installed, '--dir', w.guardDir, '--auth-dir', authDir, '--table', table, '--no-toast', '--now', now], { encoding: 'utf8', timeout: 5000 });
    return false;
  } });

  assert.deepEqual(passes, [[], ['Creative']], readFileSync(fleet.log, 'utf8'));
  assert.equal(beforeReading, w.legacy, 'the watcher must not manufacture a forecast or rewrite the old quota reading');
  assert.equal(reading.status, 0, reading.error?.message ?? reading.stderr);
  assert.ok(readFileSync(w.installed).equals(readFileSync(new URL('../scripts/quota-guard.mjs', import.meta.url))));
  assert.match(readFileSync(fleet.log, 'utf8'), /launch HELD Creative: .*quota-guard 판 어긋남.*pace\.forecast/);
});

test('watch warns when it cannot replace the installed guard and still dispatches non-Claude work', async (t) => {
  const w = legacyWorld(t), fleet = w.fleet();
  // A directory in the script's place trips a real filesystem error without relying on ACLs or elevated users.
  mkdirSync(w.installed);
  const keep = path.join(w.installed, 'keep.txt');
  writeFileSync(keep, 'keep');
  w.units([unit('Creative', { kind: 'creative-design' }), unit('Ordinary', { kind: 'engineering' })]);

  await watch(w);

  assert.deepEqual(w.calls.started.map(({ name }) => name), ['ordinary']);
  assert.equal(readFileSync(keep, 'utf8'), 'keep');
  const log = readFileSync(fleet.log, 'utf8');
  assert.match(log, /warning: quota-guard 판 어긋남: .*not a regular file/);
  assert.match(log, /launch HELD Creative: .*quota-guard 판 어긋남/);
  assert.doesNotMatch(log, /Claude weekly remainder 0\.00/);
});

test('watch leaves a matching installed guard alone', async (t) => {
  const w = legacyWorld(t);
  writeFileSync(w.installed, readFileSync(new URL('../scripts/quota-guard.mjs', import.meta.url)));
  utimesSync(w.installed, new Date(now), new Date(now));
  const before = statSync(w.installed).mtimeMs;

  await watch(w);

  assert.equal(statSync(w.installed).mtimeMs, before);
});

test('shadow watch leaves the installed guard alone', async (t) => {
  const w = legacyWorld(t);
  writeFileSync(w.installed, oldGuard);

  await watch(w, { shadow: true });

  assert.equal(readFileSync(w.installed, 'utf8'), oldGuard);
});
