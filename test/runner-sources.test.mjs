// scripts/runner-sources.mjs moves each deployed source on its own. A source somebody edited in place is named with the paths of the
// edits and left as it is; on 2026-12-24 one edited file had held a whole machine back, six sources behind it included, and that edit
// was already on main.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { encodePlan, readResults, updateSource } from '../scripts/runner-sources.mjs';

const SCRIPT = path.resolve(import.meta.dirname, '../scripts/runner-sources.mjs');
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));

// A runner folder holding a bare repository, and an author who commits into it.
function runner(t, name = 'kit') {
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'agenv-sources-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const author = path.join(root, 'author-' + name);
  const git = (dir, ...args) => execFileSync('git', ['-C', dir, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], { encoding: 'utf8', windowsHide: true, env, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  mkdirSync(author);
  git(author, 'init', '-q');
  execFileSync('git', ['init', '-q', '--bare', path.join(root, name + '.git')], { env, windowsHide: true });
  git(path.join(root, name + '.git'), 'config', 'core.autocrlf', 'false');
  const land = (files) => {
    for (const [file, text] of Object.entries(files)) {
      if (text === null) { rmSync(path.join(author, file)); continue; }
      mkdirSync(path.dirname(path.join(author, file)), { recursive: true });
      writeFileSync(path.join(author, file), text);
    }
    git(author, 'add', '-A');
    git(author, 'commit', '-q', '-m', 'land');
    git(author, 'push', '-q', path.join(root, name + '.git'), 'HEAD:refs/skills/main');
    return git(author, 'rev-parse', 'HEAD');
  };
  const at = (file) => path.join(root, 'skill-src', name, file);
  return { root, name, land, at, git, update: (sha, more = {}) => updateSource(root, { name, subs: ['skills'], sha, full: false, ...more }), head: () => git(path.join(root, 'skill-src', name), 'rev-parse', 'HEAD') };
}
const ONE = 'skills/one/SKILL.md', TWO = 'skills/two/SKILL.md';

test('a source is deployed, followed, and left alone when nothing moved', (t) => {
  const r = runner(t);
  const first = r.land({ [ONE]: 'one', 'other/big.txt': 'not a skill', '.codex-plugin/plugin.json': '{}' });
  assert.equal(r.update(first).status, 'updated');
  assert.ok(existsSync(r.at(ONE)) && existsSync(r.at('.codex-plugin/plugin.json')) && !existsSync(r.at('other/big.txt')));
  assert.deepEqual(r.update(first), { name: 'kit', status: 'current', head: first });
  const second = r.land({ [ONE]: 'one, better' });
  assert.equal(r.update(second).status, 'updated');
  assert.equal(readFileSync(r.at(ONE), 'utf8'), 'one, better');
  assert.equal(r.update(second, { full: true }).status, 'updated', 'an install needs the whole checkout');
  assert.ok(existsSync(r.at('other/big.txt')));
  assert.equal(r.update(second, { full: true }).status, 'current');
});

test('an edit main lacks blocks its source by path, and no byte of the source moves', (t) => {
  const r = runner(t);
  const first = r.land({ [ONE]: 'one', [TWO]: 'two' });
  r.update(first);
  writeFileSync(r.at(ONE), 'one, edited here');
  assert.deepEqual(r.update(first), { name: 'kit', status: 'current', head: first, paths: [ONE] }, 'nothing to bring in, and the edit is named');
  const second = r.land({ [ONE]: 'one, from main', [TWO]: 'two, from main' });
  assert.deepEqual(r.update(second), { name: 'kit', status: 'blocked', head: first, paths: [ONE] });
  assert.equal(r.head(), first);
  assert.equal(readFileSync(r.at(ONE), 'utf8'), 'one, edited here');
  assert.equal(readFileSync(r.at(TWO), 'utf8'), 'two');
});

test('an edit that landed blocks nothing, though main moved on, and one that did not still holds the rest back', (t) => {
  const r = runner(t);
  const first = r.land({ [ONE]: 'one', [TWO]: 'two', 'skills/gone/SKILL.md': 'gone' });
  r.update(first);
  writeFileSync(r.at(ONE), 'one, edited here');
  rmSync(r.at('skills/gone/SKILL.md'));
  writeFileSync(r.at('skills/one/new.md'), 'written here');
  r.land({ [ONE]: 'one, edited here', 'skills/gone/SKILL.md': null, 'skills/one/new.md': 'written here' });
  const third = r.land({ [ONE]: 'one, edited again on main' });
  writeFileSync(r.at(TWO), 'two, only here');
  assert.deepEqual(r.update(third), { name: 'kit', status: 'blocked', head: first, paths: [TWO] });
  assert.equal(readFileSync(r.at(ONE), 'utf8'), 'one, edited here', 'a blocked source keeps its landed edits too');
  writeFileSync(r.at(TWO), 'two');
  assert.deepEqual(r.update(third), { name: 'kit', status: 'updated', head: third });
  assert.equal(readFileSync(r.at(ONE), 'utf8'), 'one, edited again on main');
  assert.equal(readFileSync(r.at('skills/one/new.md'), 'utf8'), 'written here');
  assert.ok(!existsSync(r.at('skills/gone/SKILL.md')));
});

test('a new file written here with other text than main has is kept and named', (t) => {
  const r = runner(t);
  const first = r.land({ [ONE]: 'one' });
  r.update(first);
  writeFileSync(r.at('skills/one/new.md'), 'mine');
  const second = r.land({ 'skills/one/new.md': 'theirs' });
  assert.deepEqual(r.update(second), { name: 'kit', status: 'blocked', head: first, paths: ['skills/one/new.md'] });
  assert.equal(readFileSync(r.at('skills/one/new.md'), 'utf8'), 'mine');
});

test('the command answers one line per source, a broken one included', (t) => {
  const r = runner(t);
  const sha = r.land({ [ONE]: 'one' });
  const plan = { root: r.root, sources: [{ name: 'absent', subs: ['skills'], sha, full: false }, { name: 'kit', subs: ['skills'], sha, full: false }] };
  const run = spawnSync(process.execPath, [SCRIPT, encodePlan(plan)], { encoding: 'utf8', env, windowsHide: true });
  assert.equal(run.status, 0, run.stderr);
  const results = readResults(run.stdout);
  assert.deepEqual(results.map((x) => [x.name, x.status]), [['absent', 'failed'], ['kit', 'updated']]);
  assert.match(results[0].reason, /absent\.git/);
});
