// What an adapter declares and which route an operation takes. An adapter declares, per operation, the
// official route it runs on each OS or an unsupported entry naming the source that says why; nothing
// here guesses a command. Planning is pure and returns argument arrays, never a shell string. A
// preflight then explains every blocker before anything changes: the route's manager missing from PATH,
// a version the manager cannot pin, or an existing copy owned by another installer, which agenv never
// overwrites or duplicates. src/lifecycle-apply.mjs carries the planned steps out.
import path from 'node:path';
import { OPERATIONS, defineAdapter, whichAll } from './adapters.mjs';
import { digest } from './canonical.mjs';

export const OS_OF = Object.freeze({ win32: 'windows', darwin: 'macos', linux: 'linux' });
export const osOf = (platform) => OS_OF[platform] ?? platform;
const PIN_MODES = ['exact', 'prefix', 'table'];

export class LifecycleError extends Error {
  // status is the result a preflight reports for this error (failed unless the route says
  // otherwise, e.g. unsupported for a version it carries no digest for).
  constructor(code, message, detail, status = 'failed') {
    super(message);
    this.code = code;
    this.detail = detail;
    this.status = status;
  }
}

// One official route for one operation on the OSes it names.
//   plan(ctx, inputs)     the steps: { run: [command, ...args] }, { fetch: { url, sha256, as } },
//                         { script: { url, sha256, shell, args } } or { pathAdd: dir }
//   manager               the command the route needs on PATH, checked before anything runs
//   managerHint           how a person gets that manager, shown when it is missing
//   owner                 the classifyManager id an existing copy must have for agenv to touch it
//   pin                   exact: the manager installs the named version; prefix: it installs what
//                         it offers, which available() reports and the pin must prefix; table: the
//                         route carries a digest per version and refuses any other
//   requires              adapter ids that must be installed first
//   installRoot, integrity  where the bytes land and how they are verified, for the report
//   apply(ctx, inputs, helpers)  for an operation whose later steps depend on what earlier ones
//                         observed (a service start that first reads who holds its port); returns
//                         { status, summary, detail, records } and replaces runSteps
//   verify(after, inputs, ctx)  the postcondition read from a fresh detection, used instead of a
//                         fresh launch for tools agenv keeps off PATH (an owned versioned install)
//   absentReason          why the OSes the route omits have none, when that gap is agenv's
//   managerFrom           the adapter in requires that brings the manager (node brings npm): a
//                         manager missing now is then not a blocker, since it arrives first
//   satisfied(observation, inputs)  configure only: whether the machine already holds these
//                         settings, so load plans the action only when it would change something
//   offers(ctx, version)  whether this route can install that exact version; a route that cannot is
//                         skipped for the next route on the same OS (a vendor's versioned archive
//                         after a package manager that has moved on)
//   name                  how the plan names the route when it reports what it tried
//   orderAfter            adapter ids this route runs after when the same load installs or updates
//                         them; unlike requires, it never adds them to a load. A configure route may give
//                         (inputs) => ids, since its settings say which tools it calls
//   npmPackage            the package an npm route installs, which a scoped load on Linux and macOS
//                         installs with agenv's own node instead (src/own-copy.mjs)
export function route({ os: oses, plan, permissions = [], requires = [], source, idempotent = false, manager = null, managerHint = null, managerFrom = null, satisfied = null, offers = null, name = null, owner = null, pin = 'exact', available = null, installRoot = null, integrity = null, apply = null, verify = null, absentReason = null, orderAfter = [], npmPackage = null }) {
  if (!Array.isArray(oses) || !oses.length) throw new Error('a route names the OSes it applies to');
  if (typeof plan !== 'function') throw new Error('a route needs plan()');
  if (!source) throw new Error('a route cites its official source');
  if (!PIN_MODES.includes(pin)) throw new Error('pin is one of ' + PIN_MODES.join(', '));
  if (pin === 'prefix' && typeof available !== 'function') throw new Error('a prefix-pinned route reports the version its manager offers through available()');
  if (managerFrom && !requires.includes(managerFrom)) throw new Error('managerFrom must name an adapter the route requires');
  return Object.freeze({ supported: true, kind: 'route', os: [...oses], plan, permissions: [...permissions], requires: [...requires], source, idempotent, manager, managerHint, managerFrom, satisfied, offers, name, owner, pin, available, installRoot, integrity, apply, verify, absentReason, orderAfter: typeof orderAfter === 'function' ? orderAfter : [...orderAfter], npmPackage });
}

