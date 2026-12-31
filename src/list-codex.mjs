// The Codex lists: its plugins, remote and from a marketplace, and the ChatGPT connectors of the account it is signed in to.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { item, manager, readJson } from './list-program.mjs';
import { runManagedCommand } from './managed-command.mjs';

// A failed account lookup can still exit zero with a valid local listing (HOOK-CASES, CASE-44).
// Never treat an unreadable catalog as an authoritative empty inventory, even on save.
const codexSignedIn = (ctx) => existsSync(path.join((ctx.env ?? process.env).CODEX_HOME ?? path.join(ctx.home, '.codex'), 'auth.json'));
const codexInstalled = (remote) => async (ctx) => {
  const r = await runManagedCommand(ctx, ['codex', 'plugin', 'list', '--json'], { fresh: true });
  if (r.missing) return { ok: false, missing: true, reason: r.reason };
  const unread = (reason) => ({ ok: false, reason: reason + ', check codex plugin list --json and retry' });
  if (/invalid (?:local )?catalog snapshot/i.test(r.err ?? '')) return unread('Codex reported an invalid catalog snapshot');
  if (r.status !== 'satisfied') return unread('Codex plugin listing failed');
  if (remote && /failed to list remote marketplace plugins/i.test(r.err)) return unread('Codex could not list remote plugins');
  let installed;
  try { installed = JSON.parse(r.text)?.installed; } catch { return unread('Codex returned invalid JSON'); }
  if (!Array.isArray(installed) || installed.some((x) => typeof x?.installed !== 'boolean' || typeof x.pluginId !== 'string' || !x.pluginId)) return unread('Codex returned an incomplete plugin list');
  return { ok: true, have: installed.filter((x) => x.installed).map((x) => x.pluginId), installed };
};
const remoteInstalled = codexInstalled(true);
const localInstalled = codexInstalled(false);
const CODEXCLAW = 'codexclaw@codexclaw';
const CODEXCLAW_SOURCE = 'https://github.com/lidge-jun/codexclaw';

async function readMarketplacePlugins(ctx, _profile, entries) {
  const result = await localInstalled(ctx);
  if (!result.ok || !entries.some((e) => e.item === CODEXCLAW) || !result.have.includes(CODEXCLAW)) return result;
  const review = (reason) => ({ ...result, clawProblem: {
    status: 'needs-consent', code: 'person-step',
    reason: 'CodexClaw ' + reason + '. Check the plugin and its MCP settings in Codex, restart Codex and review the hook prompts.',
  } });
  if (!result.installed.some((p) => p.pluginId === CODEXCLAW && p.installed && p.enabled === true)) return review('is installed but Codex does not report it enabled');
  const mcp = await runManagedCommand(ctx, ['codex', 'mcp', 'list', '--json'], { fresh: true });
  if (mcp.status !== 'satisfied') return review('MCP registration could not be read with codex mcp list --json');
  let servers;
  try { servers = JSON.parse(mcp.text); } catch { return review('MCP listing returned invalid JSON'); }
  // Codex registers a plugin's server switched on, so one it lists as off was switched off by the person.
  if (!Array.isArray(servers) || !servers.some((s) => s?.name === 'codexclaw')) return review('MCP server is absent');
  return result;
}

