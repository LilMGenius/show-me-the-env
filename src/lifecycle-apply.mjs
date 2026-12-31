// Carrying out an operation src/lifecycle.mjs planned: its steps run through src/runtime.mjs, a batch shim
// under Node through launchCommand instead of through cmd.exe, and the postcondition is read from a fresh
// launch (src/fresh-launch.mjs) or a fresh detection before anything counts as changed.
import { copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { launchCommand, whichAll } from './adapters.mjs';
import { download } from './download.mjs';
import { freshLaunch, freshWhich } from './fresh-launch.mjs';
import { LifecycleError, preflight, toolState, versionMatches, versionOf } from './lifecycle.mjs';
import { npmScriptFlags } from './npm-install.mjs';
import { isOwnHome, underTemp } from './platform/own-user.mjs';
import { run } from './runtime.mjs';

const PRIVILEGE = /access is denied|permission denied|requires elevation|administrator|are you root|a password is required|0x80070005|EACCES|EPERM/i;

// The command's file and the PATH its child needs: a command found only by a fresh launch runs
// with its own folder first on PATH, so a script that starts with #!/usr/bin/env node finds the
// Node beside it.
async function resolveCommand(command, ctx) {
  if (path.isAbsolute(command)) return { file: command, fresh: false };
  const found = await whichAll(command, { env: ctx.env ?? process.env, platform: ctx.platform });
  if (found.length) return { file: found[0], fresh: false };
  // A fresh launch reads this user's own PATH, so it is asked only for a run acting on this user's
  // home; a run on another home (a test's disposable one) would otherwise start the person's real
  // tool (reported by adapter_ecosystem: a fixture's codex step ran the founder's codex.exe).
  if (!ctx.freshWhich && !isOwnHome(ctx.home)) throw new LifecycleError('command-missing', command + ' is not on PATH');
  const fresh = await freshWhich(command, ctx).catch(() => null);
  if (!fresh) throw new LifecycleError('command-missing', command + ' is not on PATH, here or in a fresh launch');
  return { file: fresh, fresh: true };
}

function childEnv(ctx, resolved, extra = {}) {
  const env = { ...(ctx.env ?? process.env), ...extra };
  if (!resolved?.fresh) return env;
  const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
  env[key] = path.dirname(resolved.file) + path.delimiter + (env[key] ?? '');
  return env;
}

const SHELLS = {
  sh: (file) => ['/bin/sh', [file]],
  bash: (file) => ['/bin/bash', [file]],
  powershell: (file) => [path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file]],
};

const fill = (args, vars) => args.map((a) => a.replace(/\{([a-z]+)\}/g, (m, k) => (k in vars ? vars[k] : m)));

// Where a fetch or script step keeps what it downloads, under its sha256 (src/download.mjs).
export const downloadCache = (ctx) => ctx.cacheDir ?? path.join(os.tmpdir(), 'agenv-downloads');

async function addToPath(dir, ctx) {
  if (ctx.addToPath) return ctx.addToPath(dir);
  // A folder under the temp directory never belongs on a person's PATH; reaching here with one
  // means a test or a staging run forgot to stub PATH, and writing it would outlive the run.
  if (underTemp(dir)) throw new LifecycleError('temp-path', 'refusing to put ' + dir + ' on PATH: it is inside the temp directory');
  if (ctx.platform === 'win32') {
    // The Windows user PATH is one registry value for the user this process runs as, so a run
    // acting on another home (a test's disposable home) never writes it.
    if (!isOwnHome(ctx.home)) throw new LifecycleError('foreign-home', 'refusing to change the user PATH for a run acting on another home: ' + ctx.home);
    const { planPath, readPath, writePath } = ctx.windowsPath ?? (await import('./platform/windows-path.mjs'));
    const p = planPath({ current: readPath().user.value, entries: [dir] });
    if (p.changed) writePath('User', p.value);
    return { changed: p.changed };
  }
  const { applyPlan, planPosixPath } = await import('./platform/posix-path.mjs');
  const p = planPosixPath({ platform: ctx.platform, home: ctx.home, dir, shell: (ctx.env ?? process.env).SHELL });
  if (p.status === 'failed') throw new LifecycleError('path-failed', p.failures.map((f) => f.reason).join('; '));
  return p.actions.length ? applyPlan(p) : { changed: false };
}

