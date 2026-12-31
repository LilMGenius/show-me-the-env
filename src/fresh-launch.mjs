// What a new terminal starts, which this process cannot tell from its own environment: a child of it
// inherits a PATH the next terminal may not have. Windows builds that PATH from the registry, Linux and
// macOS from a login shell.
import os from 'node:os';
import path from 'node:path';
import { whichAll } from './adapters.mjs';
import { run } from './runtime.mjs';

// Where a fresh launch would find command: the PATH the registry holds on Windows, a login shell
// elsewhere. A prerequisite installed earlier in the same run (Node for npm) is on that PATH and
// not on this process's.
export async function freshWhich(command, ctx) {
  if (ctx.freshWhich) return ctx.freshWhich(command);
  const env = ctx.env ?? process.env;
  if (ctx.platform === 'win32') {
    const value = await freshPath(ctx);
    return (await whichAll(command, { env: { PATH: value, PATHEXT: env.PATHEXT }, platform: 'win32' }))[0] ?? null;
  }
  const { terminalProbe } = await import('./platform/posix-path.mjs');
  const [exe, ...args] = terminalProbe({ shell: env.SHELL || '/bin/bash', home: ctx.home, user: env.USER ?? os.userInfo().username, command });
  args[args.length - 1] = 'command -v ' + "'" + command.replaceAll("'", "'\\''") + "'";
  const r = await run({ executable: exe, args, env, timeoutMs: 60_000 });
  const found = r.stdout.text.trim().split('\n')[0];
  return r.status === 'satisfied' && path.isAbsolute(found ?? '') ? found : null;
}

// The PATH a new terminal on Windows starts with: the machine and user values the registry holds,
// variables expanded. null elsewhere, where a login shell builds it.
export async function freshPath(ctx) {
  if (ctx.freshPath) return ctx.freshPath();
  if (ctx.platform !== 'win32') return null;
  const env = ctx.env ?? process.env;
  const { readPath } = await import('./platform/windows-path.mjs');
  const p = readPath();
  const expand = (v) => v.replace(/%([^%]+)%/g, (m, k) => env[Object.keys(env).find((x) => x.toUpperCase() === k.toUpperCase())] ?? m);
  return [p.machine.value, p.user.value].filter(Boolean).map(expand).join(';');
}

// What a new terminal or shortcut would start for command: Windows reads PATH from the registry
// through a task in the user's desktop session, POSIX starts a login shell with a cleared
// environment. A status of unverified means no such launch could be observed.
// versionArgs is how the command reports its version (tmux answers -V and rejects --version).
export async function freshLaunch(ctx, command, versionArgs = ['--version']) {
  if (ctx.freshLaunch) return ctx.freshLaunch(command, versionArgs);
  if (ctx.platform === 'win32') {
    const { freshLaunch: launch } = await import('./platform/windows-path.mjs');
    const f = launch(command);
    if (f.logonType === 'none') return { status: 'unverified', reason: f.reason };
    if (!f.matches?.length) return { status: 'failed', reason: 'a fresh launch does not find ' + command };
    return { status: 'satisfied', selected: f.matches[0], versionText: f.version ?? '' };
  }
  const { terminalProbe } = await import('./platform/posix-path.mjs');
  const env = ctx.env ?? process.env;
  const [exe, ...args] = terminalProbe({ shell: env.SHELL || '/bin/bash', home: ctx.home, user: env.USER ?? os.userInfo().username, command });
  const q = (s) => "'" + String(s).replaceAll("'", "'\\''") + "'";
  args[args.length - 1] = 'command -v ' + q(command) + ' && ' + q(command) + ' ' + versionArgs.map(q).join(' ');
  const r = await run({ executable: exe, args, env, timeoutMs: 60_000 });
  const [found, ...rest] = r.stdout.text.trim().split('\n');
  if (r.status !== 'satisfied' || !found) return { status: 'failed', reason: 'a fresh login shell does not find ' + command };
  return { status: 'satisfied', selected: found, versionText: rest.join('\n') };
}
