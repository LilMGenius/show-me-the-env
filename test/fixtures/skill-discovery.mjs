// Checkouts under a skillLinks.discover root, a gh on PATH that answers the GitHub reads, and a profile, for the skill discovery
// tests and their dry-run evidence. Every owner, repository and skill is invented, and no call reaches GitHub.
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
export const LINKER = path.join(ROOT, 'scripts', 'link-skills.mjs');
export const RUNNER_SKILLS = path.join(ROOT, 'scripts', 'runner-skills.mjs');

export const github = (owner, name) => 'https://github.com/' + owner + '/' + name + '.git';
const git = (dir, ...args) => execFileSync('git', ['-C', dir, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', ...args], { stdio: 'ignore', windowsHide: true });

// A git checkout at <root>/<folder> with an origin, a skill folder holding SKILL.md for each name (a/b nests it), each plugin addPlugin
// writes, a commit, and origin/main at that commit so the runner task can plan it.
export function checkout(root, folder, { origin, skills = [], plugins = [] } = {}) {
  const dir = path.join(root, folder);
  mkdirSync(dir, { recursive: true });
  for (const s of skills) addSkill(dir, s);
  for (const p of plugins) addPlugin(dir, p);
  writeFileSync(path.join(dir, 'README.md'), folder + '\n');
  git(dir, 'init', '-q');
  if (origin) git(dir, 'remote', 'add', 'origin', origin);
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'fixture');
  git(dir, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  return dir;
}

export function addSkill(dir, skill) {
  const folder = path.join(dir, 'skills', ...skill.split('/'));
  mkdirSync(folder, { recursive: true });
  writeFileSync(path.join(folder, 'SKILL.md'), '---\nname: ' + path.basename(folder) + '\ndescription: an invented skill\n---\n');
  return folder;
}

// A plugin at <dir>/<at> ('.' for the checkout itself) with a skill folder for each name under its skills folder: skills/, or the
// folder its Codex manifest (.codex-plugin/plugin.json) names as "skills" when skillsField is given. When exported, the checkout's
// marketplace file names it the way a repository publishes a plugin: Codex's .agents/plugins/marketplace.json with the source as a
// path, or as { source: 'local', path } when form is 'local', or Claude Code's .claude-plugin/marketplace.json with a path. A plugin
// not exported is a tree no marketplace names, such as an imported upstream copy.
export function addPlugin(dir, { at, skills = [], skillsField, market = 'codex', form = 'path', exported = true }) {
  const name = path.basename(path.resolve(dir, at));
  const skillsDir = path.resolve(dir, at, skillsField ?? 'skills');
  for (const s of skills) {
    const folder = path.join(skillsDir, ...s.split('/'));
    mkdirSync(folder, { recursive: true });
    writeFileSync(path.join(folder, 'SKILL.md'), '---\nname: ' + path.basename(folder) + '\ndescription: an invented skill\n---\n');
  }
  if (skillsField) {
    mkdirSync(path.resolve(dir, at, '.codex-plugin'), { recursive: true });
    writeFileSync(path.resolve(dir, at, '.codex-plugin', 'plugin.json'), JSON.stringify({ name, skills: skillsField }, null, 2));
  }
  if (exported) {
    const file = path.join(dir, ...(market === 'claude' ? ['.claude-plugin', 'marketplace.json'] : ['.agents', 'plugins', 'marketplace.json']));
    let doc = { name: 'example-market', plugins: [] };
    try { doc = JSON.parse(readFileSync(file, 'utf8')); } catch { /* the first plugin this marketplace names */ }
    const source = at === '.' ? './' : './' + at;
    doc.plugins.push({ name, source: form === 'local' ? { source: 'local', path: source } : source });
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(doc, null, 2));
  }
  return skillsDir;
}

// Puts repositories on an invented GitHub for a world: a bare repository per name holding the skills given, which git reaches at
// the repository's github.com address through the one global git setting w.env names. at stands in for that address's host.
export function hub(w, repos, at = path.join(w.root, 'hub').replaceAll('\\', '/') + '/') {
  for (const [name, options] of Object.entries(repos)) {
    const work = checkout(path.join(w.root, 'work'), name.replace('/', '-'), options);
    execFileSync('git', ['clone', '-q', '--bare', work, path.join(w.root, 'hub', ...(name + '.git').split('/'))], { stdio: 'ignore', windowsHide: true, env: w.env });
  }
  writeFileSync(path.join(w.root, 'gitconfig'), '[url "' + at + '"]\n\tinsteadOf = https://github.com/\n[safe]\n\tdirectory = *\n');
  Object.assign(w.env, { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(w.root, 'gitconfig') });
}

export const setOrigin = (dir, url) => git(dir, 'remote', 'set-url', 'origin', url);

// gh api repos/<owner>/<repo> answers from gh-repos.json beside it ({ "owner/repo": { archived, fork } }, matched without case) and
// fails as GitHub's 404 for any other repository; FAKE_GH_FAIL fails every call, and FAKE_GH_LOG collects each call's arguments.
const GH = String.raw`
const fs = require('fs'); const path = require('path');
const a = process.argv.slice(2);
if (process.env.FAKE_GH_LOG) fs.appendFileSync(process.env.FAKE_GH_LOG, JSON.stringify(a) + '\n');
if (process.env.FAKE_GH_FAIL) { console.error('error connecting to api.github.com'); process.exit(1); }
const repos = JSON.parse(fs.readFileSync(path.join(__dirname, 'gh-repos.json'), 'utf8'));
const m = a[0] === 'api' && /^repos\/([^/]+)\/([^/]+)$/.exec(a[1] || '');
const key = m && Object.keys(repos).find((k) => k.toLowerCase() === (m[1] + '/' + m[2]).toLowerCase());
if (!key) { console.error('gh: Not Found (HTTP 404)'); process.exit(1); }
console.log(JSON.stringify({ full_name: key, archived: Boolean(repos[key].archived), fork: Boolean(repos[key].fork) }));
`;

export function fakeGh(bin, repos) {
  mkdirSync(bin, { recursive: true });
  writeFileSync(path.join(bin, 'gh-repos.json'), JSON.stringify(repos));
  writeFileSync(path.join(bin, 'gh.cjs'), GH);
  if (process.platform === 'win32') writeFileSync(path.join(bin, 'gh.cmd'), '@"' + process.execPath + '" "%~dp0gh.cjs" %*\r\n');
  else { writeFileSync(path.join(bin, 'gh'), '#!/usr/bin/env node\n' + GH); chmodSync(path.join(bin, 'gh'), 0o755); }
}

// A home holding a Desktop root, a bin folder first on PATH with the fake gh, and a profile folder; git variables a hook exported are
// left out so no fixture writes into the checkout running the tests.
export function discoveryWorld(t) {
  // The name the file system gives it, since the scripts resolve paths and a TEMP can hold an 8.3 alias.
  const root = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'agenv-skill-discovery-')));
  t?.after(() => rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, 'home');
  const desktop = path.join(home, 'Desktop');
  const bin = path.join(root, 'bin');
  const dataRoot = path.join(root, 'profile');
  for (const d of [desktop, bin, dataRoot]) mkdirSync(d, { recursive: true });
  fakeGh(bin, {});
  const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^PATH$/i.test(k) && !k.startsWith('GIT_') && !/^AGENV_DATA_ROOT$/i.test(k)));
  const env = { ...base, PATH: bin + path.delimiter + (process.env.PATH ?? process.env.Path ?? ''), HOME: home, USERPROFILE: home };
  const targets = [path.join(home, '.agents', 'skills'), path.join(home, '.claude', 'skills')];
  const status = path.join(root, 'state', 'skill-links.status.json');
  const w = {
    root, home, desktop, bin, dataRoot, env, targets, statusFile: status,
    gh: (repos) => fakeGh(bin, repos),
    profile: (skillLinks, rest = {}) => writeFileSync(path.join(dataRoot, 'manifest.json'), JSON.stringify({ ...rest, skillLinks }, null, 2)),
    // The profile-mode pass of link-skills over this world's profile, writing its status beside the world.
    pass: (args = [], extra = {}) => spawnSync(process.execPath, [LINKER, '--data-root', dataRoot, '--status', status, ...args], { encoding: 'utf8', windowsHide: true, env: { ...env, ...extra }, timeout: 120_000 }),
    status: () => JSON.parse(readFileSync(status, 'utf8')),
    // Where a skill name resolves in each agent skill folder, null where it does not.
    resolved: (name) => targets.map((t) => { try { return realpathSync.native(path.join(t, name)); } catch { return null; } }),
    real: (p) => realpathSync.native(p),
  };
  return w;
}
