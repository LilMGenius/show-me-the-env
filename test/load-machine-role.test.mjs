import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { load } from '../src/commands/load.mjs';
import { runnerCodexDefaults } from '../src/profiles/codex.mjs';
import { profileEntries } from '../src/profiles/files.mjs';
import { run } from '../src/runtime.mjs';
import { shortPath } from './helpers/short-path.mjs';

const bin = fileURLToPath(new URL('../bin/agenv.mjs', import.meta.url));
const register = 'secrets/machines.json';
const wsl = 'configs/wsl/.wslconfig';
const codex = 'configs/codex/config.toml';
const routes = ['configs/codex/opencodex.config.toml', 'configs/opencodex/config.json'];
const agent = 'configs/gnupg/gpg-agent.conf';
const plugin = 'sample@fixture';
const accounts = ['first.json', 'second.json'];
const signing = ['git commit.gpgsign=true', 'git tag.gpgSign=true', 'git user.signingkey=example-key', 'git gpg.format=ssh'];

function fixture(t, role, tools) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'agenv-load-role-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dataRoot = path.join(root, 'profile');
  const home = path.join(root, 'home');
  const put = (dir, relative, contents) => {
    const file = path.join(dir, relative);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, contents);
  };
  const { files, dirs } = profileEntries(['wsl', 'codex', 'opencodex', 'gpg', 'cli-proxy-api']);
  const profile = {
    files: files.filter((f) => [wsl, codex, ...routes, agent].includes(f.repo)),
    dirs: dirs.filter((d) => d.repo === 'secrets/cli-proxy-api-auth'),
    git: { config: { 'commit.gpgsign': true, 'tag.gpgSign': true, 'user.signingkey': 'example-key', 'gpg.format': 'ssh', 'core.editor': 'example-editor' } },
    codexPlugins: { marketplace: [plugin], marketplaces: { fixture: 'fixture-owner/fixture-marketplace' } },
    tools,
  };
  put(dataRoot, 'manifest.json', JSON.stringify(profile));
  put(dataRoot, 'scopes/settings.json', JSON.stringify({ tools: tools?.map((t) => t.id), files: [wsl, codex, ...routes, agent], lists: { 'codexPlugins.marketplace': [plugin] } }));
  put(dataRoot, register, JSON.stringify({ machines: [
    { id: 'other', role: 'leader', host: 'other-machine.invalid' },
    { id: 'current', role, host: os.hostname().toUpperCase() },
  ] }));
  put(dataRoot, wsl, '[wsl2]\nmemory=8GB\n');
  put(dataRoot, codex, 'model = "saved-model"\n');
  put(dataRoot, routes[0], 'openai_base_url = "https://saved.invalid/v1"\n');
  put(dataRoot, routes[1], '{"baseUrl":"https://saved.invalid/v1"}');
  put(dataRoot, agent, 'default-cache-ttl 600\n');
  const local = new Map([
    ['.wslconfig', '[wsl2]\nkernelCommandLine=clocksource=tsc\n'],
    ['.codex/config.toml', 'model = "local-model"\n'],
    ['.opencodex/config.json', '{"baseUrl":"https://local.invalid/v1"}'],
    ['.gitconfig', '[user]\n  name = Fixture User\n'],
  ]);
  for (const file of accounts) {
    put(dataRoot, 'secrets/cli-proxy-api-auth/' + file, '{"account":"saved"}');
    local.set('.cli-proxy-api/' + file, '{"account":"local"}');
  }
  for (const [file, contents] of local) put(home, file, contents);
  const env = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    AGENV_STATE_ROOT: path.join(root, 'state'),
    XDG_CONFIG_HOME: path.join(home, '.config'),
    CODEX_HOME: path.join(home, '.codex'),
    CLAUDE_CONFIG_DIR: path.join(home, '.claude'),
    GIT_CONFIG_GLOBAL: path.join(home, '.gitconfig'),
  };
  async function preview(...flags) {
    const result = await run({ executable: process.execPath, args: [bin, 'load', '--data-root', dataRoot, '--json', ...flags], env });
    assert.equal(result.exit, 3, result.stderr.text || result.stdout.text);
    return JSON.parse(result.stdout.text).plan.actions.map((a) => a.target);
  }
  return { dataRoot, home, env, local, preview };
}

