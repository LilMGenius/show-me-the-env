// agenv tags: the YYYYMMDD-HHMMSS tags an approved save puts on its commit in the profile repository
// (src/profile-tags.mjs). list, the default, shows each tag with its commit, date and where it lives, the kept
// number and zone and what the retention deletes, and changes nothing. create tags a chosen commit (the one a
// machine image will be built from) and prune deletes the tags beyond the kept number; each prints a preview and
// its digest and acts only when --approve names that digest, as save and load do.
import { existsSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { digest } from '../canonical.mjs';
import { allNames, dropTags, gitAt, isoIn, listTags, placeTag, readTags, retention, tagName, tagSettings } from '../profile-tags.mjs';
import { EXIT } from '../schema.mjs';
import { snapshotDefaults } from '../snapshot.mjs';
import { approveCommand, profileRoot, UsageError } from './context.mjs';

const WORDS = ['list', 'create', 'prune'];
const short = (sha) => (sha ? sha.slice(0, 12) : '-');
const where = (t) => (t.remote === null ? 'here' : t.local && t.remote ? 'here and on origin' : t.local ? 'here only' : 'on origin only');

export async function tags(values, m) {
  const [word = 'list', ...extra] = m.args ?? [];
  if (!WORDS.includes(word) || extra.length) throw new UsageError('agenv tags takes list (the default), create [--commit <rev>] or prune, not: ' + [word, ...extra].join(' '));
  if (values.commit !== undefined && word !== 'create') throw new UsageError('--commit belongs to agenv tags create');
  if (values.approve !== undefined && word === 'list') throw new UsageError('agenv tags list changes nothing, so it takes no --approve');
  // Like save: --data-root or AGENV_DATA_ROOT, else the snapshot repository save commits into.
  const named = values['data-root'] || m.env.AGENV_DATA_ROOT;
  const { dataRoot, profile } = profileRoot(named ? values : { ...values, 'data-root': snapshotRoot(m) }, m.env);
  const settings = tagSettings(profile, path.join(dataRoot, 'manifest.json'));
  await mustBeRepository(dataRoot, m.env);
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
  return ['profile tags in ' + dataRoot + (origin ? ', origin ' + origin : ', no origin remote'), 'keeps the newest ' + settings.keep + ' (snapshotTags.keep), names written in ' + settings.timeZone + (settings.zoneFrom === 'profile' ? ' (snapshotTags.timeZone)' : " (this machine's zone; set snapshotTags.timeZone to fix one)")];
}

async function list(m, dataRoot, settings) {
  const { state, ...view } = await listTags(dataRoot, m.env, settings, { optionalRemote: true });
  const mark = (name) => (view.retention.prune.includes(name) ? '  deleted by prune and the next save' : view.retention.nextSave.includes(name) ? '  deleted by the next save' : '');
  const lines = [
    ...settingLines(dataRoot, view.origin, settings),
    ...(state.unreachable ? ['origin could not be reached; only the tags here are listed'] : []),
    ...(view.tags.length ? view.tags.map((t) => t.name + '  ' + short(t.commit) + '  ' + (t.date ?? 'date unknown, commit not fetched') + '  ' + where(t) + mark(t.name)) : ['no profile tags yet']),
    'prune deletes now: ' + (view.retention.prune.join(', ') || 'nothing'),
    'the next save deletes: ' + (view.retention.nextSave.join(', ') || 'nothing'),
    ...(view.others.length ? [view.others.length + ' other tag(s) are never touched: ' + view.others.join(', ')] : []),
  ];
  return { status: 'satisfied', exitCode: EXIT.ok, dataRoot, origin: view.origin, keep: settings.keep, timeZone: settings.timeZone, timeZoneFrom: settings.zoneFrom, tags: view.tags, retention: view.retention, others: view.others, lines };
}

async function create(values, m, dataRoot, settings) {
  const git = await gitAt(dataRoot, m.env);
  const rev = values.commit ?? 'HEAD';
  const found = await git(['rev-parse', '--verify', '-q', rev + '^{commit}'], { allowFail: true });
  if (!found.ok) throw new UsageError(rev + ' is not a commit of ' + dataRoot);
  const commit = found.out.trim();
  const seconds = Number((await git(['show', '-s', '--format=%ct', commit])).out.trim());
  const name = tagName(seconds, settings.timeZone);
  const state = await readTags(dataRoot, m.env);
  const holders = [state.local.get(name)?.commit, state.remote?.get(name)].filter((h) => h && h !== commit);
  const base = { dataRoot, origin: state.origin };
  if (holders.length) {
    const error = name + ' already names ' + short(holders[0]) + ', another commit made in the same second, so ' + short(commit) + ' cannot take that name; tag a commit made in another second';
    return { status: 'conflict', exitCode: EXIT.conflict, ...base, tag: { name, commit, heldBy: holders[0] }, error, lines: [error] };
  }
  const addLocal = !state.local.has(name);
  const addRemote = Boolean(state.remote) && !state.remote.has(name);
  if (!addLocal && !addRemote) return { status: 'satisfied', exitCode: EXIT.ok, ...base, tag: { name, commit }, lines: [short(commit) + ' is already tagged ' + name + (state.remote ? ' here and on origin' : '')] };
  const after = retention([...allNames(state), name], settings.keep).prune;
  const preview = { name, commit, date: isoIn(seconds, settings.timeZone), local: addLocal, remote: addRemote, prunedAfter: after };
  preview.digest = digest({ action: 'tags-create', dataRoot, name, commit, local: addLocal, remote: addRemote });
  const lines = ['tag ' + short(commit) + ' (made ' + preview.date + ') ' + name + (addLocal ? ' here' : '') + (addLocal && addRemote ? ' and' : '') + (addRemote ? ' on origin' : ''), ...(after.length ? ['beyond the newest ' + settings.keep + ', prune and the next save would then delete: ' + after.join(', ')] : [])];
  const next = approveCommand(['tags', 'create'], { ...values, commit }, ['data-root', 'commit'], preview.digest);
  if (values.approve !== preview.digest) return consent(values, base, preview, next, lines, 'create it');
  await placeTag(dataRoot, m.env, state, name, commit);
  return { status: 'changed', exitCode: EXIT.ok, ...base, tag: { name, commit }, lines: ['tagged ' + short(commit) + ' ' + name + (addLocal ? ' here' : '') + (addLocal && addRemote ? ' and' : '') + (addRemote ? ' on origin' : '')] };
}

async function prune(values, m, dataRoot, settings) {
  const { state, ...view } = await listTags(dataRoot, m.env, settings);
  const base = { dataRoot, origin: view.origin, keep: settings.keep };
  const drop = view.tags.filter((t) => view.retention.prune.includes(t.name)).map((t) => ({ name: t.name, commit: t.commit, local: t.local, remote: Boolean(t.remote) }));
  if (!drop.length) return { status: 'satisfied', exitCode: EXIT.ok, ...base, lines: ['nothing to prune: ' + view.tags.length + ' profile tag(s), the newest ' + settings.keep + ' are kept'] };
  const preview = { delete: drop };
  preview.digest = digest({ action: 'tags-prune', dataRoot, keep: settings.keep, delete: drop });
  const lines = drop.map((t) => 'delete tag ' + t.name + ' (' + short(t.commit) + ')' + (t.local ? ' here' : '') + (t.local && t.remote ? ' and' : '') + (t.remote ? ' on origin' : ''));
  const next = approveCommand(['tags', 'prune'], values, ['data-root'], preview.digest);
  if (values.approve !== preview.digest) return consent(values, base, preview, next, [...lines, 'the newest ' + settings.keep + ' are kept (snapshotTags.keep)'], 'delete them');
  await dropTags(dataRoot, m.env, state, drop.map((t) => t.name));
  return { status: 'changed', exitCode: EXIT.ok, ...base, deleted: drop.map((t) => t.name), lines: drop.map((t) => 'deleted tag ' + t.name + (t.local ? ' here' : '') + (t.local && t.remote ? ' and' : '') + (t.remote ? ' on origin' : '')) };
}

// A preview, or an --approve whose digest is not this preview's: nothing changes and the exact command to approve is printed.
function consent(values, base, preview, next, lines, what) {
  const stale = values.approve !== undefined ? [values.approve + ' is not the digest of this preview, so nothing changed'] : [];
  return { status: 'needs-consent', exitCode: EXIT.userAction, ...base, preview, next: next.argv, lines: [...stale, ...lines, 'to ' + what + ' run: ' + next.line] };
}
