// agenv load: bring this machine to the profile. Without --approve it prints the plan and its
// digest and changes nothing; with that digest it applies only the planned differences.
// --scope <name> limits both to what the profile's scopes/<name>.json names (src/scope.mjs).
// --pick <item> applies only the named changes and --defer <item> leaves the named ones for a later
// load (src/load-selection.mjs).
// On Linux and macOS a scoped node and its npm tools are agenv's own copies, and the scope's npmGlobals
// items go into that node's prefix (src/own-copy.mjs).
import { existsSync } from 'node:fs';
import { withProfileWatcher } from '../../adapters/hook-repair/adapter.mjs';
import { restoreBrowsers } from '../browser-restore.mjs';
import { checkAgentAccounts, providerChecks, recoverProviders } from '../profiles/accounts.mjs';
import { digest } from '../canonical.mjs';
import path from 'node:path';
import { describeLauncher, planDesktopLaunchers } from '../desktop-launchers.mjs';
import { applyLoad, LoadError, missingSources, planLoad, profileCoverage } from '../profiles/load.mjs';
import { builtinRegistry, inspect, loadSupport, toolEnv } from '../inventory.mjs';
import { checkLines, compare, endedBy, idle, notRead, restartLines } from '../load-check.mjs';
import { executorAdapter } from '../lifecycle-apply.mjs';
import { planTools } from '../tool-plan.mjs';
import { settlePackages, toolPackages } from '../package-owners.mjs';
import { listAdapter, planLists } from '../profiles/lists.mjs';
import { localMachineRole } from '../machines/register.mjs';
import { locateManagedCommand, managedEnv } from '../managed-command.mjs';
import { EXIT, worstExit } from '../schema.mjs';
import { selectPlan } from '../load-selection.mjs';
import { launchesOf, ownCopies, ownGlobals, readCopies } from '../own-copy.mjs';
import { findRetiredPlugins, retiredPluginsAdapter } from '../retired-plugins.mjs';
import { tagSettings } from '../profile-tags.mjs';
import { profileDocuments, signingAgent } from '../profiles/files.mjs';
import { snapshotDefaults } from '../profiles/snapshot.mjs';
import { checkScope, describeSkill, listProfile, listScopes, planSkills, readScope, scopedProfile, skillReceipt } from '../scope.mjs';
import { heldKeys, signingAdapter } from '../signing.mjs';
import { archiveFor, archiveValues, checkListArchives, checkToolArchives, describeArchive, listArchiveFor, parseToolArchives, placeListArchives, placeToolArchives, unusedLines } from '../tool-archive.mjs';
import { APPLICATION_ROOT } from '../roots.mjs';
import { approveCommand, cliProxyApiHome, jobs, knownTools, profileRoot, UsageError } from './context.mjs';

// These tools can change the Codex provider or plugin settings when installed.
const writesCodexConfig = (id) => id === 'opencodex' || id === 'lazycodex';

// What a load reads a profile with. m.registry and m.ctx stand in for the shipped adapters and for the
// programs, downloads, fresh launches and PATH writes a load starts (ctx.run, fetchImpl, cacheDir,
// freshLaunch, addToPath), in tests, and m.toolCtx for the network and the download cache a
// --tool-archive test plays. listCtx is the context the manifest lists (npm globals, plugins,
// extensions, PATH and the rest) and a scope are checked in: what each owner program reports is
// compared with the profile, and only a missing entry is planned.
async function loadContext(whole, dataRoot, m) {
  const registry = m.registry ?? (await builtinRegistry());
  // restartNeeded collects what this load turned on that Windows starts only after a restart.
  // Tools are looked up on the PATH a new terminal gets, as doctor does: a shell opened before a program was installed
  // does not have it, and a second copy was planned beside it.
  const ctx = { ...m.ctx, env: await toolEnv(m), platform: m.platform, arch: m.arch, home: m.home, installRoot: m.installRoot, restartNeeded: new Set(), ...m.toolCtx };
  const cpaHome = cliProxyApiHome(whole, m.home, m.platform);
  const listCtx = { ...ctx, dataRoot, cliProxyApiHome: cpaHome, applicationRoot: APPLICATION_ROOT, registry, ownedPackages: toolPackages(whole, registry, 'npm') };
  return { registry, ctx, cpaHome, listCtx };
}

// The profile's scopes as agenv ui offers them, each read and checked as --scope <name> would be
// (listScopes in src/scope.mjs). It reads only.
export async function loadScopes(values, m) {
  const { dataRoot, profile } = profileRoot(values, m.env);
  const { listCtx } = await loadContext(profile, dataRoot, m);
  return { status: 'satisfied', scopes: listScopes({ dataRoot, profile, ctx: listCtx }) };
}

