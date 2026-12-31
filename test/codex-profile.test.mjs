// What of a Codex home travels in a profile and what stays on its machine.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { applyLoad, planLoad } from '../src/profiles/load.mjs';
import { writeProfile } from '../src/profiles/manifest.mjs';
import { save } from '../src/commands/save.mjs';
import { openJournal } from '../src/journal.mjs';
import { guardCommand } from '../src/hooks/window-guard-install.mjs';
import { CODEX_CONFIG, CODEX_HOOKS, codexSettings } from '../src/profiles/codex.mjs';
import { machine, put } from './helpers/restore.mjs';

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

test('the address and key of this machine\'s hook server stay out of a saved Codex profile, and a load keeps them', () => {
  const server = '[mcp_servers.agenv_hooks]\nurl = "http://127.0.0.1:47600/mcp"\n[mcp_servers.agenv_hooks.http_headers]\nx-agenv-key = "fixture"\n';
  const other = 'model = "m"\n[mcp_servers.other]\ncommand = "other"\n';
  assert.equal(codexSettings(CODEX_CONFIG, other + server), other);
  assert.equal(codexSettings(CODEX_CONFIG, 'model = "n"\n', other + server), 'model = "n"\n' + server);
});
