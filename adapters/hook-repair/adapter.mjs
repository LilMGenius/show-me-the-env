// Hook repair (src/hooks in this repository), an optional Windows repair for Claude Code
// and Codex plugin hooks. agenv carries its CLI (src/hooks/cli.mjs, the one agenv hooks and the
// plugin's own hooks start) and registers the plugin this repository ships. Nothing activates it unless a profile names it: a lifecycle adapter runs only for a tool
// a profile selects, and registering its plugin with a host is a separate configure action that
// names the hosts. Its version is the plugin's own, and it moves with agenv's releases. On macOS
// and Linux every cell is unsupported with the reason the project gives: hooks already run
// natively there.
//   install, update  not applicable: the CLI ships inside agenv, so installing or updating agenv does it
//   configure        registers missing plugins and maintains the selected hosts' account watcher
//                    (the routes the README documents), from this repository's main on both hosts
//   repair           hooks patch <host> through the CLI agenv carries: report, repair what is
//                    not healthy, prove the result
//   detect           the plugin's version and hooks status, which changes nothing
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runningAsSea, whichAll } from '../../src/adapters.mjs';
import { lifecycleAdapter, notApplicable, route, unsupported } from '../../src/lifecycle.mjs';
import { RETIRED_PLUGINS } from '../../src/hooks/retired.mjs';
import { probe, run } from '../../src/runtime.mjs';
import { isOwnHome } from '../../src/platform/own-user.mjs';
import { installWatch, watchCurrent } from '../../src/commands/hook-watch.mjs';

export const REPO = 'LilMGenius/show-me-the-env';
// Hook repair ships inside agenv's own plugin, agenv@show-me-the-env, so one plugin carries every agenv
// skill and these hooks; it shipped as show-me-the-env@show-me-the-env and before that as a plugin of its own.
export const PLUGIN = 'agenv@show-me-the-env';
// An install made under an earlier name runs the same hooks until its host removes it.
const EARLIER_PLUGINS = ['show-me-the-env@show-me-the-env', ...RETIRED_PLUGINS.map((p) => p.plugin + '@' + p.marketplace)];
export const SOURCES = Object.freeze({ readme: 'https://github.com/LilMGenius/show-me-the-env/blob/main/docs/HOOKS.md' });
export const NOT_WINDOWS = 'hook repair fixes plugin hooks that cannot run on Windows; on macOS and Linux they run natively';
export const SHIPPED = 'hook repair ships inside agenv (src/hooks), so installing or updating agenv installs or updates it, and agenv installs no npm package for it';
const HOSTS = Object.freeze({ claude: 'claude-code', codex: 'codex' });

// The hook repair CLI this package ships, the one agenv hooks and the plugin's own hooks start.
export const CLI = fileURLToPath(new URL('../../src/hooks/cli.mjs', import.meta.url));

// The Node that starts the CLI: this process's, except in a native build, whose process.execPath
// is agenv itself, so Node then comes from PATH, which the plugin's hooks need anyway.
export async function nodeFor(env, platform = process.platform) {
  if (!runningAsSea()) return process.execPath;
  return (await whichAll('node', { env, platform })).find((f) => !/\.(cmd|bat)$/i.test(f)) ?? null;
}

// The CLI a context runs: the one this package ships, or the stand-in a test names.
const cliOf = (ctx) => ctx.hookRepairCli ?? CLI;

