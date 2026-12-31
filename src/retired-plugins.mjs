// The plugins hook repair shipped as before it became part of agenv's own plugin. A load never installs one,
// whatever list or settings file of the profile still names it, and plans the removal of each one a host
// still has: the host's own uninstall command, then what that leaves in the plugin cache (CASE-42). The
// names they had come from src/hooks/retired.mjs, the one module that spells them.
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { CURRENT_PLUGIN, readCopyMark, RETIRED_PLUGINS } from './hooks/retired.mjs';
import { isRetainedRoot } from './hooks/retention.mjs';
import { COPY_MARK } from './hooks/plugin-cache.mjs';
import { at, removeMember, spans } from './json-text.mjs';
import { runManagedCommand } from './managed-command.mjs';

const idOf = ({ plugin, marketplace }) => plugin + '@' + marketplace;
const marketplaceOf = (id) => id.slice(id.indexOf('@') + 1);
export const isRetiredPlugin = (id) => RETIRED_PLUGINS.some((p) => idOf(p) === id);
// A marketplace is retired with its plugin only when neither the current plugin nor another of the plugin
// ids given comes from it.
export const isRetiredMarketplace = (name, ids) => RETIRED_PLUGINS.some((p) => p.marketplace === name)
  && ![CURRENT_PLUGIN, ...ids].some((id) => !isRetiredPlugin(id) && marketplaceOf(id) === name);

const PLUGIN_LISTS = ['claudePlugins.enabled', 'codexPlugins.remote', 'codexPlugins.marketplace'];

// Why a load leaves an item of one of the profile's lists out, or null when it is not a retired one.
export function retiredReason(profile, list, item) {
  if (PLUGIN_LISTS.includes(list) && isRetiredPlugin(item)) return item + ' is retired; ' + CURRENT_PLUGIN + ' replaced it';
  if (list === 'claudePlugins.marketplaces' && isRetiredMarketplace(item, profile.claudePlugins?.enabled ?? [])) return item + ' only held a retired plugin; ' + CURRENT_PLUGIN + ' replaced it';
  return null;
}

// Claude Code's settings.json without the entries that would turn a retired plugin on again.
export const CLAUDE_SETTINGS = 'configs/claude/settings.json';
export function withoutRetiredPlugins(text) {
  const drop = (from, section, gone) => {
    const node = at(spans(from), section);
    const index = node?.type === 'object' ? node.members.findIndex((m) => gone(m.key)) : -1;
    return index < 0 ? from : drop(removeMember(from, node, index), section, gone);
  };
  if (!RETIRED_PLUGINS.some((p) => text.includes(p.marketplace))) return text;
  const ids = at(spans(text), 'enabledPlugins')?.members?.map((m) => m.key) ?? [];
  return drop(drop(text, 'enabledPlugins', isRetiredPlugin), 'extraKnownMarketplaces', (name) => isRetiredMarketplace(name, ids));
}

const HOSTS = {
  claude: {
    folder: (ctx) => ctx.env?.CLAUDE_CONFIG_DIR || path.join(ctx.home, '.claude'),
    registry: 'plugins/installed_plugins.json',
    uninstall: (id) => ['claude', 'plugin', 'uninstall', id],
    removeMarketplace: (name) => ['claude', 'plugin', 'marketplace', 'remove', name],
  },
  codex: {
    folder: (ctx) => ctx.env?.CODEX_HOME || path.join(ctx.home, '.codex'),
    registry: 'config.toml',
    loadsHighestVersion: true,
    uninstall: (id) => ['codex', 'plugin', 'remove', id],
    removeMarketplace: (name) => ['codex', 'plugin', 'marketplace', 'remove', name],
  },
};

const readText = (file) => { try { return readFileSync(file, 'utf8'); } catch (error) { if (error.code === 'ENOENT') return ''; throw error; } };
const childNames = (dir) => { try { return readdirSync(dir); } catch (error) { if (error.code === 'ENOENT') return []; throw error; } };
const registryOf = (ctx, host) => path.join(HOSTS[host].folder(ctx), HOSTS[host].registry);

