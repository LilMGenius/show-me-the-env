// Host descriptors.
//
// Claude Code and Codex differ in four ways: how plugins are enumerated, which
// variable names the plugin root, where the hooks live, and how a patch is
// recorded. Claude rewrites "command" in place; Codex adds a "commandWindows"
// sibling so the portable command keeps working on macOS and Linux. Scanning,
// descriptor generation, and verification are identical, so they are shared.

import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { HOME, readJson, readText, toPosix } from './env.mjs';
import { RETIRED_BACKUP_SUFFIXES, isOwnPluginId } from './retired.mjs';
import { DISPATCH_PREFIX, opensWithQuotedPath } from './rules.mjs';

// Both hosts use the same hooks.json shape:
//   { hooks: { <Event>: [ { hooks: [ { type: "command", command } ] } ] } }
export function* eachHook(data) {
  for (const [event, groups] of Object.entries(data?.hooks || {})) {
    if (!Array.isArray(groups)) continue;
    for (const group of groups) {
      for (const hook of group?.hooks || []) {
        if (hook?.type === 'command') yield { event, hook };
      }
    }
  }
}

// Hook repair never patches itself, under the name it ships as now or any it shipped as before.
const isSelf = isOwnPluginId;

const target = (id, installPath, hooksFile) =>
  (existsSync(hooksFile) ? [{ id, installPath, hooksFile }] : []);

// ── Claude Code ───────────────────────────────────────────────────────

// installed_plugins.json is v1 ({ "name@src": [{installPath}] }) or v2
// ({ version: 2, plugins: {...} }). Parsing the JSON rather than pattern
// matching its text handles both, plus minified files (CASE-06).
function listClaudePlugins() {
  const { ok, data } = readJson(join(HOME, '.claude/plugins/installed_plugins.json'));
  if (!ok) return [];
  const table = data?.version === 2 ? data.plugins : data;

  return Object.entries(table || {}).flatMap(([id, entries]) => {
    if (isSelf(id) || !Array.isArray(entries)) return [];
    return entries.flatMap((entry) => {
      const installPath = toPosix(entry?.installPath);
      return installPath ? target(id, installPath, installPath + '/hooks/hooks.json') : [];
    });
  });
}

const claude = {
  id: 'claude',
  label: 'Claude Code',
  rootVar: 'CLAUDE_PLUGIN_ROOT',
  hookDir: '_hooks',
  bakSuffix: '.bak',
  earlierBakSuffixes: RETIRED_BACKUP_SUFFIXES.claude,
  stateDir: join(HOME, '.claude/agenv-hooks'),
  settingsFile: join(HOME, '.claude/settings.json'),
  // Files that change when the plugin set does. The per-prompt guard stats
  // these to rule out work without enumerating anything (CASE-26).
  registry: [join(HOME, '.claude/plugins/installed_plugins.json'), join(HOME, '.claude/settings.json')],
  // Claude's own user-level hooks live in settingsFile, dispatched by cmd.exe.
  userHooksFile: null,
  userTomlHooks: () => [],
  // One directory per installed plugin version, and what marks one installed
  // (CASE-36).
  cacheDir: join(HOME, '.claude/plugins/cache'),
  manifestDir: '.claude-plugin',
  // The skill folders a Claude session lists at its start (CASE-37).
  skillRoots: [join(HOME, '.claude/skills')],
  // Claude runs the installPath installed_plugins.json names, so which version
  // directories exist beside it never changes what loads.
  loadsHighestVersion: false,
  listPlugins: listClaudePlugins,
  // Claude replaces the command outright, so an already-patched hook is one
  // that already points at our dispatcher - which isIncompatible sees as a .cmd.
  sourceCommand: (hook) => hook.command,
  patchedCommand: (hook) => hook.command,
  applyPatch: (hook, ref) => { hook.command = ref; },
  // The shells that may dispatch a command this host emits. Claude Code runs a
  // Windows hook command through cmd.exe, the one shell that also accepts a
  // quoted path in command position, so the reference below needs no prefix.
  // The CASE-31 gate executes hookRef under every shell named here.
  dispatchers: ['cmd'],
  hookRef: (name, args) =>
    '"${CLAUDE_PLUGIN_ROOT}/_hooks/run-hook.cmd" ' + name + (args ? ' ' + args : ''),
};

