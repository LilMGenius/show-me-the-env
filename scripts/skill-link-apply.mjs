// One skill link on disk: read, made, replaced and removed, and the operations scripts/skill-link-plan.mjs plans carried out.
// Node's link/stat primitives own identity and linking; no content-based claim of identity.
// https://nodejs.org/api/fs.html#fspromiseslinkexistingpath-newpath
// Node builtins only: the hidden tasks and each runner run an installed copy of link-skills.mjs with this file beside it.
import { promises as fs } from 'node:fs';
import path from 'node:path';

export const linkKey = (file) => process.platform === 'win32' ? file.toLowerCase() : file;
export const lower = (s) => String(s).toLowerCase();
export const within = (p, roots) => roots.some(root => linkKey(p) === linkKey(root) || linkKey(p).startsWith(linkKey(root) + path.sep));
export async function lstat(p) { try { return await fs.lstat(p, { bigint: true }); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } }
export async function exists(p) { try { await fs.stat(p); return true; } catch (e) { if (e.code === 'ENOENT') return false; throw e; } }

export async function linkDestination(directory) {
  return path.resolve(path.dirname(directory), (await fs.readlink(directory)).replace(/^\\\\\?\\/, ''));
}

// Windows can report UNKNOWN through a junction even when readlink names a working source.
// Only replace the exact source we own. Keep the old entry until the installed read succeeds.
export async function checkJunction(directory, skill) {
  try {
    if (!await exists(directory)) return 'dangling';
    if (await fs.realpath(directory) !== skill) return 'foreign';
    await fs.readFile(path.join(directory, 'SKILL.md'));
    return 'ready';
  } catch (e) {
    if (e.code !== 'UNKNOWN' || await fs.realpath(await linkDestination(directory)) !== skill) throw e;
    await fs.readFile(path.join(skill, 'SKILL.md'));
    return 'unreadable';
  }
}

export async function sameTree(a, b) {
  const list = async (dir, at = '') => (await fs.readdir(path.join(dir, at), { withFileTypes: true })).sort((x, y) => (x.name < y.name ? -1 : 1));
  const same = async (at) => {
    const [left, right] = [await list(a, at), await list(b, at)];
    if (left.length !== right.length) return false;
    for (const [i, item] of left.entries()) {
      const rel = path.join(at, item.name);
      if (item.name !== right[i].name || item.isDirectory() !== right[i].isDirectory()) return false;
      if (item.isDirectory() ? !await same(rel) : !(await fs.readFile(path.join(a, rel))).equals(await fs.readFile(path.join(b, rel)))) return false;
    }
    return true;
  };
  try { return await same(''); } catch (e) { if (e.code === 'ENOENT') return false; throw e; }
}

// A new link is made beside its name and renamed into place, so a session that listed the skill
// meets the old entry or the new one, never a missing name for longer than two renames, and a
// link that cannot be made leaves the old entry where it was.
async function linkBeside(op) {
  const staging = path.join(path.dirname(path.dirname(op.directory)), 'skill-link-staging.local');
  await fs.mkdir(staging, { recursive: true });
  const beside = path.join(staging, path.basename(op.directory) + '-' + process.pid);
  await fs.symlink(op.linkTarget, beside, 'junction');
  if (await fs.realpath(beside) !== op.skill) { await fs.rmdir(beside); throw new Error(`Identity check failed: ${beside}`); }
  return { beside, staging };
}
async function moveIntoPlace({ beside, staging }, directory, skill) {
  await fs.rename(beside, directory);
  await fs.rmdir(staging).catch(() => {});
  if (await fs.realpath(directory) !== skill) throw new Error(`Identity check failed: ${directory}`);
}

// Removes a directory link entry alone; whatever it pointed at stays.
async function removeLinkEntry(link) {
  await fs.rm(link, { recursive: false, force: false }).catch(async e => { if (e.code === 'EISDIR' || e.code === 'EPERM' || e.code === 'ERR_FS_EISDIR') await fs.rmdir(link); else throw e; });
}

// Deletes a folder these tasks made. A link inside it is removed as a link, so nothing outside the folder is reached.
export async function removeTree(dir) {
  for (const item of await fs.readdir(dir, { withFileTypes: true })) {
    const at = path.join(dir, item.name);
    if (item.isDirectory()) await removeTree(at);
    else if (item.isSymbolicLink()) await removeLinkEntry(at);
    else await fs.unlink(at);
  }
  await fs.rmdir(dir);
}

// A link is taken away only while it still points where the plan read it.
async function dropLink(op) {
  if (linkKey(await linkDestination(op.directory)) !== linkKey(op.pointed)) {
    throw new Error('Link changed during reconciliation: ' + op.directory);
  }
  await removeLinkEntry(op.directory);
}

