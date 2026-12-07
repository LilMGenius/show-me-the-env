import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { fillPass, UNREACHABLE } from '../src/machines/queue.mjs';
import { parseLoad } from '../src/machines/session.mjs';
import { load, unit, world } from './helpers/queue-world.mjs';

const launch = { name: 'u1', host: 'RUNNER-A', at: '2026-12-07T14:56:00Z' };
const laterBoot = '2026-12-07T15:10:29.0000000Z';
const stalePid = 'u1 | running since 14:56:00, 1 KB of events, last output 164 min ago';

async function pass(t, { boot = laterBoot, at = launch.at, names = '', status = stalePid, fetchEnded } = {}) {
  const w = world(t);
  const fleet = w.fleet();
  w.units([unit('U1', { model: 'gpt-6.2-sol', ledgerEntry: 'project TODO.local.md P1' })]);
  writeFileSync(fleet.state, JSON.stringify({ launched: { U1: { ...launch, at } } }));
  const io = w.io({
    readLoads: async () => ({ 'RUNNER-A': parseLoad(`0 64 ${names}\r\nBOOT ${boot}\r\nDISK 1073741824000\r\nCI 0\r\n`), 'RUNNER-B': load(6) }),
    sessionStatus: async () => status,
    ...(fetchEnded && { fetchEnded }),
  });
  const routeReads = new Map([[JSON.stringify([fleet.routes.gpt, fleet.token, null]), { ids: null, status: null }]]);
  const result = await fillPass({ fleet, queueFile: w.queueFile, io, routeReads });
  return { ...result, state: JSON.parse(readFileSync(fleet.state, 'utf8')), row: JSON.parse(readFileSync(w.queueFile, 'utf8')).units[0], log: readFileSync(fleet.log, 'utf8'), ...w.calls };
}

// The load has zero matching wrappers, but the saved pid can now belong to another process.
test('a pre-boot launch without a live wrapper is cut and retried despite a stale PID', async (t) => {
  const r = await pass(t, { fetchEnded: async () => ({}) });
  assert.deepEqual(r.running, [], 'the previous launch no longer counts as running');
  assert.deepEqual(r.launched, ['U1'], r.log);
  assert.equal(r.state.launched.U1.name, 'u1-r1');
  assert.equal(r.state.retry.U1, 1);
  assert.equal(r.state.cut.U1.length, 1);
  assert.match(r.state.cut.U1[0].why, /runner rebooted/);
  assert.match(r.row.ledgerEntry, /; cut:/);
  assert.match(r.log, /cut U1 u1 on RUNNER-A: .*runner rebooted.*runs next as u1-r1/);
});

test('a stopped launch recorded in watcher-local time also gets a reboot cut', async (t) => {
  const r = await pass(t, {
    at: '2026-12-07 14:56:00', boot: new Date('2026-12-07T15:10:29').toISOString(),
    status: 'u1 | stopped without DONE', fetchEnded: async () => ({}),
  });
  assert.match(r.state.cut.U1[0].why, /runner rebooted/);
  assert.equal(r.state.launched.U1.name, 'u1-r1');
});

test('a reboot does not cut a live wrapper, a finished session, or an unreadable status', async (t) => {
  const live = await pass(t, { names: 'u1' });
  assert.deepEqual(live.running, ['U1']);
  assert.deepEqual(live.fetched, []);
  const finished = await pass(t, { status: 'u1 | done exit 0, 3 turns, 9 s' });
  assert.deepEqual(finished.running, []);
  assert.deepEqual(finished.fetched, ['u1']);
  assert.equal(finished.state.launched.U1.last, 'DONE u1');
  assert.equal(finished.state.cut, undefined);
  const unreadable = await pass(t, { status: UNREACHABLE + ': no status response)' });
  assert.deepEqual(unreadable.running, ['U1']);
  assert.deepEqual(unreadable.fetched, []);
  assert.equal(unreadable.state.cut, undefined);
});

test('only a known boot strictly after a known launch overrides the PID', async (t) => {
  for (const times of [{ boot: '2026-12-07T14:55:59Z' }, { boot: launch.at }, { boot: '' }, { boot: 'garbled' }, { at: 'garbled' }]) {
    const r = await pass(t, times);
    assert.deepEqual(r.running, ['U1'], JSON.stringify(times));
    assert.deepEqual(r.started, []);
    assert.equal(r.state.cut, undefined);
  }
});
