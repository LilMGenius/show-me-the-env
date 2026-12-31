import assert from 'node:assert/strict';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { whichAll } from '../src/adapters.mjs';
import { load } from '../src/commands/load.mjs';
import { save } from '../src/commands/save.mjs';
import { openJournal } from '../src/journal.mjs';
import { applyLoad, planLoad } from '../src/profiles/load.mjs';
import { profileEntries } from '../src/profiles/files.mjs';
import { run } from '../src/runtime.mjs';
import { commitSave, prepareSave } from '../src/profiles/save.mjs';
import { gpgProgram } from '../src/signing.mjs';

const agent = { repo: 'configs/gnupg/gpg-agent.conf', live: '{HOME}/.gnupg/gpg-agent.conf', optional: true };
const config = 'default-cache-ttl 600\nmax-cache-ttl 1800\n';

function world(t, profile) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'agenv-gpg-config-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, 'source');
  const dataRoot = path.join(root, 'profile');
  mkdirSync(path.join(home, '.gnupg', 'private-keys-v1.d'), { recursive: true });
  mkdirSync(dataRoot);
  writeFileSync(path.join(dataRoot, 'manifest.json'), JSON.stringify(profile));
  return { root, home, dataRoot, profile };
}

test('the GnuPG profile can save and configure the agent settings without copying its key store', async (t) => {
  const profile = profileEntries(['gpg']);
  const w = world(t, profile);
  writeFileSync(path.join(w.home, '.gnupg', 'gpg-agent.conf'), config);
  writeFileSync(path.join(w.home, '.gnupg', 'private-keys-v1.d', 'dummy.key'), 'synthetic key material');
  const saved = await prepareSave(w);
  assert.deepEqual(saved.preview.changes.map(({ path }) => path), [agent.repo]);
  commitSave(saved, { approval: saved.preview.digest });

  const home = path.join(w.root, 'target');
  mkdirSync(home);
  const stateRoot = path.join(w.root, 'state');
  const journal = openJournal({ stateRoot, home });
  const planned = planLoad({ dataRoot: w.dataRoot, profile, home });
  const result = await applyLoad({ planned, approval: planned.digest, stateRoot, journal });
  assert.equal(result.exitCode, 0);
  assert.equal(readFileSync(path.join(home, '.gnupg', 'gpg-agent.conf'), 'utf8'), config);
  assert.deepEqual(planLoad({ dataRoot: w.dataRoot, profile, home }).plan.actions, []);
});

test('save --select gpg adds the agent settings to an older profile', async (t) => {
  const { root, home, dataRoot } = world(t, { files: [], dirs: [] });
  writeFileSync(path.join(home, '.gnupg', 'gpg-agent.conf'), config);
  const bin = fileURLToPath(new URL('../bin/agenv.mjs', import.meta.url));
  const result = await run({
    executable: process.execPath,
    args: [bin, 'save', '--data-root', dataRoot, '--select', 'gpg', '--json'],
    env: { ...process.env, HOME: home, USERPROFILE: home, AGENV_STATE_ROOT: path.join(root, 'state') },
  });
  assert.equal(result.exit, 3, result.stderr.text || result.stdout.text);
  const { preview } = JSON.parse(result.stdout.text);
  assert.deepEqual(preview.changes.map(({ path }) => path), [agent.repo, 'manifest.json']);
});

test('an agent config name does not grant access to another key store file or a key hard link', async (t) => {
  const renamed = { repo: 'configs/renamed/agent.conf', live: agent.live };
  const disguised = { ...agent, live: '{HOME}/.gnupg/another.conf' };
  const w = world(t, { files: [agent, renamed, disguised] });
  const key = path.join(w.home, '.gnupg', 'private-keys-v1.d', 'dummy.key');
  writeFileSync(key, 'synthetic key material');
  linkSync(key, path.join(w.home, '.gnupg', 'gpg-agent.conf'));
  writeFileSync(path.join(w.home, '.gnupg', 'another.conf'), config);
  const saved = await prepareSave(w);
  assert.deepEqual(saved.preview.refused.map(({ repo }) => repo), [agent.repo, renamed.repo, disguised.repo]);
  assert.deepEqual(saved.preview.changes, []);
});

const signing = { signingKeys: { repo: 'secrets/gpg', keys: ['A'.repeat(40)] } };

function commands(w, home = w.home) {
  const flags = { 'data-root': w.dataRoot };
  const machine = {
    platform: process.platform, arch: process.arch, home, stateRoot: path.join(home, 'state'),
    journal: () => openJournal({ stateRoot: path.join(home, 'state'), home }),
    env: { ...process.env, HOME: home, USERPROFILE: home },
  };
  return {
    save: (values) => save({ ...flags, ...values }, machine),
    load: (values) => load({ ...flags, ...values }, machine),
  };
}

