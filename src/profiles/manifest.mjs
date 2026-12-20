import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { profileEntries } from './files.mjs';

// An existing manifest with more tools selected: each new tool agenv can install is pinned at the
// version this machine runs, a tool already pinned keeps its pin, and every selected tool brings
// the settings files its adapter owns; everything else the manifest holds is kept. A tool not
// installed here brings only its settings files, which save captures when they exist.
export function withTools(manifest, ids, inventory, installable = () => true) {
  const seen = new Map(inventory.tools.map((t) => [t.id, t]));
  const pinned = new Set((manifest.tools ?? []).map((t) => t.id));
  const tools = [...(manifest.tools ?? []), ...ids.filter((id) => !pinned.has(id) && installable(id) && seen.get(id)?.installed).map((id) => (seen.get(id).route?.version ? { id, version: seen.get(id).route.version } : { id }))].sort((a, b) => a.id.localeCompare(b.id));
  const add = profileEntries(ids);
  const merge = (have = [], more) => [...have, ...more.filter((e) => !have.some((h) => h.repo === e.repo))].sort((a, b) => a.repo.localeCompare(b.repo));
  return { ...manifest, files: merge(manifest.files, add.files), dirs: merge(manifest.dirs, add.dirs), tools };
}

// A new profile manifest: the selected tools at the versions this machine runs, the settings files
// their adapters own (adapters/profile-files.json), and CLI_PROXY_API_HOME as this machine sets it,
// with the home path as a token.
export function writeProfile({ dataRoot, select, inventory, env, home, installable = () => true, defaultVersion = () => null }) {
  const versions = Object.fromEntries(inventory.tools.filter((t) => t.route?.version).map((t) => [t.id, t.route.version]));
  // A tool this machine runs is pinned at its version; one it lacks at the version its adapter names.
  const tools = select.filter(installable).map((id) => { const v = versions[id] ?? defaultVersion(id); return v ? { id, version: v } : { id }; });
  const { files, dirs } = profileEntries(select);
  const proxy = env.CLI_PROXY_API_HOME && select.includes('cli-proxy-api') ? { env: { CLI_PROXY_API_HOME: env.CLI_PROXY_API_HOME.split(home).join('{HOME}') } } : {};
  mkdirSync(dataRoot, { recursive: true });
  const file = path.join(dataRoot, 'manifest.json');
  writeFileSync(file, JSON.stringify({ files, dirs, tools, ...proxy }, null, 2) + '\n');
  return file;
}
