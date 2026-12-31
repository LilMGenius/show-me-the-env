// The Windows Documents folder, which can stand outside the home (src/profiles/files.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { applyLoad, planLoad } from '../src/profiles/load.mjs';
import { commitSave, prepareSave } from '../src/profiles/save.mjs';
import { profileLivePath } from '../src/profiles/files.mjs';
import { parse } from '../src/schema.mjs';
import { openJournal } from '../src/journal.mjs';
import { machine, put } from './helpers/restore.mjs';

test('a Windows known Documents folder redirects only the declared PowerShell profile', () => {
  const repo = 'configs/shell/powershell-profile.ps1';
  const live = '{HOME}/Documents/PowerShell/Microsoft.PowerShell_profile.ps1';
  const ctx = { platform: 'win32', home: 'C:\\Profiles\\Example', documents: 'C:\\Profiles\\Example\\OneDrive\\\uBB38\uC11C' };
  assert.equal(profileLivePath(repo, live, ctx), ctx.documents + '\\PowerShell\\Microsoft.PowerShell_profile.ps1');
  assert.equal(profileLivePath(repo, '{HOME}/custom.ps1', ctx), ctx.home + '\\custom.ps1');
  assert.throws(() => profileLivePath(repo, live, { ...ctx, documents: 'D:\\Shared' }), /outside the home/);
});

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

test('new and saved PowerShell profile mappings reach the same localized Windows folder', () => {
  const repo = 'configs/shell/powershell-profile.ps1';
  const ctx = { platform: 'win32', home: 'C:\\Profiles\\Example', documents: 'C:\\Profiles\\Example\\OneDrive\\문서' };
  const expected = ctx.documents + '\\PowerShell\\Microsoft.PowerShell_profile.ps1';
  for (const root of ['{DOCUMENTS}', '{HOME}/Documents']) {
    const live = root + '/PowerShell/Microsoft.PowerShell_profile.ps1';
    const [entry] = parse('profile-manifest', { files: [{ repo, live, windowsOnly: true }] }).files;
    assert.equal(profileLivePath(entry.repo, entry.live, ctx), expected);
  }
  assert.throws(() => parse('profile-manifest', { files: [{ repo: 'configs/shell/other.ps1',
    live: '{DOCUMENTS}/PowerShell/Microsoft.PowerShell_profile.ps1', windowsOnly: true }] }), /profile-manifest failed validation/);
});
