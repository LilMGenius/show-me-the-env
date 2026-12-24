// What the skill tasks meet on a machine that publishes: agent hosts with plugins enabled in their own records, a codex on PATH that
// lists them, and sources whose GitHub origin is a bare repository on this disk. Built over discoveryWorld; every name is invented.
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { checkout, discoveryWorld, github, RUNNER_SKILLS } from './skill-discovery.mjs';

export const skillText = (name, words = 'an invented skill') => '---\nname: ' + name + '\ndescription: ' + words + '\n---\n';
export function skillAt(dir, words) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'SKILL.md'), skillText(path.basename(dir), words));
  return dir;
}

export function publishingWorld(t) {
  const w = discoveryWorld(t);
  const list = path.join(w.bin, 'codex-list.json');
  const rewrites = [];
  const git = (dir, ...args) => execFileSync('git', ['-C', dir, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const answer = 'const fs = require("fs"); let text; try { text = fs.readFileSync(' + JSON.stringify(list) + ', "utf8"); } catch { console.error("Error: no list"); process.exit(1); } process.stdout.write(text);';
  writeFileSync(path.join(w.bin, 'codex.cjs'), answer);
  if (process.platform === 'win32') writeFileSync(path.join(w.bin, 'codex.cmd'), '@"' + process.execPath + '" "%~dp0codex.cjs" %*\r\n');
  else { writeFileSync(path.join(w.bin, 'codex'), '#!/usr/bin/env node\n' + answer); chmodSync(path.join(w.bin, 'codex'), 0o755); }
  const installed = [];
  const setCodex = (value) => writeFileSync(list, value);
  setCodex(JSON.stringify({ installed }));
  const json = (file, change) => {
    let value = {};
    try { value = JSON.parse(readFileSync(file, 'utf8')); } catch { /* the first plugin of this home */ }
    change(value);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(value));
  };

  Object.assign(w, {
    // Enables a plugin at a version for one host, shipping these skills; the same name again replaces its version.
    plugin(host, name, version, skills) {
      const root = path.join(w.home, '.' + host, 'plugins', 'cache', 'mkt', name, version);
      for (const skill of skills) skillAt(path.join(root, 'skills', skill), 'from ' + name + ' ' + version);
      mkdirSync(path.join(root, '.' + host + '-plugin'), { recursive: true });
      writeFileSync(path.join(root, '.' + host + '-plugin', 'plugin.json'), JSON.stringify({ name, version, skills: './skills/' }));
      if (host === 'codex') {
        installed.splice(0, installed.length, ...installed.filter((p) => p.name !== name), { pluginId: name + '@mkt', name, version, installed: true, enabled: true, source: { path: root } });
        setCodex(JSON.stringify({ installed }));
      } else {
        json(path.join(w.home, '.claude', 'plugins', 'installed_plugins.json'), (v) => { v.version = 2; v.plugins = { ...v.plugins, [name + '@mkt']: [{ scope: 'user', installPath: root, version }] }; });
        json(path.join(w.home, '.claude', 'settings.json'), (v) => { v.enabledPlugins = { ...v.enabledPlugins, [name + '@mkt']: true }; });
      }
      return path.join(root, 'skills');
    },
    breakCodex: () => execFileSync(process.execPath, ['-e', 'require("fs").rmSync(process.argv[1])', list]),
    // A checkout under the Desktop root of a repository whose main a person moves with land(files): each file's new text, null to delete.
    source(name, skills) {
      const url = github('ExampleOrg', name), remote = path.join(w.root, 'remotes', name + '.git'), author = path.join(w.root, 'author', name);
      const dir = checkout(w.desktop, name, { origin: url, skills });
      mkdirSync(path.dirname(remote), { recursive: true });
      execFileSync('git', ['clone', '-q', '--bare', dir, remote], { stdio: 'ignore', windowsHide: true });
      git(remote, 'update-ref', 'refs/heads/main', git(dir, 'rev-parse', 'HEAD'));
      git(remote, 'symbolic-ref', 'HEAD', 'refs/heads/main');
      execFileSync('git', ['clone', '-q', remote, author], { stdio: 'ignore', windowsHide: true });
      rewrites.push([url, pathToFileURL(remote).href]);
      return {
        dir, remote,
        land(files) {
          for (const [file, text] of Object.entries(files)) {
            if (text === null) { git(author, 'rm', '-q', '-r', '--', file); continue; }
            mkdirSync(path.dirname(path.join(author, file)), { recursive: true });
            writeFileSync(path.join(author, file), text);
          }
          git(author, 'add', '-A');
          git(author, 'commit', '-q', '-m', 'land');
          git(author, 'push', '-q', 'origin', 'HEAD:main');
          return git(author, 'rev-parse', 'HEAD');
        },
      };
    },
    git,
    gitEnv: () => ({ ...w.env, GIT_CONFIG_COUNT: String(rewrites.length), ...Object.fromEntries(rewrites.flatMap(([url, to], i) => [['GIT_CONFIG_KEY_' + i, 'url.' + to + '.insteadOf'], ['GIT_CONFIG_VALUE_' + i, url]])) }),
    runnerRoot: path.join(w.root, 'runner').replaceAll('\\', '/'),
    deployed: (name) => path.join(w.root, 'runner', 'skill-src', name),
    // The runner task over this world's profile, as the hidden task starts it. A run takes 10 to 20 s, and passed 180 s once on a machine
    // at 90% load (2026-12-25), so it gets over three times that.
    publish: (...args) => {
      const hosts = JSON.parse(readFileSync(path.join(w.dataRoot, 'manifest.json'), 'utf8')).skillLinks.runners.hosts;
      return spawnSync(process.execPath, [RUNNER_SKILLS, ...hosts.flatMap((h) => ['--host', h]), '--data-root', w.dataRoot, ...args], { encoding: 'utf8', windowsHide: true, timeout: 600_000, env: w.gitEnv() });
    },
  });
  return w;
}