// The marketplaces Codex has added: the [marketplaces.<name>] tables of its config.toml, the configured marketplace
// sources codex plugin marketplace add writes to (and the lazycodex adapter reads its pin from).
function codexMarketplaces(ctx) {
  const file = path.join((ctx.env ?? process.env).CODEX_HOME ?? path.join(ctx.home, '.codex'), 'config.toml');
  let text = '';
  try { text = readFileSync(file, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  return [...text.matchAll(/^\[marketplaces\."?([^"\]]+)"?\]/gm)].map((m) => m[1]);
}

// A source codex plugin marketplace add takes: a local path, owner/repo or a Git URL, each holding a slash. The
// profile's other values for a marketplace (bundled, builtin-remote) name one Codex provides itself, with no address.
const marketplaceAddress = (value) => (typeof value === 'string' && /[\\/]/.test(value) ? value : null);

// Connectors the signed-in ChatGPT account has connected, from the newest tool list Codex caches;
// OpenAI's own built-in connectors are left out (Get-ChatGptConnectors).
function readConnectors(ctx) {
  const dir = path.join((ctx.env ?? process.env).CODEX_HOME ?? path.join(ctx.home, '.codex'), 'cache', 'codex_apps_tools');
  let files = [];
  try { files = readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => path.join(dir, f)); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  if (!files.length) return { ok: false, reason: 'no Codex apps cache at ' + dir + '; sign in to Codex first' };
  const newest = files.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];
  const tools = readJson(newest).tools ?? [];
  return { ok: true, have: [...new Set(tools.filter((t) => t.connector_id && !String(t.connector_id).startsWith('connector_openai_')).map((t) => String(t.connector_name).replace(/["\\]/g, '')))] };
}

export const codexEnabledList = {
  key: 'codexPlugins.enabled',
  // They return with config.toml, which load writes as a file.
  items: () => [],
  save: (ctx, { file }) => { const s = file('configs/codex/config.toml'); return s === null ? null : [...s.matchAll(/^\[plugins\."([^"]+)"\]/gm)].map((m) => m[1]); },
};

export const codexRemoteList = {
  key: 'codexPlugins.remote',
  owner: 'codex',
  // Kept per ChatGPT account on OpenAI's side, so the signed-in account gains whichever it lacks.
  // The catalog answers only a Codex signed in with ChatGPT, and a sign-in is a person's step that
  // agenv never copies between machines, so before it each plugin waits for that person.
  items: (p, ctx) => {
    const signedIn = codexSignedIn(ctx);
    return (p.codexPlugins?.remote ?? []).map((id) => item('codexPlugins.remote', id, signedIn ? {} : { person: 'sign in to Codex with ChatGPT (codex login), then load again to add ' + id }));
  },
  read: remoteInstalled,
  present: (e, r) => r.have.includes(e.item),
  ...manager('codex-plugin', (e) => ['codex', 'plugin', 'add', e.item], { owner: 'codex', resource: (id) => 'config:codex-plugin/' + id }),
  save: (ctx, { have }) => {
    const ids = have.filter((id) => id.endsWith('@openai-curated-remote'));
    if (!ids.length && !codexSignedIn(ctx)) throw new Error('sign in with codex login before saving remote plugins');
    return ids;
  },
};

export const codexMarketplaceList = {
  key: 'codexPlugins.marketplace',
  owner: 'codex',
  // A plugin from a Git or local marketplace, each <plugin>@<marketplace> resolved against the address
  // codexPlugins.marketplaces gives that marketplace. It puts a plugin on a machine that takes no config.toml,
  // such as one a scope loads without that file, where codexPlugins.enabled never arrives. A person adds each
  // item and save leaves the list as written. Only an explicit CodexClaw scope can request this change
  // on a runner, where the rest of the Codex configuration belongs to that machine.
  items: (p, ctx) => (p.codexPlugins?.marketplace ?? []).filter((id) =>
    !ctx.runner || (id === CODEXCLAW && ctx.scopedPlugins?.has(id))).map((id) => {
    const marketplace = id.slice(id.indexOf('@') + 1);
    const source = p.codexPlugins?.marketplaces?.[marketplace];
    const address = marketplaceAddress(source ?? (id === CODEXCLAW ? CODEXCLAW_SOURCE : undefined));
    if (!address) return item('codexPlugins.marketplace', id, { person: 'the profile gives no address for the marketplace ' + marketplace + ' in codexPlugins.marketplaces, as a local path, owner/repo or Git URL that codex plugin marketplace add takes; give it one there and load again, or run codex plugin add ' + id });
    return item('codexPlugins.marketplace', id, { marketplace, address, inputs: { marketplace, address } });
  }),
  read: readMarketplacePlugins,
  present: (e, r) => r.have.includes(e.item) && !(e.item === CODEXCLAW && r.clawProblem),
  problem: (e, r) => e.item === CODEXCLAW ? r.clawProblem : null,
  operation: 'configure', resource: (id) => 'config:codex-plugin/' + id,
  // Two codex steps, each given the 15 minutes manager() gives one.
  timeoutMs: 2 * 900_000,
  async apply(ctx, e) {
    if (!codexMarketplaces(ctx).includes(e.marketplace)) {
      const added = await runManagedCommand(ctx, ['codex', 'plugin', 'marketplace', 'add', e.address], { fresh: true, timeoutMs: 900_000 });
      if (added.status !== 'satisfied') return added;
    }
    return runManagedCommand(ctx, ['codex', 'plugin', 'add', e.item], { fresh: true, timeoutMs: 900_000 });
  },
};

export const chatgptConnectorsList = {
  key: 'chatgptConnectors.list',
  // A connection is an OAuth grant to the account, so each missing one is a step for a person.
  items: (p) => (p.chatgptConnectors?.list ?? []).map((x) => item('chatgptConnectors.list', x, { person: 'connect ' + x + ' in ChatGPT (Settings, Apps) with the account Codex signs in with' })),
  read: async (ctx) => readConnectors(ctx),
  present: (e, r) => r.have.includes(e.item),
  operation: 'auth', resource: (id) => 'config:chatgpt-connector/' + id, permissions: [],
  save: (ctx, { have }) => have,
};
