import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { planLists, readLists } from '../src/profiles/lists.mjs';
import { fakeCommand } from './fixtures/fake-manager.mjs';
import { applyLoad, planLoad } from '../src/profiles/load.mjs';
import { commitSave, prepareSave } from '../src/profiles/save.mjs';
import { fromPortable, toPortable } from '../src/portable.mjs';
import { writeProfile } from '../src/profiles/manifest.mjs';
import { profileLivePath } from '../src/profiles/files.mjs';

test('a Windows known Documents folder redirects only the declared PowerShell profile', () => {
  const repo = 'configs/shell/powershell-profile.ps1';
  const live = '{HOME}/Documents/PowerShell/Microsoft.PowerShell_profile.ps1';
  const ctx = { platform: 'win32', home: 'C:\\Profiles\\Example', documents: 'C:\\Profiles\\Example\\OneDrive\\\uBB38\uC11C' };
  assert.equal(profileLivePath(repo, live, ctx), ctx.documents + '\\PowerShell\\Microsoft.PowerShell_profile.ps1');
  assert.equal(profileLivePath(repo, '{HOME}/custom.ps1', ctx), ctx.home + '\\custom.ps1');
  assert.throws(() => profileLivePath(repo, live, { ...ctx, documents: 'D:\\Shared' }), /outside the home/);
});
import { save } from '../src/commands/save.mjs';
import { openJournal } from '../src/journal.mjs';
import { guardCommand } from '../src/hooks/window-guard-install.mjs';
import { CODEX_CONFIG, CODEX_HOOKS, codexSettings } from '../src/profiles/codex.mjs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// Two machines with different local state. Every program and profile lives in the fixture.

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

test('a PowerShell profile round-trips between different Windows Documents folders', { skip: process.platform !== 'win32' }, async (t) => {
  const source = machine(t);
  const target = machine(t);
  const repo = 'configs/shell/powershell-profile.ps1';
  const consoleProfile = 'PowerShell/Microsoft.PowerShell_profile.ps1';
  const profile = { files: [{ repo, live: '{HOME}/Documents/' + consoleProfile, windowsOnly: true, rewritePaths: true, optional: true }] };
  const dataRoot = path.join(source.home, 'snapshot');
  const sourceDocuments = path.join(source.home, 'OneDrive', '문서');
  const targetDocuments = path.join(target.home, 'Work', 'Documents');
  const targetProfile = path.join(targetDocuments, consoleProfile);
  const inactiveProfile = path.join(target.home, 'Documents', consoleProfile);
  put(path.join(dataRoot, 'manifest.json'), profile);
  put(path.join(sourceDocuments, consoleProfile), '# Active profile\n');
  put(path.join(source.home, 'Documents', consoleProfile), '# Old source profile\n');
  put(targetProfile, '# Old target profile\n');
  put(inactiveProfile, '# Unmanaged profile\n');

  const saved = await prepareSave({ ...source, dataRoot, profile, documents: sourceDocuments });
  assert.deepEqual(saved.preview.changes.map((change) => change.path), [repo]);
  commitSave(saved, { approval: saved.preview.digest });
  assert.equal(readFileSync(path.join(dataRoot, repo), 'utf8'), '# Active profile\n');

  const options = { ...target, dataRoot, profile, documents: targetDocuments };
  const planned = planLoad(options);
  const stateRoot = path.join(target.home, 'state');
  const journal = openJournal({ home: target.home, stateRoot });
  assert.equal((await applyLoad({ planned, approval: planned.digest, stateRoot, journal })).exitCode, 0);
  assert.equal(readFileSync(targetProfile, 'utf8'), '# Active profile\n');
  assert.equal(readFileSync(inactiveProfile, 'utf8'), '# Unmanaged profile\n');
  assert.deepEqual(planLoad(options).plan.actions, []);
});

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
  const { plan } = planLoad({ dataRoot: ctx.home, profile, home: ctx.home, platform: 'win32', lists: lists.desired, toolPlan });
  assert.deepEqual(plan.actions[1].dependsOn, [plan.actions[0].action.actionId]);
});

test('Portable home tokens expand when casing variants collapse on the destination', () => {
  const source = 'D:\\Profiles\\Sample';
  const target = 'e:\\profiles\\fixture';
  const saved = toPortable([source, source.toLowerCase(), 'd' + source.slice(1)].join('|'), source);
  assert.equal(fromPortable(saved, target), [target, target, target].join('|'));
});

