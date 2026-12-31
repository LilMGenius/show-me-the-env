// The profile's skillPackages list: the sources the skills CLI installs into the global skills folder.
import { existsSync } from 'node:fs';
import path from 'node:path';
import { item, manager, norm, readJson } from './list-program.mjs';

export const sourceKey = (s) => norm(String(s).replace(/\.git$/i, '').replace(/\/+$/, ''));

function skillArgv(profile, source) {
  const si = profile.skillInstall ?? {};
  const cli = (si.cli ?? 'npx -y skills@latest').split(/\s+/).filter(Boolean);
  const args = si.args ?? ['add', '<source>', '--global', '--agent', '*', '-y'];
  return [...cli, ...args.map((a) => a.replaceAll('<source>', source))];
}

// A skill package is added by the skills CLI with skillInstall's arguments; one given its archive
// (--tool-archive skills:<source>=<file>, entry.archive) is installed from that file instead, with no npx
// and no request (src/skill-archive.mjs).
const skillsCli = manager('skills', (e) => e.argv, { owner: 'node', resource: (id) => 'config:skills/' + sourceKey(id) });
async function addSkillPackage(ctx, entry) {
  if (!entry.archive) return skillsCli.apply(ctx, entry);
  const { installSkillArchive } = await import('./skill-archive.mjs');
  return installSkillArchive(ctx, entry);
}

export const skillPackagesList = {
  key: 'skillPackages',
  owner: 'node',
  // A source the skills lock records is kept; moving it to a newer version is skillInstall.update.
  items: (p) => (p.skillPackages ?? []).map((s) => item('skillPackages', s.source, { argv: skillArgv(p, s.source) })),
  read: async (ctx) => {
    const lock = path.join(ctx.home, '.agents', '.skill-lock.json');
    if (!existsSync(lock)) return { ok: true, have: [] };
    return { ok: true, have: Object.values(readJson(lock).skills ?? {}).map((s) => sourceKey(s.sourceUrl ?? '')) };
  },
  present: (e, r) => r.have.includes(sourceKey(e.item)),
  ...skillsCli,
  apply: addSkillPackage,
};