// The plugin's version, from the nearest package.json above its bin folder that names one: the
// package's own, since hook repair ships inside it. null when none does, and an error with its cause
// when one exists and cannot be read.
function versionOf(cli) {
  for (let dir = path.dirname(path.dirname(cli)); ; dir = path.dirname(dir)) {
    let text = null;
    try { text = readFileSync(path.join(dir, 'package.json'), 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    const version = text === null ? null : JSON.parse(text).version;
    if (version) return version;
    if (path.dirname(dir) === dir) return null;
  }
}

// status prints "# <Host> - N hook file(s) scanned" and then "healthy" or what is not.
export function parseStatus(text) {
  const out = {};
  let host = null;
  for (const line of String(text).split(/\r?\n/)) {
    const h = line.match(/^# (Claude Code|Codex)\b/);
    if (h) { host = h[1] === 'Codex' ? 'codex' : 'claude'; out[host] = { healthy: null }; continue; }
    if (host && out[host].healthy === null && line.trim()) out[host].healthy = /^healthy\b/.test(line.trim());
  }
  return out;
}

export async function detect(ctx) {
  const obs = { id: 'hook-repair', installed: false, executable: null, reachable: null, authenticated: null, inferenceVerified: null, route: null, candidates: [], ambiguities: [], hosts: null, activated: activation(ctx) };
  const cli = cliOf(ctx);
  // A copy of agenv from before the CLI shipped in it has none to run.
  if (!existsSync(cli)) { obs.executable = false; return obs; }
  obs.installed = true;
  obs.candidates.push({ path: cli, realPath: cli, manager: 'agenv' });
  obs.route = { path: cli, realPath: cli, manager: 'agenv', architecture: null, ownership: 'user', version: versionOf(cli) };
  if (ctx.platform !== 'win32') return obs;
  const env = ctx.env ?? process.env;
  const node = await nodeFor(env, ctx.platform);
  if (!node) { obs.executable = false; obs.ambiguities.push({ kind: 'not-executable', detail: 'no Node on PATH to start ' + cli }); return obs; }
  const r = await probe(env, (probeEnv) => run({ executable: node, args: [cli, 'status'], env: { ...probeEnv, USERPROFILE: ctx.home, HOME: ctx.home }, timeoutMs: 60_000 }));
  obs.executable = r.status === 'satisfied';
  obs.hosts = obs.executable ? parseStatus(r.stdout.text) : null;
  if (!obs.executable) obs.ambiguities.push({ kind: 'not-executable', detail: r.error ?? 'exit ' + r.exit });
  return obs;
}

const ONLY_WINDOWS = () => unsupported(NOT_WINDOWS, SOURCES.readme, { os: ['macos', 'linux'] });

// Whether each host has the plugin switched on, read from the files the host itself reads:
// enabledPlugins in ~/.claude/settings.json and the [plugins."agenv@show-me-the-env"] table in
// Codex config.toml, or the entries an install under an earlier name made, so a host that has any of
// them never gets a second copy. Nothing else in either file is read.
export function activation(ctx) {
  const env = ctx.env ?? process.env;
  const home = ctx.home ?? '';
  // A settings file that is missing means the host never enabled the plugin; one that exists and
  // cannot be read or parsed is an error with its cause, so detection never reports a silent "off".
  const present = (file) => { try { return readFileSync(file, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } };
  const settings = present(path.join(env.CLAUDE_CONFIG_DIR || path.join(home, '.claude'), 'settings.json'));
  const claude = settings !== null && [PLUGIN, ...EARLIER_PLUGINS].some((id) => JSON.parse(settings).enabledPlugins?.[id] === true);
  let codex = false;
  const toml = present(path.join(env.CODEX_HOME || path.join(home, '.codex'), 'config.toml'));
  if (toml !== null) {
    let table = null;
    for (const raw of toml.split(/\r?\n/)) {
      const line = raw.trim();
      const h = line.match(/^\[(.+)\]$/);
      if (h) { table = h[1]; continue; }
      if ([PLUGIN, ...EARLIER_PLUGINS].some((id) => table === 'plugins."' + id + '"') && /^enabled\s*=\s*true\b/.test(line)) codex = true;
    }
  }
  return { claude, codex };
}

const watcher = { current: watchCurrent, install: installWatch, own: isOwnHome };

// A temporary CLI home must never schedule work under the account that owns the process.
function selectedWatcher(ctx, hosts) {
  if (ctx.platform !== 'win32' || !hosts.length) return null;
  const owner = ctx.hookWatcher ?? watcher;
  const env = ctx.env ?? process.env;
  if (!owner.own(ctx.home) || [env.HOME, env.USERPROFILE].some((h) => h && !owner.own(h))) return null;
  if (hosts.some((host) => {
    const override = host === 'codex' ? env.CODEX_HOME : env.CLAUDE_CONFIG_DIR;
    return override && path.relative(path.join(ctx.home, '.' + host), override) !== '';
  })) return null;
  return owner;
}

async function watching(ctx, hosts) {
  const owner = selectedWatcher(ctx, hosts);
  if (!owner) return true;
  const node = await nodeFor(ctx.env ?? process.env, ctx.platform);
  return Boolean(node && owner.current(node, hosts));
}

// Personal saves name plugins in the host lists. Those lists and config files still
// own activation, so only the missing watcher enters the tool plan.
export function withProfileWatcher(profile, ctx) {
  const id = 'hook-repair';
  if (profile.settings?.[id] || profile.tools?.some((tool) => tool.id === id)) return profile;
  const hosts = Object.keys(HOSTS).filter((host) => profile[host + 'Plugins']?.enabled?.includes(PLUGIN));
  if (!selectedWatcher(ctx, hosts)) return profile;
  return { ...profile, tools: [...(profile.tools ?? []), { id }],
    settings: { ...profile.settings, [id]: { hosts, watcherOnly: true } } };
}

async function activated(obs, { hosts = [], watcherOnly }, ctx) {
  return (watcherOnly || hosts.every((h) => obs?.activated?.[h] === true)) && watching(ctx, hosts);
}

async function reconcile(ctx, hosts, records) {
  const owner = selectedWatcher(ctx, hosts);
  if (!owner) return { records };
  const node = await nodeFor(ctx.env ?? process.env, ctx.platform);
  if (!node) return { records, status: 'failed', code: 'command-missing', summary: 'no Node on PATH to start the hook watcher' };
  const result = await owner.install(node, hosts);
  return result.exitCode === 0 ? { records, detail: { hosts, watcher: result.text } }
    : { records, status: 'failed', code: result.code ?? 'hook-watch', summary: result.text };
}

// The host commands that register the plugin, as the README gives them. Both hosts follow this
// repository's main, where the plugin ships from the repository root: the tags of the standalone
// releases went away when that project became this repository, so a Codex ref would name nothing.
export function activationSteps(hosts) {
  const steps = [];
  for (const host of hosts) {
    if (!HOSTS[host]) throw new Error('hook repair covers claude and codex only, not ' + host);
    if (host === 'claude') steps.push({ run: ['claude', 'plugin', 'marketplace', 'add', REPO] }, { run: ['claude', 'plugin', 'install', PLUGIN] });
    else steps.push({ run: ['codex', 'plugin', 'marketplace', 'add', REPO] }, { run: ['codex', 'plugin', 'add', PLUGIN] });
  }
  return steps;
}

// Activation needs the hosts named: an empty list registers nothing, so selecting the tool alone
// never changes a host's plugins.
async function activateApply(ctx, { hosts = [], watcherOnly }, { runSteps }) {
  if (!hosts.length) return { status: 'satisfied', summary: 'no host named for hook repair activation; nothing registered', records: [] };
  if (watcherOnly) return reconcile(ctx, hosts, []);
  const enabled = activation(ctx);
  const records = await runSteps(activationSteps(hosts.filter((host) => !enabled[host])), ctx);
  return reconcile(ctx, hosts, records);
}

const activate = route({ os: ['windows'], requires: ['hook-repair'], permissions: ['network', 'write-home', 'service'], installRoot: 'each named host plugin directory and the account hook watcher', integrity: "each host fetches the marketplace from GitHub at this repository's main", source: SOURCES.readme, plan: () => [], apply: activateApply, satisfied: activated, verify: activated });

async function patchApply(ctx, { hosts }, { runSteps }) {
  const cli = cliOf(ctx);
  const node = await nodeFor(ctx.env ?? process.env, ctx.platform);
  if (!node) return { status: 'failed', code: 'command-missing', summary: 'no Node on PATH to start ' + cli, records: [] };
  const records = await runSteps([{ run: [node, cli, 'patch', ...(hosts ?? Object.keys(HOSTS))] }], ctx);
  return reconcile(ctx, hosts ?? [], records);
}
const patch = route({ os: ['windows'], permissions: ['write-home', 'service'], idempotent: true, source: SOURCES.readme, plan: () => [], apply: patchApply, verify: (after, { hosts = [] }, ctx) => {
  const selected = hosts.length ? hosts : Object.keys(HOSTS);
  return selected.every((host) => after.hosts?.[host]?.healthy === true) && watching(ctx, hosts);
} });

export const adapters = [
  lifecycleAdapter({
    id: 'hook-repair',
    surface: 'augmentation',
    commands: ['agenv'],
    versionArgs: ['status'],
    detect,
    sources: Object.values(SOURCES),
    operations: {
      install: [notApplicable(SHIPPED, SOURCES.readme), ONLY_WINDOWS()],
      update: [notApplicable(SHIPPED, SOURCES.readme), ONLY_WINDOWS()],
      configure: [activate, ONLY_WINDOWS()],
      repair: [patch, ONLY_WINDOWS()],
      auth: notApplicable('hook repair holds no account', SOURCES.readme),
      service: notApplicable('configure manages the account watcher together with the selected hosts', SOURCES.readme),
      uninstall: [unsupported("agenv does not remove hook repair, which ships inside it; each host's plugin remove command removes the plugin", SOURCES.readme, { os: ['windows'] }), ONLY_WINDOWS()],
    },
  }),
];

