// agenv load: bring this machine to the profile. Without --approve it prints the plan and its
// digest and changes nothing; with that digest it applies only the planned differences.
// --scope <name> limits both to what the profile's scopes/<name>.json names (src/scope.mjs).
// --pick <item> applies only the named changes and --defer <item> leaves the named ones for a later
// load (src/load-selection.mjs).
// On Linux and macOS a scoped node and its npm tools are agenv's own copies, and the scope's npmGlobals
// items go into that node's prefix (src/own-copy.mjs).
import { existsSync } from 'node:fs';
import path from 'node:path';
import { executorAdapter } from '../lifecycle-apply.mjs';
import { compare, idle, notRead } from '../load-check.mjs';
import { selectPlan } from '../load-selection.mjs';
import { localMachineRole } from '../machines/register.mjs';
import { launchesOf, readCopies } from '../own-copy.mjs';
import { tagSettings } from '../profile-tags.mjs';
import { providerChecks } from '../profiles/accounts.mjs';
import { listAdapter } from '../profiles/lists.mjs';
import { applyLoad, LoadError } from '../profiles/load.mjs';
import { snapshotDefaults } from '../profiles/snapshot.mjs';
import { retiredPluginsAdapter } from '../retired-plugins.mjs';
import { EXIT, worstExit } from '../schema.mjs';
import { listScopes } from '../scope.mjs';
import { signingAdapter } from '../signing.mjs';
import { archiveValues, parseToolArchives, placeListArchives, placeToolArchives } from '../tool-archive.mjs';
import { approveCommand, jobs, profileRoot, UsageError } from './context.mjs';
import { approvalDigest, planLogin, recoverLogins } from './load-login.mjs';
import { checkAgain, loadContext, prepare, survey, targetOf } from './load-plan.mjs';
import { changeLines, copiesWithStatus, describeActions, findingLines, progressLines, resultLines, scopeReport, signingWarnings } from './load-report.mjs';

// The profile's scopes as agenv ui offers them, each read and checked as --scope <name> would be
// (listScopes in src/scope.mjs). It reads only.
export async function loadScopes(values, m) {
  const { dataRoot, profile } = profileRoot(values, m.env);
  const { listCtx } = await loadContext(profile, dataRoot, m);
  return { status: 'satisfied', scopes: listScopes({ dataRoot, profile, ctx: listCtx }) };
}

// What this load was asked for: the profile, named or the snapshot repository's, and whether this machine is a runner.
async function readJob(values, m) {
  const fallback = !values['data-root'] && !m.env.AGENV_DATA_ROOT ? snapshotDefaults(m.home).localPath : null;
  const useSnapshot = fallback && existsSync(path.join(fallback, 'manifest.json'));
  const { dataRoot, profile: whole } = profileRoot(useSnapshot ? { ...values, 'data-root': fallback } : values, m.env);
  let role;
  try { role = await localMachineRole(dataRoot, { platform: m.platform, env: m.env }) ?? ''; }
  catch (e) { throw new UsageError('could not read the machine register: ' + e.message); }
  const runner = /\brunner\b/i.test(role) && !/\bleader\b/i.test(role);
  return { whole, dataRoot, values, includeSecrets: Boolean(values['include-secrets']), runner };
}

