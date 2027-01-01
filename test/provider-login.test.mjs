import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { providerLogin } from '../scripts/provider-login.mjs';
import { providerChecks } from '../src/profiles/accounts.mjs';
import { save } from '../src/commands/save.mjs';
import { load } from '../src/commands/load.mjs';
import { openJournal } from '../src/journal.mjs';

test('Windows save and load offer only read-only checks for the selected providers', async (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'agenv-provider-profile-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const m = { home: dir, stateRoot: dir, platform: 'win32', arch: 'x64', env: { PATH: '' }, ctx: { freshWhich: async () => null } };
  const values = { 'data-root': dir };
  const profile = { tools: [{ id: 'gh', version: '2.101.0' }], npmGlobals: ['vercel@1.2.3'] };
  writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(profile));
  for (const action of [save, load]) {
    const report = await action(values, m);
    const script = path.resolve(import.meta.dirname, '../scripts/provider-login.ps1');
    assert.ok(existsSync(script));
    assert.deepEqual(report.providerChecks, ['gh', 'vercel'].map((id) => ['powershell.exe', '-NoProfile', '-File', script, '-Provider', id]));
  }
  writeFileSync(path.join(dir, 'manifest.json'), '{}');
  assert.equal((await load(values, m)).providerChecks, undefined);
});

// Only a disposable npm-style shim is on PATH. Its login and account state are separate.
function desktop(t, id, scenario) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'agenv-provider-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const prompt = path.join(dir, 'prompt');
  writeFileSync(path.join(dir, id + '.cmd'), '"%dp0%\\provider.mjs" %*');
  writeFileSync(path.join(dir, 'provider.mjs'), `
    import { existsSync, writeFileSync } from 'node:fs';
    const { PROMPT_FILE, PROVIDER, SCENARIO } = process.env;
    const args = process.argv.slice(2).join(' ');
    if (args === '--version') { console.log('gh version 2.101.0'); process.exit(0); }
    if (args === (PROVIDER === 'gh' ? 'auth login -h github.com -p https --web' : 'login')) {
      writeFileSync(PROMPT_FILE, 'opened', { flag: 'wx' });
      process.exit(SCENARIO === 'cancel' ? 1 : 0);
    }
    if (SCENARIO === 'offline') process.exit(1);
    if (SCENARIO === 'existing' || (SCENARIO === 'approve' && existsSync(PROMPT_FILE))) {
      console.log('example'); process.exit(0);
    }
    if (PROVIDER === 'gh') process.exit(4);
    console.error('Logged out'); process.exit(1);
  `);
  const env = { PATH: dir, PATHEXT: '.CMD', SystemRoot: process.env.SystemRoot ?? dir, PROMPT_FILE: prompt, PROVIDER: id, SCENARIO: scenario };
  return { ctx: { env, platform: 'win32' }, opened: () => existsSync(prompt) };
}

// The login is opened by a Windows task, and the load under test writes Windows paths, so a Windows host is needed.
const windowsOnly = { skip: process.platform !== 'win32' && 'provider login runs on Windows only' };

