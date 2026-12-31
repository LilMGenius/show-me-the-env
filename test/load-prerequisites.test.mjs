// What has to be there before a load signs, lists or links anything.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { planLists } from '../src/profiles/lists.mjs';
import { planLoad } from '../src/profiles/load.mjs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { machine, put } from './helpers/restore.mjs';

function signingPlan(t, options = {}) {
  const { home, platform } = machine(t);
  const dataRoot = path.join(home, 'profile');
  const windows = path.join(home, 'bin', 'gpg.exe');
  const signingKeys = { repo: 'secrets/gpg', keys: ['0123456789ABCDEF0123456789ABCDEF01234567'] };
  const profile = { git: { gpgProgram: { windows } }, signingKeys, dirs: [{ repo: 'secrets/gpg/private', live: '{HOME}/keys' }] };
  put(path.join(dataRoot, signingKeys.repo, 'private', 'fixture.key'), 'fixture');
  if (options.configured) put(windows, 'fixture');
  const lists = options.configured ? [{ id: 'list:git:gpg.program=' + windows, adapterId: 'lists', inputs: { list: 'git', item: 'gpg.program=' + windows }, operation: 'configure', writes: ['config:git/gpg.program'] }] : [];
  const toolPlan = options.tool ? [{ operation: 'install', version: '1.0.0', after: [], state: null, ...options.tool }] : [];
  // Windows can use the configured executable. Elsewhere this fixture supplies the executable discovery found.
  const gpg = options.configured && platform !== 'win32' ? windows : null;
  const plan = planLoad({ home, dataRoot, profile, lists, toolPlan, platform, includeSecrets: true, signing: { gpg, held: [] } }).plan;
  return { actions: plan.actions, signing: plan.actions.find((a) => a.action.adapterId === 'signing-keys') };
}

test('GPG signing can use an existing executable off PATH and depends on key writes and git configuration', (t) => {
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
  const { plan } = planLoad({ dataRoot: ctx.home, profile, home: ctx.home, platform: 'win32', lists: lists.desired, toolPlan });
  assert.deepEqual(plan.actions[1].dependsOn, [plan.actions[0].action.actionId]);
});

test('Ownership conflicts identify every affected skill and preserve destination copies on repeat', async (t) => {
  const ctx = machine(t);
  ctx.applicationRoot = fileURLToPath(new URL('../', import.meta.url));
  ctx.env.PATH = path.dirname(process.execPath) + path.delimiter + process.env.PATH;
  ctx.env.SystemRoot = process.env.SystemRoot;
  ctx.env.PATHEXT = process.env.PATHEXT;
  const source = path.join(ctx.home, 'kit');
  const destination = path.join(ctx.home, '.agents', 'skills');
  const names = Array.from({ length: 9 }, (_, i) => 'skill-' + i);
  for (const name of names) {
    put(path.join(source, name, 'SKILL.md'), 'source');
    put(path.join(destination, name, 'SKILL.md'), 'destination');
  }
  execFileSync('git', ['init', '-q', source], { env: ctx.env, windowsHide: true });
  const profile = { skillLinks: { sources: [source] } };
  for (let i = 0; i < 2; i++) {
    const { desired } = await planLists({ profile, ctx });
    assert.equal(desired.length, 1);
    assert.equal(desired[0].block?.status, 'conflict');
    for (const name of names) {
      assert.ok(desired[0].block.reason.includes(path.join('.agents', 'skills', name)));
      assert.equal(readFileSync(path.join(destination, name, 'SKILL.md'), 'utf8'), 'destination');
    }
  }
});