// ctx.run stands in for src/runtime.mjs run, as ctx.fetchImpl and ctx.freshLaunch stand in for theirs, so
// a test can play the programs of another platform's machine.
export async function runSteps(steps, ctx, { timeoutMs = 900_000 } = {}) {
  const records = [];
  const vars = {};
  for (const s of steps) {
    if (s.fetch) {
      const got = await download({ url: s.fetch.url, sha256: s.fetch.sha256, cacheDir: downloadCache(ctx), fetchImpl: ctx.fetchImpl });
      if (s.fetch.to) { mkdirSync(path.dirname(s.fetch.to), { recursive: true }); copyFileSync(got.path, s.fetch.to); }
      vars[s.fetch.as ?? 'file'] = s.fetch.to ?? got.path;
      records.push({ fetched: s.fetch.url, sha256: got.sha256, ...(s.fetch.to ? { to: s.fetch.to } : {}) });
      continue;
    }
    if (s.mkdir) { const dir = s.mkdir.path ?? s.mkdir; mkdirSync(dir, { recursive: true }); records.push({ mkdir: dir }); continue; }
    if (s.write) {
      mkdirSync(path.dirname(s.write.path), { recursive: true });
      writeFileSync(s.write.path, s.write.text, s.write.mode ? { mode: s.write.mode } : undefined);
      records.push({ write: s.write.path });
      continue;
    }
    if (s.remove) { rmSync(s.remove.path, { recursive: true, force: true, maxRetries: 3 }); records.push({ remove: s.remove.path }); continue; }
    if (s.pathAdd) { records.push({ pathAdd: s.pathAdd, ...(await addToPath(s.pathAdd, ctx)) }); continue; }
    let exe;
    let args;
    let resolved = null;
    if (s.run) {
      resolved = await resolveCommand(s.run[0], ctx);
      const argv = fill(s.run.slice(1), vars);
      if (path.basename(s.run[0]) === 'npm' && argv[0] === 'install' && argv.includes('-g')) {
        const manager = await runArgv([resolved.file, '--version'], ctx, { env: s.env, timeoutMs: 60_000 });
        argv.push(...npmScriptFlags(manager.stdout.text));
      }
      const launch = await launchCommand(resolved.file, argv, ctx);
      if (launch.ambiguity) throw new LifecycleError('batch-shim', launch.ambiguity.detail);
      ({ executable: exe, args } = launch);
    } else if (s.script) {
      const got = await download({ url: s.script.url, sha256: s.script.sha256, cacheDir: downloadCache(ctx), fetchImpl: ctx.fetchImpl });
      // PowerShell refuses -File on a name without .ps1, so the verified bytes get the shell's extension.
      const named = got.path + (s.script.shell === 'powershell' ? '.ps1' : '.sh');
      if (!existsSync(named)) copyFileSync(got.path, named);
      [exe, args] = SHELLS[s.script.shell](named);
      args = [...args, ...(s.script.args ?? [])];
    } else throw new LifecycleError('bad-step', 'unknown step ' + JSON.stringify(s));
    const r = await (ctx.run ?? run)({ executable: exe, args, env: childEnv(ctx, resolved, s.env ?? {}), timeoutMs: s.timeoutMs ?? timeoutMs, cwd: ctx.cwd });
    records.push({ executable: exe, args, exit: r.exit, status: r.status, error: r.error, stdout: r.stdout.sha256, stderr: r.stderr.sha256 });
    if (r.status !== 'satisfied' && !s.allowFailure) {
      const tail = (r.stderr.text || r.stdout.text).slice(-400);
      const code = PRIVILEGE.test(tail) ? 'privilege-denied' : 'step-failed';
      throw Object.assign(new LifecycleError(code, path.basename(exe) + ' exited ' + (r.exit ?? r.error) + (code === 'privilege-denied' ? ' without the rights it needs' : '') + ': ' + tail.trim()), { records });
    }
  }
  return records;
}

// Runs one argument array the way a run step does and returns the runtime's record, for routes
// whose apply() reads a command's output before deciding the next step.
export async function runArgv(argv, ctx, { timeoutMs = 600_000, env = {} } = {}) {
  const resolved = await resolveCommand(argv[0], ctx);
  const launch = await launchCommand(resolved.file, argv.slice(1), ctx);
  if (launch.ambiguity) throw new LifecycleError('batch-shim', launch.ambiguity.detail);
  return (ctx.run ?? run)({ executable: launch.executable, args: launch.args, env: childEnv(ctx, resolved, env), timeoutMs, cwd: ctx.cwd });
}

