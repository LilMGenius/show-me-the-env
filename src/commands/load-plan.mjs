// What a load covers on this machine and what it would change here, read before anything is touched and
// again after an apply. src/profiles/load.mjs compiles the plan from what is read; src/commands/load.mjs
// shows it and applies it.
import { existsSync } from 'node:fs';
import path from 'node:path';
import { withProfileWatcher } from '../../adapters/hook-repair/adapter.mjs';
import { describeLauncher, planDesktopLaunchers } from '../desktop-launchers.mjs';
import { builtinRegistry, inspect, loadSupport, toolEnv } from '../inventory.mjs';
import { compare, endedBy } from '../load-check.mjs';
import { locateManagedCommand, managedEnv } from '../managed-command.mjs';
import { ownCopies, ownGlobals } from '../own-copy.mjs';
import { settlePackages, toolPackages } from '../package-owners.mjs';
import { surveyKnownFolders } from '../platform/known-folders.mjs';
import { profileDocuments } from '../profiles/files.mjs';
import { planLists } from '../profiles/lists.mjs';
import { missingSources, planLoad, profileCoverage } from '../profiles/load.mjs';
import { findRetiredPlugins } from '../retired-plugins.mjs';
import { APPLICATION_ROOT } from '../roots.mjs';
import { checkScope, listProfile, readScope, scopedProfile } from '../scope.mjs';
import { describeSkill, planSkills } from '../skill-copies.mjs';
import { heldKeys } from '../signing.mjs';
import { checkListArchives, checkToolArchives } from '../tool-archive.mjs';
import { planTools } from '../tool-plan.mjs';
import { cliProxyApiHome, knownTools, UsageError } from './context.mjs';

// These tools can change the Codex provider or plugin settings when installed.
const writesCodexConfig = (id) => id === 'opencodex' || id === 'lazycodex';

// What a load reads a profile with. m.registry and m.ctx stand in for the shipped adapters and for the
// programs, downloads, fresh launches and PATH writes a load starts (ctx.run, fetchImpl, cacheDir,
// freshLaunch, addToPath), in tests, and m.toolCtx for the network and the download cache a
// --tool-archive test plays. listCtx is the context the manifest lists (npm globals, plugins,
// extensions, PATH and the rest) and a scope are checked in: what each owner program reports is
// compared with the profile, and only a missing entry is planned.
export async function loadContext(whole, dataRoot, m) {
  const registry = m.registry ?? (await builtinRegistry());
  // restartNeeded collects what this load turned on that Windows starts only after a restart.
  // Tools are looked up on the PATH a new terminal gets, as doctor does: a shell opened before a program was installed
  // does not have it, and a second copy was planned beside it.
  const ctx = { ...m.ctx, env: await toolEnv(m), platform: m.platform, arch: m.arch, home: m.home, installRoot: m.installRoot, restartNeeded: new Set(), ...m.toolCtx };
  const cpaHome = cliProxyApiHome(whole, m.home, m.platform);
  const listCtx = { ...ctx, stateRoot: m.stateRoot, dataRoot, cliProxyApiHome: cpaHome, applicationRoot: APPLICATION_ROOT, registry, ownedPackages: toolPackages(whole, registry, 'npm') };
  return { registry, ctx, cpaHome, listCtx };
}

