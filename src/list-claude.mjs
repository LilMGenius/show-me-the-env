// The Claude Code lists: the marketplaces it knows and the plugins it runs.
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fromCommand, item, manager, readJson } from './list-program.mjs';

export const claudeMarketplacesList = {
  key: 'claudePlugins.marketplaces',
  owner: 'claude-code',
  items: (p) => Object.entries(p.claudePlugins?.marketplaces ?? {}).map(([n, spec]) => item('claudePlugins.marketplaces', n, { spec: String(spec).replace(/^(github|git):/, '') })),
  read: fromCommand(['claude', 'plugin', 'marketplace', 'list', '--json'], (t) => JSON.parse(t).map((m) => m.name)),
  present: (e, r) => r.have.includes(e.item),
  ...manager('claude-marketplace', (e) => ['claude', 'plugin', 'marketplace', 'add', e.spec], { owner: 'claude-code', resource: (id) => 'config:claude-marketplace/' + id }),
};

export const claudePluginsList = {
  key: 'claudePlugins.enabled',
  owner: 'claude-code',
  // A @builtin plugin ships inside Claude Code, which claude plugin list does not print; its on
  // or off state returns with settings.json.
  items: (p) => (p.claudePlugins?.enabled ?? []).filter((id) => !id.endsWith('@builtin')).map((id) => item('claudePlugins.enabled', id, { after: ['claudePlugins.marketplaces:' + id.split('@')[1]] })),
  skipped: (p) => (p.claudePlugins?.enabled ?? []).filter((id) => id.endsWith('@builtin')).map((id) => id + ' ships with Claude Code'),
  // A plugin from a marketplace settings.json names on a private GitHub repository installs only
  // once this machine can clone it, which needs the person's GitHub sign-in (measured 2026-11-06
  // on the clean guest: a private plugin failed as not found in its marketplace, whose repository
  // answers 404 without one).
  async refine(ctx, p, entries) {
    const settings = ctx.dataRoot ? path.join(ctx.dataRoot, 'configs', 'claude', 'settings.json') : null;
    if (!settings || !existsSync(settings)) return entries;
    const known = readJson(settings).extraKnownMarketplaces ?? {};
    const privateRepo = new Map();
    for (const [name, m] of Object.entries(known)) {
      if (p.claudePlugins?.marketplaces?.[name] || m?.source?.source !== 'github' || !m.source.repo) continue;
      const r = await (ctx.fetch ?? fetch)('https://github.com/' + m.source.repo, { method: 'HEAD', redirect: 'manual' }).catch(() => null);
      if (r?.status === 404) privateRepo.set(name, m.source.repo);
    }
    return entries.map((e) => { const repo = privateRepo.get(e.item.split('@')[1]); return repo ? { ...e, person: 'sign in to GitHub on this machine (gh auth login, then gh auth setup-git) so Claude Code can clone the private marketplace ' + repo + ', then load again to install ' + e.item } : e; });
  },
  read: fromCommand(['claude', 'plugin', 'list', '--json'], (t) => JSON.parse(t).map((x) => x.id)),
  present: (e, r) => r.have.includes(e.item),
  ...manager('claude-plugin', (e) => ['claude', 'plugin', 'install', e.item], { owner: 'claude-code', resource: (id) => 'config:claude-plugin/' + id }),
  // The plugins settings.json turns on, as snapshot.ps1 read them.
  saveReads: false,
  save: (ctx, { file }) => { const s = file('configs/claude/settings.json'); return s === null ? null : Object.entries(JSON.parse(s).enabledPlugins ?? {}).filter(([, on]) => on).map(([id]) => id); },
};
