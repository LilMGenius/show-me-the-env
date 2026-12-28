#!/usr/bin/env node
// The skills each agent host already gets from its enabled plugins, read from that host's own records. A skill a host's plugin
// ships is listed there as <plugin>:<skill>, so a loose link of the same name lists it a second time and, once the plugin moves on,
// serves the older copy. Every writer of such links asks here first: the skill link pass and the runner pass (scripts/link-skills.mjs),
// the missing-skill repair (src/hooks/skills.mjs through src/hooks/hosts.mjs) and the twin check (scripts/skill-twins.mjs).
//   node plugin-skills.mjs --host <codex | claude>   prints { "read": true, "names": [...] }, or read false when the host's list failed
// Node builtins only: the hidden tasks and the hook watcher run installed copies with this file beside theirs.
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const lower = (s) => String(s).toLowerCase();
const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
const here = (p) => { try { lstatSync(p); return true; } catch { return false; } };
const folders = (dir) => { try { return readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name); } catch { return []; } };

// The skill folders under a folder: one holding SKILL.md is a skill and is not descended into, and folders starting with a dot and
// node_modules are skipped. A folder that is not there holds none.
export function findSkills(dir) {
  if (here(path.join(dir, 'SKILL.md'))) return [dir];
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return []; }
  return entries.filter((e) => e.isDirectory() && !e.name.startsWith('.') && e.name !== 'node_modules').sort(byName).flatMap((e) => findSkills(path.join(dir, e.name)));
}

// A record a host keeps: its value, undefined when the file is not there, null when it is there and cannot be read.
function record(file) {
  let text;
  try { text = readFileSync(file, 'utf8'); } catch (e) { return e.code === 'ENOENT' || e.code === 'ENOTDIR' ? undefined : null; }
  try { return JSON.parse(text.replace(/^\uFEFF/, '')); } catch { return null; }
}

// Skill name to folder for one plugin: its skills folder and every folder its manifest (or the marketplace entry it was installed
// from) names, each inside the plugin.
function skillsOf(root, manifestDir, declared = []) {
  const manifest = record(path.join(root, manifestDir, 'plugin.json'));
  const found = new Map();
  for (const named of ['skills', manifest?.skills ?? [], declared].flat().filter((s) => typeof s === 'string')) {
    const dir = path.resolve(root, named), rel = path.relative(root, dir);
    if (rel.startsWith('..') || path.isAbsolute(rel)) continue;
    for (const folder of findSkills(dir)) if (folder !== path.resolve(root) && !found.has(lower(path.basename(folder)))) found.set(lower(path.basename(folder)), folder);
  }
  return found;
}

// Codex keeps the enabled set in its config and, for a remote catalogue, in the signed-in account, so only its own command lists it.
// null says the command gave no list. Asked for one home, [] says that home has no plugin cache or no codex command to load one.
export function codexCatalog({ home, env = process.env } = {}) {
  if (home && !existsSync(path.join(home, '.codex', 'plugins', 'cache'))) return [];
  const windows = process.platform === 'win32';
  // On Windows codex is a .cmd shim, which only cmd.exe starts; the command is a fixed string.
  const r = spawnSync(...(windows ? ['cmd.exe', ['/d', '/s', '/c', 'codex plugin list --json']] : ['codex', ['plugin', 'list', '--json']]), {
    encoding: 'utf8', windowsHide: true, timeout: 30_000, env: home ? { ...env, CODEX_HOME: path.join(home, '.codex') } : env,
  });
  if (home && r.error?.code === 'ENOENT') return [];
  let data;
  try { data = JSON.parse(r.stdout); } catch {
    return home && windows && spawnSync('where.exe', ['codex'], { stdio: 'ignore', windowsHide: true, env }).status === 1 ? [] : null;
  }
  return Array.isArray(data?.installed) ? data.installed.filter((p) => p?.installed && p?.enabled) : null;
}

const segment = (part) => typeof part === 'string' && /^[a-zA-Z0-9_.+-]+$/.test(part) && part !== '.' && part !== '..';

// The enabled plugins of a host as [{ plugin, version, root, skills }], skills a map of name to folder, or null when its list could
// not be read. Codex loads the cached version its list names, or the plugin's source folder when nothing is cached.
export function codexPlugins(catalog, home) {
  if (!catalog) return null;
  return catalog.flatMap((entry) => {
    const [plugin, market] = String(entry.pluginId || '').split('@');
    const cached = [plugin, market, entry.version].every(segment) ? path.join(home, '.codex', 'plugins', 'cache', market, plugin, entry.version) : null;
    const root = cached && existsSync(path.join(cached, '.codex-plugin', 'plugin.json')) ? cached : entry.source?.path;
    return typeof root === 'string' ? [{ plugin, version: entry.version, root, skills: skillsOf(root, '.codex-plugin') }] : [];
  });
}

// Claude Code runs the folder installed_plugins.json names for each plugin the user settings enable. One installed for a single
// project reaches no other session, so it does not count here.
export function claudePlugins(home) {
  const installed = record(path.join(home, '.claude', 'plugins', 'installed_plugins.json'));
  const settings = record(path.join(home, '.claude', 'settings.json'));
  if (installed === null || settings === null) return null;
  const table = (installed?.version === 2 ? installed.plugins : installed) ?? {};
  return Object.entries(table).flatMap(([id, entries]) => (settings?.enabledPlugins?.[id] === true && Array.isArray(entries) ? entries : [])
    .filter((e) => typeof e?.installPath === 'string' && !['project', 'local'].includes(e.scope))
    .map((e) => ({ plugin: id.split('@')[0], version: e.version ?? path.basename(e.installPath), root: e.installPath, skills: skillsOf(e.installPath, '.claude-plugin', e.entryDeclarations?.skills) })));
}

export const skillNames = (plugins) => (plugins ? new Set(plugins.flatMap((p) => [...p.skills.keys()])) : null);

export function pluginsOf(host, { home = os.homedir(), env = process.env } = {}) {
  return host === 'claude' ? claudePlugins(home) : codexPlugins(codexCatalog({ home, env }), home);
}

// Every skill any cached version of a host's plugins holds. It stands in while the list cannot be read, so a pass that cannot tell
// makes no link it might have to take back.
export function cachedSkillNames(host, home = os.homedir()) {
  const cache = path.join(home, '.' + host, 'plugins', 'cache');
  return new Set(folders(cache).flatMap((market) => folders(path.join(cache, market)).flatMap((plugin) => folders(path.join(cache, market, plugin))
    .flatMap((version) => findSkills(path.join(cache, market, plugin, version, 'skills')).map((dir) => lower(path.basename(dir)))))));
}

const HOST_ROOTS = [['codex', '.agents/skills'], ['codex', '.codex/skills'], ['claude', '.claude/skills']];
export const skillRoots = (home = os.homedir()) => HOST_ROOTS.map(([host, root]) => ({ host, dir: path.join(home, root) }));

// The host that reads a skill folder, or null for a folder no host reads.
export const hostOf = (target, home = os.homedir()) => skillRoots(home).find(({ dir }) => path.relative(dir, path.resolve(target)) === '')?.host ?? null;

// Under node -e, argv[1] is the first argument, which need not be a file.
if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const host = process.argv[3];
  if (process.argv[2] !== '--host' || !['codex', 'claude'].includes(host)) { console.error('usage: node plugin-skills.mjs --host <codex | claude>'); process.exit(2); }
  const names = skillNames(pluginsOf(host));
  console.log(JSON.stringify({ read: names !== null, names: [...(names ?? [])].sort() }));
}
