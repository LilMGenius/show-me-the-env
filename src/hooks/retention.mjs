// Codex checks the approved bundle's bytes before it starts a hook. Preserve
// a real install outside its cache, and keep our receipts out of those bytes.
//
// Each retained bundle also keeps one spare: a whole copy staged beside it and
// checked byte for byte, off any restore path. An update removes every old
// version one after another, and a session running from one fails each hook
// until it is back, so a removed root goes back with one rename of its spare
// rather than a copy of every file, which put the roots back one copy at a time
// while their sessions failed (CASE-43).
import { constants, copyFileSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmdirSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { basename, dirname, join, relative } from 'node:path';
import { MessageChannel, receiveMessageOnPort, Worker, workerData } from 'node:worker_threads';

const retained = (host, root) => join(host.stateDir, 'retained', relative(host.cacheDir, root));
const shelf = (host, root) => join(retained(host, root), 'spare');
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

// The spare staged for this exact bundle, or null.
export function readySpare(host, root, bundle) {
  if (!bundle) return null;
  const spare = join(shelf(host, root), basename(bundle));
  try { return lstatSync(spare).isDirectory() ? spare : null; } catch { return null; }
}

// Stage a spare of a root's retained bundle unless one is ready. Only the
// watcher stages, between restores; a spare of an earlier revision, or one a
// stopped watcher left half staged, is cleared first, and a spare another
// repair has claimed is left to it.
export function stageSpare(host, root) {
  const bundle = retainedBundle(host, root);
  if (!bundle || readySpare(host, root, bundle)) return false;
  const dir = shelf(host, root);
  mkdirSync(dir, { recursive: true });
  for (const name of readdirSync(dir).filter((name) => !name.startsWith('.taking-'))) rmSync(join(dir, name), { recursive: true, force: true });
  const temp = mkdtempSync(join(dir, '.staging-'));
  try {
    const staged = join(temp, 'bundle');
    copyTree(bundle, staged);
    verifyBundle(bundle, staged);
    renameSync(staged, join(dir, basename(bundle)));
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
  return true;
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

// The same names, kinds and sizes at every depth. A spare is read byte for
// byte when it is staged; this cheaper walk confirms nothing went from it
// since, before and after a host may read it.
function sameShape(source, target) {
  try {
    const [a, b] = [lstatSync(source), lstatSync(target)];
    if (a.isFile() && b.isFile()) return a.size === b.size;
    if (!a.isDirectory() || !b.isDirectory()) return false;
    const [names, others] = [readdirSync(source).sort(), readdirSync(target).sort()];
    return names.length === others.length && names.every((name, i) => name === others[i] && sameShape(join(source, name), join(target, name)));
  } catch { return false; }
}

function present(path) {
  try { return lstatSync(path); } catch (error) { if (error.code !== 'ENOENT') throw error; }
}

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
// leaves real files.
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
    for (const [target, ours, movedFrom] of written.reverse()) {
      if (fileId(root) !== rootId) break;
      try {
        const live = lstatSync(target, { bigint: true });
        if (identity(live) !== identity(ours)) continue;
        if (movedFrom) renameSync(target, movedFrom); // a moved directory goes back whole
        else if (ours.isDirectory()) rmdirSync(target); // do not remove an installer's files
        else if (live.mtimeNs === ours.mtimeNs && live.size === ours.size) unlinkSync(target);
      } catch (rollbackError) {
        if (!['ENOENT', 'ENOTEMPTY'].includes(rollbackError.code)) {
          throw new Error(error.message + '; rollback could not remove ' + target + ': ' + rollbackError.message, { cause: error });
        }
      }
    }
    throw error;
  }
}

// undefined when the root holds anything, null when it is absent, otherwise
// the identity of the empty directory left in its place.
function vacancy(root) {
  const existing = fileId(root);
  if (existing !== null && (!present(root)?.isDirectory() || readdirSync(root).length)) return undefined;
  return existing;
}

// A whole staged tree goes in by one rename where the root is absent, so a
// host never reads half of one, and by links into an empty directory a process
// may hold open.
function publishTree(staged, root, existing) {
  if (existing === null) {
    if (present(root)) return false;
    renameSync(staged, root);
  } else {
    if (fileId(root) !== existing || readdirSync(root).length) return false;
    publishInPlace(staged, root, existing);
  }
  return true;
}

export function fillEmptyRoot(root, populate) {
  const existing = vacancy(root);
  if (existing === undefined) return false;
  mkdirSync(dirname(root), { recursive: true });
  const temp = mkdtempSync(join(dirname(root), '.agenv-hooks-'));
  try {
    const staged = join(temp, 'bundle');
    mkdirSync(staged);
    populate(staged);
    return publishTree(staged, root, existing);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

// Put a ready spare in place of a vacant root: true once it is in, false when
// the root is no longer vacant, null when the bundle has to be copied instead.
// A spare that lost anything since it was staged is dropped, and one is
// claimed by a rename before it is used, so no two repairs publish one tree.
function publishSpare(spare, root, bundle) {
  const existing = vacancy(root);
  if (existing === undefined) return false;
  if (!sameShape(bundle, spare)) {
    rmSync(spare, { recursive: true, force: true });
    return null;
  }
  mkdirSync(dirname(root), { recursive: true });
  const taken = existing === null ? root : join(dirname(spare), '.taking-' + process.pid + '-' + basename(spare));
  try {
    if (present(taken)) return existing === null ? false : null;
    renameSync(spare, taken);
  } catch (error) {
    if (existing === null && present(root)) return false;
    if (['EPERM', 'EACCES', 'EBUSY', 'EXDEV', 'ENOENT'].includes(error.code)) return null;
    throw error;
  }
  if (existing === null) return true;
  try {
    return publishTree(taken, root, existing);
  } catch (error) {
    if (error.code === 'EXDEV') return null;
    throw error;
  } finally {
    rmSync(taken, { recursive: true, force: true });
  }
}

// Put a vacant root back: 'spare', 'copy', false when it was no longer vacant, or null when it has no
// ready spare and copy is not set. The root is whole when this returns a way, and confirmBundle checks
// it and writes its receipt.
function placeBundle(host, root, bundle, copy) {
  const spare = readySpare(host, root, bundle);
  const placed = spare ? publishSpare(spare, root, bundle) : null;
  if (placed === false || (placed === null && !copy)) return placed;
  if (placed === null && !fillEmptyRoot(root, (target) => {
    for (const name of readdirSync(bundle)) copyTree(join(bundle, name), join(target, name));
    verifyBundle(bundle, target);
  })) return false;
  return placed ? 'spare' : 'copy';
}

function confirmBundle(host, root, bundle, how) {
  const id = fileId(root);
  if (how === 'copy') verifyBundle(bundle, root);
  else if (!sameShape(bundle, root)) throw new Error('restored entry does not match its source: ' + root);
  if (id !== fileId(root)) throw new BundleChanged('restore directory was replaced: ' + root);
  const receipts = join(retained(host, root), 'restored');
  mkdirSync(receipts, { recursive: true });
  writeFileSync(join(receipts, id), '');
}

export function forgetBundle(host, root) {
  if (host.loadsHighestVersion) rmSync(retained(host, root), { recursive: true, force: true });
}

// One plugin add can empty every earlier version at once (45 agenv roots on 2026-12-13), and a
// restore is a few hundred milliseconds of reading, so roots put back one after another left the
// last one vacant for 17 s while the first was back in 0.8 s (CASE-47). The roots are independent
// (each has its own bundle, spare, claim and receipt), so threads restore them together, taking
// the jobs in order. Each thread places every root it takes before it confirms any of them, since
// a session's hooks run again once its root is whole, and the check after that only decides the
// receipt. A worker that cannot start leaves its share to the others.
// Eight threads put 45 roots back sooner than four or sixteen on a 24-thread runner: past eight
// each restore slowed more than the extra threads gained.
const RESTORE_THREADS = 8;
const POOL = 'agenv-restore-pool';
const NO_PROGRESS_MS = 60_000;
const [NEXT, REPORTS] = [0, 1];

const failure = (error) => ({ message: error.message, code: error.code });

// Place the jobs this thread takes, up to the job before limit; returns the ones placed. Each root's
// retained bundle and spare are looked up as its job is taken, so the first root goes back without
// waiting for the lookups of all the others (CASE-48); a root with no bundle, or without a ready spare
// when the job may not copy, is reported as left for the copies that follow.
function placeJobs(host, jobs, counter, report, between, limit = jobs.length) {
  const placed = [];
  for (let i; Atomics.load(counter, NEXT) < limit && (i = Atomics.add(counter, NEXT, 1)) < jobs.length;) {
    const started = Date.now();
    try {
      const bundle = retainedBundle(host, jobs[i].root);
      const how = bundle && placeBundle(host, jobs[i].root, bundle, jobs[i].copy);
      if (how) placed.push([i, { how, started, placed: Date.now(), bundle }]);
      else report(i, how === false ? { how } : { later: true });
    } catch (error) {
      report(i, { started, error: failure(error) });
    }
    between();
  }
  return placed;
}

function confirmJobs(host, jobs, placed, report, between) {
  for (const [i, { bundle, ...result }] of placed) {
    try {
      confirmBundle(host, jobs[i].root, bundle, result.how);
      report(i, { ...result, confirmed: Date.now() });
    } catch (error) {
      report(i, { ...result, error: failure(error) });
    }
    between();
  }
}

// Restore every job's root from its retained bundle, from its spare or, where job.copy is set, by a
// copy, calling done(job, { how, error, started, placed, confirmed, later }) on this thread as each
// finishes: the Date.now() its restore started, its root was whole again and its root was checked
// against the bundle, or later when it had no bundle or no ready spare to take. Returns the jobs that
// never finished. The first job, the root replaced last, is placed before any worker starts, as soon
// as a root restored alone, and this thread passes on what the workers finished after each job of
// its own, so every line lands as its root is checked.
export function restoreBundles(host, jobs, done) {
  const counter = new Int32Array(new SharedArrayBuffer(8));
  const list = jobs.map(({ root, copy }) => ({ root, copy: Boolean(copy) }));
  const pending = new Set(jobs.keys());
  const land = (i, result) => {
    pending.delete(i);
    done(jobs[i], result);
  };
  const ports = [];
  let lastProgress = Date.now();
  const drain = () => {
    for (const port of ports) {
      for (let message; (message = receiveMessageOnPort(port));) {
        lastProgress = Date.now();
        land(message.message.index, message.message.result);
      }
    }
  };
  const placed = placeJobs(host, list, counter, land, drain, 1);
  const workers = [];
  const shared = { stateDir: host.stateDir, cacheDir: host.cacheDir, loadsHighestVersion: host.loadsHighestVersion };
  for (let i = 1; i < Math.min(jobs.length, RESTORE_THREADS); i++) {
    const { port1, port2 } = new MessageChannel();
    try {
      workers.push(new Worker(new URL(import.meta.url), {
        workerData: { [POOL]: { host: shared, jobs: list, counter: counter.buffer, port: port2 } }, transferList: [port2],
      }));
      ports.push(port1);
    } catch {
      port1.close();
      break;
    }
  }
  placed.push(...placeJobs(host, list, counter, land, drain));
  confirmJobs(host, list, placed, land, drain);
  lastProgress = Date.now();
  while (pending.size && Date.now() - lastProgress < NO_PROGRESS_MS) {
    const seen = Atomics.load(counter, REPORTS);
    drain();
    if (pending.size) Atomics.wait(counter, REPORTS, seen, 1000);
  }
  for (const port of ports) port.close();
  for (const worker of workers) worker.unref();
  return [...pending].map((i) => jobs[i]);
}

if (workerData?.[POOL]) {
  const { host, jobs, counter, port } = workerData[POOL];
  const shared = new Int32Array(counter);
  const report = (index, result) => {
    port.postMessage({ index, result });
    Atomics.add(shared, REPORTS, 1);
    Atomics.notify(shared, REPORTS);
  };
  const between = () => {};
  confirmJobs(host, jobs, placeJobs(host, jobs, shared, report, between), report, between);
  port.close();
}

