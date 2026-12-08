// Runs on the runner, under the SSH account that owns the sessions and its installed noise-scrub skill.
import { run } from '../runtime.mjs';
import { SSH_CALL_MS, SSH_OPTIONS } from './transport.mjs';

async function scrubFolder({ root, name, tips, capture, home, verdictOnly }) {
  const fs = await import('node:fs');
  const path = (await import('node:path')).default;
  const { homedir } = await import('node:os');
  const { pathToFileURL } = await import('node:url');
  const { spawnSync } = await import('node:child_process');
  const kept = (reason) => ({ kept: reason });
  const stat = (file) => {
    try { return fs.lstatSync(file); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
  };
  if (!path.isAbsolute(root) || !/^[a-z0-9][a-z0-9-]{0,47}$/.test(name ?? '') || !tips?.length) return kept('invalid session target');
  const parent = path.resolve(root, 'sessions'), dir = path.join(parent, name), work = path.join(dir, 'work');
  const initial = stat(dir);
  if (!initial) return { missing: true };
  if (!initial.isDirectory() || path.relative(parent, fs.realpathSync(parent))) return kept('the session path is linked or not a directory');

  const git = (...args) => {
    const r = spawnSync('git', ['--no-optional-locks', '-c', 'core.fsmonitor=false', '-C', work, ...args], { encoding: 'utf8', timeout: 5000, windowsHide: true });
    if (r.status !== 0) throw Error('the runner checkout could not be checked');
    return r.stdout.trim();
  };
  const live = () => {
    const marker = path.join(dir, 'pid.txt'), s = stat(marker);
    if (!s) return false;
    if (!s.isFile()) return true;
    const pids = fs.readFileSync(marker, 'utf8').trim().split(/\s+/);
    return pids.some((pid) => {
      if (!/^[1-9]\d*$/.test(pid)) return true;
      try { process.kill(Number(pid), 0); return true; }
      catch (e) { return e.code !== 'ESRCH'; }
    });
  };
  // Do not follow shared input junctions or descend into Git internals. Another checkout needs its own preservation proof.
  const anotherCheckout = () => {
    const pending = [dir];
    while (pending.length) {
      for (const entry of fs.readdirSync(pending.pop(), { withFileTypes: true })) {
        const file = path.join(entry.parentPath, entry.name);
        if (entry.name.toLowerCase() === '.git') {
          if (file !== path.join(work, '.git')) return true;
        } else if (entry.isDirectory()) pending.push(file);
      }
    }
    return false;
  };
  try {
    if (live()) return kept('the runner session may still be live');
    if (!stat(work)?.isDirectory() || !stat(path.join(work, '.git'))?.isDirectory()) return kept('no standalone work checkout');
    const head = git('rev-parse', '--verify', 'HEAD^{commit}');
    if (!tips.includes(head)) return kept('the runner head does not match the leader carry or rescue');
    if (verdictOnly) {
      const file = path.join(dir, 'VERDICT.md'), s = stat(file);
      return { verdict: s?.isFile() && s.size <= 16_384 ? fs.readFileSync(file, 'utf8') : null };
    }
    if (anotherCheckout()) return kept('the folder holds another checkout');

    // The checkout and scratch scrubbers call this same guard. An old or missing skill is never permission to delete.
    let guard;
    for (const host of ['.claude', '.agents']) {
      const module = path.join(home ?? homedir(), host, 'skills', 'noise-scrub', 'scripts', 'sessions', 'lib', 'directory-capture.mjs');
      if (!stat(module)?.isFile()) continue;
      ({ directoryCapture: guard } = await import(pathToFileURL(module).href));
      break;
    }
    if (typeof guard !== 'function') return kept('the noise-scrub capture guard is not installed');
    const reason = await guard(dir, capture);
    if (reason !== null) return kept(reason || 'session capture could not be checked');
    if (git('status', '--porcelain', '--untracked-files=normal') || git('for-each-ref', '--no-merged=' + head, 'refs/heads') || git('stash', 'list')) return kept('the runner checkout holds local work');
    const current = stat(dir);
    if (!current?.isDirectory() || current.dev !== initial.dev || current.ino !== initial.ino || path.relative(parent, fs.realpathSync(parent)) || live() || git('rev-parse', '--verify', 'HEAD^{commit}') !== head) return kept('the session changed during the scrub check');
    fs.rmSync(dir, { recursive: true, maxRetries: 2 });
    return { removed: true };
  } catch {
    return kept('the runner checkout, capture, or removal could not be checked');
  }
}

export const sessionScrubProgram = (options) => `process.stdout.write(JSON.stringify(await (${scrubFolder.toString()})(${JSON.stringify(options)})));`;

export async function scrubRunnerSession(fleet, tools, runner, request) {
  const input = sessionScrubProgram({ root: fleet.root, capture: fleet.scrubCapture, ...request });
  const r = await run({ executable: tools.ssh, args: ['-T', ...SSH_OPTIONS, '--', runner.host, 'node --input-type=module -'], input, env: tools.env, timeoutMs: SSH_CALL_MS });
  if (r.exit !== 0 || r.error) return { kept: 'the runner did not confirm cleanup' };
  try { return JSON.parse(r.stdout.text); } catch { return { kept: 'the runner did not confirm cleanup' }; }
}