// ── Codex ─────────────────────────────────────────────────────────────

function listCodexCatalog() {
  // Through cmd.exe because `codex` on Windows is a .cmd shim, which
  // spawnSync cannot execute directly. The command is a fixed string, so
  // there is nothing here for a shell to interpolate.
  const r = spawnSync('cmd.exe', ['/d', '/s', '/c', 'codex plugin list --json'], {
    encoding: 'utf8', windowsHide: true, timeout: 30000,
  });
  // A listing that timed out or failed is no list at all, not an empty one:
  // read as empty it would shrink the per-prompt watch list (CASE-44).
  let data;
  try { data = JSON.parse(r.stdout); } catch { return null; }

  return Array.isArray(data?.installed) ? data.installed.filter((p) => p?.installed && p?.enabled) : null;
}

function listCodexPlugins(catalog = listCodexCatalog()) {
  return catalog?.flatMap((plugin) => {
    const id = plugin.pluginId || plugin.name || 'unknown';
    const installPath = toPosix(plugin.source?.path);
    if (isSelf(id) || !installPath) return [];

    // Codex plugins declare their hooks file(s) in the manifest - one path, or
    // an array of them (one file per event is the idiomatic layout).
    const manifest = readJson(join(installPath, '.codex-plugin/plugin.json'));
    const declared = manifest.ok ? manifest.data?.hooks : null;
    return [declared].flat().flatMap((rel) =>
      (typeof rel === 'string' ? target(id, installPath, toPosix(resolve(installPath, rel))) : []));
  }) ?? null;
}

function codexPluginSkills(catalog) {
  if (!catalog) return null;
  const names = new Set();
  const segment = /^[a-zA-Z0-9_.+-]+$/;
  for (const plugin of catalog) {
    const [name, market] = String(plugin.pluginId || '').split('@');
    const version = plugin.version;
    const installed = [name, market, version].every((part) =>
      typeof part === 'string' && segment.test(part) && part !== '.' && part !== '..')
      ? join(HOME, '.codex/plugins/cache', market, name, version) : null;
    const root = installed && existsSync(join(installed, '.codex-plugin/plugin.json'))
      ? installed : plugin.source?.path;
    if (typeof root !== 'string') continue;
    const manifest = readJson(join(root, '.codex-plugin/plugin.json'));
    if (!manifest.ok || typeof manifest.data?.skills !== 'string') continue;
    const skills = resolve(root, manifest.data.skills);
    const local = relative(root, skills);
    if (isAbsolute(local) || local.startsWith('..')) continue;
    try {
      for (const child of readdirSync(skills)) {
        if (existsSync(join(skills, child, 'SKILL.md'))) names.add(child.toLowerCase());
      }
    } catch { /* a missing skills directory advertises no callable skills */ }
  }
  return names;
}

// A commandWindows this tool wrote before CASE-31 opens with a quoted path,
// which a PowerShell dispatcher cannot parse. It is ours to re-derive, so it
// counts as unpatched; a commandWindows a plugin author wrote is left alone.
const isStaleCodexPatch = (hook) =>
  String(hook.commandWindows || '').replace(/\\/g, '/').includes('_codex_hooks/run-hook.cmd')
  && opensWithQuotedPath(hook.commandWindows);

