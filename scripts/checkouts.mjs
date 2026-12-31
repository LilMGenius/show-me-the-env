// Where this machine keeps a repository's checkout. A profile reaches machines that keep their checkouts in different folders, so a
// path written out in it held on the machine it was written on and nowhere else (2026-12-31: a reinstalled machine keeps them outside
// Desktop, and the task, the git setting and the alarm folder that named one there pointed at nothing). skillLinks.discover.roots
// lists the folders of every machine, the first that holds the repository deciding, and {CHECKOUT:<repository>} in a profile path is
// the checkout found there.
//
// Node builtins only: the hidden tasks run installed copies of their scripts with this file beside them.
import { spawnSync } from 'node:child_process';
import { accessSync, constants, lstatSync, readdirSync } from 'node:fs';
import path from 'node:path';

const lower = (s) => String(s).toLowerCase();
export const here = (p) => { try { lstatSync(p); return true; } catch { return false; } };
export const expandHome = (p, home) => path.resolve(String(p).replaceAll('{HOME}', home));

// The owner and name of a GitHub remote in its https, ssh or scp form, or null for any other remote.
export function gitHubRepo(url) {
  const m = /^(?:https?:\/\/(?:[^@/]+@)?|ssh:\/\/(?:[^@/]+@)?|git:\/\/|[^@/:]+@)(?:www\.)?github\.com[:/]([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?\/?$/i.exec(String(url ?? '').trim());
  return m ? { owner: m[1], name: m[2] } : null;
}

export function originOf(dir, env) {
  const r = spawnSync('git', ['-C', dir, 'config', '--get', 'remote.origin.url'], { encoding: 'utf8', windowsHide: true, env, timeout: 30_000 });
  return r.status === 0 ? r.stdout.trim() : '';
}

// The checkout that serves a repository, from its checkouts in root order ({ root, folder }): in the first root that holds one, the
// folder prefer names, else the folder named as the repository, else the only one; null when that leaves several.
export function serving(checkouts, name, prefer = {}) {
  const first = checkouts.filter((c) => c.root === checkouts[0].root);
  const wanted = Object.entries(prefer).find(([k]) => lower(k) === lower(name))?.[1];
  return first.find((c) => wanted && lower(c.folder) === lower(wanted)) ?? first.find((c) => lower(c.folder) === lower(name)) ?? (first.length === 1 ? first[0] : null);
}

// The folder of a repository's checkout on this machine; throws with the reason when none is here or none can be chosen.
export function checkoutOf(name, { skillLinks, home, env = process.env }) {
  const { roots, owners, prefer } = skillLinks?.discover ?? {};
  if (!roots) throw new Error('{CHECKOUT:' + name + '} needs skillLinks.discover, whose roots say where checkouts are');
  const folders = roots.map((r) => expandHome(r, home));
  const found = [];
  for (const root of folders.filter(here)) {
    for (const e of readdirSync(root, { withFileTypes: true })) {
      if (!e.isDirectory() || lower(e.name).endsWith('.local') || !here(path.join(root, e.name, '.git'))) continue;
      const repo = gitHubRepo(originOf(path.join(root, e.name), env));
      if (repo && lower(repo.name) === lower(name) && owners.some((o) => lower(o) === lower(repo.owner))) found.push({ root, folder: e.name });
    }
    if (found.length) break;
  }
  if (!found.length) throw new Error('no checkout of ' + name + ' is under ' + folders.join(', '));
  const chosen = serving(found, name, prefer);
  if (!chosen) throw new Error(name + ' has ' + found.length + ' checkouts under ' + found[0].root + ' (' + found.map((c) => c.folder).join(', ') + '); name the one that serves it in skillLinks.discover.prefer');
  return path.join(chosen.root, chosen.folder);
}

// The root a new checkout goes into: the first that is here, else the first this machine can make, or null. A root written for
// another system (a drive letter read on Linux, /srv read on Windows) would resolve to a folder nobody named and is passed over.
export function cloneRoot(roots, home) {
  const own = roots.map((r) => String(r).replaceAll('{HOME}', home)).filter((r) => (path.sep === '/' ? /^\// : /^(?:[A-Za-z]:[\\/]|[\\/]{2})/).test(r)).map((r) => path.resolve(r));
  const makeable = (dir) => {
    let at = path.dirname(dir);
    while (!here(at)) { if (at === path.dirname(at)) return false; at = path.dirname(at); }
    try { accessSync(at, constants.W_OK); return true; } catch { return false; }
  };
  return own.find(here) ?? own.find(makeable) ?? null;
}

// text with each {CHECKOUT:<repository>} replaced by what checkout(<repository>) answers.
export const expandCheckouts = (text, checkout) => String(text).replace(/\{CHECKOUT:([\w.-]+)\}/g, (_, name) => checkout(name));
