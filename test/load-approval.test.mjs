// An approval names what a list entry runs or sets, never only its name: after a start command, a health command, a
// replaced task, the program a bare name resolves to, an environment value, an installer argument or a checkout's place
// changed, the digest a person approved applies nothing. The values stay out of what load prints, since one may be a secret.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { load } from '../src/commands/load.mjs';
import { openJournal } from '../src/journal.mjs';
import { checkKeepRunning } from '../src/list-keep-running.mjs';
import { listAdapter, planLists } from '../src/profiles/lists.mjs';

const SECRET = 'example-private-value';
const base = {
  env: { EXAMPLE_VALUE: SECRET },
  skillPackages: [{ source: 'https://example.invalid/skills' }],
  skillInstall: { cli: 'npx -y skills@1.0.0' },
  keepRunning: [{ id: 'worker', start: ['node', 'server.mjs', '--key', SECRET], health: ['node', 'ping.mjs', SECRET], replaces: ['old-worker'] }],
};
const worker = (change) => ({ ...base, keepRunning: [{ ...base.keepRunning[0], ...change }] });

// A Windows stand-in whose Task Scheduler and user environment record every write.
function machine(t, profile) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'agenv-approval-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const [home, dataRoot, stateRoot] = ['home', 'data', 'state'].map((d) => path.join(root, d));
  mkdirSync(home);
  mkdirSync(dataRoot);
  const programs = { node: 'C:\\node-one\\node.exe' };
  const writes = [];
  const wrote = (what) => async (name) => { writes.push([what, name]); return { ok: true }; };
  const keepRunningHost = {
    user: 'EXAMPLE\\someone', launcher: () => ({ path: 'C:\\launcher.vbs', current: true }), tasks: async () => [],
    resolve: async (c) => programs[c] ?? null, health: async () => ({ ok: false, reason: 'exited 1' }),
    register: wrote('register'), start: wrote('start'), stop: wrote('stop'), unregister: wrote('unregister'),
  };
  const userEnv = { get: () => null, set: (name) => writes.push(['env', name]) };
  const env = { PATH: '', HOME: home, USERPROFILE: home, SystemRoot: 'C:\\Windows' };
  const ctx = { keepRunningHost, userEnv, keepRunningPollMs: 1, keepRunningWaitMs: 1 };
  const m = { home, stateRoot, platform: 'win32', arch: 'x64', env, ctx, journal: () => openJournal({ stateRoot, home }) };
  const write = (p) => writeFileSync(path.join(dataRoot, 'manifest.json'), JSON.stringify(p));
  write(profile);
  return { programs, writes, write, listCtx: { ...ctx, home, env, platform: 'win32' }, load: (values = {}) => load({ 'data-root': dataRoot, ...values }, m) };
}

for (const [what, change] of [
  ['the start command', (m) => m.write(worker({ start: ['node', 'other.mjs'] }))],
  ['the health command', (m) => m.write(worker({ health: ['node', 'other-ping.mjs'] }))],
  ['the task it replaces', (m) => m.write(worker({ replaces: ['another-task'] }))],
  ['the program a bare name resolves to', (m) => { m.programs.node = 'C:\\node-two\\node.exe'; }],
  ['an environment value', (m) => m.write({ ...base, env: { EXAMPLE_VALUE: 'another value' } })],
  ['the skills installer', (m) => m.write({ ...base, skillInstall: { cli: 'npx -y skills@2.0.0' } })],
]) {
  test('an approval given before ' + what + ' changed applies nothing', async (t) => {
    const m = machine(t, base);
    const approve = (await m.load()).plan.digest;
    assert.equal((await m.load()).plan.digest, approve, 'the same profile and machine give the same digest');
    change(m);
    const refused = await m.load({ approve });
    assert.equal(refused.exitCode, 3, refused.lines.join('\n'));
    assert.deepEqual(m.writes, []);
  });
}

test('a checkout found in another place needs a new approval for the git value that names it', async (t) => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'agenv-approval-git-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const env = { ...process.env, HOME: home, USERPROFILE: home, GIT_CONFIG_GLOBAL: path.join(home, 'gitconfig') };
  const git = (...args) => execFileSync('git', args, { env, windowsHide: true, stdio: 'ignore' });
  for (const d of ['one', 'two']) mkdirSync(path.join(home, d));
  git('init', path.join(home, 'one', 'kit'));
  git('-C', path.join(home, 'one', 'kit'), 'remote', 'add', 'origin', 'https://github.com/ExampleOrg/kit.git');
  const profile = { git: { config: { 'core.hooksPath': '{CHECKOUT:kit}/hooks' } }, skillLinks: { discover: { roots: ['{HOME}/one', '{HOME}/two'], owners: ['ExampleOrg'] } } };
  const inputs = async () => (await planLists({ profile, ctx: { home, env, platform: process.platform, ownedPackages: new Map() } })).desired.find((d) => d.inputs.list === 'git').inputs;
  const before = await inputs();
  assert.deepEqual(await inputs(), before);
  renameSync(path.join(home, 'one', 'kit'), path.join(home, 'two', 'kit'));
  assert.notDeepEqual(await inputs(), before);
});

test('what an entry runs is checked again when it is applied, so a program that moved after the plan is a conflict', async (t) => {
  const m = machine(t, base);
  const profile = { keepRunning: base.keepRunning };
  const [planned] = (await planLists({ profile, ctx: m.listCtx })).desired;
  m.programs.node = 'C:\\node-two\\node.exe';
  const out = await listAdapter({ profile, ctx: m.listCtx }).apply({ ...planned, resourceKeys: planned.writes });
  assert.equal(out.status, 'conflict', out.summary);
  assert.deepEqual(m.writes, []);
});

test('load prints no argument of a kept program and no environment value, before or after an apply', async (t) => {
  const m = machine(t, base);
  const preview = await m.load();
  const done = await m.load({ approve: preview.plan.digest });
  assert.deepEqual(m.writes.map(([what]) => what).sort(), ['env', 'register', 'start']);
  const check = await checkKeepRunning({ profile: base, ctx: { ...m.listCtx, keepRunningHost: { ...m.listCtx.keepRunningHost, tasks: async () => [{ name: 'agenv-worker', actions: 1, execute: 'node', arguments: SECRET }] } } });
  for (const said of [preview, done, check]) assert.equal(JSON.stringify(said).includes(SECRET), false);
});
