// The per-prompt guard returns before its heal does (CASE-44). A host kills a
// UserPromptSubmit hook at its timeout (20 s for Codex) whatever it waits on,
// and the heal can wait on a host CLI (`codex plugin list` hung 30 s on its
// remote catalogue request) or copy whole plugin roots (32 s measured). So the
// guard claims each host's lock, starts one hidden detached worker for the
// hosts it claimed, and exits; a prompt that finds a live lock starts nothing.
// The worker's report goes to last-heal.txt, since a host drops this hook's
// stderr anyway (CASE-32).
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeText } from './env.mjs';
import { HOSTS } from './hosts.mjs';

const LOCK = 'heal.lock';
const lockOf = (host) => join(host.stateDir, LOCK);
// A lock older than this is a dead worker's even if its pid was reused: ten
// minutes is about twenty times the longest heal on record (32.4 s).
const LOCK_STALE_MS = 10 * 60 * 1000;
// A lock this young may still name the prompt that started the worker, which
// has exited by design, until the worker writes its own pid: thirty seconds is
// ten times the slowest node start measured on a loaded machine (about 3 s).
const LOCK_HANDOFF_MS = 30 * 1000;

function lockIsStale(file) {
  let pid, age;
  try {
    pid = Number(readFileSync(file, 'utf8'));
    age = Date.now() - statSync(file).mtimeMs;
  } catch {
    return true;
  }
  if (age > LOCK_STALE_MS) return true;
  if (age < LOCK_HANDOFF_MS || !(pid > 0)) return false;
  try {
    process.kill(pid, 0);
    return false;
  } catch (e) {
    return e.code === 'ESRCH';
  }
}

function claim(host) {
  const file = lockOf(host);
  try { mkdirSync(host.stateDir, { recursive: true }); } catch { return false; }
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      writeFileSync(file, String(process.pid), { flag: 'wx' });
      return true;
    } catch (e) {
      if (e.code !== 'EEXIST' || !lockIsStale(file)) return false;
      try { unlinkSync(file); } catch { /* another prompt took it over first */ }
    }
  }
  return false;
}

function release(host, pid) {
  const file = lockOf(host);
  try { if (Number(readFileSync(file, 'utf8')) === pid) unlinkSync(file); } catch { /* already gone */ }
}

export function healInBackground(hostIds, cli, flag, flags = ['--changed-only']) {
  const claimed = hostIds.filter((id) => claim(HOSTS[id]));
  if (!claimed.length) return null;
  let child;
  try {
    child = spawn(process.execPath, [cli, 'heal', ...claimed, ...flags, flag], {
      detached: true, stdio: 'ignore', windowsHide: true,
    });
    child.on('error', () => {});
    child.unref();
  } catch {
    child = null;
  }
  if (!child?.pid) for (const id of claimed) release(HOSTS[id], process.pid);
  return child?.pid ?? null;
}

// The worker takes over the locks the prompt claimed for it, and at the end of
// each host leaves its report and lets the lock go.
export function adoptBackground(hostIds) {
  for (const id of hostIds) {
    try { writeFileSync(lockOf(HOSTS[id]), String(process.pid)); } catch { /* the heal runs regardless */ }
  }
}

// What the last repair said, under its own time, and empty when it had nothing to say.
export function recordReport(host, lines) {
  const dated = lines.length ? ['agenv hooks: report of ' + new Date().toISOString(), ...lines] : [];
  try { writeText(join(host.stateDir, 'last-heal.txt'), dated.map((l) => l + '\n').join('')); } catch { /* best effort */ }
}

export function finishBackground(host, lines) {
  recordReport(host, lines);
  release(host, process.pid);
}