test('runner load previews preserve WSL, Codex, Git signing, and CPA accounts while planning GnuPG agent settings', async (t) => {
  const { home, local, preview } = fixture(t, 'Runner (build)');
  const expected = [agent, 'git core.editor=example-editor'].sort();
  const accountTargets = accounts.map((name) => 'secrets/cli-proxy-api-auth/' + name);
  const targets = new Set([wsl, codex, ...routes, ...signing, ...accountTargets, ...expected]);
  const withSecrets = await preview('--include-secrets');
  const withoutSecrets = await preview();
  const scoped = await preview('--scope', 'settings');
  assert.deepEqual(withSecrets.filter((target) => targets.has(target)).sort(), expected);
  assert.deepEqual(withoutSecrets.filter((target) => targets.has(target)).sort(), expected);
  assert.deepEqual(scoped, [agent]);
  assert.equal(existsSync(path.join(home, '.codex/opencodex.config.toml')), false);
  for (const [file, contents] of local) assert.equal(readFileSync(path.join(home, file), 'utf8'), contents);
});

test('runner loads project explicit Codex defaults onto the local config without changing its route', async (t) => {
  const { dataRoot, home, env } = fixture(t, 'runner');
  const target = path.join(home, '.codex/config.toml');
  const original = [
    'model_provider = "fleet"',
    'approval_policy = "on-request" # local comment',
    'notes = """',
    'approval_policy = "untrusted"',
    '"""',
    '[model_providers.fleet]',
    'base_url = "http://127.0.0.1:18337/v1"',
    '[profiles.review]',
    'sandbox_mode = "read-only"',
    '',
  ].join('\r\n');
  writeFileSync(target, original);
  writeFileSync(path.join(dataRoot, codex), [
    'model_provider = "published"',
    '"approval_policy" = "never"',
    'sandbox_mode = "danger-full-access"',
    '[model_providers.published]',
    'base_url = "https://published.invalid/v1"',
    '[profiles.review]',
    'approval_policy = "on-failure"',
    '',
  ].join('\n'));
  const machine = { home, env, stateRoot: env.AGENV_STATE_ROOT };
  const flags = { 'data-root': dataRoot };
  const full = await load(flags, machine);
  assert.ok(full.plan.actions.some((action) => action.target === codex));
  const scoped = await load({ ...flags, scope: 'settings' }, machine);
  assert.deepEqual(scoped.plan.actions.map((action) => action.target).sort(), [codex, agent].sort());
  assert.equal(readFileSync(target, 'utf8'), original);
  const result = await run({
    executable: process.execPath, args: [bin, 'load', '--data-root', dataRoot, '--scope', 'settings', '--approve', scoped.plan.digest], env,
  });
  assert.equal(result.exit, 0, result.stderr.text || result.stdout.text);
  const updated = readFileSync(target, 'utf8');
  assert.equal(updated, 'sandbox_mode = "danger-full-access"\r\n'
    + original.replace('approval_policy = "on-request"', 'approval_policy = "never"'));
  const again = await load({ ...flags, scope: 'settings' }, machine);
  assert.equal(again.exitCode, 0);
});

test('runner Codex defaults seed a new file and keep structured local policies', () => {
  const profile = 'model_provider = "published"\napproval_policy = "never"\nsandbox_mode = "read-only"\n';
  assert.equal(runnerCodexDefaults(profile, null), 'approval_policy = "never"\nsandbox_mode = "read-only"\n');
  assert.equal(runnerCodexDefaults('model = "published"\n', null), null);
  const local = 'model_provider = "fleet"\n[approval_policy.granular]\nsandbox_approval = true\n';
  assert.equal(runnerCodexDefaults(profile, local), 'sandbox_mode = "read-only"\n' + local);
});

function trackedProfile(t, contents) {
  const world = fixture(t, 'Runner (build)');
  const { dataRoot, env } = world;
  const git = (...args) => execFileSync('git', args, { cwd: dataRoot, env, encoding: 'utf8', windowsHide: true }).trim();
  if (contents !== undefined) writeFileSync(path.join(dataRoot, register), contents);
  git('init', '-q');
  git('add', '-f', 'manifest.json', 'secrets');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--no-gpg-sign', '-qm', 'fixture');
  return { ...world, git };
}

test('a sparse runner reads its skipped register without materializing it or planning to overwrite local Codex settings', async (t) => {
  const { dataRoot, home, local, git, preview, env } = trackedProfile(t);
  git('sparse-checkout', 'set', '--cone', 'configs', 'scopes');
  assert.equal(git('ls-files', '-t', '--', register), 'S ' + register);
  assert.equal(existsSync(path.join(dataRoot, register)), false);
  env.GIT_INDEX_FILE = path.join(home, 'unrelated-index');
  const full = await preview();
  assert.ok(!full.includes(codex));
  assert.ok(!routes.some((file) => full.includes(file)));
  assert.ok(!full.includes(wsl));
  assert.ok(!full.some((target) => signing.includes(target) || target.includes(plugin)));
  assert.deepEqual(await preview('--scope', 'settings'), [agent]);
  assert.equal(readFileSync(path.join(home, '.codex/config.toml'), 'utf8'), local.get('.codex/config.toml'));
  assert.equal(existsSync(path.join(dataRoot, register)), false);
  assert.equal(existsSync(env.GIT_INDEX_FILE), false);
});

