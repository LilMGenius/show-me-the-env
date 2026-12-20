// The plugin hook repair shipped as before it became part of agenv's own plugin, left on machines
// that installed it. `agenv load` plans its removal from each host: the host's own uninstall and
// marketplace-remove commands, then whatever they leave in the plugin cache (CASE-42). The names it
// had come from src/hooks/retired.mjs, the one module that spells them.
import { existsSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { RETIRED_PLUGINS } from './hooks/retired.mjs';
import { runManagedCommand } from './managed-command.mjs';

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
    uninstall: (id) => ['codex', 'plugin', 'remove', id],
    removeMarketplace: (name) => ['codex', 'plugin', 'marketplace', 'remove', name],
  },
};

const readText = (file) => { try { return readFileSync(file, 'utf8'); } catch (error) { if (error.code === 'ENOENT') return ''; throw error; } };
const cacheOf = (ctx, host, marketplace) => path.join(HOSTS[host].folder(ctx), 'plugins', 'cache', marketplace);

// Each host's installs of the earlier plugin: the ones its plugin cache or its own registry still
// holds. A machine with neither has nothing to remove.
export function findRetiredPlugins(ctx) {
  const found = [];
  for (const host of Object.keys(HOSTS)) {
    const registry = readText(path.join(HOSTS[host].folder(ctx), HOSTS[host].registry));
    for (const { marketplace, plugin } of RETIRED_PLUGINS) {
      const id = plugin + '@' + marketplace;
      const cached = existsSync(cacheOf(ctx, host, marketplace));
      if (cached || registry.includes(id)) found.push({ host, id, marketplace, plugin, cached });
    }
  }
  return found;
}

// The planned action for one install, and the resource it writes, which is present until removed.
export const retireKey = ({ host, id }) => 'config:retired-plugin/' + host + '/' + id;

// What the executor runs for each planned removal. The host's commands come first, since they also
// clear the host's registry; a command that fails because the host never knew the plugin is no
// reason to keep its cache, and a host that is not installed has no registry to clear.
export function retiredPluginsAdapter(ctx) {
  const entry = (key) => {
    const [host, id] = key.slice('config:retired-plugin/'.length).split('/');
    const [plugin, marketplace] = id.split('@');
    return { host, id, plugin, marketplace };
  };
  return {
    async observe(keys) {
      return Object.fromEntries(keys.map((key) => {
        const { host, id, marketplace } = entry(key);
        const registered = readText(path.join(HOSTS[host].folder(ctx), HOSTS[host].registry)).includes(id);
        return [key, existsSync(cacheOf(ctx, host, marketplace)) || registered ? 'present' : null];
      }));
    },
    async apply(action) {
      const steps = [];
      for (const key of action.resourceKeys) {
        const { host, id, marketplace } = entry(key);
        for (const argv of [HOSTS[host].uninstall(id), HOSTS[host].removeMarketplace(marketplace)]) {
          const r = await runManagedCommand(ctx, argv, { fresh: false, timeoutMs: 120_000 });
          steps.push(argv.join(' ') + (r.missing ? ': ' + argv[0] + ' is not on PATH' : r.status === 'failed' ? ': ' + r.reason : ''));
        }
        rmSync(cacheOf(ctx, host, marketplace), { recursive: true, force: true });
      }
      return { status: 'changed', summary: 'removed the earlier plugin ' + action.inputs.plugin + ' from ' + action.inputs.host, changedResources: action.resourceKeys, steps };
    },
  };
}
