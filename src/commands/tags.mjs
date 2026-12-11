// agenv tags: the v<YY>.<MMDD>.<HHMMSS> tags on the commits of the profile repository (src/profile-tags.mjs, which
// owns which commits get tags, their names and the retention). sync tags every commit no tag reaches yet, renames
// the tags of the old YYYYMMDD-HHMMSS shape and keeps the newest snapshotTags.keep; the profile repository's push
// workflow runs it, and a save tags nothing. list, the
// default, shows each tag with its commit, date and where it lives, the kept number and zone, and what prune and the
// next sync delete, and changes nothing. create tags a chosen commit by hand (the one a machine image will be built
// from) and prune deletes the tags beyond the kept number. sync, create and prune each print a preview and its digest
// and act only when --approve names that digest, as save and load do.
import { existsSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { digest } from '../canonical.mjs';
import { allNames, applyTags, gitAt, isOldTag, isoIn, isShallow, listTags, nameFor, namingZone, readTags, renamed, retention, syncPlan, tagsOn, tagSettings } from '../profile-tags.mjs';
import { EXIT } from '../schema.mjs';
import { snapshotDefaults } from '../snapshot.mjs';
import { approveCommand, profileRoot, UsageError } from './context.mjs';

const WORDS = ['list', 'sync', 'create', 'prune'];
const short = (sha) => (sha ? sha.slice(0, 12) : '-');
const where = (t) => (t.remote === null ? 'here' : t.local && t.remote ? 'here and on origin' : t.local ? 'here only' : 'on origin only');
const places = (t) => (t.local ? ' here' : '') + (t.local && t.remote ? ' and' : '') + (t.remote ? ' on origin' : '');

export async function tags(values, m) {
  const [word = 'list', ...extra] = m.args ?? [];
  if (!WORDS.includes(word) || extra.length) throw new UsageError('agenv tags takes list (the default), sync, create [--commit <rev>] or prune, not: ' + [word, ...extra].join(' '));
  if (values.commit !== undefined && word !== 'create') throw new UsageError('--commit belongs to agenv tags create');
  if (values.approve !== undefined && word === 'list') throw new UsageError('agenv tags list changes nothing, so it takes no --approve');
  // Like save: --data-root or AGENV_DATA_ROOT, else the snapshot repository save commits into.
  const named = values['data-root'] || m.env.AGENV_DATA_ROOT;
  const { dataRoot, profile } = profileRoot(named ? values : { ...values, 'data-root': snapshotRoot(m) }, m.env);
  const settings = tagSettings(profile, path.join(dataRoot, 'manifest.json'));
  await mustBeRepository(dataRoot, m.env);
  if (word === 'sync') return sync(values, m, dataRoot, settings);
  if (word === 'create') return create(values, m, dataRoot, settings);
  if (word === 'prune') return prune(values, m, dataRoot, settings);
  return list(m, dataRoot, settings);
}

function snapshotRoot(m) {
  const d = snapshotDefaults(m.home);
  if (!existsSync(path.join(d.localPath, 'manifest.json'))) throw new UsageError('no snapshot repository at ' + d.localPath + ' and no --data-root; name the profile repository with --data-root');
  return d.localPath;
}

// A tag names a commit of the profile's own history, so the data root must be the top of a git repository.
async function mustBeRepository(dataRoot, env) {
  const git = await gitAt(dataRoot, env);
  const top = await git(['rev-parse', '--show-toplevel'], { allowFail: true });
  if (!top.ok || realpathSync(path.resolve(top.out.trim())) !== realpathSync(dataRoot)) throw new UsageError(dataRoot + ' is not the top of a git repository; profile tags live in the profile repository');
}

function settingLines(dataRoot, origin, settings) {
  return ['profile tags in ' + dataRoot + (origin ? ', origin ' + origin : ', no origin remote'), 'keeps the newest ' + settings.keep + ' (snapshotTags.keep), ' + (settings.zoneFrom === 'profile' ? 'names written in ' + settings.timeZone + ' (snapshotTags.timeZone)' : 'and names no tag until the profile sets snapshotTags.timeZone; dates are shown in ' + settings.timeZone + ", this machine's zone")];
}

async function list(m, dataRoot, settings) {
  const { state, ...view } = await listTags(dataRoot, m.env, settings, { optionalRemote: true });
  // What a sync would do from this checkout now, when it can be known.
  const blocked = settings.zoneFrom !== 'profile' ? 'what the next sync does is not known: it names no tag until the profile sets snapshotTags.timeZone'
    : state.unreachable ? 'what the next sync does is not known: origin could not be reached'
    : (await isShallow(dataRoot, m.env)) ? 'what the next sync does is not known: this checkout is a shallow clone, and sync needs the whole history'
    : null;
  const next = blocked ? null : await syncPlan(dataRoot, m.env, settings, settings.timeZone, state);
  const nextSync = next ? next.delete.map((d) => d.name) : null;
  const mark = (name) => (view.retention.prune.includes(name) ? '  deleted by prune and the next sync' : nextSync?.includes(name) ? '  deleted by the next sync' : '');
  const lines = [
    ...settingLines(dataRoot, view.origin, settings),
    ...(state.unreachable ? ['origin could not be reached; only the tags here are listed'] : []),
    ...(view.tags.length ? view.tags.map((t) => t.name + '  ' + short(t.commit) + '  ' + (t.date ?? 'date unknown, commit not fetched') + '  ' + where(t) + mark(t.name)) : ['no profile tags yet']),
    'prune deletes now: ' + (view.retention.prune.join(', ') || 'nothing'),
    ...(next ? ['the next sync tags: ' + (next.create.map((c) => short(c.commit) + ' ' + c.name).join(', ') || 'nothing'), ...(next.rename.length ? ['the next sync renames: ' + next.rename.map((r) => r.from + ' to ' + r.to).join(', ')] : []), 'the next sync deletes: ' + (nextSync.join(', ') || 'nothing')] : [blocked]),
    ...(view.old.length ? [view.old.length + ' tag(s) of the old YYYYMMDD-HHMMSS shape, which only sync touches: ' + view.old.join(', ')] : []),
    ...(view.others.length ? [view.others.length + ' other tag(s) are never touched: ' + view.others.join(', ')] : []),
  ];
  // A save deletes no tag, so nextSave, which the screen reads, stays empty.
  const retained = { prune: view.retention.prune, nextSync, nextSave: [] };
  return { status: 'satisfied', exitCode: EXIT.ok, dataRoot, origin: view.origin, keep: settings.keep, timeZone: settings.timeZone, timeZoneFrom: settings.zoneFrom, tags: view.tags, retention: retained, sync: next, ...(blocked ? { syncBlocked: blocked } : {}), old: view.old, others: view.others, lines };
}

// The push workflow's command: the preview of syncPlan, applied only with its digest.
async function sync(values, m, dataRoot, settings) {
  const zone = namingZone(settings, path.join(dataRoot, 'manifest.json'));
  const state = await readTags(dataRoot, m.env);
  const plan = await syncPlan(dataRoot, m.env, settings, zone, state);
  const base = { dataRoot, origin: state.origin, keep: settings.keep, timeZone: zone };
  if (!plan.create.length && !plan.rename.length && !plan.delete.length) return { status: 'satisfied', exitCode: EXIT.ok, ...base, lines: ['nothing to sync: a tag reaches every commit HEAD reaches, and at most the newest ' + settings.keep + ' are kept (snapshotTags.keep)'] };
  const preview = { create: plan.create, rename: plan.rename, delete: plan.delete };
  preview.digest = digest({ action: 'tags-sync', dataRoot, keep: settings.keep, timeZone: zone, ...preview });
  const why = (d) => (isOldTag(d.name) ? ': the old shape, and ' + renamed(d.name) + ' would be beyond the newest ' + settings.keep : ': beyond the newest ' + settings.keep);
  const lines = [
    ...plan.create.map((c) => 'tag ' + short(c.commit) + ' (made ' + c.date + ') ' + c.name + places(c)),
    ...plan.rename.map((r) => 'rename tag ' + r.from + ' (' + short(r.commit) + ') to ' + r.to + places(r)),
    ...plan.delete.map((d) => 'delete tag ' + d.name + ' (' + short(d.commit) + ')' + places(d) + why(d)),
  ];
  const next = approveCommand(['tags', 'sync'], values, ['data-root'], preview.digest);
  if (values.approve !== preview.digest) return consent(values, base, preview, next, lines, 'apply it');
  await applyTags(dataRoot, m.env, state, { place: [...plan.create, ...plan.rename.map((r) => ({ name: r.to, commit: r.commit }))], drop: [...plan.rename.map((r) => r.from), ...plan.delete.map((d) => d.name)] });
  return {
    status: 'changed', exitCode: EXIT.ok, ...base, tagged: plan.create.map((c) => ({ name: c.name, commit: c.commit })), renamed: plan.rename.map((r) => ({ from: r.from, to: r.to, commit: r.commit })), deleted: plan.delete.map((d) => d.name),
    lines: [...plan.create.map((c) => 'tagged ' + short(c.commit) + ' ' + c.name + places(c)), ...plan.rename.map((r) => 'renamed tag ' + r.from + ' to ' + r.to + places(r)), ...plan.delete.map((d) => 'deleted tag ' + d.name + places(d))],
  };
}

async function create(values, m, dataRoot, settings) {
  const zone = namingZone(settings, path.join(dataRoot, 'manifest.json'));
  const git = await gitAt(dataRoot, m.env);
  const rev = values.commit ?? 'HEAD';
  const found = await git(['rev-parse', '--verify', '-q', rev + '^{commit}'], { allowFail: true });
  if (!found.ok) throw new UsageError(rev + ' is not a commit of ' + dataRoot);
  const commit = found.out.trim();
  const seconds = Number((await git(['show', '-s', '--format=%ct', commit])).out.trim());
  const state = await readTags(dataRoot, m.env);
  // A commit that already carries a tag of the shape keeps that one, put where it is missing; any other commit
  // takes the name of its second, or the next free one.
  const [held] = tagsOn(state, commit);
  const name = held ?? nameFor(seconds, zone, new Set(allNames(state)));
  const base = { dataRoot, origin: state.origin };
  const addLocal = !state.local.has(name);
  const addRemote = Boolean(state.remote) && !state.remote.has(name);
  if (!addLocal && !addRemote) return { status: 'satisfied', exitCode: EXIT.ok, ...base, tag: { name, commit }, lines: [short(commit) + ' is already tagged ' + name + (state.remote ? ' here and on origin' : '')] };
  const after = retention([...allNames(state), name], settings.keep).prune;
  const preview = { name, commit, date: isoIn(seconds, zone), local: addLocal, remote: addRemote, prunedAfter: after };
  preview.digest = digest({ action: 'tags-create', dataRoot, name, commit, local: addLocal, remote: addRemote });
  const lines = ['tag ' + short(commit) + ' (made ' + preview.date + ') ' + name + places({ local: addLocal, remote: addRemote }), ...(after.length ? ['beyond the newest ' + settings.keep + ', prune and the next sync would then delete: ' + after.join(', ')] : [])];
  const next = approveCommand(['tags', 'create'], { ...values, commit }, ['data-root', 'commit'], preview.digest);
  if (values.approve !== preview.digest) return consent(values, base, preview, next, lines, 'create it');
  await applyTags(dataRoot, m.env, state, { place: [{ name, commit }] });
  return { status: 'changed', exitCode: EXIT.ok, ...base, tag: { name, commit }, lines: ['tagged ' + short(commit) + ' ' + name + places({ local: addLocal, remote: addRemote })] };
}

async function prune(values, m, dataRoot, settings) {
  const { state, ...view } = await listTags(dataRoot, m.env, settings);
  const base = { dataRoot, origin: view.origin, keep: settings.keep };
  const drop = view.tags.filter((t) => view.retention.prune.includes(t.name)).map((t) => ({ name: t.name, commit: t.commit, local: t.local, remote: Boolean(t.remote) }));
  if (!drop.length) return { status: 'satisfied', exitCode: EXIT.ok, ...base, lines: ['nothing to prune: ' + view.tags.length + ' profile tag(s), the newest ' + settings.keep + ' are kept'] };
  const preview = { delete: drop };
  preview.digest = digest({ action: 'tags-prune', dataRoot, keep: settings.keep, delete: drop });
  const lines = drop.map((t) => 'delete tag ' + t.name + ' (' + short(t.commit) + ')' + places(t));
  const next = approveCommand(['tags', 'prune'], values, ['data-root'], preview.digest);
  if (values.approve !== preview.digest) return consent(values, base, preview, next, [...lines, 'the newest ' + settings.keep + ' are kept (snapshotTags.keep)'], 'delete them');
  await applyTags(dataRoot, m.env, state, { drop: drop.map((t) => t.name) });
  return { status: 'changed', exitCode: EXIT.ok, ...base, deleted: drop.map((t) => t.name), lines: drop.map((t) => 'deleted tag ' + t.name + places(t)) };
}

// A preview, or an --approve whose digest is not this preview's: nothing changes and the exact command to approve is printed.
function consent(values, base, preview, next, lines, what) {
  const stale = values.approve !== undefined ? [values.approve + ' is not the digest of this preview, so nothing changed'] : [];
  return { status: 'needs-consent', exitCode: EXIT.userAction, ...base, preview, next: next.argv, lines: [...stale, ...lines, 'to ' + what + ' run: ' + next.line] };
}