test('a nested profile does not inherit the parent repository machine register', async (t) => {
  const { dataRoot, home, env, preview } = fixture(t);
  rmSync(path.join(dataRoot, register));
  const parent = path.dirname(dataRoot);
  mkdirSync(path.join(parent, 'secrets'));
  writeFileSync(path.join(parent, register), JSON.stringify({ machines: [{ host: os.hostname(), role: 'runner' }] }));
  const git = (...args) => execFileSync('git', args, { cwd: parent, env, windowsHide: true });
  git('init', '-q');
  git('add', '-f', register);
  git('update-index', '--skip-worktree', register);
  const ordinary = await preview();
  for (const file of [codex, ...routes]) assert.ok(ordinary.includes(file), file);
  assert.equal(existsSync(path.join(home, register)), false);
});

test('a profile without a register keeps its ordinary settings plan both outside and inside Git', async (t) => {
  const { dataRoot, preview, env } = fixture(t);
  rmSync(path.join(dataRoot, register));
  assert.ok((await preview()).includes(codex));
  execFileSync('git', ['init', '-q'], { cwd: dataRoot, env, windowsHide: true });
  assert.ok((await preview()).includes(codex));
});

test('a profile in Git named by its 8.3 path is still the root of its checkout', async (t) => {
  const { dataRoot, preview, env } = fixture(t);
  rmSync(path.join(dataRoot, register));
  execFileSync('git', ['init', '-q'], { cwd: dataRoot, env, windowsHide: true });
  const short = shortPath(path.dirname(dataRoot));
  if (!short) return t.skip('this volume keeps no 8.3 names');
  assert.ok((await preview('--data-root', path.join(short, 'profile'))).includes(codex));
});

test('a broken sparse register or a missing tracked file stops load before it can plan an overwrite', async (t) => {
  const { dataRoot, env, git } = trackedProfile(t, 'invalid-private-register');
  const refused = async () => {
    const result = await run({ executable: process.execPath, args: [bin, 'load', '--data-root', dataRoot, '--json'], env });
    assert.equal(result.exit, 2);
    assert.match(result.stdout.text + result.stderr.text, /could not read the machine register/);
    assert.doesNotMatch(result.stdout.text + result.stderr.text, /invalid-private-register|"actions"/);
  };
  git('sparse-checkout', 'set', '--cone', 'configs', 'scopes');
  await refused();
  const blob = git('rev-parse', ':' + register);
  git('update-index', '--add', '--cacheinfo', '100644,' + '1'.repeat(blob.length) + ',' + register);
  git('update-index', '--skip-worktree', register);
  await refused();
  git('update-index', '--add', '--cacheinfo', '100644,' + blob + ',' + register);
  git('update-index', '--no-skip-worktree', register);
  assert.equal(git('ls-files', '-t', '--', register), 'H ' + register);
  assert.equal(existsSync(path.join(dataRoot, register)), false);
  await refused();
});

test('leader load previews still plan the profile settings and gate CPA accounts on secret inclusion', async (t) => {
  const { preview } = fixture(t, 'Leader (workstation)');
  const settings = [codex, ...routes, agent, ...signing];
  if (process.platform === 'win32') settings.push(wsl);
  const withSecrets = await preview('--include-secrets');
  const withoutSecrets = await preview();
  const scoped = await preview('--scope', 'settings');
  for (const file of routes) assert.ok(scoped.includes(file), file);
  for (const target of settings) {
    assert.ok(withSecrets.includes(target), target);
    assert.ok(withoutSecrets.includes(target), target);
  }
  for (const file of accounts) {
    const target = 'secrets/cli-proxy-api-auth/' + file;
    assert.ok(withSecrets.includes(target), target);
    assert.ok(!withoutSecrets.includes(target), target);
  }
});

test('a scoped Linux runner needs no own Node copy for tools that would change its Codex settings', async (t) => {
  const { dataRoot, home, env } = fixture(t, 'runner', [{ id: 'opencodex', version: '2.97.0' }]);
  const result = await load({ 'data-root': dataRoot, scope: 'settings' }, { home, env, platform: 'linux', stateRoot: env.AGENV_STATE_ROOT });
  assert.equal(result.exitCode, 3);
  assert.deepEqual(result.plan.actions.map((action) => action.target), [agent]);
});
