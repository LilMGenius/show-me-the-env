// The one place agenv starts processes.
// Processes start from an absolute executable and an argument array with no shell, hidden on
// Windows, bounded by a deadline that ends the whole process tree, and are reported only after
// both output streams close.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { killTreePosix } from './platform/posix-process-tree.mjs';
import { killTreeWindows } from './platform/windows-process-tree.mjs';

export class RuntimeError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

// A read-only probe (a version query, a process listing) still lets the tool it starts write its
// own caches into the home directory: PowerShell writes startup and module caches on every run.
// Probes therefore run with the home and app-data locations pointed at a disposable directory
// that is removed afterwards, so inspecting a machine leaves its home as it was.
export async function probe(env, fn) {
  const scratch = mkdtempSync(path.join(os.tmpdir(), 'agenv-probe-'));
  // Windows finds the local application data folder through USERPROFILE and reports none while
  // that folder is missing; Windows PowerShell then writes its module analysis cache relative to its
  // working folder, the caller's, so the scratch home holds the folders its variables name.
  const appData = path.join(scratch, 'AppData');
  const scratchEnv = { ...env, HOME: scratch, USERPROFILE: scratch, APPDATA: path.join(appData, 'Roaming'), LOCALAPPDATA: path.join(appData, 'Local'), XDG_CONFIG_HOME: path.join(scratch, 'config'), XDG_CACHE_HOME: path.join(scratch, 'cache'), XDG_DATA_HOME: path.join(scratch, 'data'), XDG_STATE_HOME: path.join(scratch, 'state') };
  try {
    for (const dir of [scratchEnv.APPDATA, scratchEnv.LOCALAPPDATA]) mkdirSync(dir, { recursive: true });
    return await fn(scratchEnv);
  } finally { rmSync(scratch, { recursive: true, force: true }); }
}

// Ends a process and every descendant, including ones still being started while it runs, and
// resolves only when none is left (measured 2026-11-04: under full CPU load a detached grandchild
// outlived a single taskkill /T, and the run reported before it was gone).
function killTree(child, startedAt) {
  return process.platform === 'win32' ? killTreeWindows(child, startedAt) : killTreePosix(child);
}

function capture(limit) {
  const hash = createHash('sha256');
  const chunks = [];
  let bytes = 0;
  return {
    add(chunk) {
      hash.update(chunk);
      if (bytes < limit) chunks.push(chunk.subarray(0, limit - bytes));
      bytes += chunk.length;
    },
    done() {
      return { bytes, sha256: hash.digest('hex'), truncated: bytes > limit, text: Buffer.concat(chunks).toString('utf8') };
    },
  };
}

// How long a program's output may keep arriving after it exits before its pipes are closed.
const EXIT_GRACE_MS = 3_000;

// A Windows app execution alias (WindowsApps\winget.exe) answers stat with EACCES and so looks
// absent to existsSync while starting normally; the link itself shows it is there.
function present(file) {
  if (existsSync(file)) return true;
  try { return !lstatSync(file).isDirectory(); } catch { return false; }
}

export function run({ executable, args = [], cwd, env = process.env, timeoutMs = 60_000, maxOutputBytes = 16 << 20, parse, input, onData } = {}) {
  if (typeof executable !== 'string' || !path.isAbsolute(executable)) throw new RuntimeError('executable-relative', 'executable must be an absolute path: ' + executable);
  if (!Array.isArray(args) || args.some((a) => typeof a !== 'string')) throw new RuntimeError('args-invalid', 'arguments must be an array of strings');
  if (/\.(cmd|bat)$/i.test(executable)) throw new RuntimeError('shell-required', 'a batch file needs cmd.exe to interpret it; start an executable instead: ' + executable);
  if (!Number.isInteger(timeoutMs) || timeoutMs <= 0) throw new RuntimeError('timeout-invalid', 'timeoutMs must be a positive integer');
  const record = { executable, args: [...args], cwd: cwd ?? null, start: new Date().toISOString() };
  if (!present(executable)) {
    return Promise.resolve({ ...record, end: record.start, exit: null, signal: null, timedOut: false, error: 'ENOENT', status: 'failed', stdout: capture(0).done(), stderr: capture(0).done() });
  }
  return new Promise((resolve) => {
    const out = capture(maxOutputBytes);
    const err = capture(maxOutputBytes);
    let timedOut = false;
    let spawnError = null;
    let outputHeldOpen = false;
    let afterExit = null;
    let treeGone = null;
    let treeError = null;
    const startedAt = Date.now();
    const child = spawn(executable, args, { cwd, env, shell: false, windowsHide: true, detached: process.platform !== 'win32', stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] });
    // input is written to the program's standard input and closed; a program that stops reading early is not an error of ours.
    if (input !== undefined) {
      child.stdin.on('error', () => {});
      child.stdin.end(input);
    }
    // A tree that cannot be read is still sent SIGKILL by group and by id, and the run says why.
    const timer = setTimeout(() => {
      timedOut = true;
      treeGone = killTree(child, startedAt).catch((e) => {
        treeError = e.message;
        for (const target of process.platform === 'win32' ? [child.pid] : [-child.pid, child.pid]) { try { process.kill(target, 'SIGKILL'); } catch {} }
      });
    }, timeoutMs);
    // onData sees each chunk as it arrives, for a caller that shows a long run's output while it happens.
    child.stdout.on('data', (c) => { out.add(c); onData?.(c, 'stdout'); });
    child.stderr.on('data', (c) => { err.add(c); onData?.(c, 'stderr'); });
    child.on('error', (e) => { spawnError = e.code ?? e.message; });
    // close waits for every process holding the output pipes, and a program can exit while one it
    // started keeps them (an installer leaving a helper running); once the program has exited its
    // pipes get EXIT_GRACE_MS to drain, then they are closed and the run reports what it read.
    child.on('exit', () => {
      afterExit = setTimeout(() => { outputHeldOpen = true; child.stdout.destroy(); child.stderr.destroy(); }, EXIT_GRACE_MS);
    });
    // close fires after the process exits and both streams end, so the hashes cover every byte.
    child.on('close', (exit, signal) => {
      clearTimeout(timer);
      clearTimeout(afterExit);
      const stdout = out.done();
      const stderr = err.done();
      let status = !spawnError && !timedOut && exit === 0 ? 'satisfied' : 'failed';
      let parsed;
      let error = spawnError ?? (timedOut ? 'timeout' : null);
      if (status === 'satisfied' && parse === 'json') {
        try { parsed = JSON.parse(stdout.text); } catch { status = 'failed'; error = 'invalid-output'; }
      }
      // A run past its deadline reports only once its whole tree is gone.
      Promise.resolve(treeGone).then(() => resolve({ ...record, end: new Date().toISOString(), exit, signal, timedOut, error, status, stdout, stderr, ...(outputHeldOpen ? { outputHeldOpen } : {}), ...(treeError ? { treeError } : {}), ...(parse === 'json' && status === 'satisfied' ? { parsed } : {}) }));
    });
  });
}
