// The profile's skillPackages list: the sources the skills CLI installs into the global skills folder.
import { existsSync } from 'node:fs';
import path from 'node:path';
import { item, manager, norm, readJson } from './list-program.mjs';
import { installSkillArchive } from './skill-archive.mjs';

export const sourceKey = (s) => norm(String(s).replace(/\.git$/i, '').replace(/\/+$/, ''));

const installArgs = (profile) => profile.skillInstall?.args ?? ['add', '<source>', '--global', '--agent', '*', '-y'];
function skillArgv(profile, source) {
  const si = profile.skillInstall ?? {};
  const cli = (si.cli ?? 'npx -y skills@latest').split(/\s+/).filter(Boolean);
  return [...cli, ...installArgs(profile).map((a) => a.replaceAll('<source>', source))];
}

// The folder the skills CLI gives a skill, from the name its lock records (sanitizeName in skills 1.13.1, MIT), or null for a
// name with no ASCII letter or digit, which it spells by another rule.
function folderOf(name, { sourceType }) {
  if (sourceType === 'archive') return name; // src/skill-archive.mjs records the folder itself.
  const folder = name.toLowerCase().normalize('NFC').replace(/[^a-z0-9._]+/g, '-').replace(/^[.-]+|[.-]+$/g, '').slice(0, 255);
  return /[a-z0-9]/.test(folder) ? folder : null;
}

// Whether the CLI keeps a skill in ~/.agents/skills, with a link in each agent's own folder. With --copy, or for one agent named
// alone, it writes copies into the agents' folders and may leave none there, so nothing is said of a missing one.
function keepsShared(profile, { installMode }) {
  const args = installArgs(profile);
  const at = args.findIndex((a) => a === '--agent' || a === '-a');
  const named = at < 0 ? [] : args.slice(at + 1);
  const end = named.findIndex((a) => a.startsWith('-'));
  const alone = (end < 0 ? named.length : end) === 1 && named[0] !== '*';
  return installMode !== 'copy' && !args.includes('--copy') && !alone;
}

// The sources the skills lock records, each with the skills it records there whose folder holds no SKILL.md any more. The lock
// outlives a folder someone deleted, so its word alone read a missing skill as restored.
function lockedSources(ctx, profile) {
  const lock = path.join(ctx.home, '.agents', '.skill-lock.json');
  const sources = new Map();
  for (const [name, skill] of Object.entries(existsSync(lock) ? readJson(lock).skills ?? {} : {})) {
    const source = sourceKey(skill.sourceUrl ?? '');
    const folder = keepsShared(profile, skill) ? folderOf(name, skill) : null;
    const gone = folder !== null && !existsSync(path.join(ctx.home, '.agents', 'skills', folder, 'SKILL.md'));
    sources.set(source, [...(sources.get(source) ?? []), ...(gone ? [name] : [])]);
  }
  return sources;
}
const noFolder = (names) => 'the skills lock records ' + names.join(', ') + ', and ~/.agents/skills has no folder for ' + (names.length === 1 ? 'it' : 'them');

// A skill package is added by the skills CLI with skillInstall's arguments; one given its archive
// (--tool-archive skills:<source>=<file>, entry.archive) is installed from that file instead, with no npx
// and no request (src/skill-archive.mjs).
const skillsCli = manager('skills', (e) => e.argv, { owner: 'node', resource: (id) => 'config:skills/' + sourceKey(id) });
async function addSkillPackage(ctx, entry) {
  if (entry.archive) return installSkillArchive(ctx, entry);
  const added = await skillsCli.apply(ctx, entry);
  const gone = added.status === 'satisfied' ? lockedSources(ctx, entry.profile).get(sourceKey(entry.item)) ?? [] : [];
  return gone.length ? { status: 'failed', reason: noFolder(gone) + ' after the install; if the source no longer ships ' + (gone.length === 1 ? 'it' : 'them') + ', run npx skills remove ' + gone.join(' ') + ' --global' } : added;
}

export const skillPackagesList = {
  key: 'skillPackages',
  owner: 'node',
  // A source the skills lock records is kept while its folders are there; moving it to a newer version is skillInstall.update.
  items: (p) => (p.skillPackages ?? []).map((s) => item('skillPackages', s.source, { argv: skillArgv(p, s.source) })),
  read: async (ctx, p) => {
    const locked = lockedSources(ctx, p);
    const gone = (p.skillPackages ?? []).flatMap((s) => locked.get(sourceKey(s.source)) ?? []);
    return { ok: true, have: [...locked].filter(([, missing]) => !missing.length).map(([source]) => source), ...(gone.length ? { note: noFolder(gone) } : {}) };
  },
  present: (e, r) => r.have.includes(sourceKey(e.item)),
  ...skillsCli,
  apply: addSkillPackage,
};
