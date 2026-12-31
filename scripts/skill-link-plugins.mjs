// What the agent hosts' plugins mean for skill links: the skills a host already lists from them, and the copies of a plugin's
// skills these tasks keep for a host without that plugin.
// Node builtins only: the hidden tasks and each runner run an installed copy of link-skills.mjs with this file beside it.
import { promises as fs, statSync } from 'node:fs';
import path from 'node:path';
import { cachedSkillNames, hostOf, pluginsOf, skillNames, skillRoots } from './plugin-skills.mjs';
import { linkDestination, linkKey, lower, lstat, sameTree, within } from './skill-link-apply.mjs';

// A copy of one plugin skill the tasks keep: <runner folder>/skill-src/_plugins/<plugin>-<version>/<skill>.
export const mirrorsOf = (root) => path.join(path.resolve(root), 'skill-src', '_plugins');
export function mirrorAt(pointed, name, roots) {
  const root = roots.find(r => within(pointed, [r]) && linkKey(pointed) !== linkKey(r));
  const parts = root ? path.relative(root, pointed).split(path.sep) : [];
  return parts.length === 2 && /^[\w.-]+-(?:\d|[0-9a-f]{7,})[\w.+-]*$/i.test(parts[0]) && lower(parts[1]) === lower(name) ? { root, copy: parts[0] } : null;
}


// What each target's host already lists from its plugins. While a host's plugin list cannot be read nothing is taken from it, and no
// name any cached version of its plugins holds is linked anew.
// among narrows the question to a few names, and a host whose cache holds none of them is not asked at all, since its answer costs a
// start of the host's own command.
export function hostSkills(targets, among) {
  const plugins = new Map(), shipped = new Map(), held = new Map(), unread = [];
  for (const target of targets) {
    const host = hostOf(target);
    if (!host || (among && cachedSkillNames(host).isDisjointFrom(among))) continue;
    if (!plugins.has(host)) plugins.set(host, pluginsOf(host));
    const names = skillNames(plugins.get(host));
    if (names) shipped.set(target, names);
    else {
      if (!unread.includes(host)) unread.push(host);
      held.set(target, cachedSkillNames(host));
    }
  }
  return { plugins, shipped, held, unread };
}

// The skills one host runs from a plugin only another host has, each a link into a copy under the runner folder. The copy follows the
// version installed on that other host: a link to an earlier one is an operation, and while the plugin is installed the entry is the
// plugin's, whatever a source of the same name ships. A copy whose plugin no host has any more stays as it is and is named.
export async function planMirrors({ targets, mirrors, plugins, shipped, held, unread }) {
  const operations = [], kept = [];
  for (const target of targets) {
    let entries = [];
    try { entries = await fs.readdir(target); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    for (const name of entries) {
      const directory = path.join(target, name);
      if (shipped.get(target)?.has(lower(name)) || !(await lstat(directory))?.isSymbolicLink()) continue;
      const pointed = await linkDestination(directory), at = mirrorAt(pointed, name, mirrors);
      if (!at) continue;
      const provider = [...plugins.values()].flatMap(list => list ?? []).filter(p => p.skills.has(lower(name)) && linkKey(at.copy).startsWith(linkKey(p.plugin) + '-'))
        .sort((a, b) => b.plugin.length - a.plugin.length)[0];
      if (!provider) {
        if (unread.length) held.set(target, new Set([...(held.get(target) ?? []), lower(name)]));
        else kept.push(directory + ' stays on ' + at.copy + ': no host here has that plugin enabled any more');
        continue;
      }
      held.set(target, new Set([...(held.get(target) ?? []), lower(name)]));
      const from = provider.skills.get(lower(name)), to = path.join(at.root, provider.plugin + '-' + provider.version, name);
      if (linkKey(pointed) !== linkKey(to) || !await sameTree(from, to)) operations.push({ kind: 'mirror', directory, pointed, from, to });
    }
  }
  return { operations, kept };
}

// The plugin copies no skill folder on this machine links any more. One made within the hour may belong to a task still linking it.
const COPY_SETTLES_MS = 3_600_000;
export async function unlinkedCopies(targets, mirrors) {
  const used = new Set();
  for (const dir of new Set([...targets, ...skillRoots().map(r => r.dir)])) {
    let entries = [];
    try { entries = await fs.readdir(dir); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    for (const name of entries) if ((await lstat(path.join(dir, name)))?.isSymbolicLink()) used.add(linkKey(path.dirname(await linkDestination(path.join(dir, name)))));
  }
  const found = [];
  for (const root of mirrors) for (const item of await fs.readdir(root, { withFileTypes: true })) {
    const copy = path.join(root, item.name);
    if (item.isDirectory() && !used.has(linkKey(copy)) && Date.now() - statSync(copy).mtimeMs > COPY_SETTLES_MS) found.push(copy);
  }
  return found;
}
