// Putting vacant roots back from their retained bundles, many at once: a ready spare by a rename, a copy
// where there is none, and a check of every root before it gets its receipt.
import { mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { MessageChannel, receiveMessageOnPort, Worker, workerData } from 'node:worker_threads';
import { BundleChanged, copyTree, fileId, present, verifyBundle } from './bundle-tree.mjs';
import { claimedName, matchesBundle, readySpare, retainedBundle, spareOf, writeReceipt } from './retention.mjs';
import { publishTree, stageInto, takeOut, vacancy } from './root-placement.mjs';

// Put a ready spare in place of a vacant root: what went in once it is in,
// false when the root is no longer vacant, null when the bundle has to be
// copied instead. A spare that lost anything since it was staged is dropped,
// checked against the entry list beside it, and one is claimed by a rename
// before it is used, so no two repairs publish one tree. The folder it was
// claimed into stays until the root is confirmed, since it still holds the
// files linked into the root.
function publishSpare(spare, root, bundle) {
  const existing = vacancy(root);
  if (existing === undefined) return false;
  if (!matchesBundle(bundle, spare, spare)) {
    rmSync(spare, { recursive: true, force: true });
    return null;
  }
  const checked = Date.now();
  mkdirSync(dirname(root), { recursive: true });
  const taken = existing === null ? root : claimedName(spare);
  try {
    if (present(taken)) return existing === null ? false : null;
    renameSync(spare, taken);
  } catch (error) {
    if (existing === null && present(root)) return false;
    if (['EPERM', 'EACCES', 'EBUSY', 'EXDEV', 'ENOENT'].includes(error.code)) return null;
    throw error;
  }
  if (existing === null) return { whole: fileId(root), taken: null, checked };
  let placed = false;
  try {
    placed = publishTree(taken, root, existing);
    return placed && { ...placed, taken, checked };
  } catch (error) {
    if (error.code === 'EXDEV') return null;
    throw error;
  } finally {
    if (!placed) rmSync(taken, { recursive: true, force: true });
  }
}

// Put a vacant root back: what went in, how saying 'spare' or 'copy', false when it was no longer
// vacant, or null when it has no ready spare and copy is not set. The root is whole when this returns
// what went in, and confirmBundle checks it and writes its receipt.
function placeBundle(host, root, bundle, copy) {
  const spare = readySpare(host, root, bundle);
  const placed = spare ? publishSpare(spare, root, bundle) : null;
  if (placed) return { how: 'spare', ...placed };
  if (placed === false || !copy) return placed;
  const copied = stageInto(root, (target) => {
    for (const name of readdirSync(bundle)) copyTree(join(bundle, name), join(target, name));
    verifyBundle(bundle, target);
  });
  return copied && { how: 'copy', ...copied };
}

// Check a root against its bundle once it is in, and write its receipt. A root
// that does not match, as when the host empties it again while it is restored,
// is taken back out before this throws, so no host runs from it, and the error
// says in spare whether the spare it came from is back on its shelf whole
// (CASE-48).
function confirmBundle(host, root, bundle, placed) {
  try {
    const id = fileId(root);
    try {
      if (placed.how === 'copy') verifyBundle(bundle, root);
      else if (!matchesBundle(bundle, spareOf(host, root, bundle), root)) throw new Error('restored entry does not match its source: ' + root);
      if (id !== fileId(root)) throw new BundleChanged('restore directory was replaced: ' + root);
    } catch (error) {
      error.spare = takeBack(host, root, bundle, placed, error);
      throw error;
    }
    writeReceipt(host, root, id);
  } finally {
    if (placed.taken) rmSync(placed.taken, { recursive: true, force: true });
  }
}

// Take a root that did not match back out: a root that went in whole moves out
// whole, or is removed when it will not move, and one filled in place gives
// back what went in. A spare that lost nothing goes back on its shelf; true
// when it did.
function takeBack(host, root, bundle, placed, cause) {
  const spare = spareOf(host, root, bundle);
  let taken = placed.taken;
  if (placed.whole) {
    if (fileId(root) !== placed.whole) return false;
    taken = placed.how === 'spare' ? claimedName(spare) : null;
    try {
      if (taken) renameSync(root, taken);
    } catch {
      taken = null;
    }
    if (!taken) rmSync(root, { recursive: true, force: true });
  } else {
    takeOut(placed.written, root, placed.rootId, cause);
  }
  const kept = Boolean(placed.how === 'spare' && taken && !present(spare) && matchesBundle(bundle, spare, taken));
  if (kept) renameSync(taken, spare);
  else if (taken) rmSync(taken, { recursive: true, force: true });
  return kept;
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

// Put one job's root back. Its retained bundle and spare are looked up as the job is taken, so the
// first root goes back without waiting for the lookups of all the others (CASE-48); a root with no
// bundle, or without a ready spare when the job may not copy, is left for the copies that follow.
function placeJob(host, job) {
  const started = Date.now();
  try {
    const bundle = retainedBundle(host, job.root);
    const put = bundle && placeBundle(host, job.root, bundle, job.copy);
    if (put) return { how: put.how, started, checked: put.checked, placed: Date.now(), bundle, put };
    return put === false ? { how: false } : { started, later: true };
  } catch (error) {
    return { started, error: failure(error) };
  }
}

// Place the jobs this thread takes, up to the job before limit; returns the ones placed.
function placeJobs(host, jobs, counter, report, between, limit = jobs.length) {
  const placed = [];
  for (let i; Atomics.load(counter, NEXT) < limit && (i = Atomics.add(counter, NEXT, 1)) < jobs.length;) {
    const result = placeJob(host, jobs[i]);
    if (result.put) placed.push([i, result]);
    else report(i, result);
    between();
  }
  return placed;
}

// Check a placed root and write its receipt. A root that no longer matches its bundle was taken back
// out (CASE-48): it goes in once more from its spare when the spare came back whole, and is left for
// the copies that follow when the spare lost files; one that fails twice waits for the next scan.
// again carries what the first check found.
function confirmJob(host, job, { bundle, put, ...result }, again) {
  try {
    confirmBundle(host, job.root, bundle, put);
    return { ...result, confirmed: Date.now(), again };
  } catch (error) {
    if (again === undefined && error.spare) {
      const retry = placeJob(host, job);
      if (!retry.put) return { ...retry, again: error.message };
      return confirmJob(host, job, { ...retry, started: result.started }, error.message);
    }
    if (again === undefined && error.spare === false && !job.copy) return { started: result.started, later: true, again: error.message };
    return { ...result, error: failure(error), again };
  }
}

function confirmJobs(host, jobs, placed, report, between) {
  for (const [i, result] of placed) {
    report(i, confirmJob(host, jobs[i], result));
    between();
  }
}

// Restore every job's root from its retained bundle, from its spare or, where job.copy is set, by a
// copy, calling done(job, { how, error, started, checked, placed, confirmed, later }) on this thread as
// each finishes: the Date.now() its restore started, what went in had been checked, its root was whole
// again and its root was checked against the bundle, or later when it had no bundle or no ready spare
// to take. Returns the jobs that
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
