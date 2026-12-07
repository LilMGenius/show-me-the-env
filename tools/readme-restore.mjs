// Reproduce the README's one-setting comparison in disposable homes, with no remotes.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = mkdtempSync(path.join(os.tmpdir(), 'agenv-readme-'));
const bin = fileURLToPath(new URL('../bin/agenv.mjs', import.meta.url));
const setting = '.codex/config.toml';
const sample = 'model = "sample"\n';
const home = (name) => {
  const dir = path.join(root, name);
  mkdirSync(path.join(dir, '.codex'), { recursive: true });
  return dir;
};
const envFor = (dir) => ({
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(AGENV_|GIT_)/i.test(name))),
  HOME: dir, USERPROFILE: dir, APPDATA: path.join(dir, 'appdata'), LOCALAPPDATA: path.join(dir, 'localappdata'),
  XDG_CONFIG_HOME: path.join(dir, 'config'), XDG_DATA_HOME: path.join(dir, 'data'), XDG_CACHE_HOME: path.join(dir, 'cache'),
  GIT_CONFIG_GLOBAL: path.join(root, 'empty.gitconfig'), GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0',
});
function call(program, args, cwd, expected = 0) {
  const result = spawnSync(program, args, { cwd, env: envFor(cwd), encoding: 'utf8', timeout: 60_000 });
  if (result.error) throw result.error;
  assert.equal(result.status, expected, result.stderr || result.stdout);
  return result.stdout;
}
function agenv(command, homeDir, dataRoot, exit, digest) {
  const args = [bin, command, '--data-root', dataRoot, '--json'];
  if (digest) args.push('--approve', digest);
  return JSON.parse(call(process.execPath, args, homeDir, exit));
}
function cloneWithGit(source, dest, files) {
  call('git', ['init', '--quiet'], source);
  call('git', ['add', '--', ...files], source);
  call('git', ['-c', 'user.name=Example', '-c', 'user.email=example@example.com', '-c', 'commit.gpgSign=false', 'commit', '--quiet', '-m', 'Record sample setting'], source);
  call('git', ['-c', 'core.autocrlf=false', 'clone', '--quiet', source, dest], path.dirname(dest));
}
const ms = (start) => Math.round(performance.now() - start);
const writeSource = (dir) => writeFileSync(path.join(dir, setting), sample);

try {
  const source = home('agenv-source'), target = home('agenv-target');
  const gitSource = home('git-source'), gitTarget = home('git-target');
  const profile = path.join(root, 'profile'), clonedProfile = path.join(root, 'target-profile');
  mkdirSync(profile);
  writeSource(source);
  writeSource(gitSource);
  const { adapters } = JSON.parse(readFileSync(new URL('../adapters/profile-files.json', import.meta.url), 'utf8'));
  const entry = adapters.codex.files.find(({ repo }) => repo === 'configs/codex/config.toml');
  assert.ok(entry, 'Codex settings entry');
  writeFileSync(path.join(profile, 'manifest.json'), JSON.stringify({ files: [entry], dirs: [], tools: [] }));

  // Each timer includes capturing, local transfer and restoring; fixture setup is outside it.
  let start = performance.now();
  const { preview } = agenv('save', source, profile, 3);
  assert.ok(preview.digest);
  agenv('save', source, profile, 0, preview.digest);
  cloneWithGit(profile, clonedProfile, ['manifest.json', entry.repo]);
  const { plan } = agenv('load', target, clonedProfile, 3);
  assert.ok(plan.digest);
  const absentAfterPreview = !existsSync(path.join(target, setting));
  assert.ok(absentAfterPreview, 'preview must not write the setting');
  agenv('load', target, clonedProfile, 0, plan.digest);
  const agenvMs = ms(start);

  start = performance.now();
  const clone = path.join(root, 'git-clone');
  cloneWithGit(gitSource, clone, [setting]);
  copyFileSync(path.join(clone, setting), path.join(gitTarget, setting));
  const gitMs = ms(start);

  const afterAgenv = readFileSync(path.join(target, setting), 'utf8');
  const afterGit = readFileSync(path.join(gitTarget, setting), 'utf8');
  assert.equal(afterAgenv, sample);
  assert.equal(afterGit, sample);
  console.log(JSON.stringify({ platform: process.platform, node: process.version, agenv: {
    wallMs: agenvMs, savePreviewExit: 3, loadPreviewExit: 3, absentAfterPreview, restored: afterAgenv,
  }, gitAndCopy: { wallMs: gitMs, restored: afterGit } }, null, 2));
} finally {
  rmSync(root, { recursive: true, force: true });
}