// Moves what stands at a skill's name aside whole, into skill-link-backups.local beside the skill folder.
async function setAside(directory) {
  const backupRoot = path.join(path.dirname(path.dirname(directory)), 'skill-link-backups.local');
  await fs.mkdir(backupRoot, { recursive: true });
  const backup = path.join(backupRoot, path.basename(directory) + '-' + Date.now());
  await fs.rename(directory, backup);
  return backup;
}

// What each kind of operation does.
const APPLY = {
  async exclude(op) {
    await dropLink(op);
    console.log(`Removed link to excluded skill: ${op.directory} -> ${op.pointed}`);
  },
  async retire(op) {
    await dropLink(op);
    console.log(`Retired link: ${op.directory} -> ${op.pointed}; ${op.why}`);
  },
  async mirror(op) {
    const copies = path.dirname(op.to), staged = path.join(copies, '.staging-' + process.pid), before = path.join(copies, '.before-' + process.pid);
    if (!await sameTree(op.from, op.to)) {
      await fs.cp(op.from, staged, { recursive: true, dereference: true, errorOnExist: true, force: false });
      const replaces = Boolean(await lstat(op.to));
      if (replaces) await fs.rename(op.to, before);
      await fs.rename(staged, op.to);
      if (replaces) await removeTree(before);
    }
    if (linkKey(await linkDestination(op.directory)) !== linkKey(op.to)) {
      const skill = await fs.realpath(op.to), prepared = await linkBeside({ directory: op.directory, linkTarget: op.to, skill });
      await removeLinkEntry(op.directory);
      await moveIntoPlace(prepared, op.directory, skill);
    }
    console.log(`Brought to the installed version: ${op.directory} -> ${op.to}`);
  },
  // Removes the link entry alone; its target is already gone.
  async prune(op) {
    await removeLinkEntry(op.directory);
    console.log(`Removed dangling link: ${op.directory} -> ${op.pointed}`);
  },
  async relink(op) {
    const prepared = await linkBeside(op);
    await removeLinkEntry(op.directory);
    console.log(op.pointed ? `Moved link from ${op.pointed}: ${op.directory}` : `Relinked dangling link: ${op.directory}`);
    await moveIntoPlace(prepared, op.directory, op.skill);
  },
  async redirect(op) {
    const link = path.join(op.directory, 'scripts');
    await fs.mkdir(op.directory, { recursive: true });
    if (op.existing) await removeLinkEntry(link);
    await fs.symlink(op.destination, link, 'junction');
    if (await fs.realpath(link) !== op.scripts) throw new Error(`Identity check failed: ${link}`);
    console.log(`Redirected former name: ${link} -> ${op.scripts}`);
  },
  async junction(op) {
    await fs.mkdir(path.dirname(op.directory), { recursive: true });
    if (op.repair && await checkJunction(op.directory, op.skill) !== 'unreadable') {
      throw new Error('Link changed during reconciliation: ' + op.directory);
    }
    const prepared = await linkBeside(op);
    let backup;
    if (op.existing) {
      // The installed directory is preserved whole rather than compared away: a junction
      // displaces content it did not write, and differing bytes stay readable for review.
      backup = await setAside(op.directory);
      console.log(`Previous copy preserved: ${backup}`);
    }
    try {
      await moveIntoPlace(prepared, op.directory, op.skill);
      await fs.readFile(path.join(op.directory, 'SKILL.md'));
    } catch (error) {
      if (backup) {
        const current = await lstat(op.directory);
        if (current?.isSymbolicLink() && await linkDestination(op.directory) === op.linkTarget) await removeLinkEntry(op.directory);
        if (!await lstat(op.directory)) await fs.rename(backup, op.directory);
      }
      throw error;
    }
  },
  async directory(op) {
    console.log(`Previous directory link preserved: ${await setAside(op.directory)}`);
    await fs.mkdir(op.directory, { recursive: true });
  },
  async file(op) {
    await fs.mkdir(path.dirname(op.destination), { recursive: true });
    // Create first: unsupported filesystems or cross-device links fail without touching the destination.
    const temporary = op.destination + '.link.local-' + process.pid;
    await fs.link(op.file, temporary);
    try {
      const previous = await lstat(op.destination);
      if (previous && !op.stale && !(await fs.readFile(op.file)).equals(await fs.readFile(op.destination))) throw new Error(`Destination changed during reconciliation: ${op.destination}`);
      if (previous) await fs.unlink(op.destination); // Preflight proved identical bytes or an earlier committed version; source stays intact.
      await fs.rename(temporary, op.destination);
    } catch (e) { await fs.unlink(temporary).catch(() => {}); throw e; }
    const a = await fs.stat(op.file, { bigint: true });
    const b = await fs.stat(op.destination, { bigint: true });
    if (a.dev !== b.dev || a.ino !== b.ino) throw new Error(`Identity check failed: ${op.destination}`);
  },
};
export const applyOne = (op) => APPLY[op.kind](op);
