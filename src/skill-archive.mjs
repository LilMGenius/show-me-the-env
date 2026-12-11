// A skillPackages item installed from an archive the person brought (agenv load --tool-archive
// skills:<source>=<file>, src/tool-archive.mjs), for a machine that cannot reach the source the skills CLI
// clones: the folders that CLI would write for the source into the global skills folder, as a .tar.gz or
// .zip whose top level holds them, each with SKILL.md. They are written to <home>/.agents/skills as a
// scoped skill copy is (src/scope.mjs): staged beside the folder, checked against the folder sha256 the plan
// holds and renamed into place over what was there, as the skills CLI overwrites it. The source then joins
// the skills lock that list reads to tell the package is there, so neither npx nor the network is used.
import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, renameSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { sha256 } from './canonical.mjs';
import { digestOf, folderDigest } from './scope.mjs';
import { readArchive } from './unpack.mjs';

const FOLDER = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

// The skill folders an archive holds, by name, each with its files ({ path, size, sha256, data }), count,
// bytes and the sha256 a scoped copy of that folder carries. A path that leaves the archive, a link, a file
// outside a folder, a folder without SKILL.md and an archive with no folder are refused, naming what was
// found. A .git entry is never part of a skill, and the __MACOSX folder a Finder zip adds is no skill.
export function skillFolders(bytes) {
  const folders = new Map();
  for (const e of readArchive(bytes)) {
    const p = e.path.replace(/^(\.\/)+/, '');
    const parts = p.split('/').filter(Boolean);
    if (!parts.length) continue;
    if (p.startsWith('/') || /^[A-Za-z]:/.test(p) || parts.includes('..')) throw new Error('it holds ' + e.path + ', a path outside the archive');
    if (parts[0] === '__MACOSX' || parts.includes('.git')) continue;
    if (!FOLDER.test(parts[0])) throw new Error('it holds ' + parts[0] + ', which is no skill folder name');
    if (e.type === 'dir') { if (!folders.has(parts[0])) folders.set(parts[0], new Map()); continue; }
    if (e.type !== 'file') throw new Error('it holds ' + (e.type === 'link' ? 'a link, ' : 'an entry that is no file or folder, ') + e.path + '; a skill folder holds files');
    if (parts.length === 1) throw new Error('it holds ' + p + ' outside a skill folder; the archive holds the folders the skills CLI writes, each holding SKILL.md');
    const files = folders.get(parts[0]) ?? new Map();
    const rel = parts.slice(1).join('/');
    if (files.has(rel)) throw new Error('it holds ' + p + ' twice');
    folders.set(parts[0], files.set(rel, e.data));
  }
  if (!folders.size) throw new Error('it holds no skill folder');
  return [...folders].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([name, files]) => {
    if (!files.has('SKILL.md')) throw new Error('its folder ' + name + ' holds no SKILL.md, so it is no skill');
    return { name, ...digestOf([...files].map(([p, data]) => ({ path: p, size: data.length, sha256: sha256(data), data }))) };
  });
}

// A link entry alone is removed, whatever it points at; a folder or file there is removed whole.
function clear(target) {
  let st;
  try { st = lstatSync(target); } catch (e) { if (e.code === 'ENOENT') return; throw e; }
  if (!st.isSymbolicLink()) { rmSync(target, { recursive: true, force: true }); return; }
  try { rmSync(target); } catch (e) { if (['EISDIR', 'EPERM', 'ERR_FS_EISDIR'].includes(e.code)) rmdirSync(target); else throw e; }
}

// The source as the skills lock records it, under each folder's name, replacing what an earlier install
// recorded there.
function recordSource(home, source, names) {
  const file = path.join(home, '.agents', '.skill-lock.json');
  let lock = {};
  try { lock = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch (e) { if (e.code !== 'ENOENT') throw new Error(file + ' cannot be read: ' + e.message); }
  const now = new Date().toISOString();
  lock.skills = { ...(lock.skills ?? {}) };
  for (const name of names) lock.skills[name] = { source, sourceType: 'archive', sourceUrl: source, installedAt: now, updatedAt: now };
  writeFileSync(file, JSON.stringify(lock, null, 2) + '\n');
}

// What the list adapter runs for an item given its archive: entry.archive is the placed file (path) and
// the folders the plan holds (skills, each with its sha256); a file that no longer holds them fails.
export async function installSkillArchive(ctx, entry) {
  const { path: file, skills } = entry.archive;
  let folders;
  try { folders = skillFolders(readFileSync(file)); } catch (e) { return { status: 'failed', reason: file + ': ' + e.message }; }
  const named = (list) => JSON.stringify(list.map((f) => [f.name, f.sha256]));
  if (named(folders) !== named(skills)) return { status: 'failed', reason: file + ' no longer holds the folders the plan was made for; plan the load again' };
  const root = path.join(ctx.home, '.agents', 'skills');
  const staging = path.join(ctx.home, '.agents', 'skill-copy-staging.local');
  const staged = [];
  try {
    for (const f of folders) {
      const dir = path.join(staging, f.name + '-' + randomUUID());
      staged.push({ dir, target: path.join(root, f.name) });
      mkdirSync(dir, { recursive: true });
      for (const x of f.files) { const to = path.join(dir, ...x.path.split('/')); mkdirSync(path.dirname(to), { recursive: true }); writeFileSync(to, x.data); }
      if (folderDigest(dir).sha256 !== f.sha256) return { status: 'failed', reason: 'the copy of ' + f.name + ' written from ' + file + ' does not match its folder sha256 ' + f.sha256 };
    }
    mkdirSync(root, { recursive: true });
    for (const s of staged) { clear(s.target); renameSync(s.dir, s.target); }
    recordSource(ctx.home, entry.item, folders.map((f) => f.name));
  } catch (e) {
    return { status: 'failed', reason: e.message };
  } finally {
    for (const s of staged) rmSync(s.dir, { recursive: true, force: true });
    try { rmdirSync(staging); } catch { /* another copy of this load is still staging there */ }
  }
  return { status: 'satisfied' };
}
