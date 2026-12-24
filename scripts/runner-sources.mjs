#!/usr/bin/env node
// Brings the skill sources deployed on this machine to the commits their publisher pushed, each on its own: one that cannot move is
// named with what stands in its way and left as it is, and every other one still moves. The runner task sends this file to each runner
// and runs it there, since a source's worktree is read and written many times and each call from the publisher costs an ssh session.
//   node runner-sources.mjs <base64 of { root, sources: [{ name, subs, sha, full }] }>
// prints one JSON line per source, { name, status, head, paths, reason }, and exits 0; status is one of
//   updated, current   the worktree <root>/skill-src/<name> holds sha, and paths names what was edited here on top of it
//   blocked            paths were edited here and hold text the publisher's history does not, so nothing of the source was touched
//   failed             git refused, for reason
// An edit whose exact bytes are in the commits being brought in was made here and landed there, so it blocks nothing: on 2026-12-24
// one such file held four sources of this publisher at old commits for hours while its edit had been on main all along.
import { spawnSync } from 'node:child_process';
import { existsSync, realpathSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const encodePlan = (plan) => Buffer.from(JSON.stringify(plan)).toString('base64');
// What the script printed, a line at a time; anything else on its output is not a result.
export function readResults(stdout) {
  return String(stdout ?? '').split(/\r?\n/).flatMap((line) => { try { const r = JSON.parse(line); return r?.name && r.status ? [r] : []; } catch { return []; } });
}

// The folders a sparse checkout keeps: the skill folders, the plugin manifests on the way to them, from which a host derives a linked
// skill's namespace, and the marketplace file that names the plugins' folders to a reader of the deployment (scripts/skill-sources.mjs).
function sparseFolders(subs) {
  const folders = new Set([...subs, '.agents/plugins']);
  for (const sub of subs) {
    for (let dir = path.posix.dirname(sub); ; dir = path.posix.dirname(dir)) {
      for (const manifest of ['.claude-plugin', '.codex-plugin']) folders.add(path.posix.join(dir, manifest));
      if (dir === '.') break;
    }
  }
  return [...folders].sort();
}

export function updateSource(root, { name, subs, sha, full }) {
  const worktree = path.join(root, 'skill-src', name);
  const run = (args) => spawnSync('git', args, { encoding: 'utf8', windowsHide: true, timeout: 600_000, maxBuffer: 64 << 20 });
  const git = (...args) => run(['-C', worktree, ...args]);
  const out = (r) => r.stdout.trim();
  const names = (r) => r.stdout.split('\0').filter(Boolean);
  const said = (r) => (r.stderr || r.stdout || r.error?.message || 'git exited ' + r.status).trim().replace(/\s*\r?\n\s*/g, ' | ').slice(0, 400);
  const head = () => out(git('rev-parse', 'HEAD'));
  const failed = (r) => ({ name, status: 'failed', head: existsSync(path.join(worktree, '.git')) ? head() : null, reason: said(r) });

  let made = false;
  if (!existsSync(path.join(worktree, '.git'))) {
    const added = run(['-c', 'core.symlinks=true', '--git-dir=' + path.join(root, name + '.git'), 'worktree', 'add', '-q', '--detach', '--no-checkout', worktree, sha]);
    if (added.status !== 0) return failed(added);
    made = true;
  }
  const at = head();
  // Is what this path holds now the text of some commit on the way to sha, or gone there as it is gone here?
  const landed = (file) => {
    if (!existsSync(path.join(worktree, file))) return git('cat-file', '-e', sha + ':' + file).status !== 0;
    const blob = out(git('hash-object', '--', file));
    return blob !== '' && git('log', '--format=', '--raw', '--no-abbrev', at + '..' + sha, '--', ':(literal)' + file).stdout.split(/\s+/).includes(blob);
  };
  if (!made) {
    const changed = git('diff', '--name-only', '--no-renames', '-z', 'HEAD');
    if (changed.status !== 0) return failed(changed);
    const edited = names(changed);
    // A file git never tracked here, where the new commit has one. A sparse checkout writes over it without a word (git 2.55), so it
    // is looked for before git is asked to move.
    const added = names(git('diff', '--name-only', '--no-renames', '--diff-filter=A', '-z', at, sha)).filter((file) => !edited.includes(file) && existsSync(path.join(worktree, file)));
    const blocking = [...edited, ...added].filter((file) => !landed(file));
    if (blocking.length) return { name, status: at === sha ? 'current' : 'blocked', head: at, paths: blocking };
    for (const file of edited) {
      const known = git('cat-file', '-e', 'HEAD:' + file).status === 0;
      const back = known ? git('checkout', '-q', 'HEAD', '--', ':(literal)' + file) : git('rm', '-q', '-f', '--cached', '--', ':(literal)' + file);
      if (back.status !== 0) return failed(back);
      if (!known && existsSync(path.join(worktree, file))) unlinkSync(path.join(worktree, file));
    }
    for (const file of added) unlinkSync(path.join(worktree, file));
  }

  const sparse = git('config', '--bool', 'core.sparseCheckout').stdout.trim() === 'true';
  const wanted = sparseFolders(subs);
  const shaped = full ? !sparse && !made : sparse && out(git('sparse-checkout', 'list')).split(/\r?\n/).sort().join('\n') === wanted.join('\n');
  if (shaped && at === sha) return { name, status: 'current', head: at };
  if (!shaped) {
    const layout = full ? git('sparse-checkout', 'disable') : git('sparse-checkout', 'set', '--cone', ...wanted);
    if (layout.status !== 0) return failed(layout);
  }
  const moved = git('checkout', '-q', '--detach', sha);
  if (moved.status !== 0) return failed(moved);
  return head() === sha ? { name, status: 'updated', head: sha } : { name, status: 'failed', head: head(), reason: 'the checkout did not reach ' + sha };
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { root, sources } = JSON.parse(Buffer.from(process.argv[2] ?? '', 'base64').toString('utf8') || '{"sources":[]}');
  for (const source of sources) {
    let result;
    try { result = updateSource(root, source); } catch (e) { result = { name: source.name, status: 'failed', head: null, reason: e.message }; }
    console.log(JSON.stringify(result));
  }
}