// os narrows the entry to the OSes it explains, so one operation can give each platform its own
// reason; without it the entry covers every OS no route names.
export function unsupported(reason, source, { os: oses = null } = {}) {
  if (!reason || !source) throw new Error('an unsupported operation names its reason and source');
  return Object.freeze({ supported: false, kind: 'unsupported', reason, source, ...(oses ? { os: [...oses] } : {}) });
}

// Another owner carries the operation (settings restored by load, an app that updates itself).
export function notApplicable(reason, source) {
  if (!reason || !source) throw new Error('a not-applicable operation names its reason and source');
  return Object.freeze({ supported: false, kind: 'not-applicable', reason, source });
}

// A step only a person can take (an interactive app installer, a reboot): planned
// as needs-consent with the instruction, never run by agenv.
export function userAction({ os: oses = ['windows', 'macos', 'linux'], instruction, source }) {
  if (!instruction || !source) throw new Error('a user action names its instruction and source');
  return Object.freeze({ supported: true, kind: 'user-action', userConsent: true, os: [...oses], instruction, source, permissions: [], requires: [], plan: () => [] });
}

// Authentication is the person's own step with the provider; the adapter says how to start it and
// never stores or copies a credential.
export function userAuth({ instruction, source, probe = null }) {
  return Object.freeze({ supported: true, kind: 'user-auth', userAction: true, os: ['windows', 'macos', 'linux'], instruction, source, probe, permissions: [], requires: [], plan: () => [] });
}

const asList = (decl) => (Array.isArray(decl) ? decl : [decl]);

// satisfies(version, pin) says whether an installed version meets a profile's pin, for a tool whose installer takes no
// version (WSL); every other tool matches its pin.
// packages names the packages that are this same program, by manager (npm, winget), whichever route agenv takes; an npm
// route's own package joins by itself. An edition made to run beside it (a preview, another major version) is not one.
// suppliedBy names the ones that bring this program inside a larger one. src/package-owners.mjs reads both.
export function lifecycleAdapter({ packages = {}, suppliedBy = {}, id, detect, commands, versionArgs = ['--version'], parseVersion = null, operations, sources, capabilities = [], surface = 'cli', exclusive = [], defaultVersion = null, satisfies = versionMatches }) {
  for (const op of OPERATIONS) if (op !== 'detect' && !operations[op]) throw new Error(id + ' leaves ' + op + ' undeclared; declare a route or unsupported');
  for (const op of Object.keys(operations)) if (!OPERATIONS.includes(op) || op === 'detect') throw new Error(id + ' declares unknown operation ' + op);
  if (!Array.isArray(commands) || !commands.length) throw new Error(id + ' names no command a fresh launch must find');
  const ops = Object.fromEntries(Object.entries(operations).map(([k, v]) => [k, Object.freeze(asList(v))]));
  const base = defineAdapter({ id, detect, capabilities });
  const npm = Object.values(ops).flat().map((d) => d.npmPackage).filter(Boolean);
  return Object.freeze({ ...base, packages: { winget: packages.winget ?? [], npm: [...new Set([...(packages.npm ?? []), ...npm])] }, suppliedBy, lifecycle: true, commands: [...commands], versionArgs: [...versionArgs], parseVersion, surface, sources: [...sources], operations: Object.freeze(ops), exclusive: [...exclusive], defaultVersion, satisfies });
}

// The declaration that applies on this OS: the first route naming it, else the reason none does.
export function declarationFor(adapter, operation, platform) {
  const where = osOf(platform);
  const list = adapter.operations[operation];
  if (!list) return { supported: false, reason: 'operation ' + operation + ' is not declared', source: null };
  const hit = list.find((d) => d.supported && d.os.includes(where));
  if (hit) return hit;
  const declined = list.find((d) => !d.supported && d.os?.includes(where)) ?? list.find((d) => !d.supported && !d.os);
  if (declined) return declined;
  const explained = list.find((d) => d.absentReason);
  return { supported: false, kind: 'unsupported', reason: explained?.absentReason ?? adapter.id + ' ' + operation + ' has no official route on ' + where, source: list[0]?.source ?? null };
}

// A pin matches a version it equals or prefixes at a component boundary: 2.47 matches 2.47.1.
export function versionMatches(version, pin) {
  if (!version || !pin) return false;
  return version === pin || version.startsWith(pin + '.') || version.startsWith(pin + '-');
}

