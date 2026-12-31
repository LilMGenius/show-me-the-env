// Opens the signing key at each sign-in: agenv secret unlock, registered with the system's own way to start a program for one person. The
// registration names this copy of agenv and holds no secret. Windows gets a hidden logon task through the launcher the keepRunning tasks
// use, which starts an unlock that failed again at the product manifest's count and interval; Linux a systemd user unit; macOS a launchd agent.
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runningAsSea } from '../adapters.mjs';
import { commandLine, launcherPath, realHost, seconds, taskDifferences, taskXml } from '../platform/keep-running.mjs';
import { isOwnHome, underTemp } from '../platform/own-user.mjs';
import { commands, definition, windowsProgram } from '../platform/startup.mjs';
import { APPLICATION_ROOT } from '../roots.mjs';
import { run } from '../runtime.mjs';

export class UnlockTaskError extends Error {}

const TASK = JSON.parse(readFileSync(path.join(APPLICATION_ROOT, 'manifest.json'), 'utf8')).tasks.secretUnlock;
export const TASK_NAME = TASK.taskName;
const AGENV = path.join(APPLICATION_ROOT, 'bin', 'agenv.mjs');
// The single-file build is its own program and holds no script to name.
const command = (ctx) => [process.execPath, ...(runningAsSea() ? [] : [AGENV]), 'secret', 'unlock', '--state-root', ctx.stateRoot];

export const wantedTask = (ctx) => ({
  name: TASK_NAME,
  description: 'agenv secret unlock: opens the commit signing key at sign-in',
  execute: windowsProgram(ctx.env, 'wscript.exe'),
  arguments: '//B //NoLogo ' + commandLine([launcherPath(ctx.home), String(TASK.restartCount), String(seconds(TASK.restartInterval)), ...command(ctx)]),
  hidden: true, logon: true,
  restartCount: TASK.restartCount, restartInterval: TASK.restartInterval, runOnBattery: TASK.runOnBattery, executionTimeLimit: TASK.executionTimeLimit,
});

// ctx.unlockHost stands in for Task Scheduler in tests.
const schedulerOf = (ctx) => ctx.unlockHost ?? realHost(ctx, { run, writeTemp: (name, bytes) => { const file = path.join(mkdtempSync(path.join(os.tmpdir(), 'agenv-task-')), name); writeFileSync(file, bytes); return file; } });
const registered = async (host) => (await host.tasks([])).find((t) => t.name === TASK_NAME);

const quote = (s) => "'" + s.replaceAll("'", "'\\''") + "'";
const shimFor = (home) => path.join(home, '.local', 'share', 'show-me-the-env', TASK_NAME);
async function manage(ctx, verb, file) {
  const [executable, ...args] = commands(ctx.platform, { name: TASK_NAME, file })[verb];
  const r = await run({ executable, args, env: ctx.env, timeoutMs: 60_000 });
  if (r.status !== 'satisfied') throw new UnlockTaskError('the system refused to ' + verb + ' ' + TASK_NAME + ': ' + (r.stderr.text.trim().split('\n').at(-1) || r.error || 'exit ' + r.exit));
}

// Registers it when it is missing or differs; true when something was written.
export async function installUnlock(ctx) {
  if (!ctx.unlockHost && (!isOwnHome(ctx.home) || underTemp(AGENV) || /[\\/]_npx[\\/]/.test(AGENV))) throw new UnlockTaskError('this copy of agenv is a temporary one or acts on another home, so a sign-in could not start it later; install agenv first (references/install.md)');
  if (ctx.platform === 'win32') {
    const host = schedulerOf(ctx);
    const want = wantedTask(ctx);
    if (!host.launcher(ctx.home).current) host.installLauncher(ctx.home);
    if (!taskDifferences(await registered(host), want).length) return false;
    const made = await host.register(TASK_NAME, taskXml(want, host.user).bytes);
    if (!made.ok) throw new UnlockTaskError(made.reason);
    const left = taskDifferences(await registered(host), want);
    if (left.length) throw new UnlockTaskError(TASK_NAME + ' was registered but reads back different: ' + left.join(', '));
    return true;
  }
  // A program started at sign-in has a short PATH, and git and gpg are found on the one this command runs with.
  const shim = shimFor(ctx.home);
  mkdirSync(path.dirname(shim), { recursive: true });
  writeFileSync(shim, '#!/bin/sh\nPATH=' + quote(ctx.env.PATH ?? '') + '\nexport PATH\nexec ' + command(ctx).map(quote).join(' ') + '\n');
  chmodSync(shim, 0o700);
  const file = shim + '.definition';
  writeFileSync(file, definition(ctx.platform, { name: TASK_NAME, shim, restart: true }).bytes);
  try { await manage(ctx, 'register', file); } finally { rmSync(file, { force: true }); }
  return true;
}

export async function removeUnlock(ctx) {
  if (ctx.platform === 'win32') {
    const host = schedulerOf(ctx);
    if (!(await registered(host))) return false;
    const gone = await host.unregister(TASK_NAME);
    if (!gone.ok) throw new UnlockTaskError(gone.reason);
    return true;
  }
  const shim = shimFor(ctx.home);
  try { readFileSync(shim); } catch (e) { if (e.code === 'ENOENT') return false; throw e; }
  await manage(ctx, 'unregister', shim);
  rmSync(shim, { force: true });
  return true;
}
