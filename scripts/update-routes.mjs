#!/usr/bin/env node
// For scripts/maintain.ps1: which update route reaches each tool the profile pins, read from the tool
// adapters, and the folder each adapter's winget package installs into. An adapter declares its update
// routes per OS, and a route changes only a copy its own installer put there (the owner check preflight
// in src/lifecycle.mjs makes before any update), so the answer depends on who owns the copy detection
// finds here. Each pinned tool gets one route:
//   winget   a winget package, which the Winget scope upgrades, or installs over a copy winget does not track
//   npm      a global npm package, which the Npm scope keeps current
//   plugin   a Codex plugin, which the Plugins scope refreshes from its marketplace
//   command  a manager that updates in place to the version it offers (Homebrew, apt, snap); the Tools scope runs it
//   covered  a tool the caller updates in a scope of its own (--covered)
//   self     the adapter names another owner of the update, such as an app that updates itself
//   absent   not installed here; agenv load installs it at its pin
//   none     nothing here reaches the copy; reason says why, and maintain.ps1 reports it as a failure
// Detection only reads: it lists PATH and runs each tool's version query (src/adapters.mjs).
import { readFileSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { declarationFor, osOf } from '../src/lifecycle.mjs';
import { toolOwnedPackages } from '../src/profiles/lists.mjs';

// The folder an installer owns for a copy: the first folder below a Windows install base (Program Files,
// the per-user Programs folder, one MSIX package under WindowsApps), else the copy's own folder. A copy
// under the Windows folder belongs to the OS, which no package replaces, so it has none.
export function installRoot(realPath, { env = process.env, platform = process.platform } = {}) {
  if (!realPath) return null;
  const p = platform === 'win32' ? path.win32 : path.posix;
  const full = p.resolve(realPath);
  if (platform !== 'win32') return p.dirname(full);
  const below = (base) => {
    if (!base) return null;
    const rel = p.relative(p.resolve(base), full);
    return rel && !rel.startsWith('..') && !p.isAbsolute(rel) ? rel.split(p.sep) : null;
  };
  if (below(env.SystemRoot ?? env.windir)) return null;
  for (const base of [env.ProgramFiles, env['ProgramFiles(x86)'], env.ProgramW6432, env.LOCALAPPDATA && p.join(env.LOCALAPPDATA, 'Programs')]) {
    const parts = below(base);
    if (!parts) continue;
    if (parts[0].toLowerCase() === 'windowsapps') return parts.length > 1 ? p.join(base, parts[0], parts[1]) : null;
    return p.join(base, parts[0]);
  }
  return p.dirname(full);
}

// The winget package a route installs, read from the argument array its plan builds (src/managers.mjs).
function wingetPackage(decl, ctx, version) {
  let steps;
  try { steps = decl.plan(ctx, { version: version ?? '0.0.0' }); } catch { return null; }
  for (const argv of steps.map((s) => s.run ?? [])) {
    if (argv[0] !== 'winget' || !argv.includes('--id')) continue;
    const at = (flag) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : null);
    return { package: at('--id'), source: at('--source') ?? 'winget' };
  }
  return null;
}

const plural = (n, one, many) => (n === 1 ? one : many);

// The route that reaches one detected copy, or why none does.
export function classify(adapter, observation, ctx) {
  if (!adapter?.lifecycle) return { route: 'none', reason: adapter ? 'agenv only detects it; its adapter declares no update' : 'agenv has no adapter for it' };
  if (!observation?.installed) return { route: 'absent', reason: 'not installed here; agenv load installs it at its pin' };
  const where = osOf(ctx.platform);
  const owner = observation.route?.manager ?? null;
  const routes = (adapter.operations.update ?? []).filter((d) => d.supported && d.kind === 'route' && d.os.includes(where));
  if (!routes.length) {
    const d = declarationFor(adapter, 'update', ctx.platform);
    if (d.kind === 'not-applicable') return { route: 'self', reason: d.reason };
    return { route: 'none', reason: d.instruction ? 'only a person updates it: ' + d.instruction : d.reason };
  }
  const match = routes.find((d) => !d.owner || d.owner === owner);
  if (!match) {
    const owners = [...new Set(routes.map((d) => d.owner))];
    return { route: 'none', reason: (owner ?? 'an installer agenv does not recognise') + ' owns this copy, and the ' + adapter.id + ' update ' + plural(routes.length, 'route', 'routes') + ' on ' + where + ' ' + plural(routes.length, 'changes', 'change') + ' only a copy ' + owners.join(' or ') + ' installed' };
  }
  const pkg = wingetPackage(match, ctx, observation.route?.version);
  if (pkg) return { route: 'winget', ...pkg };
  if (match.manager === 'npm' && owner === 'npm') return { route: 'npm' };
  // The standalone installer's copy updates itself into a new version folder.
  if (match.owner === 'standalone') return { route: 'command', steps: [{ run: [observation.route?.path ?? observation.route?.realPath ?? adapter.commands[0], 'update'], env: null }] };
  if (owner === 'codex-plugin') return { route: 'plugin' };
  if (match.pin === 'prefix') {
    let steps;
    try { steps = match.plan(ctx, { version: observation.route?.version ?? null }); } catch (e) { return { route: 'none', reason: 'its ' + (match.manager ?? 'update') + ' route cannot plan here: ' + e.message }; }
    if (steps.length && steps.every((s) => Array.isArray(s.run))) return { route: 'command', steps: steps.map((s) => ({ run: s.run, env: s.env ?? null })) };
  }
  return { route: 'none', reason: 'its ' + (match.name ?? match.manager ?? match.owner ?? 'update') + ' route installs a version agenv names (' + match.pin + ' pin), and agenv reads no newer version of ' + adapter.id + ' to name' };
}

