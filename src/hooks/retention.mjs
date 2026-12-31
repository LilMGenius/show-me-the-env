// Codex checks the approved bundle's bytes before it starts a hook. Preserve
// a real install outside its cache, and keep our receipts out of those bytes.
//
// Each retained bundle also keeps one spare: a whole copy staged beside it and
// checked byte for byte, off any restore path. An update removes every old
// version one after another, and a session running from one fails each hook
// until it is back, so a removed root goes back with one rename of its spare
// rather than a copy of every file, which put the roots back one copy at a time
// while their sessions failed (CASE-43).
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
import { activityOf, BundleChanged, copyTree, fileId, identity, sameShape, shapeOf, signatureOf, verifyBundle } from './bundle-tree.mjs';

const retained = (host, root) => join(host.stateDir, 'retained', relative(host.cacheDir, root));
const receipts = (host, root) => join(retained(host, root), 'restored');
const shelf = (host, root) => join(retained(host, root), 'spare');
export const spareOf = (host, root, bundle) => join(shelf(host, root), basename(bundle));
// A spare a restore has claimed is renamed to this first, so no other repair takes it and staging leaves it alone.
const CLAIMED = '.taking-';
export const claimedName = (spare) => join(dirname(spare), CLAIMED + process.pid + '-' + basename(spare));

export function captureBundles(host, roots, { reap, changed, progress }) {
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
    progress?.();
  }
  return { lines, retry };
}

export function isRetainedRoot(host, root) {
  if (!host.loadsHighestVersion) return false;
  const id = fileId(root);
  return id !== null && existsSync(join(receipts(host, root), id));
}

export function writeReceipt(host, root, id) {
  mkdirSync(receipts(host, root), { recursive: true });
  writeFileSync(join(receipts(host, root), id), '');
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

// The spare staged for this exact bundle, or null.
export function readySpare(host, root, bundle) {
  if (!bundle) return null;
  const spare = spareOf(host, root, bundle);
  try { return lstatSync(spare).isDirectory() ? spare : null; } catch { return null; }
}

const shapeFile = (spare) => spare + '.shape';

function writeShape(spare, bundle) {
  const pending = shapeFile(spare) + '.' + process.pid;
  writeFileSync(pending, shapeOf(bundle).join('\n'));
  renameSync(pending, shapeFile(spare));
}

// Does target hold the names, kinds and sizes of the bundle the spare on its shelf was staged from?
// The list beside the spare says; a spare an earlier release staged has none, and target is then
// compared with the bundle itself.
export function matchesBundle(bundle, spare, target) {
  let expected;
  try { expected = readFileSync(shapeFile(spare), 'utf8'); } catch { return sameShape(bundle, target); }
  try { return shapeOf(target).join('\n') === expected; } catch { return false; }
}

// Stage a spare of a root's retained bundle unless one is ready. Only the
// watcher stages, between restores; a spare of an earlier revision, or one a
// stopped watcher left half staged, is cleared first, and a spare another
// repair has claimed is left to it. A ready spare an earlier release staged
// without its entry list gets one, once it is found to match its bundle, and
// one that does not is staged again.
export function stageSpare(host, root) {
  const bundle = retainedBundle(host, root);
  if (!bundle) return false;
  const ready = readySpare(host, root, bundle);
  if (ready && existsSync(shapeFile(ready))) return false;
  if (ready && sameShape(bundle, ready)) {
    writeShape(ready, bundle);
    return true;
  }
  const dir = shelf(host, root);
  mkdirSync(dir, { recursive: true });
  for (const name of readdirSync(dir).filter((name) => !name.startsWith(CLAIMED))) rmSync(join(dir, name), { recursive: true, force: true });
  const temp = mkdtempSync(join(dir, '.staging-'));
  try {
    const staged = join(temp, 'bundle');
    copyTree(bundle, staged);
    verifyBundle(bundle, staged);
    const spare = spareOf(host, root, bundle);
    writeShape(spare, bundle);
    renameSync(staged, spare);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
  return true;
}

// Only contend with an updater on the observer's copy path, never on a hook.
const QUIET_MS = 100;
const waitWord = new Int32Array(new SharedArrayBuffer(4));
const sourceChanging = (error) => error instanceof BundleChanged || ['ENOENT', 'ENOTDIR', 'EBUSY'].includes(error.code);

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

// A folder on its way out is renamed first, beside its own name, and its files are deleted after: the rename is what ends its use, and
// the deletion of a few thousand files can take a minute and may be left to the caller's own time. The dot keeps every reader off it.
export const RETIRING = '.agenv-retired-';
export const retiringName = (name) => RETIRING + name + '-' + process.pid + '-' + Date.now();
export const retiring = (dir) => { try { return readdirSync(dir).filter((name) => name.startsWith(RETIRING)).map((name) => join(dir, name)); } catch { return []; } };
// What a crash left of the bundles of one plugin that were on their way out.
export const retiringBundles = (host, base) => (host.loadsHighestVersion ? retiring(retained(host, base)) : []);

export function forgetBundle(host, root, dispose) {
  const archive = retained(host, root);
  if (!host.loadsHighestVersion || !existsSync(archive)) return;
  const aside = join(dirname(archive), retiringName(basename(archive)));
  try { renameSync(archive, aside); } catch { dispose(archive); return; } // something reads a file in it; what can go goes
  dispose(aside);
}
