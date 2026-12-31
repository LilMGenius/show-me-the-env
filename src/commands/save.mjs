// agenv save: capture this machine into the profile's data root. Without --approve it prints the
// preview and its digest and changes nothing; with the digest of that exact preview it writes.
import { readPolicy } from '../collect.mjs';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { whichAll } from '../adapters.mjs';
import { sha256 } from '../canonical.mjs';
import { builtinRegistry, inspect, toolEnv } from '../inventory.mjs';
import { pinConflicts, toolPackages } from '../package-owners.mjs';
import { readLists } from '../profiles/lists.mjs';
import { profileDocuments, signingAgent } from '../profiles/files.mjs';
import { expandTokens } from '../portable.mjs';
import { run } from '../runtime.mjs';
import { commitSave, prepareSave, preview, SaveError } from '../profiles/save.mjs';
import { EXIT } from '../schema.mjs';
import { exportSigning } from '../signing.mjs';
import { ensureSnapshot, publishSnapshot, remoteOf, SnapshotError } from '../profiles/snapshot.mjs';
import { APPLICATION_ROOT } from '../roots.mjs';
import { approveCommand, cliProxyApiHome, knownTools, profileRoot, UsageError } from './context.mjs';
import { withTools } from '../profiles/manifest.mjs';
import { providerChecks } from '../profiles/accounts.mjs';
import { adviceLines, modelAdvice } from '../profiles/model-advice.mjs';

// With no --data-root and no AGENV_DATA_ROOT, save goes to the snapshot repository S that
// snapshotDefaults names; --create makes S first. An approved save into S is committed and pushed.
// A list entry as the preview names it: a string as it is, an object entry (keepRunning) by its id.
const listWord = (v) => (v !== null && typeof v === 'object' ? v.id ?? JSON.stringify(v) : v);

