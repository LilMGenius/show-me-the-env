import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readlinkSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { scan } from '../scripts/skill-sources.mjs';
import { checkout, discoveryWorld, github, LINKER } from './fixtures/skill-discovery.mjs';

test('a shared Windows profile links the only local deployment and never publishes from it', { skip: process.platform !== 'win32' }, (t) => {
  const w = discoveryWorld(t);
  const repo = checkout(w.desktop, 'sample', { origin: github('ExampleOrg', 'sample'), skills: ['one'] });
  const runners = { root: path.join(w.root, '{HOST}'), hosts: ['absent', 'worker@alias', 'second'] };
  const skillLinks = { discover: { roots: [w.desktop], owners: ['ExampleOrg'] }, runners };
  const git = (...args) => execFileSync('git', args, { cwd: repo, windowsHide: true, env: w.env });
  const deploy = (host) => {
    const bare = path.join(w.root, host, 'sample.git');
    const dir = path.join(w.root, host, 'skill-src', 'sample');
    git('clone', '-q', '--bare', repo, bare);
    git('--git-dir', bare, 'worktree', 'add', '-q', '--detach', dir, 'HEAD');
    return dir;
  };
  const deployed = deploy('first');
  symlinkSync(path.join(w.root, 'first'), path.join(w.root, 'alias'), 'junction');
  w.gh({ 'ExampleOrg/sample': {} });
  w.profile(skillLinks);
  const result = w.pass(['--apply']);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.deepEqual(w.resolved('one'), w.targets.map(() => path.join(deployed, 'skills', 'one')));

  const local = (options = {}) => scan({ skillLinks, home: w.home, env: w.env, ...options });
  const alias = path.join(w.root, 'alias', 'skill-src', 'sample');
  assert.equal(local().candidates[0].checkout, alias, 'the configured alias names the checkout, even through a junction');
  assert.deepEqual(w.status().linked[0].sources, [path.join(alias, 'skills')]);
  for (const target of w.targets) {
    const raw = readlinkSync(path.join(target, 'one')).replace(/^\\\\\?\\/, '');
    assert.equal(raw, path.join(alias, 'skills', 'one'));
  }
  const direct = path.join(w.root, 'direct');
  execFileSync(process.execPath, [LINKER, '--source', path.relative(w.root, path.join(alias, 'skills')), '--target', direct,
    '--link-mode', 'junction', '--apply'], { cwd: w.root, windowsHide: true, env: w.env });
  assert.equal(readlinkSync(path.join(direct, 'one')).replace(/^\\\\\?\\/, ''), path.join(alias, 'skills', 'one'));
  const again = w.pass();
  assert.equal(again.status, 0, again.stdout + again.stderr);
  runners.hosts.push('first');
  assert.equal(local().candidates[0].checkout, alias, 'the first configured alias wins for one physical root');
  assert.equal(local({ publishing: true }).candidates[0].checkout, repo);
  const second = deploy('second');
  const ambiguous = local();
  assert.deepEqual(ambiguous.candidates, []);
  assert.match(ambiguous.alerts[0].message, /localRoot/);
  runners.localRoot = path.join(w.root, 'alias');
  assert.equal(local().candidates[0].checkout, alias);
  runners.localRoot = path.join(w.root, 'second');
  assert.equal(local().candidates[0].checkout, second);
  assert.equal(local({ publishing: true }).candidates[0].checkout, repo);
});