test('load binds login to approval and verifies the caller after a successful restore', windowsOnly, async (t) => {
  const session = desktop(t, 'gh', 'approve');
  const dir = session.ctx.env.PATH;
  const stateRoot = path.join(dir, 'state');
  const target = path.join(dir, 'settings');
  mkdirSync(path.join(dir, 'configs'));
  writeFileSync(path.join(dir, 'configs/settings'), 'expected');
  writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
    tools: [{ id: 'gh', version: '2.101.0' }], files: [{ repo: 'configs/settings', live: '{HOME}/settings' }],
  }));
  let attempts = 0;
  const m = { ...session.ctx, arch: 'x64', home: dir, stateRoot, journal: () => openJournal({ home: dir, stateRoot }),
    ctx: { run: async ({ args }) => {
      assert.equal(readFileSync(target, 'utf8'), 'expected');
      assert.deepEqual(args.slice(-3), ['-Provider', 'gh', '-OpenLogin']);
      attempts++;
      const text = 'gh ssh needs-auth\ngh desktop signed-in\ngh ssh ' + (attempts === 1 ? 'needs-auth' : 'signed-in') + '\nignored-private-output';
      return { exit: attempts === 1 ? 4 : 0, status: attempts === 1 ? 'failed' : 'satisfied', stdout: { text } };
    } },
  };
  const plain = { 'data-root': dir };
  const opt = { ...plain, 'recover-login': true };
  const normal = await load(plain, m);
  const preview = await load(opt, m);
  assert.notEqual(preview.plan.digest, normal.plan.digest);
  assert.ok(preview.next.includes('--recover-login'));
  assert.equal((await load({ ...opt, approve: normal.plan.digest }, m)).exitCode, 3);
  assert.equal((await load({ ...plain, approve: preview.plan.digest }, m)).exitCode, 3);
  assert.equal(attempts, 0);
  assert.equal(existsSync(target), false);
  const first = await load({ ...opt, approve: preview.plan.digest }, m);
  assert.equal(first.exitCode, 5);
  assert.equal(first.loginRecovery[0].desktop, 'signed-in');
  assert.equal(first.loginRecovery[0].ssh, 'needs-auth');
  assert.doesNotMatch(JSON.stringify(first), /ignored-private-output/);
  const retry = await load(opt, m);
  assert.deepEqual(retry.plan.actions, []);
  assert.equal(retry.exitCode, 3);
  assert.equal(attempts, 1);
  const done = await load({ ...opt, approve: retry.plan.digest }, m);
  assert.equal(done.exitCode, 0);
  assert.equal(done.loginRecovery[0].ssh, 'signed-in');
  assert.equal(attempts, 2);
  writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ tools: [{ id: 'gh', version: '99.0.0' }] }));
  const blocked = await load(opt, m);
  assert.ok(blocked.plan.actions.some((a) => a.blocked));
  const failed = await load({ ...opt, approve: blocked.plan.digest }, m);
  assert.notEqual(failed.exitCode, 0);
  assert.equal(failed.loginRecovery, undefined);
  assert.equal(attempts, 2);
});

test('a sign-in is still offered when something else could not be read, and the load stays unfinished', async (t) => {
  const session = desktop(t, 'gh', 'existing');
  const dir = session.ctx.env.PATH;
  let attempts = 0;
  const m = { ...session.ctx, arch: 'x64', home: dir, stateRoot: path.join(dir, 'state'), journal: () => openJournal({ home: dir, stateRoot: path.join(dir, 'state') }),
    ctx: { run: async () => { attempts++; return { exit: 0, status: 'satisfied', stdout: { text: 'gh ssh signed-in\ngh desktop signed-in' } }; } } };
  // The discover root is a file, so what it holds cannot be read.
  writeFileSync(path.join(dir, 'code'), '');
  writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ tools: [{ id: 'gh', version: '2.101.0' }], skillLinks: { discover: { roots: ['{HOME}/code'], owners: ['ExampleOrg'] } } }));
  const opt = { 'data-root': dir, 'recover-login': true };
  const done = await load({ ...opt, approve: (await load(opt, m)).plan.digest }, m);
  assert.equal(attempts, 1);
  assert.equal(done.loginRecovery[0].verified, true);
  assert.deepEqual([done.exitCode, done.check.unread.map((u) => u.target)], [5, ['skillLinks']]);
});

test('incomplete full loads refuse even an approved plan before restore or login', windowsOnly, async (t) => {
  const session = desktop(t, 'gh', 'existing');
  const dir = session.ctx.env.PATH;
  const m = { ...session.ctx, arch: 'x64', home: dir, stateRoot: path.join(dir, 'state'),
    journal: () => assert.fail('must not apply'), ctx: { run: () => assert.fail('must not start login') } };
  const opt = { 'data-root': dir, 'recover-login': true };
  const profile = { tools: [{ id: 'gh', version: '2.101.0' }], files: [{ repo: 'configs/settings', live: '{HOME}/settings' }] };
  mkdirSync(path.join(dir, 'configs'));
  writeFileSync(path.join(dir, 'configs/settings'), 'expected');
  writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(profile));
  const preview = await load(opt, m);
  assert.equal(preview.exitCode, 3);
  profile.files.push({ repo: 'configs/unavailable', live: '{HOME}/unavailable' });
  writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(profile));
  const partial = await load({ 'data-root': dir }, m);
  assert.equal(partial.exitCode, 3);
  assert.ok(partial.plan.actions.some((a) => a.target === 'configs/settings'));
  for (const values of [opt, { ...opt, approve: preview.plan.digest }]) {
    const refused = await load(values, m);
    assert.equal(refused.exitCode, 5);
    assert.equal(refused.status, 'failed');
    assert.deepEqual(refused.coverage, { complete: false, missing: { files: 1, directories: 0, signing: 0 }, excluded: { protected: 0, role: 0 } });
    assert.equal(refused.next, undefined);
    assert.equal(refused.loginRecovery, undefined);
    assert.equal(existsSync(path.join(dir, 'settings')), false);
  }
});

