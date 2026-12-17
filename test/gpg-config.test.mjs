import assert from 'node:assert/strict';
import { linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { openJournal } from '../src/journal.mjs';
import { applyLoad, planLoad } from '../src/load.mjs';
import { profileEntries } from '../src/profiles/files.mjs';
import { run } from '../src/runtime.mjs';
import { commitSave, prepareSave } from '../src/save.mjs';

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
