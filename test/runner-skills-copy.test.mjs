// The hidden runner skill task runs copies of scripts/runner-skills.mjs and the modules beside it from
// ~/.local/share/show-me-the-env (scripts/repair-runner-skills-task.ps1 installs them). A release that changes one of them must reach
// those copies when npm installs or updates the package globally, or the task keeps running the release it was registered with.
// npm 12 runs a global package's install script only when the install allows it and allows a tarball's by no name, so the install
// here passes the flag maintain.ps1 -Scope Npm updates with; the README's registry line allows the package by name instead.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

const ROOT = path.resolve(import.meta.dirname, '..');
const NPM = [process.env.npm_execpath, path.join(path.dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js'), path.join(path.dirname(process.execPath), '../lib/node_modules/npm/bin/npm-cli.js')].find((c) => c && c.endsWith('npm-cli.js') && existsSync(c));
const npm = (args, env, cwd) => spawnSync(process.execPath, [NPM, ...args], { cwd, env, encoding: 'utf8', windowsHide: true, timeout: 300_000 });
const script = (name) => readFileSync(path.join(ROOT, 'scripts', name));

// A home whose task copies were installed by an earlier release: runner-skills.mjs is that release's, link-skills.mjs already matches
// (dated a day back, so a rewrite would show), skill-sources.mjs was never installed (a profile without discover), and the task's log
// sits beside them.
function taskHome(root) {
  const home = path.join(root, 'home');
  const installed = path.join(home, '.local', 'share', 'show-me-the-env');
  mkdirSync(installed, { recursive: true });
  writeFileSync(path.join(installed, 'runner-skills.mjs'), '// runner-skills.mjs as the release before this one shipped it\n');
  writeFileSync(path.join(installed, 'link-skills.mjs'), script('link-skills.mjs'));
  const dayAgo = new Date(Date.now() - 86_400_000);
  utimesSync(path.join(installed, 'link-skills.mjs'), dayAgo, dayAgo);
  writeFileSync(path.join(installed, 'runner-skills.log'), 'last run\n');
  return { home, installed, linkerTime: statSync(path.join(installed, 'link-skills.mjs')).mtimeMs };
}

// The person's environment with the home moved; npm keeps its real cache so the dependencies install as they would on that machine.
function homeEnv(home) {
  const cache = execFileSync(process.execPath, [NPM, 'config', 'get', 'cache'], { encoding: 'utf8', windowsHide: true }).trim();
  const env = { ...process.env, HOME: home, USERPROFILE: home, npm_config_cache: cache };
  for (const k of Object.keys(env)) if (/^npm_(config_global|lifecycle_|package_)/i.test(k)) delete env[k];
  return env;
}

function packed(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'agenv-runner-copy-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const task = taskHome(root);
  const env = homeEnv(task.home);
  const pack = npm(['pack', '--ignore-scripts', '--pack-destination', root], env, ROOT);
  assert.equal(pack.status, 0, pack.stderr);
  return { root, env, ...task, tarball: path.join(root, readdirSync(root).find((f) => f.endsWith('.tgz'))) };
}

test('an npm global install as maintain.ps1 runs it brings an older task copy to the package scripts and adds none', { timeout: 300_000 }, (t) => {
  const { root, env, home, installed, linkerTime, tarball } = packed(t);
  const prefix = path.join(root, 'prefix');
  const desktop = path.join(home, 'Desktop');
  const launcher = path.join(desktop, 'agenv-update-all.cmd');
  const launcherSource = path.join(ROOT, 'launchers', 'agenv-update-all.cmd');
  const cpa = path.join(desktop, 'cli-proxy-api-start.cmd');
  mkdirSync(desktop);
  if (process.platform === 'win32') {
    const prior = path.join(root, 'previous');
    mkdirSync(path.join(prior, 'launchers'), { recursive: true });
    writeFileSync(path.join(prior, 'package.json'), JSON.stringify({ name: 'show-me-the-env', version: '0.0.1' }));
    writeFileSync(path.join(prior, 'launchers', 'agenv-update-all.cmd'), readFileSync(launcherSource));
    const previous = npm(['pack', '--ignore-scripts', '--pack-destination', root, '--json'], env, prior);
    assert.equal(previous.status, 0, previous.stderr);
    const archive = path.join(root, Object.values(JSON.parse(previous.stdout))[0].filename);
    const seed = npm(['install', '-g', '--ignore-scripts', '--prefix', prefix, '--no-audit', '--no-fund', archive], env, root);
    assert.equal(seed.status, 0, seed.stdout + seed.stderr);
    linkSync(path.join(prefix, 'node_modules', 'show-me-the-env', 'launchers', 'agenv-update-all.cmd'), launcher);
  } else {
    writeFileSync(launcher, readFileSync(launcherSource));
  }
  writeFileSync(cpa, 'my own launcher');
  const install = npm(['install', '-g', '--dangerously-allow-all-scripts', '--prefix', prefix, '--no-audit', '--no-fund', tarball], env, root);
  assert.equal(install.status, 0, install.stdout + install.stderr);
  assert.deepEqual(readFileSync(launcher), readFileSync(launcherSource));
  assert.equal(readFileSync(cpa, 'utf8'), 'my own launcher');
  if (process.platform === 'win32') {
    const installedLauncher = path.join(prefix, 'node_modules', 'show-me-the-env', 'launchers', 'agenv-update-all.cmd');
    const fileId = (file) => {
      const { dev, ino } = statSync(file, { bigint: true });
      return [dev, ino];
    };
    assert.deepEqual(fileId(launcher), fileId(installedLauncher), 'npm left the Desktop launcher disconnected');
  }
  assert.ok(readFileSync(path.join(installed, 'runner-skills.mjs')).equals(script('runner-skills.mjs')), 'the task copy still runs the earlier release after the install');
  assert.equal(statSync(path.join(installed, 'link-skills.mjs')).mtimeMs, linkerTime, 'a copy that already matched is rewritten');
  assert.equal(existsSync(path.join(installed, 'skill-sources.mjs')), false, 'a module the task never installed appears');
  for (const name of ['runner-plan.mjs', 'runner-deploy.mjs', 'runner-log.mjs', 'skill-link-plan.mjs', 'skill-link-plugins.mjs', 'skill-link-apply.mjs', 'skill-link-status.mjs', 'runner-roots.mjs', 'plugin-skills.mjs', 'runner-sources.mjs', 'checkouts.mjs', 'task-alarms.mjs']) assert.ok(readFileSync(path.join(installed, name)).equals(script(name)), name + ' is what the new copy imports or sends');
  assert.equal(readFileSync(path.join(installed, 'runner-skills.log'), 'utf8'), 'last run\n');
});

// What a global update leaves where the one task script named is an earlier release's.
function updated(t, name) {
  const home = mkdtempSync(path.join(os.tmpdir(), 'agenv-discovery-copy-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const installed = path.join(home, '.local', 'share', 'show-me-the-env');
  mkdirSync(installed, { recursive: true });
  writeFileSync(path.join(installed, name), '// earlier release\n');
  const env = { ...homeEnv(home), npm_config_global: 'true' };
  execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'task-copies.mjs')], { env, windowsHide: true });
  return installed;
}

test('a global update supplies the root resolver to a discovery task without a runner task', (t) => {
  const installed = updated(t, 'skill-sources.mjs');
  assert.deepEqual(readFileSync(path.join(installed, 'runner-roots.mjs')), script('runner-roots.mjs'));
});

test('a global update supplies the scripts the runner task sends to each runner', (t) => {
  const installed = updated(t, 'runner-skills.mjs');
  for (const name of ['link-skills.mjs', 'skill-link-plan.mjs', 'runner-sources.mjs']) assert.deepEqual(readFileSync(path.join(installed, name)), script(name));
});

test('a project that installs the package locally leaves the task copies as they were', { timeout: 300_000 }, (t) => {
  const { root, env, installed, tarball } = packed(t);
  const project = path.join(root, 'project');
  mkdirSync(project);
  writeFileSync(path.join(project, 'package.json'), '{ "name": "consumer", "version": "1.0.0", "private": true }');
  const install = npm(['install', '--no-audit', '--no-fund', tarball], env, project);
  assert.equal(install.status, 0, install.stdout + install.stderr);
  assert.equal(readFileSync(path.join(installed, 'runner-skills.mjs'), 'utf8'), '// runner-skills.mjs as the release before this one shipped it\n');
});