const group = (command) => ({ hooks: [{ type: 'command', command }] });
function codexProfile(t) {
  const ctx = machine(t);
  const dataRoot = path.join(ctx.home, 'profile');
  const manifest = writeProfile({ dataRoot, select: ['codex'], inventory: { tools: [] }, ...ctx, installable: () => false });
  return { ctx: { ...ctx, stateRoot: path.join(ctx.home, 'state') }, dataRoot, profile: JSON.parse(readFileSync(manifest, 'utf8')) };
}

test('Registration in a newly selected Codex profile travels once with paths but without generated hooks or approvals', async (t) => {
  const { ctx, dataRoot, profile } = codexProfile(t);
  const userHook = (home) => group('node "' + path.join(home, 'check.mjs') + '"');
  put(path.join(ctx.home, '.codex', 'hooks.json'), { hooks: { PreToolUse: [userHook(ctx.home), group(guardCommand(ctx.home))] }, local: 'discard' });
  put(path.join(ctx.home, '.codex', 'AGENTS.md'), 'Work in ' + ctx.home);
  put(path.join(ctx.home, '.codex', 'auth.json'), { local: 'discard' });
  const values = { 'data-root': dataRoot };
  const first = await save(values, ctx);
  assert.equal(first.status, 'needs-consent');
  assert.deepEqual(first.preview.changes.map((c) => c.path), ['configs/codex/AGENTS.md', 'configs/codex/hooks.json']);
  assert.equal((await save({ ...values, approve: first.preview.digest }, ctx)).exitCode, 0);
  const hooks = 'configs/codex/hooks.json';
  const saved = readFileSync(path.join(dataRoot, hooks), 'utf8');
  assert.doesNotMatch(saved, /discard|window-guard/);
  assert.match(saved, /\{\{HOME_/);
  const { home } = machine(t);
  const file = path.join(home, '.codex', 'hooks.json');
  const localGroup = group('node local.mjs');
  put(file, { local: 'keep', hooks: { PreToolUse: [localGroup] } });
  const planned = planLoad({ dataRoot, profile, home });
  const stateRoot = path.join(home, 'state');
  const journal = openJournal({ home, stateRoot });
  await assert.rejects(applyLoad({ planned, approval: 'stale', stateRoot, journal }), /approval/);
  assert.equal((await applyLoad({ planned, approval: planned.digest, stateRoot, journal })).exitCode, 0);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { local: 'keep', hooks: { PreToolUse: [localGroup, userHook(home)] } });
  assert.equal(readFileSync(path.join(home, '.codex', 'AGENTS.md'), 'utf8'), 'Work in ' + home);
  assert.deepEqual(planLoad({ dataRoot, profile, home }).plan.actions, []);
  put(file, '{invalid');
  assert.throws(() => planLoad({ dataRoot, profile, home }), /hooks.json/);
});

test('Registration trust and project permissions remain local even with an older Codex snapshot', async (t) => {
  const { ctx, dataRoot, profile } = codexProfile(t);
  const inline = 'model = "fixture"\n[[hooks.Stop.hooks]]\ncommand = "node check.mjs"\n';
  const local = (name) => '[projects."' + name + '"]\ntrust_level = "trusted"\n[hooks.state."' + name + '"]\ntrusted_hash = "fixture"\n';
  put(path.join(ctx.home, '.codex', 'config.toml'), inline + local('source'));
  const values = { 'data-root': dataRoot };
  const first = await save(values, ctx);
  assert.equal((await save({ ...values, approve: first.preview.digest }, ctx)).exitCode, 0);
  const file = path.join(dataRoot, 'configs/codex/config.toml');
  assert.equal(readFileSync(file, 'utf8'), inline);
  put(file, inline + local('source'));
  const { home } = machine(t);
  put(path.join(home, '.codex', 'config.toml'), local('destination'));
  const planned = planLoad({ dataRoot, profile, home });
  assert.equal([...planned.files.values()][0].bytes.toString(), inline + local('destination'));
  put(path.join(home, '.codex', 'config.toml'), inline + local('destination'));
  assert.deepEqual(planLoad({ dataRoot, profile, home }).plan.actions, []);
});

test('Codex Desktop MCP registration stays on its own machine through save and load', async (t) => {
  const { ctx, dataRoot, profile } = codexProfile(t);
  const portable = 'model = "fixture"\n[mcp_servers.example]\ncommand = "example"\n';
  const notify = (version) => [
    'notify = [',
    '  ' + JSON.stringify('C:\\Program Files\\WindowsApps\\OpenAI.Codex_' + version
      + '_x64__fixture\\app\\resources\\cua_node\\bin\\node_modules\\@oai\\sky\\bin\\windows\\codex-computer-use.exe'),
    ']',
    '',
  ].join('\n');
  const desktop = (version, pipe) => [
    '[mcp_servers.node_repl]',
    'command = ' + JSON.stringify('C:\\Program Files\\WindowsApps\\OpenAI.Codex_' + version
      + '_x64__fixture\\app\\resources\\cua_node\\bin\\node_repl.exe'),
    'args = []',
    '["mcp_servers".\'node_repl\'.env]',
    'SKY_CUA_NATIVE_PIPE = ' + JSON.stringify(pipe),
    '',
  ].join('\n');
  const old = desktop('1.2.3.4', 'source-pipe');
  const current = desktop('9.8.7.6', 'target-pipe');
  put(path.join(ctx.home, '.codex/config.toml'), notify('1.2.3.4') + portable + old);
  const values = { 'data-root': dataRoot };
  const preview = await save(values, ctx);
  assert.equal((await save({ ...values, approve: preview.preview.digest }, ctx)).exitCode, 0);
  const file = path.join(dataRoot, CODEX_CONFIG);
  assert.equal(readFileSync(file, 'utf8'), portable);

  put(file, notify('1.2.3.4') + portable + old);
  const fresh = machine(t);
  const existing = machine(t);
  const target = path.join(existing.home, '.codex/config.toml');
  assert.equal([...planLoad({ dataRoot, profile, home: fresh.home }).files.values()][0].bytes.toString(), portable);
  put(target, notify('9.8.7.6') + current);
  assert.equal([...planLoad({ dataRoot, profile, home: existing.home }).files.values()][0].bytes.toString(),
    notify('9.8.7.6') + portable + current);
  put(target, notify('9.8.7.6') + portable + current);
  assert.deepEqual(planLoad({ dataRoot, profile, home: existing.home }).plan.actions, []);
});

test('Codex keeps a user-configured node_repl command portable', () => {
  const custom = '[mcp_servers.node_repl]\ncommand = "my-node-repl"\n[mcp_servers.node_repl.env]\nMODE = "example"\n';
  assert.equal(codexSettings(CODEX_CONFIG, custom), custom);
});

test('Registration merges commands once per event and matcher even with different invocation settings', () => {
  const command = (name, timeout) => ({ type: 'command', command: 'node ' + name, timeout });
  const local = command('check.mjs', 10);
  const other = command('other.mjs', 15);
  const a = (hooks) => ({ matcher: 'Bash', hooks });
  const b = (hooks) => ({ matcher: 'Node', hooks });
  const current = { hooks: { PreToolUse: [a([local])] } };
  const incoming = { hooks: { PreToolUse: [a([command('check.mjs', 15), other]), b([command('check.mjs', 15)])] } };
  const merged = codexSettings(CODEX_HOOKS, JSON.stringify(incoming), JSON.stringify(current));
  assert.deepEqual(JSON.parse(merged).hooks.PreToolUse, [a([local]), a([other]), b([command('check.mjs', 15)])]);
  assert.equal(codexSettings(CODEX_HOOKS, JSON.stringify(incoming), merged), merged);
});

test('Registration keeps multiline hook text intact and rejects unrecognized inline approval syntax', (t) => {
  const { ctx, profile, dataRoot } = codexProfile(t);
  const file = path.join(dataRoot, 'configs/codex/config.toml');
  const command = 'instructions = """\n[projects.example]\n# keep this text\n"""\n';
  put(file, command + '["hooks"."state".example]\ntrusted_hash = "fixture"\n');
  const plan = () => planLoad({ profile, home: ctx.home, dataRoot });
  assert.equal([...plan().files.values()][0].bytes.toString(), command);
  put(file, 'projects.example.trust_level = "trusted"\n');
  assert.throws(plan, /cannot safely separate/);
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

test('the address and key of this machine\'s hook server stay out of a saved Codex profile, and a load keeps them', () => {
  const server = '[mcp_servers.agenv_hooks]\nurl = "http://127.0.0.1:47600/mcp"\n[mcp_servers.agenv_hooks.http_headers]\nx-agenv-key = "fixture"\n';
  const other = 'model = "m"\n[mcp_servers.other]\ncommand = "other"\n';
  assert.equal(codexSettings(CODEX_CONFIG, other + server), other);
  assert.equal(codexSettings(CODEX_CONFIG, 'model = "n"\n', other + server), 'model = "n"\n' + server);
});
