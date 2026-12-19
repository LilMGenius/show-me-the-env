// agenv doctor: a read-only report on this machine. It inventories the tools the profile names
// (or every known tool with --gaps), names an installer left running after its launcher died,
// checks that required commit signing can sign now, and lists saves still waiting for approval.
import path from 'node:path';
import { existsSync } from 'node:fs';
import { builtinRegistry, inspect } from '../inventory.mjs';
import { agenvOnPath, orphanedInstallers, processTable, signingCapability } from '../diagnostics.mjs';
import { freshPath } from '../lifecycle.mjs';
import { listPending } from '../pending.mjs';
import { isOwnHome } from '../platform/own-user.mjs';
import { EXIT } from '../schema.mjs';
import { run } from '../runtime.mjs';
import { APPLICATION_ROOT, profileRoot } from './context.mjs';

const requiredCLIs = [['gh', 'GitHub'], ['vercel', 'Vercel']];
const includesVercel = (packages) => [...(packages ?? [])].some((pkg) => /^vercel(?:@|$)/.test(pkg));

// Both save and load expose read-only checks. Only load can approve a separate recovery step.
export function providerChecks(platform, profile, scopedLists) {
  const script = path.join(APPLICATION_ROOT, 'scripts', 'provider-login.ps1');
  if (platform !== 'win32' || !existsSync(script)) return {};
  const selected = new Set(profile.tools?.map((t) => t.id));
  const winget = scopedLists ? scopedLists.get('packageLists.wingetPackages') : profile.packageLists?.wingetPackages;
  if ([...(winget ?? [])].some((id) => /^github\.cli$/i.test(id))) selected.add('gh');
  if (includesVercel(scopedLists ? scopedLists.get('npmGlobals') : profile.npmGlobals)) selected.add('vercel');
  const checks = requiredCLIs.filter(([id]) => selected.has(id)).map(([id]) =>
    ['powershell.exe', '-NoProfile', '-File', script, '-Provider', id]);
  return checks.length ? { providerChecks: checks } : {};
}