export async function save(values, m) {
  let snapshot = null;
  if (!values['data-root'] && !m.env.AGENV_DATA_ROOT) {
    try { snapshot = await ensureSnapshot(m, { create: Boolean(values.create) }); }
    catch (e) { if (e instanceof SnapshotError) return { status: 'failed', exitCode: e.code === 'no-snapshot' ? EXIT.invalidInput : EXIT.failure, error: e.code, lines: [e.message] }; throw e; }
  }
  const { dataRoot, profile: saved } = profileRoot(snapshot ? { ...values, 'data-root': snapshot.dataRoot } : values, m.env);
  const manifest = path.join(dataRoot, 'manifest.json');
  const registry = await builtinRegistry();
  // m.ctx stands in for the programs the lists are read from (ctx.freshWhich), in tests, as it does for load.
  const listCtx = { ...m.ctx, env: m.env, platform: m.platform, arch: m.arch, home: m.home, stateRoot: m.stateRoot, applicationRoot: APPLICATION_ROOT, cliProxyApiHome: cliProxyApiHome(saved, m.home, m.platform) };
  const checkPins = (profile) => {
    listCtx.ownedPackages = toolPackages(profile, registry, 'npm');
    const conflicts = pinConflicts(profile, listCtx.ownedPackages);
    if (conflicts.length) throw new UsageError(manifest + ' has invalid tool pins: ' + conflicts.join('; '));
  };
  checkPins(saved);
  // --select adds tools to the profile: their pins and settings files join the manifest in this
  // same preview, so the person approves the new selection together with what it captures.
  let profile = saved;
  let manifestBytes = null;
  if (values.select) {
    const ids = knownTools([...new Set(values.select.split(',').map((s) => s.trim()).filter(Boolean))], registry, '--select');
    const inventory = await inspect({ registry, select: ids, ctx: { env: m.env, platform: m.platform, home: m.home } });
    profile = withTools(saved, ids, inventory, (id) => Boolean(registry.get(id)?.lifecycle));
    checkPins(profile);
  } else {
    const agent = signingAgent(saved);
    if (agent && !agent.collision && existsSync(expandTokens(agent.entry.live, { home: m.home, windows: m.platform === 'win32' }))) {
      profile = { ...saved, files: [...(saved.files ?? []), agent.entry] };
    }
  }
  if (profile !== saved) {
    const now = readFileSync(manifest, 'utf8');
    const next = JSON.stringify(profile, null, 2) + '\n';
    if (next !== now) manifestBytes = Buffer.from(next);
  }
  const where = { ...providerChecks(m.platform, profile), ...(snapshot ? { snapshot: { dataRoot, repository: snapshot.repository, visibility: snapshot.visibility, created: snapshot.created } } : {}) };
  const documents = await profileDocuments(profile, m);
  let prepared = await prepareSave({ dataRoot, profile, home: m.home, platform: m.platform, cliProxyApiHome: listCtx.cliProxyApiHome, documents, includeSecrets: Boolean(values['include-secrets']), policy: await readPolicy(m.stateRoot) });
  if (manifestBytes) { prepared.entries.push({ repo: 'manifest.json', bytes: manifestBytes }); prepared = preview({ ...prepared, preview: null }); }
  // The manifest lists follow this machine: each is read from the program that owns it, or from the
  // settings file this same save writes, and a change joins the preview (src/profiles/lists.mjs).
  const fileText = (repo) => {
    const e = prepared.entries.find((x) => x.repo === repo);
    if (e) return e.bytes === null ? null : e.bytes.toString('utf8');
    return existsSync(path.join(dataRoot, repo)) ? readFileSync(path.join(dataRoot, repo), 'utf8') : null;
  };
  const lists = await readLists({ profile, ctx: listCtx, file: fileText });
  prepared.lists = lists.values;
  prepared.preserveLists = new Set(values['preserve-list']);
  for (const key of prepared.preserveLists) {
    if (!Object.hasOwn(lists.values, key) && !lists.skipped.some((list) => list.key === key)) {
      throw new UsageError('--preserve-list requires a captured list in this profile: ' + key);
    }
  }
  prepared.pins = await runningVersions(profile, m, registry);
  prepared = preview({ ...prepared, preview: null });
  prepared = await withHeldAndKeys(prepared, { dataRoot, profile, includeSecrets: Boolean(values['include-secrets']), m });
  prepared = await secretsStayPrivate(prepared, dataRoot, m);
  const p = prepared.preview;
  // A list a reader could not read is left as it is; a note says what a reader saved in its older spelling.
  const listNote = [...lists.skipped.map((s) => 'list ' + s.key + ' left as it is: ' + s.reason), ...lists.notes.map((n) => 'list ' + n.key + ': ' + n.note)];
  const lines = [...p.changes.map((c) => (c.after === null ? 'remove ' : c.before === null ? 'add ' : 'update ') + c.path), ...p.pinChanges.map((t) => 'pin ' + t.id + ' ' + t.from + ' -> ' + t.to), ...p.listChanges.map((l) => 'list ' + l.key + ': -' + l.removed.length + ' +' + l.added.length + [...l.removed.map((v) => ' -' + listWord(v)), ...l.added.map((v) => ' +' + listWord(v))].join('')), ...listNote, ...p.authRequirements.map((a) => 'not saved, sign in on the target machine: ' + a.repo), ...p.conflicts.map((c) => 'conflict ' + c.repo + ': ' + c.reason), ...p.refused.map((r) => 'refused ' + r.repo + ': ' + r.reason), ...p.failures.map((f) => 'failed ' + f.repo + ': ' + f.reason)];
  const report = { ...where, preview: { digest: p.digest, changes: p.changes, pinChanges: p.pinChanges, listChanges: p.listChanges, listsSkipped: lists.skipped, ...(lists.notes.length ? { listNotes: lists.notes } : {}), authRequirements: p.authRequirements, conflicts: p.conflicts, refused: p.refused, failures: p.failures } };
  const advice = modelAdvice(m);
  report.preview.modelAdvice = advice;
  lines.push(...adviceLines(advice));
  if (prepared.status === 'satisfied') return { status: 'satisfied', exitCode: EXIT.ok, ...report, lines: [...listNote, ...adviceLines(advice), lists.skipped.length ? 'nothing to save; everything this save could read matches the profile, and each list left as it is was not compared' : 'nothing to save; the profile matches this machine'] };
  if (p.blocked) return { status: prepared.status, exitCode: prepared.status === 'conflict' ? EXIT.conflict : EXIT.failure, ...report, lines };
  const next = approveCommand('save', values, ['data-root', 'state-root', 'select', 'include-secrets', 'preserve-list'], p.digest);
  if (!values.approve) return { status: 'needs-consent', exitCode: EXIT.userAction, ...report, next: next.argv, lines: [...lines, 'to write these changes run: ' + next.line] };
  try {
    const done = commitSave(prepared, { approval: values.approve });
    const pushed = snapshot && done.written.length ? await publishSnapshot(dataRoot, m, done.written) : null;
    return { status: done.status, exitCode: EXIT.ok, ...report, written: done.written, ...(pushed ? { pushed } : {}), lines: [...done.written.map((w) => 'wrote ' + w), ...listNote, ...(pushed ? ['pushed ' + pushed.commit.slice(0, 12) + ' to ' + snapshot.repository + ' (' + snapshot.visibility + ')'] : [])] };
  } catch (e) {
    if (e instanceof SaveError) return { status: 'needs-consent', exitCode: EXIT.userAction, ...report, next: next.argv, lines: [e.message + '; to write the current preview run: ' + next.line] };
    throw e;
  }
}

