import { existsSync } from 'node:fs';
import path from 'node:path';
import { builtinRegistry, inspect, toolEnv } from '../inventory.mjs';
import { APPLICATION_ROOT } from '../roots.mjs';
import { run } from '../runtime.mjs';

export const requiredCLIs = [['gh', 'GitHub'], ['vercel', 'Vercel']];
export const includesVercel = (packages) => [...(packages ?? [])].some((pkg) => /^vercel(?:@|$)/.test(pkg));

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