// The part of the profile a load covers here. job is what one load asks for: the whole profile, its data root, the command's
// values, whether secrets are included and whether this machine is a runner. Everything is read from the machine as m
// describes it, so a second call sees what an apply left.
export async function prepare({ whole, dataRoot, values, includeSecrets, runner }, m) {
  const { registry, ctx, cpaHome, listCtx } = await loadContext(whole, dataRoot, m);
  // A scope is read and checked whole before anything is planned; under it the tool and file planners
  // see only the tools and files it names, and no secrets, held records or signing keys. On Linux and
  // macOS its node and npm tools are planned through their own copies' adapters.
  let scope = null;
  let scopedLists = null;
  let own = null;
  let ownNpm = null;
  if (values.scope !== undefined) {
    if (includeSecrets) throw new UsageError('--scope and --include-secrets cannot be used together: a scoped load never restores secrets');
    scope = readScope({ dataRoot, name: values.scope, profile: whole });
    knownTools(scope.tools, registry, '--scope ' + scope.name);
    scopedLists = checkScope(scope, whole, listCtx);
    const copyScope = runner ? { ...scope, tools: scope.tools.filter((id) => !writesCodexConfig(id)) } : scope;
    own = ownCopies({ scope: copyScope, profile: whole, registry, ctx });
    ownNpm = ownGlobals({ scope, items: scopedLists.get('npmGlobals'), profile: whole, registry, ctx });
  }
  // The context its lists and skills plan and apply in: under a scope on Linux and macOS, with the own node
  // its npmGlobals items go into.
  const itemCtx = { ...listCtx, runner, scopedPlugins: scopedLists?.get('codexPlugins.marketplace'), ...(ownNpm ? { ownNpm } : {}) };
  const tools = own?.registry ?? registry;
  const selected = scope ? scopedProfile(whole, scope) : withProfileWatcher(whole, ctx);
  const profile = runner ? { ...selected, tools: selected.tools?.filter((t) => !writesCodexConfig(t.id)) } : selected;
  const sources = { dataRoot, profile, includeSecrets, runner, scope, platform: m.platform, home: m.home, cliProxyApiHome: cpaHome };
  return { ctx, cpaHome, itemCtx, scope, scopedLists, own, tools, profile, coverage: profileCoverage(sources), missing: missingSources(sources) };
}

// What the machine holds of that part, and plan(leftOut), which compiles the changes it needs.
export async function survey({ whole, dataRoot, includeSecrets, runner }, { ctx, cpaHome, itemCtx, scope, scopedLists, own, tools, profile }, archives, m) {
  // The list entries are the whole profile's, with a uv tool the scope names with fewer extras spelled as
  // the scope spells it: a scope only chooses which of them to plan, and how many of a uv tool's extras.
  const listed = scope ? listProfile(whole, scopedLists) : whole;
  const select = (profile.tools ?? []).map((t) => t.id).filter((id) => tools.get(id));
  const inventory = select.length ? await inspect({ registry: tools, select, ctx }) : null;
  const wantedTools = (profile.tools ?? []).length ? await planTools({ registry: tools, profile, inventory, ctx, ...(scope ? { scope: new Set(scope.tools) } : {}) }) : [];
  const winget = m.platform === 'win32' ? (whole.packageLists?.wingetPackages ?? []).filter((x) => !scopedLists || scopedLists.get('packageLists.wingetPackages')?.has(x)) : [];
  const { toolPlan, owned: ownedApps } = settlePackages({ profile, registry: itemCtx.registry, toolPlan: wantedTools, winget });
  itemCtx.ownedApps = ownedApps;
  // An own copy's install or update holds that copy's path, so the digest binds where it goes.
  for (const t of toolPlan) if (own?.tools.has(t.id) && t.operation !== 'configure') t.inputs = { ...t.inputs, own: own.tools.get(t.id).path };
  // Each --tool-archive file is checked against the digest its planned download carries before anything is written.
  const checked = await checkToolArchives(archives.filter((a) => a.kind === 'tool'), toolPlan, select);
  const signing = !runner && profile.signingKeys && includeSecrets ? await heldKeys({ keys: profile.signingKeys.keys, env: m.env, platform: m.platform }) : null;
  const installing = new Set(toolPlan.filter((t) => ['install', 'update'].includes(t.operation) && t.preflight?.status !== 'blocked').map((t) => t.id));
  // The product's desktop launchers this machine lacks; what its agenv installed before is read from the
  // journal, which a preview opens only when it already exists, since opening it makes the state root. A
  // scoped load plans no launcher, no retired-plugin removal and only the list items its scope names.
  const operations = path.join(m.stateRoot, 'journal', 'operations.jsonl');
  const [lists, launchers, skills, knownFolders] = await Promise.all([
    planLists({ profile: listed, ctx: itemCtx, installing, only: scopedLists }),
    scope ? [] : planDesktopLaunchers({ applicationRoot: APPLICATION_ROOT, profile, home: m.home, platform: m.platform, env: m.env, receipts: () => (existsSync(operations) ? m.journal().operations() : []) }),
    scope ? planSkills({ scope, profile: whole, ctx: itemCtx, lists: scopedLists }) : [],
    scope ? [] : surveyKnownFolders(ctx),
  ]);
  // A list item's file (--tool-archive uv:<name>=<wheel>) is checked against the item's action, and its
  // sha256 joins that action's inputs, so the digest binds the file.
  const checkedLists = await checkListArchives(archives.filter((a) => a.kind !== 'tool'), { desired: lists.desired, profile: listed, ctx: itemCtx, only: scopedLists });
  for (const c of checkedLists) if (!c.unused) { const d = lists.desired.find((x) => x.id === c.id); d.inputs = { ...d.inputs, archive: c.inputs }; }
  const documents = await profileDocuments(profile, m);
  const retired = scope ? [] : findRetiredPlugins(ctx);
  const plan = (leftOut) => planLoad({ dataRoot, profile, home: m.home, platform: m.platform, arch: m.arch, cliProxyApiHome: cpaHome, documents, includeSecrets, runner, inventory, toolPlan, support: loadSupport(), signing, lists: lists.desired, retired, launchers, skills, knownFolders, scope, leftOut });
  return { listed, select, inventory, checked, signing, lists, checkedLists, skills, plan };
}

