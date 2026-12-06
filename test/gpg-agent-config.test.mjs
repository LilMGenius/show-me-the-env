import assert from 'node:assert/strict';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { openJournal } from '../src/journal.mjs';
import { applyLoad, planLoad } from '../src/load.mjs';
import { profileEntries } from '../src/profiles/files.mjs';
import { commitSave, prepareSave } from '../src/save.mjs';

const repo = 'configs/gnupg/gpg-agent.conf';
const live = '.gnupg/gpg-agent.conf';
const agent = { repo, live: '{HOME}/' + live, optional: true, rewritePaths: true };
const profile = { files: [agent], dirs: [] };
const config = (home) => 'pinentry-program ' + home + '/bin/pinentry\ndefault-cache-ttl 600\n';
const write = (file, text) => { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, text); };
function setup(t, manifest = profile) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'agenv-gpg-config-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dataRoot = path.join(root, 'profile');
  const home = path.join(root, 'source');
  const target = path.join(root, 'target');
  const stateRoot = path.join(root, 'state');
  mkdirSync(home);
  mkdirSync(target);
  write(path.join(dataRoot, 'manifest.json'), JSON.stringify(manifest));
  const save = (p = manifest, rest = {}) => prepareSave({ profile: p, dataRoot, home, ...rest });
  const plan = (p = manifest) => planLoad({ profile: p, dataRoot, home: target });
  const apply = (planned) => applyLoad({ planned, approval: planned.digest, stateRoot, journal: openJournal({ stateRoot, home: target }) });
  return { dataRoot, home, target, save, plan, apply };
}

test('GnuPG owns one optional settings file, not a directory or a secret', () => {
  assert.deepEqual(profileEntries(['gpg']), profile);
});

test('save and approved configure round-trip pinentry and TTL, with no change to the target key store', async (t) => {
  const { dataRoot, home, target, save, plan, apply } = setup(t);
  write(path.join(home, live), config(home));
  const keys = path.join(target, '.gnupg/private-keys-v1.d/example.key');
  write(keys, 'unchanged synthetic fixture');
  const prepared = await save();
  assert.equal(prepared.status, 'needs-consent');
  assert.deepEqual(commitSave(prepared, { approval: prepared.preview.digest }).written, [repo]);
  assert.ok(!readFileSync(path.join(dataRoot, repo), 'utf8').includes(home));
  const planned = plan();
  assert.equal(planned.plan.actions.length, 1);
  assert.equal(planned.plan.actions[0].action.operation, 'configure');
  await apply(planned);
  assert.equal(readFileSync(path.join(target, live), 'utf8'), config(target));
  assert.equal(readFileSync(keys, 'utf8'), 'unchanged synthetic fixture');
  assert.equal(plan().plan.actions.length, 0);
});

test('no aliases, directory captures or other key-store paths gain the save exception', async (t) => {
  const { home, save } = setup(t);
  write(path.join(home, live), config(home));
  write(path.join(home, '.gnupg/gpg.conf'), 'no-greeting');
  write(path.join(home, '.gnupg/private-keys-v1.d/example.key'), 'synthetic key bytes');
  const p = { files: [
    { ...agent, live: '{HOME}/.gnupg/gpg.conf' },
    { ...agent, repo: 'configs/other/agent.conf' },
    { repo: 'configs/gnupg/example.key', live: '{HOME}/.gnupg/private-keys-v1.d/example.key' },
  ], dirs: [{ repo: 'configs/gnupg', live: '{HOME}/.gnupg', include: 'gpg-agent.conf' }] };
  const prepared = await save(p, { includeSecrets: true });
  assert.equal(prepared.preview.blocked, true);
  assert.equal(prepared.preview.changes.length, 0);
  assert.equal(prepared.preview.refused.length, 4);
});

test('the exception never follows a junction in the key-store path or a hard-linked file', async (t) => {
  const { dataRoot, home, target, save, plan } = setup(t);
  const file = path.join(home, live);
  const key = path.join(home, 'example.key');
  write(key, 'synthetic key bytes');
  mkdirSync(path.dirname(file));
  linkSync(key, file);
  assert.equal((await save()).preview.blocked, true);
  assert.equal(existsSync(path.join(dataRoot, repo)), false);
  write(path.join(dataRoot, repo), config('{HOME}'));
  symlinkSync(path.dirname(file), path.join(target, '.gnupg'), 'junction');
  assert.throws(plan, /not a plain/);
  assert.equal(readFileSync(key, 'utf8'), 'synthetic key bytes');
});
