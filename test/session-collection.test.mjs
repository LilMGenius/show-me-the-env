// Which session records a collection reads, once, and only inside its window.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import nodeFs from 'node:fs/promises';
import path from 'node:path';
import { collectRecords, readPolicy, windowBoundary, writePolicy, DAY_MS } from '../src/collect.mjs';
import { run } from '../src/runtime.mjs';
import { tmp } from './helpers/inventory.mjs';

// An io wrapper that counts every filesystem call by kind, so a test can prove none happened.
function countingIo(fail = () => null) {
  const calls = [];
  const wrap = (name) => async (...args) => { calls.push([name, String(args[0])]); const e = fail(name, String(args[0])); if (e) throw e; return nodeFs[name](...args); };
  return { calls, io: { readdir: wrap('readdir'), stat: wrap('stat'), readFile: wrap('readFile'), realpath: wrap('realpath'), mkdir: wrap('mkdir'), writeFile: wrap('writeFile') } };
}

function session(dir, name, id, ageDays, now, { padding = 0 } = {}) {
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  const lines = [];
  if (padding) lines.push(JSON.stringify({ type: 'noise', text: 'x'.repeat(padding) }));
  lines.push(JSON.stringify({ type: 'session_meta', payload: { id } }));
  writeFileSync(file, lines.join('\n') + '\n');
  const when = new Date(now - ageDays * DAY_MS);
  utimesSync(file, when, when);
  return file;
}

test('the window boundary is whole UTC days, equal on every machine the same date', () => {
  const morningSeoul = Date.parse('2026-11-03T00:30:00+09:00');
  const eveningUtc = Date.parse('2026-11-02T23:10:00Z');
  assert.equal(windowBoundary({ maxAgeDays: 30, now: morningSeoul }), windowBoundary({ maxAgeDays: 30, now: eveningUtc }));
  assert.equal(windowBoundary({ maxAgeDays: 1, now: Date.parse('2026-11-03T12:00:00Z') }), Date.parse('2026-11-02T00:00:00Z'));
});

test('only records inside the window are read, and older ones are never opened', async (t) => {
  const root = tmp(t, 'records');
  const now = Date.now();
  const inside = session(root, 'new.jsonl', 'inside-1', 2, now);
  const outside = session(root, 'old.jsonl', 'outside-1', 40, now);
  const { calls, io } = countingIo();
  const r = await collectRecords({ sources: [{ id: 'codex', roots: [root] }], window: { maxAgeDays: 30 }, now, policy: { collection: 'enabled' }, io, env: {} });
  assert.deepEqual(r.records.map((x) => x.identity), ['inside-1']);
  const real = await nodeFs.realpath(root);
  assert.ok(calls.some(([n, f]) => n === 'readFile' && f === path.join(real, path.basename(inside))));
  assert.ok(!calls.some(([n, f]) => n === 'readFile' && path.basename(f) === path.basename(outside)));
});

test('a second collection parses nothing unchanged, and a changed input invalidates', async (t) => {
  const root = tmp(t, 'cache');
  const now = Date.now();
  session(root, 'a.jsonl', 'a', 1, now);
  session(root, 'b.jsonl', 'b', 1, now);
  const args = { sources: [{ id: 'codex', roots: [root] }], window: { maxAgeDays: 30 }, now, policy: { collection: 'enabled' }, env: {} };
  const first = await collectRecords(args);
  assert.equal(first.parsed, 2);
  const second = await collectRecords({ ...args, cache: first.cache });
  assert.deepEqual([second.parsed, second.cacheHits], [0, 2]);
  assert.deepEqual(second.records, first.records);
  const widened = await collectRecords({ ...args, window: { maxAgeDays: 31 }, cache: second.cache });
  assert.equal(widened.parsed, 2);
});

test('identity found past the first 8 KiB is read correctly', async (t) => {
  const root = tmp(t, 'meta');
  const now = Date.now();
  session(root, 'late.jsonl', 'late-meta', 1, now, { padding: 20_000 });
  const r = await collectRecords({ sources: [{ id: 'codex', roots: [root] }], window: { maxAgeDays: 30 }, now, policy: { collection: 'enabled' }, env: {} });
  assert.deepEqual(r.records.map((x) => x.identity), ['late-meta']);
});

test('a disabled policy makes zero file reads and zero requests, also in a new process', async (t) => {
  const root = tmp(t, 'disabled');
  const state = tmp(t, 'state');
  session(root, 'a.jsonl', 'a', 1, Date.now());
  await writePolicy(state, { collection: 'disabled' });
  const realFetch = globalThis.fetch;
  let fetched = 0;
  globalThis.fetch = () => { fetched++; throw new Error('network'); };
  try {
    const { calls, io } = countingIo();
    const r = await collectRecords({ sources: [{ id: 'codex', roots: [root] }], window: { maxAgeDays: 30 }, now: Date.now(), policy: await readPolicy(state), io, env: {} });
    assert.equal(r.status, 'disabled');
    assert.deepEqual(calls, []);
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.equal(fetched, 0);
  const mod = new URL('../src/collect.mjs', import.meta.url).href;
  const child = await run({ executable: process.execPath, args: ['--input-type=module', '-e', 'const c = await import(' + JSON.stringify(mod) + '); const opened = []; const io = new Proxy({}, { get: (_, k) => async (...a) => { opened.push(k); throw new Error("no io") } }); const r = await c.collectRecords({ sources: [{ id: "codex", roots: [' + JSON.stringify(root) + '] }], window: { maxAgeDays: 30 }, now: Date.now(), policy: await c.readPolicy(' + JSON.stringify(state) + '), io, env: {} }); console.log(JSON.stringify({ status: r.status, opened }))'], parse: 'json' });
  assert.deepEqual(child.parsed, { status: 'disabled', opened: [] });
});

test('explicit and environment roots are both read and one session in two roots appears once', async (t) => {
  const now = Date.now();
  const explicit = tmp(t, 'explicit');
  const envHome = tmp(t, 'envhome');
  session(explicit, 'x.jsonl', 'shared', 1, now);
  session(explicit, 'y.jsonl', 'only-explicit', 1, now);
  session(path.join(envHome, 'sessions'), 'x-copy.jsonl', 'shared', 1, now);
  session(path.join(envHome, 'sessions'), 'z.jsonl', 'only-env', 1, now);
  const r = await collectRecords({ sources: [{ id: 'codex', roots: [explicit, explicit + path.sep], envVar: 'CODEX_HOME', envSubdir: 'sessions' }], window: { maxAgeDays: 30 }, now, policy: { collection: 'enabled' }, env: { CODEX_HOME: envHome } });
  assert.deepEqual(r.records.map((x) => x.identity).sort(), ['only-env', 'only-explicit', 'shared']);
});

test('a denied source is a named failure while the other sources complete', async (t) => {
  const now = Date.now();
  const open = tmp(t, 'open');
  const closed = tmp(t, 'closed');
  session(open, 'a.jsonl', 'a', 1, now);
  session(closed, 'b.jsonl', 'b', 1, now);
  const realClosed = await nodeFs.realpath(closed);
  const { io } = countingIo((name, p) => (name === 'readdir' && p === realClosed ? Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' }) : null));
  const r = await collectRecords({ sources: [{ id: 'denied', roots: [closed] }, { id: 'open', roots: [open] }], window: { maxAgeDays: 30 }, now, policy: { collection: 'enabled' }, io, env: {} });
  assert.equal(r.status, 'failed');
  assert.deepEqual(r.failures.map((f) => [f.source, f.code]), [['denied', 'EPERM']]);
  assert.deepEqual(r.records.map((x) => x.identity), ['a']);
});