export async function recoverProviders(checks, ctx, signal) {
  const results = [];
  const executable = path.join(ctx.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  for (const [, ...args] of checks) {
    if (signal?.aborted) break;
    const provider = args.at(-1);
    // The interactive task has 21 minutes to finish, plus the caller's two 30-second probes and process startup.
    const result = await (ctx.run ?? run)({ executable, args: [...args, '-OpenLogin'], env: ctx.env, timeoutMs: 23 * 60_000 });
    const states = {};
    for (const line of result.stdout.text.split(/\r?\n/)) {
      const match = /^(gh|vercel) (caller|ssh|desktop) (signed-in|invalid-session|missing-cli|needs-auth|check-failed|login-failed|unverified|task-failed)$/.exec(line);
      if (match?.[1] === provider) states[match[2]] = match[3];
    }
    const verified = result.status === 'satisfied' && result.exit === 0 && !result.stdout.truncated &&
      (states.ssh ?? states.caller) === 'signed-in' && (!states.desktop || states.desktop === 'signed-in');
    results.push({ provider, ...states, verified });
  }
  return results;
}

// The environment tools are looked up in: a shell opened before an update keeps its old PATH, so a
// version read there shows the old release or none at all. On this user's own home the PATH a new
// terminal gets (on Windows the machine and user values the registry holds) comes first, and the
// inherited folders it lacks follow; elsewhere, or where no such PATH can be read, the inherited one.
export async function toolEnv(m) {
  if (!m.freshPath && !isOwnHome(m.home)) return m.env;
  const fresh = await freshPath({ env: m.env, platform: m.platform, freshPath: m.freshPath }).catch(() => null);
  if (!fresh) return m.env;
  const keys = Object.keys(m.env).filter((k) => k.toUpperCase() === 'PATH');
  const sep = m.platform === 'win32' ? ';' : path.delimiter;
  const norm = (d) => (m.platform === 'win32' ? d.toLowerCase() : d);
  const dirs = [...fresh.split(sep), ...keys.flatMap((k) => String(m.env[k]).split(sep))].filter(Boolean);
  const seen = new Set();
  const env = { ...m.env };
  for (const k of keys) delete env[k];
  env[keys[0] ?? 'PATH'] = dirs.filter((d) => !seen.has(norm(d)) && seen.add(norm(d))).join(sep);
  return env;
}

export async function checkAgentAccounts(ids, m) {
  const select = [...new Set(ids)].filter((id) => id === 'codex' || id === 'claude-code');
  if (!select.length) return [];
  const registry = m.registry ?? (await builtinRegistry());
  const ctx = { env: await toolEnv(m), platform: m.platform, home: m.home };
  const inventory = await inspect({ registry, select, ctx });
  const results = [];
  for (const provider of select) {
    const tool = inventory.tools.find((t) => t.id === provider);
    let status = tool?.installed === false ? 'missing-cli' : 'unverified';
    if (tool?.installed && tool.executable && tool.route?.realPath) {
      const mod = await import('../../adapters/' + provider + '/adapter.mjs');
      const auth = await mod.authStatus(ctx, tool.route.realPath).catch(() => null);
      if (auth?.status === 'satisfied' && auth.authenticated === true) status = 'signed-in';
      else if (auth?.status === 'needs-auth') status = 'needs-auth';
    }
    results.push({ provider, verified: status === 'signed-in', status });
  }
  return results;
}

export async function doctor(values, m) {
  let select = [];
  if (values['data-root'] || m.env.AGENV_DATA_ROOT) {
    const { profile } = profileRoot(values, m.env);
    select = (profile.tools ?? []).map((t) => t.id);
    if (values.readiness && includesVercel(profile.npmGlobals) && !select.includes('vercel')) select.push('vercel');
  }
  const registry = m.registry ?? (await builtinRegistry());
  const env = await toolEnv(m);
  const inventory = await inspect({ registry, select: select.filter((id) => registry.get(id)), gaps: Boolean(values.gaps), ctx: { env, platform: m.platform, home: m.home } });
  const table = await processTable({ platform: m.platform, env: m.env });
  const orphans = table.status === 'satisfied' ? orphanedInstallers(table.processes) : [];
  const git = inventory.tools.find((t) => t.id === 'git')?.route?.realPath ?? (await inspect({ registry, select: ['git'], ctx: { env, platform: m.platform, home: m.home } })).tools[0]?.route?.realPath;
  const gpg = (await inspect({ registry, select: ['gpg'], ctx: { env, platform: m.platform, home: m.home } })).tools[0]?.route?.realPath ?? null;
  const signing = git ? await signingCapability({ git, gpg, env }) : { status: 'unverified', reason: 'git not found' };
  const onPath = await agenvOnPath({ env: m.env, platform: m.platform });
  const pending = listPending(m.stateRoot).map((p) => p.id);
  // --readiness starts the selected agent CLIs to ask them, so it is opt-in: sign-in and sandbox
  // are observed separately, never inferred from an installed or runnable command.
  const readiness = [];
  if (values.readiness) {
    for (const t of inventory.tools.filter((x) => x.installed && x.executable && ['claude-code', 'codex', 'gh', 'vercel'].includes(x.id))) {
      const mod = await import('../../adapters/' + t.id + '/adapter.mjs');
      const ctx = { env, platform: m.platform, home: m.home };
      const auth = await mod.authStatus(ctx, t.route.realPath);
      const sandbox = mod.sandboxReadiness ? await mod.sandboxReadiness(ctx, t.route.realPath) : null;
      readiness.push({ id: t.id, auth, sandbox, inferenceVerified: null });
    }
  }
  const problems = [...inventory.failures.map((f) => f.id + ': ' + f.message), ...onPath.hollow.map((d) => 'PATH names ' + d + ', which holds no agenv program, so the name looks installed and resolves to nothing; remove it from PATH or install agenv (references/install.md)'), ...orphans.map((o) => 'orphaned installer ' + o.name + ' pid ' + o.pid + ' (parent ' + o.parentPid + ' is gone); end it before installing an .msi'), ...(signing.status === 'unavailable' ? ['commit signing is required but cannot sign: ' + signing.reason] : []), ...(table.status !== 'satisfied' ? ['process list unavailable: ' + table.error] : [])];
  const lines = [
    ...(inventory.tools.length ? [] : ['no tools selected: name a profile with --data-root, or pass --gaps to inspect every known tool']),
    ...inventory.tools.map((t) => t.id + ': ' + (!t.installed ? 'not installed' : t.executable === true ? 'runs ' + (t.route.version ?? '') : t.executable === false ? 'installed, not runnable' : 'installed, not run') + (t.ambiguities.length ? ' [' + t.ambiguities.map((a) => a.kind).join(', ') + ']' : '')),
    ...problems,
    ...(onPath.resolves ? [] : ['agenv does not resolve by name on this PATH, so a command or skill that runs agenv --help first reads it as missing; from a checkout run npm link in it (or follow references/install.md) to put an agenv command on PATH']),
    ...(pending.length ? ['saves waiting for approval: ' + pending.join(', ')] : []),
    ...readiness.flatMap((r) => [r.id + ' sign-in: ' + (r.auth.status === 'satisfied' ? 'signed in (' + r.auth.provider + ')' : r.auth.status + (r.auth.recovery ? ', ' + r.auth.recovery : r.auth.reason ? ', ' + r.auth.reason : '')), ...(r.sandbox ? [r.id + ' sandbox: ' + r.sandbox.status + (r.sandbox.reason ? ', ' + r.sandbox.reason : '')] : []), r.id + ' inference: not checked; agenv makes no model request']),
  ];
  for (const [id, name] of requiredCLIs) {
    if (!values.readiness || !select.includes(id)) continue;
    const auth = readiness.find((entry) => entry.id === id)?.auth;
    if (!auth) problems.push(name + ' CLI was selected but could not run');
    else if (auth.status !== 'satisfied') problems.push(name + ' CLI sign-in was not verified');
  }
  const exitCode = problems.length ? EXIT.failure : EXIT.ok;
  return { status: problems.length ? 'failed' : 'satisfied', exitCode, inventory, orphans, signing, pending, readiness, problems, lines };
}