// Every winget package an adapter's install and update routes name on this OS.
function wingetPackagesOf(adapter, ctx) {
  const where = osOf(ctx.platform);
  const found = new Map();
  for (const op of ['update', 'install']) {
    for (const d of adapter.operations?.[op] ?? []) {
      if (!d.supported || d.kind !== 'route' || !d.os.includes(where)) continue;
      const pkg = wingetPackage(d, ctx);
      if (pkg) found.set(pkg.package.toLowerCase(), pkg);
    }
  }
  return [...found.values()];
}

// Every row carries every key, null where it does not apply, so a strict reader needs no guard.
const EMPTY = Object.freeze({ package: null, source: null, root: null, steps: null, reason: null });

export async function updateRoutes({ registry, profile, ctx, covered = [] }) {
  const seen = new Map();
  const failures = [];
  const detect = async (adapter) => {
    if (!seen.has(adapter.id)) {
      seen.set(adapter.id, await adapter.detect(ctx).catch((e) => { failures.push({ id: adapter.id, message: 'detection failed: ' + (e.message ?? String(e)) }); return null; }));
    }
    return seen.get(adapter.id);
  };
  const tools = [];
  for (const { id, version: pin } of profile.tools ?? []) {
    const adapter = registry.get(id);
    const observation = adapter ? await detect(adapter) : null;
    const failed = failures.find((f) => f.id === id);
    const copy = { id, pin: pin ?? null, version: observation?.route?.version ?? null, path: observation?.route?.realPath ?? null, owner: observation?.route?.manager ?? null };
    const decided = covered.includes(id) ? { route: 'covered' } : failed ? { route: 'none', reason: failed.message } : classify(adapter, observation, ctx);
    tools.push({ ...copy, ...EMPTY, ...decided, ...(decided.route === 'winget' ? { root: installRoot(copy.path, ctx) } : {}) });
  }
  const packages = [];
  for (const id of registry.ids()) {
    const adapter = registry.get(id);
    if (!adapter.lifecycle) continue;
    const pkgs = wingetPackagesOf(adapter, ctx);
    if (!pkgs.length) continue;
    const observation = await detect(adapter);
    if (!observation?.installed) continue;
    for (const pkg of pkgs) packages.push({ ...pkg, adapter: id, version: observation.route?.version ?? null, root: installRoot(observation.route?.realPath, ctx) });
  }
  const npmPackages = [...toolOwnedPackages(profile, registry, ctx)].map(([packageName, tool]) => ({ package: packageName, tool }));
  return { platform: ctx.platform, tools, packages, npmPackages, failures };
}

async function main(argv) {
  const { values } = parseArgs({ args: argv, options: { 'data-root': { type: 'string' }, covered: { type: 'string', multiple: true } }, strict: true });
  if (!values['data-root']) throw Object.assign(new Error('update-routes.mjs needs --data-root <profile checkout>'), { exitCode: 2 });
  const profile = JSON.parse(readFileSync(path.join(values['data-root'], 'manifest.json'), 'utf8').replace(/^\uFEFF/, ''));
  const { builtinRegistry } = await import('../src/inventory.mjs');
  const registry = await builtinRegistry();
  const ctx = { env: process.env, platform: process.platform, arch: process.arch, home: os.homedir() };
  return updateRoutes({ registry, profile, ctx, covered: values.covered ?? [] });
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (out) => process.stdout.write(JSON.stringify(out) + '\n'),
    (e) => { process.stderr.write('update-routes.mjs: ' + (e.message ?? String(e)) + '\n'); process.exitCode = e.exitCode ?? 1; },
  );
}
