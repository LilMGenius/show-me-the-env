import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { load } from '../src/commands/load.mjs';
import { profileEntries } from '../src/profiles/files.mjs';
import { run } from '../src/runtime.mjs';

const bin = fileURLToPath(new URL('../bin/agenv.mjs', import.meta.url));
const register = 'secrets/machines.json';
const wsl = 'configs/wsl/.wslconfig';
const codex = 'configs/codex/config.toml';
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
  const { files, dirs } = profileEntries(['wsl', 'codex', 'gpg', 'cli-proxy-api']);
  const profile = {
    files: files.filter((f) => [wsl, codex, agent].includes(f.repo)),
    dirs: dirs.filter((d) => d.repo === 'secrets/cli-proxy-api-auth'),
    git: { config: { 'commit.gpgsign': true, 'tag.gpgSign': true, 'user.signingkey': 'example-key', 'gpg.format': 'ssh', 'core.editor': 'example-editor' } },
    codexPlugins: { marketplace: [plugin], marketplaces: { fixture: 'fixture-owner/fixture-marketplace' } },
    tools,
  };
  put(dataRoot, 'manifest.json', JSON.stringify(profile));
  put(dataRoot, 'scopes/settings.json', JSON.stringify({ tools: tools?.map((t) => t.id), files: [wsl, codex, agent], lists: { 'codexPlugins.marketplace': [plugin] } }));
  put(dataRoot, register, JSON.stringify({ machines: [
    { id: 'other', role: 'leader', host: 'other-machine.invalid' },
    { id: 'current', role, host: os.hostname().toUpperCase() },
  ] }));
  put(dataRoot, wsl, '[wsl2]\nmemory=8GB\n');
  put(dataRoot, codex, 'model = "saved-model"\n');
  put(dataRoot, agent, 'default-cache-ttl 600\n');
  const local = new Map([
    ['.wslconfig', '[wsl2]\nkernelCommandLine=clocksource=tsc\n'],
    ['.codex/config.toml', 'model = "local-model"\n'],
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

test('load ignores the deprecated CLIProxyAPI tool pin in full and scoped plans', async (t) => {
  const { preview } = fixture(t, 'Leader (workstation)', [{ id: 'cli-proxy-api', version: '8.1.23' }]);
  for (const targets of [await preview(), await preview('--scope', 'settings')]) {
    assert.ok(targets.includes(agent));
    assert.ok(targets.every((target) => !target.includes('cli-proxy-api')));
  }
});

test('runner load previews preserve WSL, Codex, Git signing, and CPA accounts while planning GnuPG agent settings', async (t) => {
  const { home, local, preview } = fixture(t, 'Runner (build)');
  const expected = [agent, 'git core.editor=example-editor'].sort();
  const accountTargets = accounts.map((name) => 'secrets/cli-proxy-api-auth/' + name);
  const targets = new Set([wsl, codex, ...signing, ...accountTargets, ...expected]);
  const withSecrets = await preview('--include-secrets');
  const withoutSecrets = await preview();
  const scoped = await preview('--scope', 'settings');
  assert.deepEqual(withSecrets.filter((target) => targets.has(target)).sort(), expected);
  assert.deepEqual(withoutSecrets.filter((target) => targets.has(target)).sort(), expected);
  assert.deepEqual(scoped, [agent]);
  for (const [file, contents] of local) assert.equal(readFileSync(path.join(home, file), 'utf8'), contents);
});

test('leader load previews still plan the profile settings and gate CPA accounts on secret inclusion', async (t) => {
  const { preview } = fixture(t, 'Leader (workstation)');
  const settings = [codex, agent, ...signing];
  if (process.platform === 'win32') settings.push(wsl);
  const withSecrets = await preview('--include-secrets');
  const withoutSecrets = await preview();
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
