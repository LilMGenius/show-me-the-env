// runner-skills reads the profile's skill sources and plans a runner sync without reaching a runner: --dry-run names each source with
// the commit its origin/main holds and its skill count, the plugin skills from this machine's cache, and exits 2 on a usage error.
// The host local runs a sync on this machine, which the plugin link tests below use to reach a real junction.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { scan } from '../scripts/skill-sources.mjs';
import { localRunnerRoots } from '../scripts/runner-roots.mjs';
import { fakeGh, github } from './fixtures/skill-discovery.mjs';

const SCRIPT = path.resolve(import.meta.dirname, '../scripts/runner-skills.mjs');
const git = (cwd, ...args) => spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
const run = (args, env = {}) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', windowsHide: true, env: { ...process.env, ...env } });

function checkout(root, name, skills) {
  const repo = path.join(root, name);
  for (const s of skills) { mkdirSync(path.join(repo, 'skills', s), { recursive: true }); writeFileSync(path.join(repo, 'skills', s, 'SKILL.md'), '---\nname: ' + s + '\n---\n'); }
  git(repo, 'init', '-q'); git(repo, 'add', '.');
  git(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'skills');
  git(repo, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  return path.join(repo, 'skills');
}

test('a registered receiver links its deployed worktree while publication reads the upstream worktree', (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'agenv-delivery-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = path.dirname(checkout(root, 'sample', ['one']));
  assert.equal(git(repo, 'remote', 'add', 'origin', 'https://github.com/example/sample.git').status, 0);
  const published = path.join(root, '.published', 'sample');
  const deployed = path.join(root, 'runner', 'skill-src', 'sample');
  assert.equal(git(repo, 'worktree', 'add', '-q', '--detach', published, 'HEAD').status, 0);
  const skillLinks = { discover: { roots: [root], owners: ['example'] }, runners: { root: path.join(root, 'runner') } };
  const source = (publishing) => scan({ skillLinks, home: root, publishing }).candidates[0].checkout;
  assert.equal(source(false), published);
  const bare = path.join(root, 'runner', 'sample.git');
  assert.equal(git(repo, 'clone', '-q', '--bare', repo, bare).status, 0);
  assert.equal(git(bare, 'worktree', 'add', '-q', '--detach', deployed, 'HEAD').status, 0);
  assert.equal(source(false), deployed);
  assert.equal(source(true), published);
});

test('a dry run plans every profile source at its origin/main, leaves an excluded checkout out and touches no runner', (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'agenv-runner-skills-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const a = checkout(root, 'alpha', ['one', 'two']), b = checkout(root, 'beta', ['three']), c = checkout(root, 'gamma', ['four']);
  mkdirSync(path.join(root, 'profile'));
  writeFileSync(path.join(root, 'profile', 'manifest.json'), JSON.stringify({ skillLinks: { sources: [a, b, c] } }));
  const r = run(['--host', 'runner-a', '--root', 'C:/runner', '--exclude', 'gamma', '--data-root', path.join(root, 'profile'), '--dry-run']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /sources alpha@[0-9a-f]{9} 2, beta@[0-9a-f]{9} 1 \| plugins none/);
  assert.doesNotMatch(r.stdout, /gamma/, 'an excluded checkout is not planned');
  assert.match(r.stdout, /dry run: would sync 3 skills to runner-a/);
});

test('an install names a planned source and a script its commit holds, and the dry run lists it', (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'agenv-runner-skills-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = path.join(root, 'harness');
  mkdirSync(path.join(repo, 'skills', 'head'), { recursive: true });
  mkdirSync(path.join(repo, 'scripts'), { recursive: true });
  writeFileSync(path.join(repo, 'skills', 'head', 'SKILL.md'), '---\nname: head\n---\n');
  writeFileSync(path.join(repo, 'scripts', 'install.mjs'), 'console.log("installed");\n');
  git(repo, 'init', '-q'); git(repo, 'add', '.');
  git(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'harness');
  git(repo, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  const other = checkout(root, 'other', ['one']);
  const base = ['--host', 'runner-a', '--root', 'C:/runner', '--source', path.join(repo, 'skills'), '--source', other, '--dry-run'];
  const ok = run([...base, '--install', 'harness=scripts/install.mjs']);
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /\| installs harness:scripts\/install\.mjs/);
  assert.doesNotMatch(run(base).stdout, /installs/, 'no install, no install step');
  for (const spec of ['missing=scripts/install.mjs', 'harness=scripts/absent.mjs', 'harness=../install.mjs', 'harness', 'other=scripts/install.mjs']) {
    const bad = run([...base, '--install', spec]);
    assert.equal(bad.status, 2, spec + ': ' + bad.stdout);
  }
});

test('a checkout with no origin/main, a missing host or root and a malformed plugin are usage errors', (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'agenv-runner-skills-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const a = checkout(root, 'alpha', ['one']);
  git(path.join(root, 'alpha'), 'update-ref', '-d', 'refs/remotes/origin/main');
  const noMain = run(['--host', 'runner-a', '--root', 'C:/runner', '--source', a, '--dry-run']);
  assert.equal(noMain.status, 2);
  assert.match(noMain.stderr, /no origin\/main/);
  assert.equal(run(['--root', 'C:/runner', '--source', a, '--dry-run']).status, 2);
  assert.equal(run(['--host', 'runner-a', '--source', a, '--dry-run']).status, 2);
  assert.equal(run(['--host', 'runner-a', '--root', 'C:/runner', '--source', a, '--plugin', 'no-slash', '--dry-run']).status, 2);
});

// The task writes one run to its log, each line opened by the Seoul time it was written, and ends it with an end line. --log-check
// reads that run against the runners and installs the profile's skillLinks.runners names, so a runner whose install failed, or one
// the run never reached, fails a live verification instead of waiting in a hidden log.
test('the log check fails a failed install, an install or runner the last run never reached, an old run and a missing log', (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'agenv-runner-skills-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const profile = path.join(root, 'profile');
  mkdirSync(profile);
  const runners = { root: 'C:/runner', hosts: ['runner-a', 'runner-b'], install: ['harness=scripts/install.mjs'] };
  writeFileSync(path.join(profile, 'manifest.json'), JSON.stringify({ skillLinks: { sources: [], runners } }));
  const at = (hoursAgo) => new Date(Date.now() - hoursAgo * 3_600_000).toLocaleString('sv-SE', { timeZone: 'Asia/Seoul' });
  const log = path.join(root, 'runner-skills.log');
  const check = (lines, hoursAgo = 0) => {
    writeFileSync(log, lines.map((l) => (l.startsWith('!') ? l.slice(1) : at(hoursAgo) + ' ' + l)).join('\n') + '\n');
    return run(['--log-check', log, '--data-root', profile]);
  };
  const head = ['sources harness@0123456789 1 | plugins none | installs harness:scripts/install.mjs', 'links into ~/.agents/skills'];
  const host = (h, install = 'PASS install harness exit 0 at 0123456 | installed') => [h + ' prepare ready', ...(install ? [h + ' ' + install] : []), h + ' PASS ~/.agents/skills 1 skills, every expected skill'];
  const end = 'end every runner passed';

  const here = 'local PASS install harness exit 0 at 0123456 | installed';
  const ok = check([...head, ...host('runner-a'), ...host('runner-b'), here, end]);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, /2 runners linked every expected skill and passed install harness/);

  const failed = check([...head, ...host('runner-a'), ...host('runner-b', 'FAIL install harness exit 1 at 0123456 | hook file refused'), here, 'end 1 failed']);
  assert.equal(failed.status, 1, failed.stdout);
  assert.match(failed.stdout, /runner-b FAIL install harness exit 1/);

  const skipped = check([...head, ...host('runner-a'), ...host('runner-b', null), here, end]);
  assert.equal(skipped.status, 1, skipped.stdout);
  assert.match(skipped.stdout, /runner-b: no install harness result/);

  const cut = check([...head, ...host('runner-a')]);
  assert.equal(cut.status, 1, cut.stdout);
  assert.match(cut.stdout, /runner-b: no result/);
  assert.match(cut.stdout, /has no end line/);

  const old = check([...head, ...host('runner-a'), ...host('runner-b'), here, end], 3);
  assert.equal(old.status, 1, old.stdout);
  assert.match(old.stdout, /hours old/);

  const refused = check(['!--install: harness@0123456789 holds no scripts/install.mjs']);
  assert.equal(refused.status, 1, refused.stdout);
  assert.match(refused.stdout, /holds no scripts\/install\.mjs/);

  rmSync(log);
  const never = run(['--log-check', log, '--data-root', profile]);
  assert.equal(never.status, 1, never.stdout + never.stderr);
  assert.match(never.stdout, /never ran/);

  writeFileSync(path.join(profile, 'manifest.json'), JSON.stringify({ skillLinks: { sources: [] } }));
  const none = run(['--log-check', log, '--data-root', profile]);
  assert.equal(none.status, 0, none.stdout + none.stderr);
  assert.match(none.stdout, /names no runner/);
});

