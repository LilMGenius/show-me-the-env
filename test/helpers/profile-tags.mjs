// A temporary profile repository with a temporary bare remote; no real profile is read or written.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { main } from '../../bin/agenv.mjs';

// 2026-12-11 01:02:03 UTC is 2026-12-10 15:02:03 in Honolulu, a zone ten hours behind UTC with no daylight time,
// so a name taken in UTC or in the machine's own zone would differ from the one the profile's zone gives.
export const CLOCK = Date.UTC(2026, 11, 11, 1, 2, 3);
export const ZONE = 'Pacific/Honolulu';
export const NAME = 'v26.1210.150203';

export const SEOUL = 'Asia/Seoul';
export const at = (wall) => Date.parse(wall + '+09:00') / 1000;

// A home holding the snapshot repository save commits into (<home>/.agenv) with a bare origin beside it. The
// global git config is the test's own: an invented identity, no signing and no hooks.
export function world(t, { snapshotTags = { timeZone: ZONE } } = {}) {
  const home = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'agenv-tags-')));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const env = { ...process.env, HOME: home, USERPROFILE: home, AGENV_STATE_ROOT: path.join(home, 'state'), GIT_CONFIG_GLOBAL: path.join(home, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1' };
  for (const k of ['AGENV_DATA_ROOT', 'GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE']) delete env[k];
  writeFileSync(env.GIT_CONFIG_GLOBAL, '[user]\n\tname = Example Person\n\temail = person@example.invalid\n[commit]\n\tgpgsign = false\n[tag]\n\tgpgSign = false\n[core]\n\thooksPath = no-hooks\n\tautocrlf = false\n[init]\n\tdefaultBranch = main\n');
  const git = (cwd, args, extra = {}) => execFileSync('git', args, { cwd, env: { ...env, ...extra }, encoding: 'utf8' }).trim();
  const remote = path.join(home, 'remote.git');
  const dir = path.join(home, '.agenv');
  git(home, ['init', '-q', '--bare', '-b', 'main', remote]);
  git(home, ['init', '-q', '-b', 'main', dir]);
  git(dir, ['remote', 'add', 'origin', remote]);
  const manifest = (tags) => writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ files: [{ repo: 'configs/example/settings.json', live: '{HOME}/.example/settings.json' }], dirs: [], ...(tags === undefined ? {} : { snapshotTags: tags }) }, null, 2) + '\n');
  manifest(snapshotTags);
  writeFileSync(path.join(dir, '.gitignore'), '*.local*\n');
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', 'start'], { GIT_AUTHOR_DATE: '@1764547200 +0000', GIT_COMMITTER_DATE: '@1764547200 +0000' });
  git(dir, ['push', '-q', '-u', 'origin', 'main']);
  const start = git(dir, ['rev-parse', 'HEAD']);
  mkdirSync(path.join(home, '.example'), { recursive: true });
  const live = (text) => writeFileSync(path.join(home, '.example', 'settings.json'), text);
  live('{"theme":"dark"}\n');
  const m = { home, env, platform: process.platform, arch: process.arch, stateRoot: path.join(home, 'state'), now: () => CLOCK };
  const tagsAt = (args) => git(home, args).split('\n').filter(Boolean).sort();
  const cli = async (...args) => { const r = await main([...args, '--data-root', dir, '--json'], env); let json = null; try { json = JSON.parse(r.text); } catch { /* a usage error prints text */ } return { exit: r.exitCode, text: r.text, note: r.text.slice(0, 300), json }; };
  return {
    home, dir, remote, env, m, git, live, manifest, start, cli,
    localTags: () => tagsAt(['-C', dir, 'tag', '--list']),
    remoteTags: () => tagsAt(['--git-dir', remote, 'tag', '--list']),
    // Tags written straight into both repositories, as earlier saves would have left them.
    seed: (names, commit = 'HEAD') => { for (const n of names) git(dir, ['tag', n, commit]); git(dir, ['push', '-q', 'origin', ...names.map((n) => 'refs/tags/' + n)]); },
    // A commit made outside save, as the hourly ignored-file sync or a person makes one: plain git, dated at seconds.
    commit: (message, seconds) => { git(dir, ['commit', '-q', '--allow-empty', '-m', message], { GIT_AUTHOR_DATE: '@' + seconds + ' +0000', GIT_COMMITTER_DATE: '@' + seconds + ' +0000' }); return git(dir, ['rev-parse', 'HEAD']); },
    push: () => git(dir, ['push', '-q', 'origin', 'main']),
    // What the push workflow does: the preview with its digest, then the same command approving that digest.
    sync: async () => {
      const preview = await cli('tags', 'sync');
      assert.equal(preview.exit, 3, preview.note);
      const done = await cli('tags', 'sync', '--approve', preview.json.preview.digest);
      assert.equal(done.exit, 0, done.note);
      return preview.json.preview;
    },
  };
}
