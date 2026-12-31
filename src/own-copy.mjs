// agenv's own copy of a scoped tool on Linux and macOS (docs/SCOPES.md, "Own copies"). A machine image
// ships copies of its own (measured 2026-12-11 on one: an nvm node first on PATH with /usr/local/bin/node
// pointing at it, a system node 20 at /usr/bin/node, and a vendor codex whose version moved from one boot
// to the next), so agenv load --scope keeps its own beside them at the profile's pins: node on its
// tarball route in <home>/.local/share/agenv/tools/node/v<pin>, and a tool on an npm route whose npm comes
// with node (codex, opencodex, every adapter built on adapters/npm-global.mjs) installed with that node's
// npm into its global prefix, the same folder. A tool counts as present only when that copy reports the
// pin. Every other copy on PATH is read and reported, never changed, moved or removed, and never blocks
// the tool: agenv writes only its own folder, so the refusal to change or shadow another installer's copy
// (preflightRoute in src/lifecycle.mjs) has nothing to guard there. Windows, other routes, tools outside
// the scope and unscoped loads keep src/lifecycle.mjs as it is.
import { existsSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { createRegistry, launchCommand } from './adapters.mjs';
import { declarationFor, lifecycleAdapter, route, versionMatches, versionOf } from './lifecycle.mjs';
import { freshLaunch } from './fresh-launch.mjs';
import { userToolRoot } from './managers.mjs';
import { probe, run } from './runtime.mjs';
import { ScopeError } from './scope.mjs';

// The platforms own copies are kept on; their PATH is split at ':'.
const POSIX = new Set(['linux', 'darwin']);

// The own copy a scoped tool gets on this platform: node for node on its tarball route, the route agenv
// owns; npm for a tool on an npm route whose npm comes with node; null for any other tool or platform.
export function ownKind(adapter, platform) {
  if (!POSIX.has(platform) || !adapter?.lifecycle) return null;
  const d = declarationFor(adapter, 'install', platform);
  if (d.kind !== 'route') return null;
  if (adapter.id === 'node') return d.owner === 'agenv' ? 'node' : null;
  return d.manager === 'npm' && d.managerFrom === 'node' && d.npmPackage ? 'npm' : null;
}

const realOf = (file) => { try { return realpathSync(file); } catch { return file; } };
const sameFile = (a, b) => a === b || realOf(a) === realOf(b);

// The version a copy reports, read as detection reads it, in a disposable home; first goes at the front
// of PATH, so a launcher starting with #!/usr/bin/env node runs on the node beside it.
async function reportedVersion(adapter, file, ctx, first = null) {
  const launch = await launchCommand(file, adapter.versionArgs, ctx);
  if (launch.ambiguity) return null;
  const r = await probe(ctx.env ?? process.env, (env) => (ctx.run ?? run)({ executable: launch.executable, args: launch.args, env: first ? { ...env, PATH: first + ':' + (env.PATH ?? '') } : env, timeoutMs: 15_000 }));
  return r.status === 'satisfied' ? versionOf(adapter, r.stdout.text + '\n' + r.stderr.text) : null;
}

// The adapter a scoped load plans, applies and detects one tool through. Detection reads only the own
// copy, so the vendor's copies neither satisfy nor block it. Install and update are one route: node keeps
// its tarball route (the checked download, the own folder, its bin folder on the login PATH); an npm tool
// runs the own node's npm with --prefix naming that node's folder, since a prefix in .npmrc or the
// environment would send it elsewhere, and with that node's bin folder first on the child's PATH, so its
// install scripts run on that node. Either counts only once the own copy reports the pin.
function ownAdapter(adapter, kind, root, platform) {
  const bin = path.join(root, 'bin');
  const file = path.join(bin, adapter.commands[0]);
  const detect = async (ctx) => {
    const seen = { id: adapter.id, installed: false, executable: false, reachable: null, authenticated: null, inferenceVerified: null, route: null, candidates: [], ambiguities: [] };
    if (!existsSync(file)) return seen;
    const version = await reportedVersion(adapter, file, ctx, bin);
    const copy = { path: file, realPath: realOf(file), manager: 'agenv' };
    return { ...seen, installed: true, executable: version !== null, route: { ...copy, architecture: null, ownership: 'user', version }, candidates: [copy] };
  };
  const apply = async (ctx, { version }, { runSteps, steps }) => {
    const records = await runSteps(steps, ctx);
    const got = (await detect(ctx)).route?.version ?? null;
    if (!versionMatches(got, version)) return { status: 'failed', code: 'version-mismatch', summary: file + ' reports ' + (got ?? 'no version') + ', not ' + version, records };
    return { records, summary: adapter.id + ' ' + got + " is agenv's own copy at " + file };
  };
  const declared = declarationFor(adapter, 'install', platform);
  const own = kind === 'node' ? route({ ...declared, apply }) : route({
    os: ['macos', 'linux'], requires: ['node'], owner: 'agenv', pin: 'exact', permissions: declared.permissions, source: declared.source, orderAfter: declared.orderAfter, npmPackage: declared.npmPackage,
    installRoot: root + ", the global prefix of agenv's own node", integrity: declared.integrity, apply,
    plan: (ctx, { version }) => [{ run: [path.join(bin, 'npm'), 'install', '-g', '--prefix', root, declared.npmPackage + '@' + version], env: { PATH: bin + ':' + ((ctx.env ?? process.env).PATH ?? '') } }],
  });
  const { id, commands, versionArgs, parseVersion, sources, capabilities, surface, exclusive, defaultVersion, operations } = adapter;
  return lifecycleAdapter({ id, commands, versionArgs, parseVersion, detect, sources, capabilities, surface, exclusive, defaultVersion, operations: { ...operations, install: own, update: own } });
}

// The own copies a scope gets on this machine, or null when it gets none (on Windows, or for a scope
// naming no tool on these routes): tools maps each tool to its pin, its own copy's path and the shipped
// adapter that finds the other copies, and registry is the given one with each such tool's adapter
// replaced by its own copy's. A scope naming an npm tool and not node exits 2 here, before anything is
// planned, since that tool is installed with agenv's own node.
export function ownCopies({ scope, profile, registry, ctx }) {
  const kinds = scope.tools.map((id) => [id, ownKind(registry.get(id), ctx.platform)]).filter(([, kind]) => kind);
  if (!kinds.length) return null;
  const npm = kinds.filter(([, kind]) => kind === 'npm').map(([id]) => id);
  if (npm.length && !scope.tools.includes('node')) throw new ScopeError(scope.file + ' names ' + npm.join(', ') + " without node: a scoped npm tool is installed with agenv's own node, so the scope must name node");
  const pin = (id) => (profile.tools ?? []).find((t) => t.id === id)?.version ?? registry.get(id)?.defaultVersion ?? null;
  const root = userToolRoot(ctx, 'node', pin('node'));
  const tools = new Map(kinds.map(([id, kind]) => {
    const adapter = registry.get(id);
    return [id, { id, pin: pin(id), path: path.join(root, 'bin', adapter.commands[0]), adapter, own: ownAdapter(adapter, kind, root, ctx.platform) }];
  }));
  return { tools, registry: createRegistry(registry.ids().map((id) => tools.get(id)?.own ?? registry.get(id))) };
}

// The own node a scope's npmGlobals items are installed into on this machine, as { root, bin }, or null
// when they go where an unscoped load puts them (on Windows, or for a scope naming none). Such an item is
// installed as a scoped npm tool is, by the npm of agenv's own node into that node's global prefix, so a
// scope naming one and not node exits 2 here, before anything is planned. items: the scope's npmGlobals
// items as checkScope (src/scope.mjs) returned them.
export function ownGlobals({ scope, items, profile, registry, ctx }) {
  if (!POSIX.has(ctx.platform) || !items?.size) return null;
  if (!scope.tools.includes('node') || ownKind(registry.get('node'), ctx.platform) !== 'node') throw new ScopeError(scope.file + ' names npmGlobals ' + [...items].join(', ') + " without node: a scoped npm global is installed with agenv's own node, so the scope must name node");
  const root = userToolRoot(ctx, 'node', (profile.tools ?? []).find((t) => t.id === 'node')?.version ?? registry.get('node')?.defaultVersion);
  return { root, bin: path.join(root, 'bin') };
}

// What a load reports of each own copy, by tool id: its pin, the copy's path and the version it reports
// (null while it is missing), and every other copy on PATH with the version it reports, left as found.
// seen holds this load's detection of the own copies, when it has read them already.
export async function readCopies(own, ctx, seen = new Map()) {
  const out = [];
  for (const c of [...own.tools.values()].sort((a, b) => a.id.localeCompare(b.id))) {
    const mine = seen.get(c.id) ?? (await c.own.detect(ctx));
    const found = await c.adapter.detect(ctx).catch(() => null);
    const others = [];
    for (const x of found?.candidates ?? []) {
      if (sameFile(x.path, c.path) || sameFile(x.realPath ?? x.path, c.path)) continue;
      others.push({ path: x.path, version: x.path === found.route?.path ? found.route.version ?? null : await reportedVersion(c.adapter, x.path, ctx) });
    }
    out.push({ id: c.id, pin: c.pin, path: c.path, version: mine?.installed ? mine.route?.version ?? null : null, others });
  }
  return out;
}

// After an approved load, which copy a fresh login launch starts for each own copy. One that is not
// agenv's is a warning naming the copy that wins there; the image's own launchers decide that, so it
// never fails the load.
export async function launchesOf(own, copies, ctx) {
  const out = [];
  for (const c of copies) {
    const { adapter } = own.tools.get(c.id);
    const l = await freshLaunch(ctx, adapter.commands[0], adapter.versionArgs).catch((e) => ({ status: 'failed', reason: e.message }));
    const launch = l.status === 'satisfied' ? { path: l.selected, version: versionOf(adapter, l.versionText), own: sameFile(l.selected, c.path) } : { path: null, version: null, own: false };
    const warning = launch.own ? null : launch.path ? 'a fresh login shell starts ' + c.id + ' ' + (launch.version ?? 'of unknown version') + ' from ' + launch.path + ", not agenv's own copy at " + c.path : (l.reason ?? 'a fresh login shell does not start ' + adapter.commands[0]) + "; agenv's own copy is at " + c.path;
    out.push({ ...c, launch, ...(warning ? { warning } : {}) });
  }
  return out;
}
