// The profile's env and pathEntries lists: the variables and PATH folders of the user environment.
import path from 'node:path';
import { runSteps } from './lifecycle-apply.mjs';
import { item } from './list-program.mjs';
import { isOwnHome } from './platform/own-user.mjs';
import { expandTokens } from './portable.mjs';
import { run } from './runtime.mjs';

const POWERSHELL = () => path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
export const winKey = (dir) => String(dir).trim().replace(/[\\/]+$/, '').replaceAll('/', '\\').toLowerCase();

// User-scope variables, read and written through .NET as Set-UserEnv in common.ps1 does, which also
// tells running programs the environment changed. Names and the value travel in variables, never
// in the command text. ctx.userEnv stands in for the registry in tests.
async function userEnvGet(ctx, names) {
  if (ctx.userEnv) return Object.fromEntries(names.map((n) => [n, ctx.userEnv.get(n) ?? null]));
  const script = "$o=@{}; foreach($n in ($env:AGENV_NAMES -split ',')){ $o[$n]=[Environment]::GetEnvironmentVariable($n,'User') }; $o | ConvertTo-Json -Compress";
  const r = await run({ executable: POWERSHELL(), args: ['-NoProfile', '-NonInteractive', '-Command', script], env: { ...process.env, AGENV_NAMES: names.join(',') }, timeoutMs: 60_000 });
  if (r.status !== 'satisfied') throw new Error('reading the user environment failed: ' + r.stderr.text.slice(-300));
  return JSON.parse(r.stdout.text.trim() || '{}');
}
async function userEnvSet(ctx, name, value) {
  if (ctx.userEnv) return ctx.userEnv.set(name, value);
  if (!isOwnHome(ctx.home)) throw new Error('refusing to change the user environment for a run acting on another home: ' + ctx.home);
  const r = await run({ executable: POWERSHELL(), args: ['-NoProfile', '-NonInteractive', '-Command', "[Environment]::SetEnvironmentVariable($env:AGENV_NAME, $env:AGENV_VALUE, 'User')"], env: { ...process.env, AGENV_NAME: name, AGENV_VALUE: value }, timeoutMs: 60_000 });
  if (r.status !== 'satisfied') throw new Error('setting ' + name + ' failed: ' + r.stderr.text.slice(-300));
}

// Whether a directory is on the PATH a new terminal reads: the user PATH on Windows, the marked
// startup block on POSIX (src/platform). ctx.userPath stands in for the Windows registry in tests.
export async function onUserPath(ctx, dir) {
  if (ctx.platform === 'win32') {
    const value = ctx.userPath ? ctx.userPath() : (await import('./platform/windows-path.mjs')).readPath().user.value;
    return String(value ?? '').split(';').some((e) => e.trim() && winKey(e) === winKey(dir));
  }
  const { planPosixPath } = await import('./platform/posix-path.mjs');
  return planPosixPath({ platform: ctx.platform, home: ctx.home, dir, shell: (ctx.env ?? process.env).SHELL }).status === 'satisfied';
}

export const envList = {
  key: 'env',
  note: (ctx) => (ctx.platform === 'win32' ? null : 'not restored on ' + ctx.platform + ': a POSIX shell reads variables from its own startup files, and agenv writes only PATH there'),
  items: (p, ctx) => (ctx.platform !== 'win32' ? [] : Object.keys(p.env ?? {}).filter((n) => !/_POSIX$/.test(n)).map((n) => item('env', n, { value: expandTokens(p.env[n], { home: ctx.home, cliProxyApiHome: ctx.cliProxyApiHome, windows: true }) }))),
  read: async (ctx, p) => ({ ok: true, values: await userEnvGet(ctx, Object.keys(p.env ?? {}).filter((n) => !/_POSIX$/.test(n))) }),
  present: (e, r) => r.values[e.item] === e.value,
  operation: 'configure', resource: (id) => 'config:env/' + id, permissions: ['write-home'],
  async apply(ctx, e) { await userEnvSet(ctx, e.item, e.value); return { status: 'satisfied' }; },
};

export const pathEntriesList = {
  key: 'pathEntries',
  items: (p, ctx) => (p.pathEntries ?? []).map((e) => { const dir = expandTokens(e, { home: ctx.home, cliProxyApiHome: ctx.cliProxyApiHome, windows: ctx.platform === 'win32' }); return item('pathEntries', dir); }),
  read: async (ctx, p) => {
    const dirs = (p.pathEntries ?? []).map((e) => expandTokens(e, { home: ctx.home, cliProxyApiHome: ctx.cliProxyApiHome, windows: ctx.platform === 'win32' }));
    const on = {};
    for (const d of dirs) on[d] = await onUserPath(ctx, d);
    return { ok: true, values: on };
  },
  present: (e, r) => r.values[e.item] === true,
  operation: 'configure', resource: (id) => 'path:user/' + id, permissions: ['path'],
  async apply(ctx, e) { await runSteps([{ pathAdd: e.item }], ctx); return { status: 'satisfied' }; },
};
