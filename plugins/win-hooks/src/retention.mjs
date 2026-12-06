// Codex checks the approved bundle's bytes before it starts a hook. Preserve
// a real install outside its cache, and keep our receipts out of those bytes.
import { constants, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { basename, dirname, join, relative } from 'node:path';

const retained = (host, root) => join(host.stateDir, 'retained', relative(host.cacheDir, root));
const identity = (info) => `${info.dev}-${info.ino}-${info.birthtimeNs}`;

export function captureBundles(host, roots, { reap, changed }) {
  const lines = [];
  const retry = new Set();
  mkdirSync(join(host.stateDir, 'retained'), { recursive: true });
  for (const [root, key] of roots) {
    try {
      if (retainBundle(host, root, reap || changed.has(key)) === 'retry') {
        retry.add(key);
        lines.push('bundle still changing; will retry preservation on the next scan: ' + root);
      }
    } catch (error) {
      lines.push('could not preserve ' + root + ' - ' + error.message);
    }
  }
  return { lines, retry };
}

function fileId(path) {
  try { return identity(lstatSync(path, { bigint: true })); } catch { return null; }
}

export function isRetainedRoot(host, root) {
  if (!host.loadsHighestVersion) return false;
  const id = fileId(root);
  return id !== null && existsSync(join(retained(host, root), 'restored', id));
}

export function retainedBundle(host, root) {
  if (!host.loadsHighestVersion) return null;
  const archive = retained(host, root);
  try {
    const id = readFileSync(join(archive, 'current'), 'utf8');
    if (!/^\d+-\d+-\d+(?:-[0-9a-f]{64})?$/.test(id)) return null;
    const bundle = join(archive, id);
    return lstatSync(bundle).isDirectory() ? bundle : null;
  } catch { return null; }
}

// These paths are omitted by Codex's plugin_content_hash. The remaining tree
// must hold real files and directories and remain stable while we copy it.
const generated = (name) => name === '.venv' || name === '__pycache__' || /\.(pyc|egg-info)$/.test(name);

class BundleChanged extends Error {}

function* bundleEntries(path) {
  const info = lstatSync(path, { bigint: true });
  if (!info.isDirectory() && !info.isFile()) throw new Error('unsupported entry in plugin bundle: ' + path);
  yield [path, info];
  if (info.isDirectory()) {
    for (const name of readdirSync(path).filter((name) => !generated(name)).sort()) yield* bundleEntries(join(path, name));
  }
}

function signatureOf(root) {
  const hash = createHash('sha256');
  for (const [path, info] of bundleEntries(root)) {
    hash.update(JSON.stringify([basename(path), identity(info), String(info.mtimeNs), String(info.ctimeNs), String(info.size), info.isDirectory()]));
  }
  return hash.digest('hex');
}

function activityOf(root) {
  let count = 0, size = 0n, newest = 0n;
  for (const [, info] of bundleEntries(root)) {
    if (!info.isFile()) continue;
    count++;
    size += info.size;
    if (count === 1 || info.mtimeNs > newest) newest = info.mtimeNs;
  }
  return `${count}:${size}:${newest}`;
}

// Only contend with an updater on the observer's copy path, never on a hook.
const QUIET_MS = 100;
const waitWord = new Int32Array(new SharedArrayBuffer(4));
const sourceChanging = (error) => error instanceof BundleChanged || ['ENOENT', 'ENOTDIR', 'EBUSY'].includes(error.code);

function copyTree(source, target) {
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

function retainBundle(host, root, refresh) {
  try {
    preserveBundle(host, root, refresh);
  } catch (error) {
    if (!sourceChanging(error)) throw error;
    try {
      const before = activityOf(root);
      Atomics.wait(waitWord, 0, 0, QUIET_MS);
      if (activityOf(root) !== before) return 'retry';
      preserveBundle(host, root, true);
    } catch (retryError) {
      if (!sourceChanging(retryError)) throw retryError;
      return 'retry';
    }
  }
}

function preserveBundle(host, root, refresh) {
  const archive = retained(host, root);
  const id = identity(lstatSync(root, { bigint: true }));
  const previous = basename(retainedBundle(host, root) ?? '');
  if (!refresh && previous.startsWith(id + '-')) return;
  // Codex discovers an explicit hooks entry or the conventional hooks file.
  const manifest = JSON.parse(readFileSync(join(root, host.manifestDir, 'plugin.json'), 'utf8'));
  if (!manifest.hooks && !existsSync(join(root, 'hooks/hooks.json'))) return;
  const signature = signatureOf(root);
  if (fileId(root) !== id) throw new BundleChanged('plugin root was replaced: ' + root);
  const revision = id + '-' + signature;
  if (revision === previous) return;
  mkdirSync(archive, { recursive: true });
  const temp = mkdtempSync(join(archive, '.snapshot-'));
  try {
    const bundle = join(archive, revision);
    if (!existsSync(bundle)) {
      const staged = join(temp, 'bundle');
      copyTree(root, staged);
      if (signatureOf(root) !== signature) throw new BundleChanged('plugin version changed while copying: ' + root);
      try { renameSync(staged, bundle); } catch (error) { if (!existsSync(bundle)) throw error; }
    }
    const pointer = join(temp, 'current');
    writeFileSync(pointer, revision);
    renameSync(pointer, join(archive, 'current'));
  } finally {
    rmSync(temp, { recursive: true, force: true });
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

function present(path) {
  try { return lstatSync(path); } catch (error) { if (error.code !== 'ENOENT') throw error; }
}

// Restore a held directory in place. Publish an absent one as a complete tree.
// populate must use exclusive writes for the in-place case.
export function fillEmptyRoot(root, populate) {
  const existing = present(root);
  if (existing) {
    if (!existing.isDirectory() || readdirSync(root).length) return false;
    populate(root);
    return true;
  }
  mkdirSync(dirname(root), { recursive: true });
  const temp = mkdtempSync(join(dirname(root), '.win-hooks-'));
  try {
    const staged = join(temp, 'bundle');
    mkdirSync(staged);
    populate(staged);
    if (present(root)) return false;
    renameSync(staged, root);
    return true;
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

export function restoreBundle(host, root, bundle) {
  return fillEmptyRoot(root, (target) => {
    for (const name of readdirSync(bundle)) copyTree(join(bundle, name), join(target, name));
    verifyBundle(bundle, target);
    const receipts = join(retained(host, root), 'restored');
    mkdirSync(receipts, { recursive: true });
    writeFileSync(join(receipts, fileId(target)), '');
  });
}

export function forgetBundle(host, root) {
  if (host.loadsHighestVersion) rmSync(retained(host, root), { recursive: true, force: true });
}