// Hooks a person declared inline in config.toml, one { where, event, command, timeout } per
// `[[hooks.<Event>.hooks]]` table: its Windows command when it sets one, its
// portable command otherwise (CASE-31), and its timeout (CASE-50). Read line by line, because only those
// tables and their one-line string values matter here; a multi-line string or
// an inline array is not seen. Read only, like everything this module does to
// config.toml, so a finding is reported for a hand edit and never repaired.
function readTomlHooks(file) {
  let text;
  try {
    text = readText(file);
  } catch {
    return [];
  }
  const tables = [];
  let table = null;
  text.split(/\r?\n/).forEach((line, i) => {
    const header = line.match(/^\s*\[\[?\s*([^\]]+?)\s*\]\]?\s*(#.*)?$/);
    if (header) {
      const event = header[1].match(/^hooks\.(\w+)\.hooks$/)?.[1];
      table = event ? { where: 'config.toml line ' + (i + 1), event } : null;
      if (table) tables.push(table);
      return;
    }
    const timeout = table && line.match(/^\s*timeout\s*=\s*(\d+)\s*(#.*)?$/);
    if (timeout) table.timeout = Number(timeout[1]);
    const entry = table && line.match(/^\s*(command|command_windows|commandWindows)\s*=\s*("(?:[^"\\]|\\.)*"|'[^']*')\s*(#.*)?$/);
    if (!entry) return;
    const value = entry[2].startsWith("'") ? entry[2].slice(1, -1) : parseBasicString(entry[2]);
    table[entry[1] === 'command' ? 'portable' : 'windows'] = value;
  });
  return tables.map(({ where, event, timeout, portable, windows }) => ({ where, event, timeout, command: windows ?? portable }))
    .filter((t) => typeof t.command === 'string');
}

// A TOML basic string is a JSON string for every escape a command uses.
const parseBasicString = (quoted) => {
  try {
    return JSON.parse(quoted);
  } catch {
    return null;
  }
};

const codex = {
  id: 'codex',
  label: 'Codex',
  rootVar: 'PLUGIN_ROOT',
  hookDir: '_codex_hooks',
  bakSuffix: '.codex-agenv-hooks.bak',
  earlierBakSuffixes: RETIRED_BACKUP_SUFFIXES.codex,
  stateDir: join(HOME, '.codex/agenv-hooks'),
  settingsFile: null,
  // Codex records every install, removal, enable, and marketplace update in
  // config.toml, so one stat covers the whole plugin set; the user's own hooks
  // file is watched beside it.
  registry: [join(HOME, '.codex/config.toml'), join(HOME, '.codex/hooks.json')],
  // The user layer: hooks a person declared for every session, in hooks.json
  // and inline in config.toml. Codex runs them through the same session shell
  // as a plugin's commandWindows (CASE-31).
  userHooksFile: join(HOME, '.codex/hooks.json'),
  userTomlHooks: () => readTomlHooks(join(HOME, '.codex/config.toml')),
  // Where Codex keeps one directory per installed plugin version, and what
  // marks one installed (CASE-35, CASE-36).
  cacheDir: join(HOME, '.codex/plugins/cache'),
  manifestDir: '.codex-plugin',
  // The skill folders a Codex session lists at its start (CASE-37).
  skillRoots: [join(HOME, '.agents/skills'), join(HOME, '.codex/skills')],
  // Codex loads the highest version directory of a plugin by semver, or one
  // named `local` (active_plugin_version in openai/codex
  // codex-rs/core-plugin-common/src/installed.rs), so a restored root above the
  // installed version is the one it loads (CASE-36).
  loadsHighestVersion: true,
  listCatalog: listCodexCatalog,
  pluginSkills: codexPluginSkills,
  listPlugins: listCodexPlugins,
  // A hook that already carries commandWindows is patched; leave the portable
  // command alone so it still runs natively on macOS and Linux.
  sourceCommand: (hook) => (hook.commandWindows && !isStaleCodexPatch(hook) ? null : hook.command),
  patchedCommand: (hook) => hook.commandWindows,
  applyPatch: (hook, ref) => { hook.commandWindows = ref; },
  // Codex hands commandWindows to the session shell, which is cmd.exe or
  // PowerShell depending on how the session was started - so the reference has
  // to carry the CASE-31 prefix. The backslashes are for the cmd.exe that ends
  // up running the hook.
  dispatchers: ['cmd', 'powershell'],
  hookRef: (name, args) =>
    DISPATCH_PREFIX + '"${PLUGIN_ROOT}\\_codex_hooks\\run-hook.cmd" ' + name
      + (args ? ' ' + args : ''),
};

export const HOSTS = { claude, codex };