test('ordinary save upgrades a signing profile and one approved load restores the declared policy', async (t) => {
  const w = world(t, signing);
  const source = commands(w);
  writeFileSync(path.join(w.home, '.gnupg', 'gpg-agent.conf'), config);
  const preview = await source.save();
  assert.deepEqual(preview.preview.changes.map((c) => c.path), [agent.repo, 'manifest.json']);
  assert.deepEqual(JSON.parse(readFileSync(path.join(w.dataRoot, 'manifest.json'))), signing);
  assert.equal((await source.save({ approve: preview.preview.digest })).status, 'changed');
  assert.deepEqual(JSON.parse(readFileSync(path.join(w.dataRoot, 'manifest.json'))), { ...signing, files: [agent] });
  assert.equal((await source.save()).status, 'satisfied');
  const home = path.join(w.root, 'fresh');
  mkdirSync(home);
  const target = commands(w, home);
  assert.equal((await target.save()).status, 'satisfied', 'a fresh machine must not delete the saved file');
  const plan = await target.load();
  assert.equal(plan.plan.actions.length, 1);
  assert.match(plan.warnings[0], /reload/);
  assert.equal((await target.load({ approve: plan.plan.digest })).status, 'changed');
  assert.equal(readFileSync(path.join(home, '.gnupg', 'gpg-agent.conf'), 'utf8'), config);
  const again = await target.load();
  assert.equal(again.status, 'satisfied');
  assert.equal(again.warnings, undefined);
});

test('load reports missing signing settings in both the plan and the human result without inventing a TTL', async (t) => {
  for (const profile of [signing, { ...signing, files: [agent] }]) {
    const w = world(t, profile);
    const result = await commands(w).load();
    assert.equal(result.plan.actions.length, 0);
    assert.match(result.warnings[0], /gpg-agent\.conf/);
    assert.ok(result.lines.some((l) => l.includes('gpg-agent.conf')));
    assert.ok(!result.lines.some((l) => l.includes('already matches')));
  }
  assert.equal((await commands(world(t, { files: [] })).load()).warnings, undefined);
});

// Git's installer puts only its cmd folder on PATH, so the gpg git signs with there is one no lookup finds.
test('gpg is the one Git ships when a Windows machine names none and has none on PATH', { skip: process.platform !== 'win32' }, async (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'agenv-gpg-shipped-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const [git] = await whichAll('git');
  const env = { SystemRoot: process.env.SystemRoot, PATHEXT: '.EXE', PATH: path.dirname(git), GIT_CONFIG_GLOBAL: path.join(root, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1' };
  const shipped = path.join(path.dirname(git), '..', 'usr', 'bin', 'gpg.exe');
  if (!existsSync(shipped) || (await whichAll('gpg', { env, platform: 'win32' })).length) return t.skip('this Git ships no gpg, or keeps it on PATH');
  assert.equal(path.resolve((await gpgProgram({ env, platform: 'win32' })) ?? ''), shipped);
  writeFileSync(path.join(root, 'gitconfig'), '[gpg]\n\tprogram = ' + JSON.stringify(process.execPath) + '\n');
  assert.equal(path.resolve(await gpgProgram({ env, platform: 'win32' })), process.execPath, 'a program git names comes first');
});

test('automatic enrollment still refuses a hard link to the key store', async (t) => {
  const w = world(t, signing);
  const key = path.join(w.home, '.gnupg', 'private-keys-v1.d', 'dummy.key');
  writeFileSync(key, 'synthetic key material');
  linkSync(key, path.join(w.home, '.gnupg', 'gpg-agent.conf'));
  const result = await commands(w).save();
  assert.deepEqual(result.preview.refused.map((r) => r.repo), [agent.repo]);
  assert.equal(result.status, 'failed');
});

test('restoring only the regular cache intervals leaves local SSH and pinentry settings alone', async (t) => {
  const w = world(t, { ...signing, files: [agent] });
  const local = path.join(w.home, '.gnupg', 'gpg-agent.conf');
  const extra = '# local\r\ndefault-cache-ttl-ssh 120\r\npinentry-timeout 60\r\n';
  writeFileSync(local, extra + 'default-cache-ttl 42\r\n');
  mkdirSync(path.dirname(path.join(w.dataRoot, agent.repo)), { recursive: true });
  writeFileSync(path.join(w.dataRoot, agent.repo), config);
  const target = commands(w);
  const plan = await target.load();
  const applied = await target.load({ approve: plan.plan.digest });
  assert.equal(applied.status, 'changed');
  assert.equal(readFileSync(local, 'utf8'), extra + config.replaceAll('\n', '\r\n'));
  assert.equal((await target.load()).status, 'satisfied');
});

test('a conflicting agent mapping is not silently replaced and an unrelated profile is untouched', async (t) => {
  const w = world(t, { ...signing, files: [{ ...agent, repo: 'configs/custom/agent.conf' }] });
  writeFileSync(path.join(w.home, '.gnupg', 'gpg-agent.conf'), config);
  const result = await commands(w).save();
  assert.equal(result.status, 'failed');
  assert.equal(result.preview.changes.length, 0);
  const plain = world(t, { files: [] });
  writeFileSync(path.join(plain.home, '.gnupg', 'gpg-agent.conf'), config);
  assert.equal((await commands(plain).save()).status, 'satisfied');
});