// Whether dotted numeric version a is newer than b, field by field; a version with any other field never counts as newer.
export function newerVersion(a, b) {
  const x = String(a).split('.'), y = String(b).split('.');
  if (![...x, ...y].every((f) => /^\d+$/.test(f))) return false;
  for (let i = 0; i < Math.max(x.length, y.length); i++) { const d = Number(x[i] ?? 0) - Number(y[i] ?? 0); if (d) return d > 0; }
  return false;
}

// What an operation would do on this platform, without doing it or reading anything.
export function planOperation(adapter, operation, ctx, inputs = {}, chosen = null) {
  const decl = chosen ?? declarationFor(adapter, operation, ctx.platform);
  if (!decl.supported) return { status: decl.kind === 'not-applicable' ? 'not-applicable' : 'unsupported', reason: decl.reason, source: decl.source };
  if (decl.userAction) return { status: 'needs-auth', reason: decl.instruction, source: decl.source, steps: [] };
  if (decl.userConsent) return { status: 'needs-consent', reason: decl.instruction, source: decl.source, steps: [] };
  const steps = decl.plan(ctx, inputs);
  for (const s of steps) {
    if (s.run && (!Array.isArray(s.run) || !s.run.length || s.run.some((a) => typeof a !== 'string'))) throw new LifecycleError('bad-step', adapter.id + ' produced a run step that is not an argument array');
    if ((s.script || s.fetch) && !/^[0-9a-f]{64}$/.test((s.script ?? s.fetch).sha256 ?? '')) throw new LifecycleError('missing-digest', adapter.id + ' would fetch bytes without their sha256');
    // A file the route writes or removes stays inside the root this adapter owns.
    for (const target of [s.write?.path, s.remove?.path, s.fetch?.to].filter(Boolean)) {
      if (!ctx.installRoot || !inside(ctx.installRoot, target)) throw new LifecycleError('outside-owned-root', adapter.id + ' would write or remove ' + target + ' outside its owned root');
    }
  }
  return { status: 'planned', route: decl, steps, permissions: decl.permissions, requires: decl.requires, source: decl.source };
}

