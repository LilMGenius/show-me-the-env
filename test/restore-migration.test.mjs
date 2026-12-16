// Two machines with different local state. Every program and profile lives in the fixture.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { planLists, readLists } from '../src/lists.mjs';

function machine(t) {
  const home = mkdtempSync(path.join(os.tmpdir(), 'agenv-migration-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const env = { HOME: home, USERPROFILE: home, LOCALAPPDATA: home, PATH: '', CODEX_HOME: path.join(home, '.codex') };
  return { home, env, platform: process.platform, arch: process.arch };
}

function put(file, value) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
}

function chrome(t, profiles) {
  const ctx = { ...machine(t), platform: 'win32' };
  const root = path.join(ctx.home, 'Google', 'Chrome', 'User Data');
  put(path.join(root, 'Local State'), { profile: { info_cache: profiles } });
  put(path.join(root, 'Default', 'Secure Preferences'), { extensions: { settings: { aaa: { manifest: { name: 'New label' } } } } });
  return ctx;
}

const extensions = { chromeExtensions: { profile: 'Work', list: ['aaa Reader', 'bbb Notes'] } };
test('Chrome load recognizes a renamed extension by id and prefers the named profile', async (t) => {
  const ctx = chrome(t, { Default: { name: 'Work' }, Other: { name: 'Elsewhere', gaia_id: '7' } });
  const { desired } = await planLists({ profile: extensions, ctx });
  assert.deepEqual(desired.map((d) => d.inputs.item), ['bbb Notes']);
});

test('Chrome load can read the only signed-in destination after a rename without redirecting save', async (t) => {
  const ctx = chrome(t, { Default: { name: 'Desk', user_name: 'fixture' }, Other: { name: 'Local' } });
  const { desired, report } = await planLists({ profile: extensions, ctx });
  assert.deepEqual(desired.map((d) => [d.inputs.item, d.block.code]), [['bbb Notes', 'person-step']]);
  assert.match(desired[0].block.reason, /Default/);
  assert.doesNotMatch(JSON.stringify({ desired, report }), /fixture/);
  assert.deepEqual((await readLists({ profile: extensions, ctx })).values, {});
});

test('Chrome never guesses between profiles or saves missing preferences as an empty list', async (t) => {
  for (const profiles of [{ Default: { name: 'Local' } }, { Default: { gaia_id: '1' }, Other: { gaia_id: '2' } },
    { Default: { name: 'Work' }, Other: { name: 'Work' } }, { Other: { name: 'Work' } }]) {
    const ctx = chrome(t, profiles);
    assert.equal((await planLists({ profile: extensions, ctx })).desired[0].block.code, 'list-unreadable');
    assert.deepEqual((await readLists({ profile: extensions, ctx })).values, {});
  }
});

import { fakeCommand } from './fixtures/fake-manager.mjs';

const remote = 'notes@openai-curated-remote';
const local = 'desk@fixture';
const plugins = { codexPlugins: { marketplace: [local], marketplaces: { fixture: 'example/kit' }, remote: [remote] } };

function codex(t, body) {
  const ctx = machine(t);
  const bin = path.join(ctx.home, 'bin');
  fakeCommand(bin, 'codex', body);
  ctx.env.PATH = bin + path.delimiter + path.dirname(process.execPath);
  put(path.join(ctx.env.CODEX_HOME, 'auth.json'), {});
  return ctx;
}

test('Codex save and load use the installed ids of both catalogs', async (t) => {
  const installed = [local, remote].map((pluginId) => ({ pluginId, installed: true }));
  const ctx = codex(t, 'console.log(JSON.stringify(' + JSON.stringify({ installed }) + '))');
  assert.deepEqual((await readLists({ profile: plugins, ctx })).values, { 'codexPlugins.remote': [remote] });
  assert.deepEqual((await planLists({ profile: plugins, ctx })).desired, []);
});

test('Codex missing or malformed inventory never clears remote settings or authorizes installs', async (t) => {
  for (const text of ['{}', '{"installed":[{}]}', 'broken']) {
    const ctx = codex(t, 'console.log(' + JSON.stringify(text) + ')');
    assert.deepEqual((await readLists({ profile: plugins, ctx })).values, {});
    assert.deepEqual((await planLists({ profile: plugins, ctx })).desired.map((d) => d.block?.code), ['list-unreadable', 'list-unreadable']);
  }
});

test('Codex partial success cannot erase remote installs when the account catalog fails', async (t) => {
  const ctx = codex(t, 'console.error("failed to list remote marketplace plugins"); console.log(\'{"installed":[]}\')');
  assert.deepEqual((await readLists({ profile: plugins, ctx })).values, {});
  const { desired } = await planLists({ profile: plugins, ctx });
  assert.equal(desired[0].block.code, 'list-unreadable');
  assert.equal(desired[1].inputs.item, local);
  assert.equal(desired[1].block, undefined);
});

test('Codex invalid catalog snapshots require recovery without exposing diagnostics', async (t) => {
  const ctx = codex(t, 'console.error("invalid local catalog snapshot, fixture detail"); process.exitCode = 1');
  const { desired } = await planLists({ profile: plugins, ctx });
  assert.equal(desired.length, 2);
  for (const d of desired) {
    assert.equal(d.block.code, 'list-unreadable');
    assert.match(d.block.reason, /codex plugin list --json/);
    assert.doesNotMatch(d.block.reason, /fixture detail/);
  }
});

test('Codex empty remote inventory is authoritative only after sign-in', async (t) => {
  const ctx = codex(t, 'console.log(JSON.stringify({ installed: [] }))');
  assert.deepEqual((await readLists({ profile: plugins, ctx })).values, { 'codexPlugins.remote': [] });
  rmSync(path.join(ctx.env.CODEX_HOME, 'auth.json'));
  assert.deepEqual((await readLists({ profile: plugins, ctx })).values, {});
  assert.equal((await planLists({ profile: plugins, ctx })).desired[0].block.code, 'person-step');
});

import { applyLoad, planLoad } from '../src/load.mjs';

function signingPlan(t, options = {}) {
  const { home } = machine(t);
  const dataRoot = path.join(home, 'profile');
  const windows = path.join(home, 'bin', 'gpg.exe');
  const signingKeys = { repo: 'secrets/gpg', keys: ['0123456789ABCDEF0123456789ABCDEF01234567'] };
  const profile = { git: { gpgProgram: { windows } }, signingKeys, dirs: [{ repo: 'secrets/gpg/private', live: '{HOME}/keys' }] };
  put(path.join(dataRoot, signingKeys.repo, 'private', 'fixture.key'), 'fixture');
  if (options.configured) put(windows, 'fixture');
  const lists = options.configured ? [{ id: 'list:git:gpg.program=' + windows, adapterId: 'lists', inputs: { list: 'git', item: 'gpg.program=' + windows }, operation: 'configure', writes: ['config:git/gpg.program'] }] : [];
  const toolPlan = options.tool ? [{ operation: 'install', version: '1.0.0', after: [], state: null, ...options.tool }] : [];
  const plan = planLoad({ home, dataRoot, profile, lists, toolPlan, platform: 'win32', includeSecrets: true, signing: { gpg: null, held: [] } }).plan;
  return { actions: plan.actions, signing: plan.actions.find((a) => a.action.adapterId === 'signing-keys') };
}

test('GPG signing can use an existing configured executable off PATH and depends on key writes and git configuration', (t) => {
  const { actions, signing } = signingPlan(t, { configured: true });
  assert.equal(signing.blocked, undefined);
  assert.deepEqual(signing.dependsOn, actions.filter((a) => a !== signing).map((a) => a.action.actionId).sort());
});

test('GPG imports stay blocked behind unavailable tools and MinGit', (t) => {
  for (const tool of [
    { id: 'gpg', preflight: { status: 'blocked', blocked: { status: 'unsupported', code: 'no-install-adapter', reason: 'fixture' } } },
    { id: 'git', preflight: { status: 'planned', route: { owner: 'agenv', manager: 'tar' } } },
  ]) assert.equal(signingPlan(t, { tool }).signing.blocked?.code, 'missing-manager');
});

test('Prerequisite outside a scope or unreadable cannot supply a missing list manager', async (t) => {
  const ctx = machine(t);
  const profile = { packageLists: { wingetPackages: ['Git.Git'] }, git: { config: { 'user.name': 'Example' } } };
  const only = new Map([['git', new Set(['user.name=Example'])]]);
  for (const scope of [only, null]) {
    const { desired } = await planLists({ profile, ctx, only: scope });
    assert.equal(desired.find((d) => d.inputs.list === 'git').block?.code, 'missing-manager');
  }
});

test('a missing list manager must install successfully before its items can run', async (t) => {
  const ctx = machine(t);
  const profile = { git: { config: { 'user.name': 'Example' } } };
  const lists = await planLists({ profile, ctx, installing: new Set(['git']) });
  const toolPlan = [{ id: 'git', operation: 'install', version: '1.0.0', after: [], state: null }];
  const { plan } = planLoad({ dataRoot: ctx.home, profile, home: ctx.home, lists: lists.desired, toolPlan });
  assert.deepEqual(plan.actions[1].dependsOn, [plan.actions[0].action.actionId]);
});

import { fromPortable, toPortable } from '../src/portable.mjs';

test('Portable home tokens expand when casing variants collapse on the destination', () => {
  const source = 'D:\\Profiles\\Sample';
  const target = 'e:\\profiles\\fixture';
  const saved = toPortable([source, source.toLowerCase(), 'd' + source.slice(1)].join('|'), source);
  assert.equal(fromPortable(saved, target), [target, target, target].join('|'));
});
