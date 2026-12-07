import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import lockfile from 'proper-lockfile';

// Give incomplete locks 60 seconds because creating the file and writing its holder are consecutive local filesystem calls.
const INCOMPLETE_MS = 60_000;
const WAIT_MS = 5_000;

export class QueueConflictError extends Error {}

function readLock(file) {
  let fd;
  try { fd = fs.openSync(file, 'r'); }
  catch (e) { if (e.code === 'ENOENT') return null; throw e; }
  try { return { text: fs.readFileSync(fd, 'utf8'), mtime: fs.fstatSync(fd).mtimeMs }; }
  finally { fs.closeSync(fd); }
}

function abandoned(lock) {
  if (!lock) return false;
  let holder;
  try { holder = JSON.parse(lock.text); }
  catch (e) { if (!(e instanceof SyntaxError)) throw e; }
  if (!Number.isInteger(holder?.pid) || holder.pid <= 0 || holder.pid > 0x7fffffff || !Number.isFinite(holder.at)) {
    return Date.now() - lock.mtime >= INCOMPLETE_MS;
  }
  // A process that might still write is never displaced on age alone (EPERM also means alive).
  try { process.kill(holder.pid, 0); return false; }
  catch (e) {
    if (e.code === 'EPERM') return false;
    if (e.code === 'ESRCH') return true;
    throw e;
  }
}

function reap(file) {
  if (!abandoned(readLock(file))) return;
  // Serialize stale removals: a second reaper must not unlink the next writer's fresh lock.
  let release;
  try { release = lockfile.lockSync(file, { realpath: false, lockfilePath: file + '.reap', stale: INCOMPLETE_MS }); }
  catch (e) { if (e.code === 'ELOCKED') return; throw e; }
  try {
    if (abandoned(readLock(file))) fs.unlinkSync(file);
  } finally { release(); }
}

export async function acquireQueueWriteLock(file) {
  const deadline = performance.now() + WAIT_MS;
  while (true) {
    const token = JSON.stringify({ pid: process.pid, at: Date.now(), nonce: randomUUID() }) + '\n';
    try {
      fs.writeFileSync(file, token, { flag: 'wx' });
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      reap(file);
      if (performance.now() >= deadline) throw new QueueConflictError('Queue write lock is busy: ' + file);
      await delay(25);
      continue;
    }
    const owns = () => readLock(file)?.text === token;
    return {
      assertHeld: () => { if (!owns()) throw new QueueConflictError('Queue write lock was lost: ' + file); },
      release: () => { if (owns()) fs.unlinkSync(file); },
    };
  }
}
