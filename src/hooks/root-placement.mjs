// Putting a staged tree into a vacant plugin root, and taking it back out: a host never reads half of one,
// and what an installer writes meanwhile stays.
import { linkSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmdirSync, rmSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { BundleChanged, fileId, identity, present } from './bundle-tree.mjs';

// A rename onto a file replaces it on Windows, so a directory moves only where nothing is yet.
function movedInto(source, target) {
  if (present(target)) return false;
  try {
    renameSync(source, target);
    return true;
  } catch (error) {
    if (['EPERM', 'EACCES', 'EBUSY'].includes(error.code)) return false;
    throw error;
  }
}

// Publish exclusively into an open directory that Windows may not let us rename.
// Each top-level directory of our staged tree moves in by one rename, so the
// writes do not grow with the bundle and the root is whole again in a few
// operations (CASE-46); each top-level file goes in by a link, which fails
// rather than replace a file an installer wrote meanwhile. A directory Windows
// will not move, as while a scanner holds a file in it, goes in by links to its
// files. All of it is our own staged copy on this volume; removing staging
// leaves real files. Returns what went in, so a root that does not match its
// bundle afterwards can be taken back out (CASE-48).
function publishInPlace(staged, root, rootId) {
  const written = [];
  const publish = (source, target, top) => {
    if (fileId(root) !== rootId) throw new BundleChanged('restore directory was replaced: ' + root);
    const stagedInfo = lstatSync(source, { bigint: true });
    const directory = stagedInfo.isDirectory();
    if (directory && top && movedInto(source, target)) {
      written.push([target, stagedInfo, source]);
      return;
    }
    if (directory) mkdirSync(target);
    else linkSync(source, target);
    written.push([target, directory ? lstatSync(target, { bigint: true }) : stagedInfo]);
    if (directory) {
      for (const name of readdirSync(source).sort()) publish(join(source, name), join(target, name), false);
    }
  };
  try {
    for (const name of readdirSync(staged).sort()) publish(join(staged, name), join(root, name), true);
  } catch (error) {
    takeOut(written, root, rootId, error);
    throw error;
  }
  return written;
}

// Take what publishInPlace put into a root back out, the last first: a moved
// directory goes back whole to where it came from, and a link or directory of
// ours is removed; anything an installer wrote stays.
export function takeOut(written, root, rootId, cause) {
  for (const [target, ours, movedFrom] of [...written].reverse()) {
    if (fileId(root) !== rootId) break;
    try {
      const live = lstatSync(target, { bigint: true });
      if (identity(live) !== identity(ours)) continue;
      if (movedFrom) renameSync(target, movedFrom); // a moved directory goes back whole
      else if (ours.isDirectory()) rmdirSync(target); // do not remove an installer's files
      else if (live.mtimeNs === ours.mtimeNs && live.size === ours.size) unlinkSync(target);
    } catch (rollbackError) {
      if (!['ENOENT', 'ENOTEMPTY'].includes(rollbackError.code)) {
        throw new Error(cause.message + '; rollback could not remove ' + target + ': ' + rollbackError.message, { cause });
      }
    }
  }
}

// undefined when the root holds anything, null when it is absent, otherwise
// the identity of the empty directory left in its place.
export function vacancy(root) {
  const existing = fileId(root);
  if (existing !== null && (!present(root)?.isDirectory() || readdirSync(root).length)) return undefined;
  return existing;
}

// A whole staged tree goes in by one rename where the root is absent, so a
// host never reads half of one, and by links into an empty directory a process
// may hold open. Returns what went in, or false when the root is no longer
// vacant.
export function publishTree(staged, root, existing) {
  if (existing === null) {
    if (present(root)) return false;
    renameSync(staged, root);
    return { whole: fileId(root) };
  }
  if (fileId(root) !== existing || readdirSync(root).length) return false;
  return { rootId: existing, written: publishInPlace(staged, root, existing) };
}

// Stage a tree beside a vacant root with populate and publish it: what went in,
// with taken naming the folder that staged it, which goes once the root is
// confirmed, and checked the Date.now() populate had checked the tree, or
// false when the root is no longer vacant.
export function stageInto(root, populate) {
  const existing = vacancy(root);
  if (existing === undefined) return false;
  mkdirSync(dirname(root), { recursive: true });
  const temp = mkdtempSync(join(dirname(root), '.agenv-hooks-'));
  let placed = false;
  try {
    const staged = join(temp, 'bundle');
    mkdirSync(staged);
    populate(staged);
    const checked = Date.now();
    placed = publishTree(staged, root, existing);
    return placed && { ...placed, taken: temp, checked };
  } finally {
    if (!placed) rmSync(temp, { recursive: true, force: true });
  }
}

// The Date.now() the tree was checked before it went in, or false when the root was no longer vacant.
export function fillEmptyRoot(root, populate) {
  const placed = stageInto(root, populate);
  if (placed) rmSync(placed.taken, { recursive: true, force: true });
  return placed ? placed.checked : false;
}