// The version each pinned tool has here, read the way doctor reads it, on the PATH a new terminal gets. An app
// whose version is read from its own files or package record counts as well as one that ran and said it; one that
// was started and failed keeps its pin.
async function runningVersions(profile, m, registry) {
  const ids = (profile.tools ?? []).filter((t) => t.version).map((t) => t.id);
  if (!ids.length) return {};
  const known = ids.filter((id) => registry.get(id));
  const inventory = await inspect({ registry, select: known, ctx: { ...m.ctx, env: await toolEnv(m), platform: m.platform, arch: m.arch, home: m.home } });
  return Object.fromEntries(inventory.tools.filter((t) => t.installed && t.executable !== false && t.route?.version).map((t) => [t.id, t.route.version]));
}

// Two kinds of secret a live file cannot carry. held names records the person keeps in the data
// root itself (an identity or login register): each joins the save when it differs from its
// committed copy. signingKeys names OpenPGP keys whose public halves and owner trust gpg exports
// (src/signing.mjs). Both stay out without --include-secrets, as every secrets/ path does.
async function withHeldAndKeys(prepared, { dataRoot, profile, includeSecrets, m }) {
  const held = profile.held ?? [];
  const keys = profile.signingKeys;
  if (!held.length && !keys) return prepared;
  for (const repo of held) {
    if (repo.startsWith('secrets/') && !includeSecrets) { prepared.authRequirements.push({ repo, adapterId: 'held', kind: 'login' }); continue; }
    const file = path.join(dataRoot, repo);
    if (!existsSync(file)) { prepared.failures.push({ repo, reason: 'a held record is missing from the data root' }); continue; }
    prepared.entries.push({ repo, bytes: readFileSync(file), held: true, committed: await committedDigest(dataRoot, repo, m) });
  }
  if (keys && !includeSecrets) prepared.authRequirements.push({ repo: keys.repo, adapterId: 'gpg', kind: 'login' });
  else if (keys) {
    try { for (const e of await exportSigning({ profile, env: m.env, platform: m.platform })) prepared.entries.push(e); }
    catch (e) { prepared.failures.push({ repo: keys.repo, reason: e.message }); }
  }
  return preview({ ...prepared, preview: null });
}

// The sha256 of a path's blob at HEAD, or null when git does not track it there.
async function committedDigest(dataRoot, repo, m) {
  const [git] = await whichAll('git', { env: m.env, platform: m.platform });
  if (!git) return null;
  const r = await run({ executable: git, args: ['-C', dataRoot, 'cat-file', 'blob', 'HEAD:' + repo], env: m.env, timeoutMs: 30_000 });
  return r.status === 'satisfied' ? r.stdout.sha256 : null;
}

// A secret written into the data root leaves the machine with the next push, so a save that would
// write any secrets/ path asks GitHub for the visibility of the data root's origin remote and is
// refused, with nothing written, unless that remote is private. A public or internal remote, a
// remote GitHub cannot name and a checkout with no origin at all are each refused: the last would
// publish its secrets wherever its first remote points. m.remoteOf stands in for GitHub in tests.
async function secretsStayPrivate(prepared, dataRoot, m) {
  if (!prepared.entries.some((e) => e.repo.startsWith('secrets/') && e.bytes !== null)) return prepared;
  let remote;
  try { remote = await (m.remoteOf ?? remoteOf)(dataRoot, m); }
  catch (e) { remote = { repository: null, visibility: null, error: e.message }; }
  if (remote.visibility === 'private') return prepared;
  const why = !remote.repository ? 'the data root has no GitHub origin remote' + (remote.error ? ' (' + remote.error + ')' : '') : remote.visibility ? remote.repository + ' is ' + remote.visibility : 'GitHub did not report the visibility of ' + remote.repository;
  prepared.refused.push({ repo: 'secrets/', reason: why + '; secrets are saved only into a private repository' });
  return preview({ ...prepared, preview: null });
}
