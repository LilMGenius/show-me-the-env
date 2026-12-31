// What a plugin bundle's tree holds: which file is which, whether two trees are the same, and a copy that
// notices its source change.
import { constants, copyFileSync, lstatSync, mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { basename, join } from 'node:path';

export const identity = (info) => `${info.dev}-${info.ino}-${info.birthtimeNs}`;

export function fileId(path) {
  try { return identity(lstatSync(path, { bigint: true })); } catch { return null; }
}

export function present(path) {
  try { return lstatSync(path); } catch (error) { if (error.code !== 'ENOENT') throw error; }
}

// The names, kinds and sizes of a tree, one line per entry in a fixed order: a directory read for
// each directory and a stat for each file. Each spare's is written beside it, from the bundle the
// spare was just checked against, so a check before or after placing reads only the tree it checks
// and not the bundle as well, half the reads of comparing the two (CASE-49).
const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

export function shapeOf(dir, prefix = '') {
  const lines = [];
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort(byName)) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) lines.push(prefix + entry.name + '/', ...shapeOf(path, prefix + entry.name + '/'));
    else if (entry.isFile()) lines.push(prefix + entry.name + '\t' + lstatSync(path).size);
    else throw new Error('unsupported entry in plugin bundle: ' + path);
  }
  return lines;
}

// These paths are omitted by Codex's plugin_content_hash. The remaining tree
// must hold real files and directories and remain stable while we copy it.
const generated = (name) => name === '.venv' || name === '__pycache__' || /\.(pyc|egg-info)$/.test(name);

export class BundleChanged extends Error {}

function* bundleEntries(path) {
  const info = lstatSync(path, { bigint: true });
  if (!info.isDirectory() && !info.isFile()) throw new Error('unsupported entry in plugin bundle: ' + path);
  yield [path, info];
  if (info.isDirectory()) {
    for (const name of readdirSync(path).filter((name) => !generated(name)).sort()) yield* bundleEntries(join(path, name));
  }
}

export function signatureOf(root) {
  const hash = createHash('sha256');
  for (const [path, info] of bundleEntries(root)) {
    hash.update(JSON.stringify([basename(path), identity(info), String(info.mtimeNs), String(info.ctimeNs), String(info.size), info.isDirectory()]));
  }
  return hash.digest('hex');
}

export function activityOf(root) {
  let count = 0, size = 0n, newest = 0n;
  for (const [, info] of bundleEntries(root)) {
    if (!info.isFile()) continue;
    count++;
    size += info.size;
    if (count === 1 || info.mtimeNs > newest) newest = info.mtimeNs;
  }
  return `${count}:${size}:${newest}`;
}

export function copyTree(source, target) {
  const before = lstatSync(source, { bigint: true });
  if (before.isDirectory()) {
    mkdirSync(target);
    for (const name of readdirSync(source)) {
      if (!generated(name)) copyTree(join(source, name), join(target, name));
    }
  } else if (before.isFile()) copyFileSync(source, target, constants.COPYFILE_EXCL);
  else throw new Error('unsupported entry in plugin bundle: ' + source);
  const after = lstatSync(source, { bigint: true });
  if (identity(before) !== identity(after) || before.size !== after.size || before.mtimeNs !== after.mtimeNs || before.ctimeNs !== after.ctimeNs) {
    throw new BundleChanged('plugin bundle changed while copying: ' + source);
  }
}

// Verify destination bytes before publishing a receipt. Installed sources may
// hold links; the restored tree must not, even when a link supplied its bytes.
export function verifyBundle(source, target) {
  const expected = statSync(source);
  const actual = lstatSync(target);
  if (expected.isDirectory() && actual.isDirectory()) {
    const names = readdirSync(source);
    if (names.length === readdirSync(target).length) {
      for (const name of names) verifyBundle(join(source, name), join(target, name));
      return;
    }
  } else if (expected.isFile() && actual.isFile() && readFileSync(source).equals(readFileSync(target))) return;
  throw new Error('restored entry does not match its source: ' + target);
}

// The same names, kinds and sizes at every depth. A spare is read byte for
// byte when it is staged; this cheaper walk confirms nothing went from it
// since, before and after a host may read it.
export function sameShape(source, target) {
  try {
    const [a, b] = [lstatSync(source), lstatSync(target)];
    if (a.isFile() && b.isFile()) return a.size === b.size;
    if (!a.isDirectory() || !b.isDirectory()) return false;
    const [names, others] = [readdirSync(source).sort(), readdirSync(target).sort()];
    return names.length === others.length && names.every((name, i) => name === others[i] && sameShape(join(source, name), join(target, name)));
  } catch { return false; }
}