// The chosen scope read and planned again after the run, by the same readers and planner, in the environment a new
// terminal gets: a tool this run installed is on that PATH before it is on this process's.
export async function checkAgain(job, m, { actions, deferred, results, restart, tools, ctx }) {
  let env = await toolEnv({ ...ctx, env: m.env });
  const ended = endedBy(actions, results);
  const installed = results.filter((r) => r.status === 'changed' && ['install', 'update'].includes(r.operation)).map((r) => actions.find((a) => a.actionId === r.actionId).adapterId);
  for (const command of installed.map((id) => tools.get(id)?.commands?.[0]).filter(Boolean)) {
    const at = await locateManagedCommand({ ...ctx, env }, command, true);
    if (at?.fresh) env = await managedEnv({ ...ctx, env }, at, false);
  }
  const now = { ...m, env };
  const part = await prepare(job, now);
  const { lists, inventory, plan } = await survey(job, part, [], now);
  const left = plan(new Set()).plan.actions.map((a) => ({ adapterId: a.action.adapterId, operation: a.action.operation, target: targetOf(a.action, m), ...(a.blocked ? { blocked: a.blocked } : {}) }));
  return { ...compare({ actions: left, chosen: actions, deferred, picked: Boolean(job.values.pick?.length), ended, failures: inventory?.failures, lists, missing: part.missing, restart }), lists: lists.report };
}

// How an action reads in a preview: a launcher by its Desktop path, a skill by its set, commit and size,
// a file by its profile path, a list entry by its list and item, a tool by its pinned version, and an own
// copy, or an npm global going into one, by its path, which the plan holds with the home as {HOME}.
export function targetOf(action, m) {
  const i = action.inputs;
  if (action.adapterId === 'hook-repair' && i.watcherOnly) return 'hook watcher for ' + i.hosts.join(', ');
  const at = i.own ? ' at ' + i.own.replaceAll('{HOME}', m.home) : '';
  if (action.adapterId === 'desktop-launchers') return describeLauncher(i, { home: m.home, applicationRoot: APPLICATION_ROOT });
  if (action.adapterId === 'skill-copies') return describeSkill(i);
  if (action.adapterId === 'known-folders') return 'known-folders ' + i.folder + (i.target ? ' → ' + i.target.replace('{HOME}', m.home) : '')
    + (i.change === 'attributes' ? ' (hide existing link)' : i.change === 'recreate' ? ' (recreate missing link)' : '');
  return i.repo ?? i.plugin ?? (i.list ? i.list + (i.item ? ' ' + i.item : '') + at : action.adapterId + (i.version ? ' ' + i.version : '') + at);
}