function inside(root, p) {
  const rel = path.relative(path.resolve(root), path.resolve(p));
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

const blocked = (status, code, reason, source = null, extra = {}) => ({ status: 'blocked', blocked: { status, code, reason }, source, ...extra });

// Everything that would stop the operation, read before anything changes. observation is the
// adapter's detection on this machine.
// Exact pins (the founder ruling of 2026-11-04): every route on this OS that can say whether it
// offers the exact version is asked in order, and the first that does is used; when none does, the
// tool is blocked, naming the version and every route tried. Nothing installs a nearby version.
export async function preflight(adapter, operation, ctx, inputs = {}, observation = null) {
  const where = osOf(ctx.platform);
  const routes = (adapter.operations[operation] ?? []).filter((d) => d.supported && d.kind === 'route' && d.os.includes(where));
  // An installed copy is changed by the route of the installer that owns it, whichever route comes first.
  const owned = observation?.installed && ['update', 'repair'].includes(operation) ? routes.find((d) => d.owner && d.owner === observation.route?.manager) ?? null : null;
  if (!inputs.version || !['install', 'update'].includes(operation) || !routes.some((d) => d.offers)) return preflightRoute(adapter, operation, ctx, inputs, observation, owned);
  const tried = [];
  const unread = [];
  for (const d of routes) {
    if (d.offers) {
      // A route whose offers check could not answer (a manager that timed out or failed) is not a
      // route that lacks the version: it is tried and named with the cause.
      let ok = false;
      try { ok = await d.offers(ctx, inputs.version); } catch (e) { unread.push((d.name ?? d.manager ?? 'route') + ': ' + (e.message ?? String(e))); }
      if (!ok) { tried.push(d.name ?? d.manager ?? 'route'); continue; }
    }
    const ready = await preflightRoute(adapter, operation, ctx, inputs, observation, d);
    if (ready.status === 'blocked' && ready.blocked.code === 'missing-manager' && routes.indexOf(d) < routes.length - 1) { tried.push((d.name ?? d.manager) + ' (missing)'); continue; }
    return tried.length ? { ...ready, tried } : ready;
  }
  if (unread.length) return blocked('failed', 'offer-unreadable', 'could not read which ' + adapter.id + ' versions are offered (' + unread.join('; ') + '), so whether ' + inputs.version + ' can be installed is unknown', routes[0]?.source ?? null, { tried });
  return blocked('unsupported', 'version-unavailable', adapter.id + ' ' + inputs.version + ' is offered by none of the routes tried: ' + tried.join(', ') + '; agenv installs only the exact version', routes[0]?.source ?? null, { tried });
}

async function preflightRoute(adapter, operation, ctx, inputs, observation, chosen) {
  let planned;
  try { planned = planOperation(adapter, operation, ctx, inputs, chosen); }
  catch (e) { return blocked(e.status ?? 'failed', e.code ?? 'bad-route', e.message); }
  if (planned.status === 'unsupported') return blocked('unsupported', 'unsupported', planned.reason, planned.source);
  if (planned.status === 'not-applicable') return blocked('unsupported', 'not-applicable', planned.reason, planned.source);
  if (planned.status === 'needs-auth') return blocked('needs-auth', 'user-auth', planned.reason, planned.source);
  if (planned.status === 'needs-consent') return blocked('needs-consent', 'user-action', planned.reason, planned.source);
  const r = planned.route;
  const facts = { route: r, permissions: r.permissions, requires: r.requires, source: r.source, installRoot: r.installRoot, integrity: r.integrity, pin: r.pin };
  if (r.manager) {
    const found = await whichAll(r.manager, { env: ctx.env ?? process.env, platform: ctx.platform });
    if (!found.length && !r.managerFrom) return blocked('failed', 'missing-manager', r.manager + ' is not on PATH, and ' + adapter.id + ' ' + operation + ' on ' + osOf(ctx.platform) + ' goes through it' + (r.managerHint ? '; ' + r.managerHint : ''), r.source, facts);
  }
  if (['install', 'update', 'repair'].includes(operation) && observation?.installed) {
    const owner = observation.route?.manager ?? null;
    if (r.owner && owner !== r.owner) {
      const where = observation.route?.realPath ?? 'PATH';
      return blocked('conflict', 'foreign-install', adapter.id + ' ' + (observation.route?.version ?? '') + ' at ' + where + ' was installed by ' + (owner ?? 'an installer agenv does not recognise') + '; agenv will not change a copy another installer owns or add a second beside it, so update or remove it there first', r.source, facts);
    }
  }
  if (r.pin === 'prefix') {
    let offered;
    try { offered = await r.available(ctx, inputs); }
    catch (e) { return blocked('failed', 'offer-unreadable', 'could not read which ' + adapter.id + ' version ' + r.manager + ' offers: ' + e.message, r.source, facts); }
    if (!versionMatches(offered, inputs.version)) return blocked('unsupported', 'unpinnable', r.manager + ' offers ' + adapter.id + ' ' + (offered ?? 'no version') + ' and cannot install ' + inputs.version + '; pin a version it offers', r.source, facts);
  }
  return { status: 'planned', steps: planned.steps, ...facts };
}

// The version a command's version output names, by the adapter's own parser or its pattern.
export function versionOf(adapter, text) {
  if (adapter.parseVersion) return adapter.parseVersion(text);
  const m = String(text ?? '').match(adapter.versionPattern ?? /(\d+\.\d+(?:\.\d+)?)/);
  return m ? m[1] : null;
}

// The cells an adapter's declarations imply on each OS before any evidence: a closed operation
// (unsupported, not-applicable) is that status with its reason; an operation only a person can
// take stays unverified with the reason why. Routes are left to the adapter's receipts.
export function declaredCells(adapter) {
  const cells = [];
  for (const operation of Object.keys(adapter.operations)) {
    for (const [os, platform] of Object.entries({ windows: 'win32', macos: 'darwin', linux: 'linux' })) {
      const d = declarationFor(adapter, operation, platform);
      if (!d.supported) cells.push({ adapter: adapter.id, os, arch: '*', operation, status: d.kind === 'not-applicable' ? 'not-applicable' : 'unsupported', reason: d.reason, source: d.source });
      else if (d.userAction || d.userConsent) cells.push({ adapter: adapter.id, os, arch: '*', operation, status: 'unverified', reason: (d.userAction ? 'the person signs in themselves; agenv reports needs-auth and stores no credential: ' : 'only the person can take this step; agenv reports needs-consent: ') + d.instruction, source: d.source });
    }
  }
  return cells;
}

// The state an action is planned against: what detection saw, reduced to the facts the
// operation depends on, so a copy installed or replaced after planning is a conflict.
export function toolState(observation) {
  return digest({ installed: observation?.installed ?? null, executable: observation?.executable ?? null, version: observation?.route?.version ?? null, realPath: observation?.route?.realPath ?? null });
}