test('a remote shell cannot open a login directly', (t) => {
  const session = desktop(t, 'gh', 'approve');
  const worker = path.resolve(import.meta.dirname, '../scripts/provider-login.mjs');
  const result = spawnSync(process.execPath, [worker, 'gh', '--open-login'], {
    env: { ...session.ctx.env, SSH_CONNECTION: 'remote' }, windowsHide: true,
  });
  assert.equal(result.status, 2);
  assert.equal(session.opened(), false);
});

for (const [id, scenario, open, code, prompted] of [
  ['gh', 'existing', true, 0, false],
  ['vercel', 'offline', true, 5, false],
  ['gh', 'approve', false, 4, false],
  ['gh', 'approve', true, 0, true],
  ['vercel', 'approve', true, 0, true],
  ['gh', 'cancel', true, 6, true],
  ['vercel', 'still-out', true, 7, true],
]) {
  test(id + ' ' + scenario + (open ? ' in desktop' : ' check only'), async (t) => {
    const session = desktop(t, id, scenario);
    assert.equal(await providerLogin(id, session.ctx, open), code);
    assert.equal(session.opened(), prompted);
  });
}

test('a browser-only recovery is bound to approval and cannot claim account success', async (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'agenv-browser-only-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const stateRoot = path.join(dir, 'state');
  const m = { platform: 'win32', home: dir, arch: 'x64', stateRoot, env: { PATH: '' },
    journal: () => openJournal({ home: dir, stateRoot }), ctx: { run: () => assert.fail('must not open a login in preview') } };
  const file = path.join(dir, 'manifest.json');
  const profile = { browserSettings: { chrome: { showHomeButton: false } } };
  writeFileSync(file, JSON.stringify(profile));
  const opt = { 'data-root': dir, 'recover-login': true };
  const a = await load(opt, m);
  assert.equal(a.exitCode, 3);
  assert.deepEqual(a.browserRecovery.browsers.map((r) => r.browser), ['chrome']);
  assert.equal(a.browserRecovery.status, 'unverified');
  assert.ok(a.browserRecovery.browsers[0].open.includes('--open'));
  profile.browserSettings.chrome.showHomeButton = true;
  writeFileSync(file, JSON.stringify(profile));
  const stale = await load({ ...opt, approve: a.plan.digest }, m);
  assert.notEqual(stale.plan.digest, a.plan.digest);
  assert.equal(stale.loginRecovery, undefined);
  const result = await load({ ...opt, approve: stale.plan.digest }, m);
  assert.equal(result.exitCode, 3);
  assert.deepEqual(result.loginRecovery, []);
  assert.equal(result.browserRecovery.status, 'unverified');
  assert.ok(result.lines.some((s) => s.includes('chrome://settings/syncSetup')));
});

test('the CLI routes browser review through load and keeps save-only flags out of restore', (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'agenv-browser-cli-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env = { HOME: dir, USERPROFILE: dir, PATH: '', SystemRoot: process.env.SystemRoot ?? dir };
  const state = path.join(dir, 'state');
  const entry = path.resolve(import.meta.dirname, '../bin/agenv.mjs');
  const cli = (...args) => spawnSync(process.execPath, [entry, ...args, '--data-root', dir, '--state-root', state, '--json'],
    { env, encoding: 'utf8', windowsHide: true });
  writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ browserSettings: { edge: { showHomeButton: false } } }));
  const preview = cli('load', '--recover-login');
  assert.equal(preview.status, 3, preview.stdout + preview.stderr);
  const report = JSON.parse(preview.stdout);
  assert.deepEqual(report.browserRecovery.browsers.map((b) => b.browser), ['edge']);
  assert.ok(report.next.includes('--recover-login'));
  assert.equal(cli('load', '--preserve-list', 'npmGlobals').status, 2);
  assert.equal(cli('save', '--recover-login').status, 2);
  assert.equal(existsSync(state), false);
});

test('WinGet GitHub CLI joins the existing provider check once and respects scope', () => {
  const profile = { packageLists: { wingetPackages: ['GitHub.cli'] } };
  const ids = (only) => providerChecks('win32', profile, only).providerChecks?.map((p) => p.at(-1)) ?? [];
  assert.deepEqual(ids(), ['gh']);
  assert.deepEqual(ids(new Map()), []);
  assert.deepEqual(ids(new Map([['packageLists.wingetPackages', new Set(['GitHub.CLI'])]])), ['gh']);
  profile.tools = [{ id: 'gh' }];
  assert.deepEqual(ids(), ['gh']);
});