// What a host still holds of one retired plugin: whether its registry names it, as a quoted key in either
// format, and the version folders in its cache. A folder the hook watcher put back for a session opened
// under the earlier name is no install, and goes when that session ends.
function held(ctx, host, { plugin, marketplace }) {
  const folder = HOSTS[host].folder(ctx);
  const cacheDir = path.join(folder, 'plugins', 'cache');
  const base = path.join(cacheDir, marketplace, plugin);
  const watched = { cacheDir, stateDir: path.join(folder, 'agenv-hooks'), loadsHighestVersion: HOSTS[host].loadsHighestVersion };
  const versions = childNames(base).map((name) => path.join(base, name)).filter((root) => readCopyMark(root, COPY_MARK) === null && !isRetainedRoot(watched, root));
  return { registered: readText(registryOf(ctx, host)).includes('"' + plugin + '@' + marketplace + '"'), versions, base };
}

// Every plugin id the host's registry names from a marketplace.
const idsFrom = (ctx, host, marketplace) => [...readText(registryOf(ctx, host)).matchAll(/"([^"@\s]+@[^"\s]+)"/g)].map((m) => m[1]).filter((id) => marketplaceOf(id) === marketplace);

// Each host's installs of a retired plugin: the ones its plugin cache or its own registry still holds. A
// machine with neither has nothing to remove.
export function findRetiredPlugins(ctx) {
  return Object.keys(HOSTS).flatMap((host) => RETIRED_PLUGINS.flatMap((p) => {
    const { registered, versions } = held(ctx, host, p);
    return registered || versions.length ? [{ host, id: idOf(p), ...p, cached: versions.length > 0 }] : [];
  }));
}

// The planned action for one install, and the resource it writes, which is present until removed.
export const retireKey = ({ host, id }) => 'config:retired-plugin/' + host + '/' + id;

// What the executor runs for each planned removal. The host's command comes first, since it also clears the
// host's registry. A plugin the registry still names afterwards was not removed, so its files stay and the
// action fails with the host's reason. A command that fails because the host never knew the plugin is no
// reason to keep its cache.
export function retiredPluginsAdapter(ctx) {
  const entry = (key) => {
    const [host, id] = key.slice('config:retired-plugin/'.length).split('/');
    return { host, id, ...RETIRED_PLUGINS.find((p) => idOf(p) === id) };
  };
  const present = (key) => { const e = entry(key); const { registered, versions } = held(ctx, e.host, e); return registered || versions.length > 0; };
  return {
    async observe(keys) {
      return Object.fromEntries(keys.map((key) => [key, present(key) ? 'present' : null]));
    },
    async apply(action) {
      const steps = [];
      const ask = async (argv) => {
        const r = await runManagedCommand(ctx, argv, { fresh: false, timeoutMs: 120_000 });
        const reason = r.missing ? argv[0] + ' is not on PATH' : r.status === 'failed' ? r.reason : null;
        steps.push(argv.join(' ') + (reason ? ': ' + reason : ''));
        return reason;
      };
      for (const key of action.resourceKeys) {
        const e = entry(key);
        const refused = await ask(HOSTS[e.host].uninstall(e.id));
        const { registered, versions, base } = held(ctx, e.host, e);
        if (registered) return { status: 'failed', summary: e.id + ' is still in ' + registryOf(ctx, e.host) + (refused ? ': ' + refused : ' after ' + e.host + ' removed it'), steps };
        if (isRetiredMarketplace(e.marketplace, idsFrom(ctx, e.host, e.marketplace))) await ask(HOSTS[e.host].removeMarketplace(e.marketplace));
        for (const dir of versions) rmSync(dir, { recursive: true, force: true });
        for (const dir of [base, path.dirname(base)]) if (existsSync(dir) && !childNames(dir).length) rmSync(dir, { recursive: true });
        if (present(key)) return { status: 'failed', summary: e.id + ' is still in the plugin cache of ' + e.host + ' at ' + base, steps };
      }
      return { status: 'changed', summary: 'removed the retired plugin ' + action.inputs.plugin + ' from ' + action.inputs.host, changedResources: action.resourceKeys, steps };
    },
  };
}