export async function load(values, m) {
  const parallel = jobs(values);
  const archives = parseToolArchives(values);
  const job = await readJob(values, m);
  const { whole, dataRoot } = job;
  // The load log is filed by the day in the profile's zone, the one its snapshot tags are named in.
  const { timeZone } = tagSettings(whole);
  const part = await prepare(job, m);
  const { ctx, scope, scopedLists, own, profile, coverage } = part;
  if (values['recover-login'] && !scope && !coverage.complete) {
    const { files, directories, signing } = coverage.missing;
    return { status: 'failed', exitCode: EXIT.failure, coverage, lines: [
      'Incomplete profile. Missing files: ' + files + ', directories: ' + directories + ', signing records: ' + signing + '. Restore the missing data and preview again.',
    ] };
  }
  const held = await survey(job, part, archives, m);
  const { select, inventory, lists } = held;
  const selection = selectPlan({ pick: values.pick, defer: values.defer, plan: held.plan, target: (a) => targetOf(a, m), home: m.home });
  const { planned, deferred } = selection;
  const actions = describeActions(selection, held, m);
  const beforeApply = (a) => (a.blocked ? 'blocked' : 'planned');
  const copies = own ? await readCopies(own, ctx, new Map((inventory?.tools ?? []).map((t) => [t.id, t]))) : [];
  const checks = providerChecks(m.platform, profile, scopedLists);
  const login = values['recover-login'] ? planLogin({ whole, scopedLists, lists, select, providers: checks.providerChecks ?? [] }) : null;
  const approvedPlan = login ? { ...planned, digest: approvalDigest(planned, login) } : planned;
  const found = compare({ actions: [...actions, ...deferred], chosen: actions, deferred, picked: Boolean(values.pick?.length), failures: inventory?.failures, lists, missing: part.missing });
  const warnings = signingWarnings(part, planned, dataRoot);
  const report = { plan: { digest: approvedPlan.digest, actions, ...(login ? { recoverLogin: login.accounts } : {}) }, ...(deferred.length ? { deferred } : {}), coverage, check: found.check, lists: lists.report, ...(planned.derived.length ? { derived: planned.derived } : {}), ...scopeReport(part, held, planned, copiesWithStatus(own, copies, planned, beforeApply), beforeApply), ...checks, ...(login?.review ?? {}), ...(warnings.length ? { warnings } : {}) };
  const findings = findingLines(part, held, { planned, warnings, copies, login, check: found.check, actions });
  const wanted = scope ? 'scope ' + scope.name : 'profile';
  if (!actions.length && !login) {
    const said = !found.check.matches ? 'nothing to load, but this machine is not known to match the ' + wanted : warnings.length ? 'nothing else to load' : 'nothing to load; this machine already matches the ' + wanted;
    return { ...idle(found.check), ...report, lines: [...findings, said] };
  }
  const next = approveCommand('load', { ...values, 'data-root': dataRoot, 'tool-archive': archiveValues(archives) }, ['data-root', 'state-root', 'scope', 'pick', 'defer', 'include-secrets', 'jobs', 'tool-archive', 'recover-login'], approvedPlan.digest);
  const ask = (lines) => ({ status: 'needs-consent', exitCode: EXIT.userAction, ...report, next: next.argv, lines });
  if (!values.approve) return ask([...findings, ...changeLines(actions, deferred), 'to apply this plan run: ' + next.line]);
  // A refused approval is answered before the journal opens, since opening it creates the state
  // root, and a stale or forged request must leave the machine as it was.
  if (values.approve !== approvedPlan.digest) return ask(['approval does not name this plan; to apply the current plan run: ' + next.line]);
  await placeToolArchives(held.checked, ctx);
  const placed = await placeListArchives(held.checkedLists, ctx);
  try {
    const { run, restored } = await apply({ job, part, held, planned: approvedPlan, actions, deferred, found, report, warnings, wanted, placed, parallel, timeZone }, m);
    return login && run.exitCode === EXIT.ok ? await recoverLogins(login, restored, { changed: actions.length > 0, ctx, m }) : restored;
  } catch (e) {
    if (e instanceof LoadError) return ask([e.message + '; to apply the current plan run: ' + next.line]);
    throw e;
  }
}

// Carries the approved plan out, reads the machine again and answers with what that found.
async function apply({ job, part, held, planned, actions, deferred, found, report, warnings, wanted, placed, parallel, timeZone }, m) {
  const { ctx, itemCtx, own, tools, profile } = part;
  const { signing, lists } = held;
  const adapters = Object.fromEntries(tools.ids().filter((id) => tools.get(id).lifecycle).map((id) => [id, executorAdapter(tools.get(id), ctx)]));
  if (signing) adapters['signing-keys'] = signingAdapter({ ...ctx, dataRoot: job.dataRoot, gpg: signing.gpg, configuredGpg: m.platform === 'win32' ? profile.git?.gpgProgram?.windows : null });
  adapters.lists = listAdapter({ profile: held.listed, ctx: itemCtx, archives: placed, planned: planned.plan.actions });
  adapters['retired-plugins'] = retiredPluginsAdapter(ctx);
  const run = await applyLoad({ planned, approval: job.values.approve, stateRoot: m.stateRoot, journal: m.journal(), knownFolderContext: ctx, jobs: parallel, adapters, signal: m.signal, timeZone, onProgress: m.progress ? progressLines(actions, m.progress) : undefined });
  const results = run.results.map((r) => ({ actionId: r.actionId, operation: r.operation, status: r.status, summary: r.evidence[0]?.summary, ...(r.evidence.length > 1 ? { steps: r.evidence.slice(1).map((e) => e.summary) } : {}) }));
  const outcome = new Map(results.map((r) => [r.actionId, r.status]));
  const afterApply = (a) => outcome.get(a.action.actionId) ?? 'planned';
  // Each own copy is read again, and for each one this run installed, which copy a fresh login shell
  // starts; another copy winning there is a warning, never a failure.
  const after = own ? copiesWithStatus(own, await readCopies(own, ctx), planned, afterApply) : [];
  const launched = own ? new Map((await launchesOf(own, after.filter((c) => c.status === 'changed'), ctx)).map((c) => [c.id, c])) : new Map();
  const copies = after.map((c) => launched.get(c.id) ?? c);
  const restart = [...ctx.restartNeeded];
  const again = !results.length ? found : m.signal?.aborted ? notRead('the load was cancelled before it was read again', EXIT.cancelled)
    : await checkAgain(job, m, { actions, deferred, results, restart, tools, ctx }).catch((e) => notRead('reading it again failed: ' + e.message, EXIT.failure));
  const exitCode = worstExit([run.exitCode, again.exitCode]);
  return { run, restored: { status: exitCode === 0 ? 'changed' : 'failed', exitCode, ...report, check: again.check, lists: again.lists ?? lists.report, ...(restart.length ? { restartNeeded: restart } : {}), ...scopeReport(part, held, planned, copies, afterApply), runId: run.runId, ...(run.log ? { log: run.log } : {}), ...(run.logError ? { logError: run.logError } : {}), results, lines: resultLines({ warnings, results, check: again.check, wanted, run, restart, copies }) } };
}