// The part of the profile a load covers here. job is what one load asks for: the whole profile, its data root, the command's
// values, whether secrets are included and whether this machine is a runner. Everything is read from the machine as m
// describes it, so a second call sees what an apply left.
async function prepare({ whole, dataRoot, values, includeSecrets, runner }, m) {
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
async function survey({ whole, dataRoot, includeSecrets, runner }, { ctx, cpaHome, itemCtx, scope, scopedLists, own, tools, profile }, archives, m) {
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
  const [lists, launchers, skills] = await Promise.all([
    planLists({ profile: listed, ctx: itemCtx, installing, only: scopedLists }),
    scope ? [] : planDesktopLaunchers({ applicationRoot: APPLICATION_ROOT, profile, home: m.home, platform: m.platform, env: m.env, receipts: () => (existsSync(operations) ? m.journal().operations() : []) }),
    scope ? planSkills({ scope, profile: whole, ctx: itemCtx, lists: scopedLists }) : [],
  ]);
  // A list item's file (--tool-archive uv:<name>=<wheel>) is checked against the item's action, and its
  // sha256 joins that action's inputs, so the digest binds the file.
  const checkedLists = await checkListArchives(archives.filter((a) => a.kind !== 'tool'), { desired: lists.desired, profile: listed, ctx: itemCtx, only: scopedLists });
  for (const c of checkedLists) if (!c.unused) { const d = lists.desired.find((x) => x.id === c.id); d.inputs = { ...d.inputs, archive: c.inputs }; }
  const documents = await profileDocuments(profile, m);
  const retired = scope ? [] : findRetiredPlugins(ctx);
  const plan = (leftOut) => planLoad({ dataRoot, profile, home: m.home, platform: m.platform, arch: m.arch, cliProxyApiHome: cpaHome, documents, includeSecrets, runner, inventory, toolPlan, support: loadSupport(), signing, lists: lists.desired, retired, launchers, skills, scope, leftOut });
  return { listed, select, inventory, checked, signing, lists, checkedLists, skills, plan };
}

// The chosen scope read and planned again after the run, by the same readers and planner, in the environment a new
// terminal gets: a tool this run installed is on that PATH before it is on this process's.
async function checkAgain(job, m, { actions, deferred, results, restart, tools, ctx }) {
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

export async function load(values, m) {
  const parallel = jobs(values);
  const archives = parseToolArchives(values);
  const fallback = !values['data-root'] && !m.env.AGENV_DATA_ROOT ? snapshotDefaults(m.home).localPath : null;
  const useSnapshot = fallback && existsSync(path.join(fallback, 'manifest.json'));
  const { dataRoot, profile: whole } = profileRoot(useSnapshot ? { ...values, 'data-root': fallback } : values, m.env);
  let role;
  try { role = await localMachineRole(dataRoot, { platform: m.platform, env: m.env }) ?? ''; }
  catch (e) { throw new UsageError('could not read the machine register: ' + e.message); }
  const runner = /\brunner\b/i.test(role) && !/\bleader\b/i.test(role);
  // The load log is filed by the day in the profile's zone, the one its snapshot tags are named in.
  const { timeZone } = tagSettings(whole);
  const job = { whole, dataRoot, values, includeSecrets: Boolean(values['include-secrets']), runner };
  const part = await prepare(job, m);
  const { ctx, itemCtx, scope, scopedLists, own, tools, profile, coverage } = part;
  if (values['recover-login'] && !scope && !coverage.complete) {
    const { files, directories, signing } = coverage.missing;
    return { status: 'failed', exitCode: EXIT.failure, coverage, lines: [
      'Incomplete profile. Missing files: ' + files + ', directories: ' + directories + ', signing records: ' + signing + '. Restore the missing data and preview again.',
    ] };
  }
  const { listed, select, inventory, checked, signing, lists, checkedLists, skills, plan } = await survey(job, part, archives, m);
  const { planned, deferred, neededBy } = selectPlan({ pick: values.pick, defer: values.defer, plan, target: (a) => targetOf(a, m), home: m.home });
  const actions = planned.plan.actions.map((a) => {
    const archive = archiveFor(checked, a.action) ?? listArchiveFor(checkedLists, a.action.inputs, m.home);
    return { actionId: a.action.actionId, adapterId: a.action.adapterId, operation: a.action.operation, target: targetOf(a.action, m), requires: a.requires, ...(neededBy.has(a.action.actionId) ? { neededBy: neededBy.get(a.action.actionId) } : {}), ...(a.blocked ? { blocked: a.blocked } : {}), ...(archive ? { archive } : {}) };
  });
  // Each skill of the scope with its receipt: set, name, source commit, files, bytes and folder sha256.
  const skillAction = new Map(planned.plan.actions.filter((a) => a.action.adapterId === 'skill-copies').map((a) => [a.action.inputs.set + '/' + a.action.inputs.skill, a]));
  const receipts = (status) => skills.map((s) => skillReceipt(s, status(s, skillAction.get(s.set + '/' + s.name))));
  // Each own copy of the scope: its pin, path and the version it reports, the other copies found with
  // theirs, and its action's status (satisfied when it has none).
  const ownAction = new Map(planned.plan.actions.filter((a) => own?.tools.has(a.action.adapterId) && a.action.operation !== 'configure').map((a) => [a.action.adapterId, a]));
  const copies = own ? await readCopies(own, ctx, new Map((inventory?.tools ?? []).map((t) => [t.id, t]))) : [];
  const copyStatus = (status) => (c) => ({ ...c, status: ownAction.has(c.id) ? status(ownAction.get(c.id)) : 'satisfied' });
  const scopeReport = (status, owned = copies.map(copyStatus((a) => (a.blocked ? 'blocked' : 'planned')))) => (scope ? { scope: { name: scope.name, file: scope.file, sha256: scope.sha256, ...(own ? { tools: owned } : {}), skills: receipts(status) } } : {});
  const planStatus = (s, a) => (s.satisfied ? 'satisfied' : a?.blocked ? 'blocked' : 'planned');
  const checks = providerChecks(m.platform, profile, scopedLists);
  const requested = Boolean(values['recover-login']);
  const agents = requested ? select.filter((id) => id === 'codex' || id === 'claude-code') : [];
  const browserPlan = requested && (whole.chromeExtensions || whole.edgeExtensions || whole.browserSettings)
    ? restoreBrowsers({ profile: whole, only: scopedLists, lists, declaredOnly: true }) : null;
  const browsers = browserPlan?.browsers.length ? browserPlan.browsers : [];
  const recovery = requested ? checks.providerChecks ?? [] : undefined;
  if (requested && !recovery.length && !agents.length && !browsers.length) {
    throw new UsageError('--recover-login needs a selected agent, browser or supported Windows CLI');
  }
  const approvedPlan = requested ? { ...planned, digest: digest({ plan: planned.digest, recovery, agents, browsers }) } : planned;
  const login = requested ? { recoverLogin: [...recovery.map((check) => check.at(-1)), ...agents] } : {};
  const review = browsers.length ? { browserRecovery: { status: browserPlan.status, browsers } } : {};
  const picked = Boolean(values.pick?.length);
  const found = compare({ actions: [...actions, ...deferred], chosen: actions, deferred, picked, failures: inventory?.failures, lists, missing: part.missing });
  const report = { plan: { digest: approvedPlan.digest, actions, ...login }, ...(deferred.length ? { deferred } : {}), coverage, check: found.check, lists: lists.report, ...(planned.derived.length ? { derived: planned.derived } : {}), ...scopeReport(planStatus), ...checks, ...review };
  const agent = scope ? null : signingAgent(profile);
  if (agent && (!agent.declared || !existsSync(path.join(dataRoot, agent.entry.repo)))) {
    report.warnings = [agent.collision && !agent.declared
      ? 'The gpg-agent.conf mapping conflicts with the standard path. Check the profile before restoring signing settings.'
      : 'No gpg-agent.conf in this signing profile. Agent settings are unchanged. Run agenv save on the configured source machine to capture them.'];
  } else if (agent && planned.files.has('config:' + agent.entry.repo)) {
    report.warnings = ['An active gpg-agent needs a reload to use new settings. Reloading clears its cached passphrases.'];
  }
  const agentLines = (report.warnings ?? []).map((message) => 'warning: ' + message);
  const derivedLines = planned.derived.map((d) => 'not copied: ' + d.repo + ', which ' + d.owner + ' makes again on this machine');
  const scopeLines = scope ? ['scope ' + scope.name + ' (' + scope.file + '): ' + scope.tools.length + ' tools, ' + scope.files.length + ' files, ' + [...scopedLists.values()].reduce((n, s) => n + s.size, 0) + ' list items, ' + skills.length + ' skills (' + skills.filter((s) => s.satisfied).length + ' already copied here)'] : [];
  const copyLines = copies.map((c) => c.id + ' ' + c.pin + ": agenv's own copy " + c.path + (c.version ? ' reports ' + c.version : ' is not here') + (c.others.length ? '; left as found: ' + c.others.map((o) => o.path + ' ' + (o.version ?? '(no version)')).join(', ') : ''));
  const listLines = [...agentLines, ...scopeLines, ...copyLines, ...derivedLines, ...unusedLines([...checked, ...checkedLists]), ...lists.report.map((l) => 'list ' + l.key + ': ' + l.declared + ' declared, ' + l.present + ' present, ' + l.missing + ' to add' + (l.note ? ' (' + l.note + ')' : '') + (l.skipped?.length ? '; left out: ' + l.skipped.join(', ') : ''))];
  if (recovery?.length) listLines.push('After restore, check and open missing sign-ins on the Windows desktop for ' + recovery.map((check) => check.at(-1)).join(', '));
  if (agents.length) listLines.push('Check sign-in status without model requests: ' + agents.join(', '));
  if (browsers.length) listLines.push(...browserPlan.lines);
  const wanted = scope ? 'scope ' + scope.name : 'profile';
  listLines.push(...checkLines(found.check, new Set(actions.filter((a) => a.blocked).map((a) => a.target))), ...restartLines(found.check.restart));
  if (!actions.length && !recovery) {
    const said = !found.check.matches ? 'nothing to load, but this machine is not known to match the ' + wanted : agentLines.length ? 'nothing else to load' : 'nothing to load; this machine already matches the ' + wanted;
    return { ...idle(found.check), ...report, lines: [...listLines, said] };
  }
  const lines = [...listLines, ...actions.map((a) => a.operation + ' ' + a.target + (a.archive ? describeArchive(a.archive) : '') + (a.neededBy ? ' (needed by ' + a.neededBy + ')' : '') + (a.blocked ? ' (blocked, ' + a.blocked.status + ': ' + a.blocked.reason + ')' : a.requires !== 'none' ? ' (' + a.requires + ')' : '')), ...deferred.map((d) => 'not applied yet: ' + d.operation + ' ' + d.target + (d.waitsFor ? ' (waits for ' + d.waitsFor + ')' : ''))];
  const next = approveCommand('load', { ...values, 'data-root': dataRoot, 'tool-archive': archiveValues(archives) }, ['data-root', 'state-root', 'scope', 'pick', 'defer', 'include-secrets', 'jobs', 'tool-archive', 'recover-login'], approvedPlan.digest);
  if (!values.approve) return { status: 'needs-consent', exitCode: EXIT.userAction, ...report, next: next.argv, lines: [...lines, 'to apply this plan run: ' + next.line] };
  // A refused approval is answered before the journal opens, since opening it creates the state
  // root, and a stale or forged request must leave the machine as it was.
  if (values.approve !== approvedPlan.digest) return { status: 'needs-consent', exitCode: EXIT.userAction, ...report, next: next.argv, lines: ['approval does not name this plan; to apply the current plan run: ' + next.line] };
  await placeToolArchives(checked, ctx);
  const placed = await placeListArchives(checkedLists, ctx);
  try {
    const adapters = Object.fromEntries(tools.ids().filter((id) => tools.get(id).lifecycle).map((id) => [id, executorAdapter(tools.get(id), ctx)]));
    if (signing) adapters['signing-keys'] = signingAdapter({ ...ctx, dataRoot, gpg: signing.gpg, configuredGpg: m.platform === 'win32' ? profile.git?.gpgProgram?.windows : null });
    adapters.lists = listAdapter({ profile: listed, ctx: itemCtx, archives: placed, planned: planned.plan.actions });
    adapters['retired-plugins'] = retiredPluginsAdapter(ctx);
    const run = await applyLoad({ planned: approvedPlan, approval: values.approve, stateRoot: m.stateRoot, journal: m.journal(), jobs: parallel, adapters, signal: m.signal, timeZone, onProgress: m.progress ? progressLines(actions, m.progress) : undefined });
    const results = run.results.map((r) => ({ actionId: r.actionId, operation: r.operation, status: r.status, summary: r.evidence[0]?.summary, ...(r.evidence.length > 1 ? { steps: r.evidence.slice(1).map((e) => e.summary) } : {}) }));
    const outcome = new Map(results.map((r) => [r.actionId, r.status]));
    // Each own copy is read again, and for each one this run installed, which copy a fresh login shell
    // starts; another copy winning there is a warning, never a failure.
    const after = own ? (await readCopies(own, ctx)).map(copyStatus((a) => outcome.get(a.action.actionId) ?? 'planned')) : [];
    const launched = own ? new Map((await launchesOf(own, after.filter((c) => c.status === 'changed'), ctx)).map((c) => [c.id, c])) : new Map();
    const owned = after.map((c) => launched.get(c.id) ?? c);
    const warnings = owned.filter((c) => c.warning).map((c) => 'warning: ' + c.warning);
    const restart = [...ctx.restartNeeded];
    const again = !results.length ? found : m.signal?.aborted ? notRead('the load was cancelled before it was read again', EXIT.cancelled)
      : await checkAgain(job, m, { actions, deferred, results, restart, tools, ctx }).catch((e) => notRead('reading it again failed: ' + e.message, EXIT.failure));
    const exitCode = worstExit([run.exitCode, again.exitCode]);
    const { leftOut, matches, restart: waiting } = again.check;
    const restored = { status: exitCode === 0 ? 'changed' : 'failed', exitCode, ...report, check: again.check, lists: again.lists ?? lists.report, ...(restart.length ? { restartNeeded: restart } : {}), ...scopeReport((s, a) => (s.satisfied ? 'satisfied' : outcome.get(a?.action.actionId) ?? 'planned'), owned), runId: run.runId, ...(run.log ? { log: run.log } : {}), ...(run.logError ? { logError: run.logError } : {}), results, lines: [...agentLines, ...results.map((r) => r.status + ' ' + r.summary), ...checkLines(again.check), ...(leftOut.length ? [leftOut.length + ' not applied yet; agenv load shows them again'] : []), ...(matches ? ['read again: this machine matches the ' + wanted] : []), ...(run.log ? ['log: ' + run.log + (run.logError ? ' (incomplete: ' + run.logError + ')' : '')] : []), ...restartLines(waiting.length ? waiting : restart), ...warnings] };
    if (!recovery || run.exitCode !== EXIT.ok) return restored;
    const loginRecovery = recovery.length ? await recoverProviders(recovery, ctx, m.signal) : [];
    if (agents.length && !m.signal?.aborted) loginRecovery.push(...await checkAgentAccounts(agents, m));
    const verified = loginRecovery.length === login.recoverLogin.length && loginRecovery.every((r) => r.verified);
    const loginExit = worstExit([exitCode, m.signal?.aborted ? EXIT.cancelled : !verified ? EXIT.failure : browsers.length ? EXIT.userAction : EXIT.ok]);
    const loginLines = loginRecovery.map(({ provider, verified, ...states }) => provider + (verified ? ' verified ' : ' unverified ') + Object.entries(states).map(([session, state]) => session + '=' + state).join(' '));
    const status = loginExit === EXIT.userAction ? 'needs-consent' : loginExit ? 'failed' : actions.length ? 'changed' : 'satisfied';
    return { ...restored, status, exitCode: loginExit, loginRecovery, lines: [...restored.lines, ...loginLines, ...(browserPlan?.lines ?? [])] };
  } catch (e) {
    if (e instanceof LoadError) return { status: 'needs-consent', exitCode: EXIT.userAction, ...report, next: next.argv, lines: [e.message + '; to apply the current plan run: ' + next.line] };
    throw e;
  }
}

// How an action reads in a preview: a launcher by its Desktop path, a skill by its set, commit and size,
// a file by its profile path, a list entry by its list and item, a tool by its pinned version, and an own
// copy, or an npm global going into one, by its path, which the plan holds with the home as {HOME}.
function targetOf(action, m) {
  const i = action.inputs;
  if (action.adapterId === 'hook-repair' && i.watcherOnly) return 'hook watcher for ' + i.hosts.join(', ');
  const at = i.own ? ' at ' + i.own.replaceAll('{HOME}', m.home) : '';
  if (action.adapterId === 'desktop-launchers') return describeLauncher(i, { home: m.home, applicationRoot: APPLICATION_ROOT });
  if (action.adapterId === 'skill-copies') return describeSkill(i);
  return i.repo ?? i.plugin ?? (i.list ? i.list + (i.item ? ' ' + i.item : '') + at : action.adapterId + (i.version ? ' ' + i.version : '') + at);
}

// One line per action start and end, and one per minute it keeps running, numbered against the plan.
function progressLines(actions, write) {
  const target = new Map(actions.map((a) => [a.actionId, a.operation + ' ' + a.target]));
  let ended = 0;
  return (e) => {
    const what = target.get(e.actionId) ?? e.adapterId + ' ' + e.operation;
    if (e.type === 'start') write('[' + (ended + 1) + '/' + actions.length + '] ' + what);
    else if (e.type === 'running') write('  still ' + what + ' after ' + Math.round(e.elapsedMs / 60_000) + ' min');
    else if (e.type === 'end') { ended++; if (e.status !== 'changed' && e.status !== 'satisfied') write('  ' + e.status + ': ' + what); }
  };
}