// The machine that loads the profile runs the task, and it needs the installs as much as a runner: on 2026-12-10 the runners held
// the harness install and this machine did not, until a person ran it by hand. The run installs each source here too, from the
// checkout this machine's own skill links point at, and writes the result as the host local, which the log check then requires.
test('the machine that loads the profile runs each install from its own checkout, and the log check fails it without a PASS', (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'agenv-runner-skills-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = path.join(root, 'harness');
  mkdirSync(path.join(repo, 'skills', 'head'), { recursive: true });
  mkdirSync(path.join(repo, 'scripts'), { recursive: true });
  writeFileSync(path.join(repo, 'skills', 'head', 'SKILL.md'), '---\nname: head\n---\n');
  writeFileSync(path.join(repo, 'scripts', 'install.mjs'), "import fs from 'node:fs';\nfs.writeFileSync('installed-here.txt', 'ran');\nconsole.log('installed');\n");
  git(repo, 'init', '-q'); git(repo, 'add', '.');
  git(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'harness');
  git(repo, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  // No runner answers this alias (.invalid never resolves), so the run reaches no runner and this machine's install stands alone.
  const sync = run(['--host', 'agenv-no-runner.invalid', '--root', 'C:/runner', '--source', path.join(repo, 'skills'), '--install', 'harness=scripts/install.mjs']);
  assert.match(sync.stdout, /^\S+ \S+ local PASS install harness exit 0 at [0-9a-f]+ \| installed$/m, sync.stdout + sync.stderr);
  assert.ok(existsSync(path.join(repo, 'installed-here.txt')), 'the install ran in the checkout this machine links');

  const profile = path.join(root, 'profile');
  mkdirSync(profile);
  writeFileSync(path.join(profile, 'manifest.json'), JSON.stringify({ skillLinks: { sources: [], runners: { root: 'C:/runner', hosts: ['runner-a'], install: ['harness=scripts/install.mjs'] } } }));
  const log = path.join(root, 'runner-skills.log');
  const now = new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Seoul' });
  const runner = ['runner-a PASS install harness exit 0 at 0123456 | installed', 'runner-a PASS ~/.agents/skills 1 skills, every expected skill'];
  const check = (lines) => { writeFileSync(log, lines.map((l) => now + ' ' + l).join('\n') + '\n'); return run(['--log-check', log, '--data-root', profile]); };

  const missing = check([...runner, 'end every runner passed']);
  assert.equal(missing.status, 1, 'a run without this machine\'s install line passed: ' + missing.stdout);
  assert.match(missing.stdout, /^local: no install harness result$/m);

  const failed = check([...runner, 'local FAIL install harness exit 1 at 0123456 | hook file refused', 'end 1 failed']);
  assert.equal(failed.status, 1, failed.stdout);
  assert.match(failed.stdout, /^local FAIL install harness exit 1/m);

  const passed = check([...runner, 'local PASS install harness exit 0 at 0123456 | installed', 'end every runner passed']);
  assert.equal(passed.status, 0, passed.stdout);

  writeFileSync(path.join(profile, 'manifest.json'), JSON.stringify({ skillLinks: { sources: [], runners: { root: 'C:/runner', hosts: ['local'], install: ['harness=scripts/install.mjs'] } } }));
  const own = check(['local PASS install harness exit 0 at 0123456 | installed', 'local PASS ~/.agents/skills 1 skills, every expected skill', 'end every runner passed']);
  assert.equal(own.status, 0, 'a profile that names this machine as its runner reads its one line: ' + own.stdout);
});

test('a runner runs Codex only, so its skills link into ~/.agents/skills and no other agent folder', (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'agenv-runner-skills-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const a = checkout(root, 'alpha', ['one']);
  const r = run(['--host', 'runner-a', '--root', 'C:/runner', '--source', a, '--dry-run']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /links into ~\/\.agents\/skills$/m);
  assert.doesNotMatch(r.stdout, /\.claude/);
});

test('a source that is one skill folder of a nested plugin is planned under its own checkout', (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'agenv-runner-skills-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = path.join(root, 'nested');
  for (const s of ['entry', 'run-only']) { mkdirSync(path.join(repo, 'plugins', 'nested', 'skills', s), { recursive: true }); writeFileSync(path.join(repo, 'plugins', 'nested', 'skills', s, 'SKILL.md'), '---\nname: ' + s + '\n---\n'); }
  git(repo, 'init', '-q'); git(repo, 'add', '.');
  git(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'skills');
  git(repo, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  const r = run(['--host', 'runner-a', '--root', 'C:/runner', '--source', path.join(repo, 'plugins', 'nested', 'skills', 'entry'), '--dry-run']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /sources nested@[0-9a-f]{9} 1 \| plugins none/, 'the checkout is the repository, and only the named skill folder is planned');
  assert.match(r.stdout, /dry run: would sync 1 skills to runner-a/);
});

test('a plugin skill missing from this machine\'s plugin cache fails the dry run', (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'agenv-runner-skills-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const a = checkout(root, 'alpha', ['one']);
  const fakeHome = path.join(root, 'home');
  mkdirSync(path.join(fakeHome, '.codex', 'plugins', 'cache', 'market', 'tool', '1.2.0', 'skills', 'helper'), { recursive: true });
  writeFileSync(path.join(fakeHome, '.codex', 'plugins', 'cache', 'market', 'tool', '1.2.0', 'skills', 'helper', 'SKILL.md'), '---\nname: helper\n---\n');
  const env = { USERPROFILE: fakeHome, HOME: fakeHome };
  const ok = run(['--host', 'runner-a', '--root', 'C:/runner', '--source', a, '--plugin', 'tool/helper', '--dry-run'], env);
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /plugins tool:helper@1\.2\.0/);
  const missing = run(['--host', 'runner-a', '--root', 'C:/runner', '--source', a, '--plugin', 'tool/absent', '--dry-run'], env);
  assert.equal(missing.status, 1);
  assert.match(missing.stdout, /tool:absent \(not in the plugin cache here\)/);

  const pluginOnly = run(['--host', 'runner-a', '--root', 'C:/runner', '--no-sources', '--data-root', path.join(root, 'no profile'), '--plugin', 'tool/helper', '--dry-run'], env);
  assert.equal(pluginOnly.status, 0, pluginOnly.stderr);
  assert.match(pluginOnly.stdout, /sources\s+\| plugins tool:helper@1\.2\.0/);
  assert.match(pluginOnly.stdout, /dry run: would sync 1 skills to runner-a/);
  const conflicting = run(['--host', 'runner-a', '--root', 'C:/runner', '--source', a, '--no-sources', '--dry-run'], env);
  assert.equal(conflicting.status, 2);
  assert.match(conflicting.stderr, /mutually exclusive/);
});

// A runner folder and a home on this machine, reached as the host local. The two omo skills are the ones a runner session names; a
// version holds a skill when its folder under the plugin cache (or under the runner's _plugins folder) carries a SKILL.md.
function localRunner(t) {
  const root = mkdtempSync(path.join(realpathSync.native(os.tmpdir()), 'agenv-runner-skills-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, 'home');
  const runner = path.join(root, 'runner').replaceAll('\\', '/');
  mkdirSync(path.join(home, '.agents', 'skills'), { recursive: true });
  const hold = (folder, skills) => {
    for (const skill of skills) { mkdirSync(path.join(folder, skill), { recursive: true }); writeFileSync(path.join(folder, skill, 'SKILL.md'), '---\nname: ' + skill + '\n---\n'); }
  };
  return {
    home,
    root: runner,
    cacheHolds: (version, skills) => hold(path.join(home, '.codex', 'plugins', 'cache', 'market', 'omo', version, 'skills'), skills),
    runnerHolds: (folder, skills) => hold(path.join(runner, 'skill-src', '_plugins', folder), skills),
    sync: () => run(['--host', 'local', '--root', runner, '--no-sources', '--plugin', 'omo/ultrawork', '--plugin', 'omo/init-deep'], { USERPROFILE: home, HOME: home }),
    linkedTo: (skill) => realpathSync(path.join(home, '.agents', 'skills', skill)),
    folder: (name, skill) => realpathSync(path.join(runner, 'skill-src', '_plugins', name, skill)),
  };
}
const WINDOWS_ONLY = process.platform !== 'win32' && 'a runner links plugin skills as Windows junctions';

test('explicit exclusions retire only the runner junctions from the excluded checkout, even with no sources left', { skip: WINDOWS_ONLY }, (t) => {
  const { root, home, linkedTo } = localRunner(t);
  const source = checkout(home, 'kit', ['read', 'group/write', 'keep', 'other']);
  const args = ['--host', 'local', '--root', root];
  const env = { HOME: home, USERPROFILE: home };
  const first = run([...args, '--source', source], env);
  assert.equal(first.status, 0, first.stdout + first.stderr);
  const deployed = path.join(root, 'skill-src', 'kit', 'skills');
  const target = path.join(home, '.agents', 'skills');
  assert.equal(linkedTo('read'), realpathSync(path.join(deployed, 'read')));
  rmSync(path.join(target, 'keep'));
  mkdirSync(path.join(target, 'keep'));
  writeFileSync(path.join(target, 'keep', 'SKILL.md'), 'personal');
  rmSync(path.join(target, 'other'));
  symlinkSync(path.join(source, 'other'), path.join(target, 'other'), 'junction');
  symlinkSync(path.join(deployed, 'read'), path.join(target, 'alias'), 'junction');
  const personal = path.join(root, 'skill-src', 'extra', 'skills', 'personal');
  mkdirSync(personal, { recursive: true });
  writeFileSync(path.join(personal, 'SKILL.md'), 'not a runner checkout');
  symlinkSync(personal, path.join(target, 'personal'), 'junction');
  const extra = checkout(home, 'extra', ['personal']);
  assert.equal(git(path.dirname(extra), 'remote', 'add', 'origin', github('ExampleOrg', 'extra')).status, 0);

  assert.equal(git(path.dirname(source), 'remote', 'add', 'origin', github('ExampleOrg', 'kit')).status, 0);
  const profile = path.join(home, 'profile');
  mkdirSync(profile);
  const skillLinks = { discover: { roots: [home], owners: ['ExampleOrg'] }, exclude: { 'ExampleOrg/kit': 'native plugin', extra: 'separate install' } };
  writeFileSync(path.join(profile, 'manifest.json'), JSON.stringify({ skillLinks }));
  const reconcile = (...extra) => run([...args, '--data-root', profile, ...extra], env);
  assert.equal(reconcile('--dry-run').status, 0);
  assert.equal(reconcile('--no-sources').status, 0);
  assert.equal(linkedTo('read'), realpathSync(path.join(deployed, 'read')));
  const applied = reconcile();
  assert.equal(applied.status, 0, applied.stdout + applied.stderr);
  for (const name of ['read', 'write']) assert.equal(existsSync(path.join(target, name)), false, applied.stdout);
  assert.equal(linkedTo('alias'), realpathSync(path.join(deployed, 'read')));
  assert.equal(linkedTo('other'), realpathSync(path.join(source, 'other')));
  assert.equal(linkedTo('personal'), realpathSync(personal));
  assert.equal(readFileSync(path.join(target, 'keep', 'SKILL.md'), 'utf8'), 'personal');
  assert.equal(existsSync(path.join(deployed, 'group/write/SKILL.md')), true);
  assert.equal(reconcile().status, 0);
});

test('a refreshing publisher catches up to another publisher without changing its checkout', { skip: WINDOWS_ONLY }, (t) => {
  const { root, home, linkedTo } = localRunner(t);
  const upstream = path.dirname(checkout(home, 'upstream', ['one']));
  const old = git(upstream, 'rev-parse', 'HEAD').stdout.trim();
  assert.equal(git(upstream, 'symbolic-ref', 'HEAD', 'refs/heads/main').status, 0);
  assert.equal(git(upstream, 'update-ref', 'refs/heads/main', old).status, 0);
  const publisher = path.join(home, 'publisher');
  assert.equal(git(home, 'clone', '-q', upstream, publisher).status, 0);
  const origin = github('ExampleOrg', 'publisher');
  assert.equal(git(publisher, 'remote', 'set-url', 'origin', origin).status, 0);
  assert.equal(git(publisher, 'config', 'url.' + upstream + '.insteadOf', origin).status, 0);
  const profile = path.join(home, 'profile');
  mkdirSync(profile);
  writeFileSync(path.join(profile, 'manifest.json'), JSON.stringify({ skillLinks: { discover: { roots: [home], owners: ['ExampleOrg'] } } }));
  const bin = path.join(home, 'bin');
  fakeGh(bin, { 'ExampleOrg/publisher': {} });
  const args = ['--host', 'local', '--root', root, '--data-root', profile];
  const env = { HOME: home, USERPROFILE: home, PATH: bin + path.delimiter + process.env.PATH };
  const first = run(args, env);
  assert.equal(first.status, 0, first.stdout + first.stderr);

  writeFileSync(path.join(upstream, 'skills', 'one', 'SKILL.md'), 'new upstream skill bytes');
  assert.equal(git(upstream, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', 'commit', '-qam', 'advance').status, 0);
  const fresh = git(upstream, 'rev-parse', 'HEAD').stdout.trim();
  // Model another publisher reaching the receiver before this checkout has fetched.
  assert.equal(git(upstream, 'push', '-q', path.join(root, 'publisher.git'), fresh + ':refs/skills/main').status, 0);
  const dryRun = run([...args, '--dry-run'], env);
  assert.equal(dryRun.status, 0, dryRun.stdout + dryRun.stderr);
  assert.equal(git(publisher, 'rev-parse', 'origin/main').stdout.trim(), old);
  const synced = run(args, env);
  assert.equal(synced.status, 0, synced.stdout + synced.stderr);
  assert.equal(git(publisher, 'rev-parse', 'origin/main').stdout.trim(), old);
  assert.equal(git(publisher, 'rev-parse', 'HEAD').stdout.trim(), old);
  assert.equal(git(publisher, 'for-each-ref', 'refs/agenv/publish/').stdout.trim(), '');
  assert.equal(readFileSync(path.join(linkedTo('one'), 'SKILL.md'), 'utf8'), 'new upstream skill bytes');

  assert.equal(git(publisher, 'config', '--unset', 'url.' + upstream + '.insteadOf').status, 0);
  assert.equal(git(publisher, 'config', 'url.' + path.join(home, 'absent') + '.insteadOf', origin).status, 0);
  const unreachable = run(args, env);
  assert.equal(unreachable.status, 1, unreachable.stdout + unreachable.stderr);
  assert.match(unreachable.stdout, /FAIL fetch publisher/);
  assert.match(unreachable.stdout, /end 1 failed/);
  assert.equal(readFileSync(path.join(linkedTo('one'), 'SKILL.md'), 'utf8'), 'new upstream skill bytes', 'the source keeps the commit and the link it has');
  assert.equal(git(path.join(root, 'publisher.git'), 'rev-parse', 'refs/skills/main').stdout.trim(), fresh);
});

test('a sparse runner keeps the plugin manifests beside linked skills without copying unrelated folders', { skip: WINDOWS_ONLY }, (t) => {
  const { root, home, linkedTo } = localRunner(t);
  const src = checkout(home, 'kit', ['one']);
  const repo = path.dirname(src);
  const manifest = JSON.stringify({ name: 'kit', skills: ['./skills/one'] });
  for (const dir of ['.claude-plugin', '.codex-plugin', 'unrelated']) {
    mkdirSync(path.join(repo, dir));
    writeFileSync(path.join(repo, dir, 'plugin.json'), manifest);
  }
  assert.equal(git(repo, 'add', '.').status, 0);
  assert.equal(git(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'manifests').status, 0);
  assert.equal(git(repo, 'update-ref', 'refs/remotes/origin/main', 'HEAD').status, 0);
  const result = run(['--host', 'local', '--root', root, '--source', src], { HOME: home, USERPROFILE: home });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const deployed = path.resolve(linkedTo('one'), '../..');
  for (const dir of ['.claude-plugin', '.codex-plugin']) assert.equal(readFileSync(path.join(deployed, dir, 'plugin.json'), 'utf8'), manifest);
  assert.equal(existsSync(path.join(deployed, 'unrelated')), false);
});

test('one checkout supplies installs and skills, and a stale publisher cannot replay its old main', { skip: WINDOWS_ONLY }, (t) => {
  const { root, home, linkedTo } = localRunner(t);
  const src = checkout(home, 'alpha', ['one']);
  const repo = path.dirname(src);
  const old = git(repo, 'rev-parse', 'HEAD').stdout.trim();
  mkdirSync(path.join(repo, 'scripts'));
  writeFileSync(path.join(repo, 'scripts/install.mjs'), "console.log('설치 완료: ' + import.meta.dirname);\n");
  git(repo, 'add', '.');
  git(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'installer');
  git(repo, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  const data = path.join(home, 'profile');
  mkdirSync(path.join(data, 'secrets'), { recursive: true });
  writeFileSync(path.join(data, 'secrets', 'machines.json'), JSON.stringify({ machines: [{ host: os.hostname(), reach: { ssh: 'self-alias' } }] }));
  const args = ['--host', 'self-alias', '--root', root, '--source', src, '--data-root', data];
  const env = { HOME: home, USERPROFILE: home };
  const sync = run([...args, '--install', 'alpha=scripts/install.mjs'], env);
  assert.equal(sync.status, 0, sync.stdout + sync.stderr);
  const wt = path.join(root, 'skill-src', 'alpha');
  assert.equal(linkedTo('one'), realpathSync(path.join(wt, 'skills', 'one')));
  assert.ok(sync.stdout.includes('설치 완료: ' + realpathSync(path.join(wt, 'scripts'))), sync.stdout);
  assert.ok(!existsSync(path.join(root, 'install', 'alpha')));
  git(repo, 'update-ref', 'refs/remotes/origin/main', old);
  const replay = run(args, env);
  assert.equal(replay.status, 1, replay.stdout + replay.stderr);
  assert.match(replay.stdout, /FAIL push alpha/);
  assert.equal(git(wt, 'rev-parse', 'HEAD').stdout, git(repo, 'rev-parse', 'HEAD').stdout);
});

test('a plugin skill link made for an older omo version is linked again to a newer version this machine\'s cache holds', { skip: WINDOWS_ONLY }, (t) => {
  const runner = localRunner(t);
  runner.cacheHolds('5.1.90', ['ultrawork', 'init-deep']);
  const first = runner.sync();
  assert.equal(first.status, 0, first.stdout + first.stderr);
  assert.equal(runner.linkedTo('ultrawork'), runner.folder('omo-5.1.90', 'ultrawork'));
  const profile = mkdtempSync(path.join(os.tmpdir(), 'agenv-runner-log-'));
  t.after(() => rmSync(profile, { recursive: true, force: true }));
  writeFileSync(path.join(profile, 'manifest.json'), JSON.stringify({ skillLinks: { runners: { root: 'C:/runner', hosts: ['local'] } } }));
  writeFileSync(path.join(profile, 'runner-skills.log'), first.stdout);
  const read = run(['--log-check', path.join(profile, 'runner-skills.log'), '--data-root', profile]);
  assert.equal(read.status, 0, 'the log check reads the lines a real run writes: ' + read.stdout);

  runner.cacheHolds('5.1.107', ['ultrawork', 'init-deep']);
  const second = runner.sync();
  assert.equal(second.status, 0, second.stdout + second.stderr);
  for (const skill of ['ultrawork', 'init-deep']) assert.equal(runner.linkedTo(skill), runner.folder('omo-5.1.107', skill), skill + ' still links the older version');

  const third = runner.sync();
  assert.equal(third.status, 0, third.stdout + third.stderr);
  assert.equal(runner.linkedTo('ultrawork'), runner.folder('omo-5.1.107', 'ultrawork'), 'a sync with nothing newer moves the link');
});

test('a plugin skill link follows the newest version folder the runner holds that carries the skill', { skip: WINDOWS_ONLY }, (t) => {
  const runner = localRunner(t);
  runner.cacheHolds('5.1.90', ['ultrawork', 'init-deep']);
  assert.equal(runner.sync().status, 0);
  runner.runnerHolds('omo-5.1.92', ['init-deep']);
  runner.runnerHolds('omo-5.1.120', ['ultrawork']);
  runner.runnerHolds('omo-5.1.200', ['init-deep']);
  rmSync(path.join(runner.folder('omo-5.1.200', 'init-deep'), 'SKILL.md'));
  runner.runnerHolds('omo-codex-9.9.9', ['ultrawork', 'init-deep']);

  const again = runner.sync();
  assert.equal(again.status, 0, again.stdout + again.stderr);
  assert.equal(runner.linkedTo('ultrawork'), runner.folder('omo-5.1.120', 'ultrawork'), 'the newest folder that holds the skill');
  assert.equal(runner.linkedTo('init-deep'), runner.folder('omo-5.1.92', 'init-deep'), 'a folder without the skill file and another plugin\'s folder are not candidates');
});

// On 2026-12-15 each runner held a real folder (no link) under ast-grep, ulw-execute and programming in ~/.agents/skills, and the sync
// read it, linked nothing and failed those plugin skills on every run (11 FAIL lines at 05:05 and 06:05). Like a source skill's, a
// folder in the way is moved aside whole into skill-src/_replaced, never deleted, and the link is made.
test('a real folder under a plugin skill\'s name is moved aside whole and the skill linked', { skip: WINDOWS_ONLY }, (t) => {
  const runner = localRunner(t);
  runner.cacheHolds('5.1.90', ['ultrawork', 'init-deep']);
  const old = path.join(runner.home, '.agents', 'skills', 'ultrawork');
  mkdirSync(old, { recursive: true });
  writeFileSync(path.join(old, 'SKILL.md'), '---\nname: ultrawork\n---\nan earlier hand copy\n');
  const r = runner.sync();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(runner.linkedTo('ultrawork'), runner.folder('omo-5.1.90', 'ultrawork'));
  const aside = readdirSync(path.join(runner.root, 'skill-src', '_replaced')).filter((n) => n.startsWith('ultrawork-'));
  assert.equal(aside.length, 1, 'the old folder is kept aside');
  assert.match(readFileSync(path.join(runner.root, 'skill-src', '_replaced', aside[0], 'SKILL.md'), 'utf8'), /an earlier hand copy/);
});


test('destination templates are expanded for each selected SSH alias before a dry run', () => {
  const args = ['--host', 'runner@lab-a', '--host', 'lab-b', '--root', 'C:/{HOST}', '--no-sources', '--dry-run'];
  const r = run(args, process.env);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /runner@lab-a:C:\/lab-a, lab-b:C:\/lab-b/);
  const wrong = run(['--host', 'local', '--root', 'C:/{HOST}', '--no-sources', '--dry-run'], process.env);
  assert.equal(wrong.status, 2);
  assert.match(wrong.stderr, /needs an SSH alias/);
});

test('the profile can route SSH aliases to different Windows drives', (t) => {
  const profile = mkdtempSync(path.join(os.tmpdir(), 'agenv-skill-roots-'));
  t.after(() => rmSync(profile, { recursive: true, force: true }));
  const root = { 'lab-a': 'D:/lab-a', 'lab-b': 'C:/lab-b' };
  writeFileSync(path.join(profile, 'manifest.json'), JSON.stringify({
    skillLinks: { runners: { root } }
  }));
  const args = ['--data-root', profile, '--host', 'runner@lab-a', '--host', 'lab-b', '--no-sources', '--dry-run'];
  const r = run(args);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /runner@lab-a:D:\/lab-a, lab-b:C:\/lab-b/);
  const missing = run([...args, '--host', 'lab-c']);
  assert.equal(missing.status, 2, missing.stdout + missing.stderr);
  assert.match(missing.stderr, /missing Windows runner root for lab-c/);
  assert.deepEqual(localRunnerRoots({ hosts: ['runner@lab-a', 'lab-b'], root }), process.platform === 'win32' ? ['D:/lab-a', 'C:/lab-b'] : []);
});