// Carries one operation out, then checks its postcondition: after install, update or repair a
// fresh launch must start the command at the pinned version; after uninstall detection must no
// longer find it.
export async function applyOperation(adapter, operation, ctx, inputs = {}, { observation = null } = {}) {
  const ready = await preflight(adapter, operation, ctx, inputs, observation ?? (await adapter.detect(ctx)));
  if (ready.status === 'blocked') return { status: ready.blocked.status, code: ready.blocked.code, summary: ready.blocked.reason, records: [] };
  const r = ready.route;
  if (r.apply || r.verify) return applyVerified(adapter, operation, ctx, inputs, ready);
  let records;
  try { records = await runSteps(ready.steps, ctx); }
  catch (e) { return { status: 'failed', code: e.code, summary: (e.code ? e.code + ': ' : '') + e.message, records: e.records ?? [] }; }
  if (operation === 'uninstall') {
    const after = await adapter.detect(ctx);
    return after.installed === false ? { status: 'changed', summary: adapter.id + ' is no longer found', records } : { status: 'failed', code: 'still-installed', summary: 'uninstall ran but ' + adapter.id + ' is still found', records };
  }
  if (!['install', 'update', 'repair'].includes(operation)) return { status: 'changed', summary: operation + ' done', records };
  const launch = await freshLaunch(ctx, adapter.commands[0], adapter.versionArgs);
  if (launch.status !== 'satisfied') return { status: 'failed', code: launch.status === 'unverified' ? 'launch-unverified' : 'launch-failed', summary: operation + ' ran, but ' + launch.reason, records, launch };
  const version = versionOf(adapter, launch.versionText);
  if (inputs.version && !versionMatches(version, inputs.version)) return { status: 'failed', code: 'version-mismatch', summary: 'a fresh launch starts ' + adapter.id + ' ' + (version ?? 'of unknown version') + ' from ' + launch.selected + ', not ' + inputs.version, records, launch };
  return { status: 'changed', summary: adapter.id + ' ' + version + ' starts from a fresh launch at ' + launch.selected, records, launch: { ...launch, version } };
}

// A route with its own apply or verify: the apply's own non-changed outcome (satisfied, conflict,
// failed) is the result as it stands; otherwise the postcondition is read from a fresh detection.
async function applyVerified(adapter, operation, ctx, inputs, ready) {
  const r = ready.route;
  let records = [];
  let outcome = null;
  try {
    if (r.apply) ({ records = [], ...outcome } = (await r.apply(ctx, inputs, { runSteps, runArgv, steps: ready.steps })) ?? {});
    else records = await runSteps(ready.steps, ctx);
  } catch (e) {
    return { status: 'failed', code: e.code, summary: (e.code ? e.code + ': ' : '') + e.message, records: e.records ?? [] };
  }
  if (outcome?.status && outcome.status !== 'changed') return { records, ...outcome };
  const after = await adapter.detect(ctx);
  const ok = r.verify ? (await r.verify(after, inputs, ctx)) === true : operation === 'uninstall' ? after.installed === false : true;
  if (!ok) return { status: 'failed', code: 'postcondition', summary: operation + ' ran but a fresh detection does not show its postcondition', records, after };
  // A verify that read a fresh launch records it on after.launch, so the summary names what started.
  const launchedAt = after.launch?.selected ? adapter.id + ' ' + (after.launch.version ?? '') + (after.launch.foundOnly ? ' is found by a fresh launch at ' : ' starts from a fresh launch at ') + after.launch.selected : null;
  return { status: 'changed', summary: outcome?.summary ?? launchedAt ?? operation + ' verified by a fresh detection', records, after, ...(outcome?.detail ? { detail: outcome.detail } : {}) };
}

// The executor's view of one adapter bound to a context.
export function executorAdapter(adapter, ctx) {
  return {
    idempotent: Object.fromEntries(Object.entries(adapter.operations).map(([k, v]) => [k, v.every((d) => d.idempotent === true)])),
    async observe(keys) {
      const state = toolState(await adapter.detect(ctx));
      // A settings key is judged by the configure route at plan time (satisfied), so only the
      // package carries the detected state.
      return Object.fromEntries(keys.map((k) => [k, k.startsWith('config:') ? null : state]));
    },
    async apply(action) {
      const out = await applyOperation(adapter, action.operation, ctx, action.inputs);
      const evidence = out.records?.filter((r) => r.executable).map((r) => ({ kind: 'command', summary: r.executable + ' ' + r.args.join(' ') + ' -> ' + (r.exit ?? r.error) })) ?? [];
      // The cause code leads the summary, so a report says why (launch-failed, privilege-denied)
      // without parsing prose.
      const summary = (out.status !== 'changed' && out.code && !String(out.summary).startsWith(out.code) ? out.code + ': ' : '') + out.summary;
      return { status: out.status, summary, evidence, observations: { installed: out.status === 'changed' ? true : null, executable: out.launch?.status === 'satisfied' ? true : null }, changedResources: out.status === 'changed' ? action.resourceKeys : [] };
    },
  };
}
