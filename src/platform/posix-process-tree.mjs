// Ends a process tree on Linux and macOS, for the deadline src/runtime.mjs sets a run.
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';

// POSIX stops each member first and re-reads until the tree stops growing. Linux checks every
// thread before walking again; other POSIX systems also signal the discovered process groups.
export function killTreePosix(child) {
  const kill = (pid, sig) => { try { process.kill(pid, sig); return true; } catch { return false; } };
  if (existsSync('/proc/self/task')) return killTreeProc(child, kill);
  const pause = new Int32Array(new SharedArrayBuffer(4));
  const table = () => {
    try { return execFileSync('/bin/ps', ['-A', '-o', 'pid=,ppid=,pgid='], { windowsHide: true, encoding: 'utf8' }).trim().split('\n').map((l) => l.trim().split(/\s+/).map(Number)); } catch { return []; }
  };
  const tree = new Map([[child.pid, child.pid]]);
  kill(child.pid, 'SIGSTOP');
  // A fork already in flight when its parent stopped still completes, so the tree counts as read
  // only after three passes in a row, 30 ms apart, find nothing new.
  for (let pass = 0, quiet = 0; pass < 200 && quiet < 3; pass++) {
    let grew = false;
    for (const [pid, ppid, pgid] of table()) if (tree.has(ppid) && !tree.has(pid)) { tree.set(pid, pgid); kill(pid, 'SIGSTOP'); grew = true; }
    quiet = grew ? 0 : quiet + 1;
    if (!grew) Atomics.wait(pause, 0, 0, 30);
  }
  for (const [pid, pgid] of tree) { kill(pid, 'SIGKILL'); if (pgid > 1) kill(-pgid, 'SIGKILL'); }
  kill(-child.pid, 'SIGKILL');
  return Promise.resolve();
}

// A process that exited between the listing and the read is the one expected failure: ENOENT, or
// ESRCH when it ends during the read. Any other (EACCES under hidepid, EIO) says the tree cannot be
// read, and reading it as "gone" would report a timeout with a member still running.
const procGone = (e) => e?.code === 'ENOENT' || e?.code === 'ESRCH';

export function procStat(dir, read = readFileSync) {
  try {
    const f = read(dir + '/stat', 'utf8').replace(/^.*\) /s, '').split(' ');
    return { state: f[0], parent: Number(f[1]), session: Number(f[3]), threads: Number(f[17]), start: f[19] };
  } catch (e) {
    if (procGone(e)) return null;
    throw new Error('cannot read ' + dir + '/stat: ' + (e?.code ?? e?.message), { cause: e });
  }
}

async function killTreeProc(child, kill) {
  const stat = (pid) => procStat('/proc/' + pid);
  const dead = (s) => !s || (s.threads <= 1 && /^[ZX]$/.test(s.state));
  const stopped = (pid) => {
    const taskDir = '/proc/' + pid + '/task';
    // The leader can show T while another thread is still finishing a fork. Recheck the task
    // list too: a thread still stopping could have created a thread during the first read.
    try {
      const settled = new Set();
      for (const tid of readdirSync(taskDir)) {
        const s = procStat(taskDir + '/' + tid);
        if (!s) continue;
        if (!/^[TtZX]$/.test(s.state)) return false;
        settled.add(tid);
      }
      return readdirSync(taskDir).every((tid) => settled.has(tid));
    } catch (e) {
      if (procGone(e)) return false;
      throw new Error('cannot list ' + taskDir + ': ' + (e?.code ?? e?.message), { cause: e });
    }
  };
  const root = stat(child.pid);
  let next = dead(root) ? [] : [[child.pid, root]];
  const seen = new Map();
  const tree = new Map();
  const current = (pid, start) => {
    const s = stat(pid);
    return !dead(s) && s.start === start ? s : null;
  };
  let live;
  for (;;) {
    for (const [pid, s] of next) {
      seen.set(pid, s.start);
      if (current(pid, s.start) && kill(pid, 'SIGSTOP')) tree.set(pid, s.start);
    }
    while ([...tree].some(([pid, start]) => current(pid, start) && !stopped(pid))) await sleep(5);
    // Keep the stopped parents alive while the next generation is found. A reparented process
    // that stayed in a known session is still ours even if its original parent has already exited.
    live = new Map();
    const sessions = new Set([child.pid]);
    for (const [pid, start] of tree) {
      const s = current(pid, start);
      if (s) { live.set(pid, s); sessions.add(s.session); }
    }
    next = [];
    for (const name of readdirSync('/proc')) {
      if (!/^\d+$/.test(name)) continue;
      const pid = Number(name);
      const s = stat(pid);
      if (!dead(s) && seen.get(pid) !== s.start && (live.has(s.parent) || sessions.has(s.session))) next.push([pid, s]);
    }
    if (!next.length) break;
  }
  // Kill from the leaves up: killing a parent can make Linux send SIGHUP/SIGCONT to an orphaned
  // job group in its session. Those children must already have received SIGKILL.
  const ordered = new Set();
  for (let pid of live.keys()) {
    const branch = [];
    while (live.has(pid) && !ordered.has(pid)) { branch.push(pid); pid = live.get(pid).parent; }
    for (const member of branch.reverse()) ordered.add(member);
  }
  for (const pid of [...ordered].reverse()) if (current(pid, tree.get(pid))) kill(pid, 'SIGKILL');
  // SIGKILL is not proof of exit. A loaded machine can leave a killed process runnable for a
  // while, so wait until every tracked identity is gone or has no live threads left.
  while ([...tree].some(([pid, start]) => current(pid, start))) await sleep(10);
}
