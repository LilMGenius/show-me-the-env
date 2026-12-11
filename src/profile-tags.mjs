// Profile tags. Every commit of the profile repository's branch gets a tag named for the second it was made,
// written as a semver version v<YY>.<MMDD>.<HHMMSS> in the profile's snapshotTags.timeZone, so a machine image can
// later restore from the commit one tag names. agenv tags sync places them, and the profile repository runs it on
// every push (docs/TAGS.md), so a commit is tagged alike whoever made it: a save, the ignored-file sync, a person by
// hand or on the web. Only the newest snapshotTags.keep tags of that shape are kept, locally and on origin, newest
// by semver order, which is time order; a tag of any other name is never touched. This module owns which commits
// get tags, their names and the retention; sync, create and prune only call it. Both keys live in the profile
// manifest, so every run keeps the same number and writes names in the same zone; the kept number a profile does
// not name is the product manifest's snapshotDefaults.tagKeep.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { APPLICATION_ROOT } from './commands/context.mjs';
import { findGit, gitIn } from './git.mjs';

export const KEEP = JSON.parse(readFileSync(path.join(APPLICATION_ROOT, 'manifest.json'), 'utf8')).snapshotDefaults?.tagKeep;
if (!Number.isInteger(KEEP) || KEEP < 1) throw new Error('the product manifest has no snapshotDefaults.tagKeep of at least 1');

export class TagError extends Error {
  constructor(message, exitCode) { super(message); this.exitCode = exitCode; }
}

const machineZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
const validZone = (zone) => { try { new Intl.DateTimeFormat('en-US', { timeZone: zone }); return true; } catch { return false; } };

// The kept number and the zone, from the profile manifest's snapshotTags; a value that is not one exits 2 naming its key.
export function tagSettings(profile, file = 'manifest.json') {
  const s = profile?.snapshotTags ?? {};
  if (typeof s !== 'object' || Array.isArray(s)) throw new TagError(file + ': snapshotTags must be an object with keep and timeZone', 2);
  const keep = 'keep' in s ? s.keep : KEEP;
  if (!Number.isInteger(keep) || keep < 1) throw new TagError(file + ': snapshotTags.keep must be a whole number of at least 1 (default ' + KEEP + '), not ' + JSON.stringify(s.keep), 2);
  const set = 'timeZone' in s;
  if (set && (typeof s.timeZone !== 'string' || !s.timeZone || !validZone(s.timeZone))) throw new TagError(file + ': snapshotTags.timeZone must be a time zone name such as UTC or Europe/Berlin, not ' + JSON.stringify(s.timeZone), 2);
  return { keep, timeZone: set ? s.timeZone : machineZone(), zoneFrom: set ? 'profile' : 'machine' };
}

// The zone tag names are written in, which only the profile may name: names are written on whichever machine runs
// agenv tags, the push workflow's among them, and that one runs in UTC.
export function namingZone(settings, file = 'manifest.json') {
  if (settings.zoneFrom !== 'profile') throw new TagError(file + ': snapshotTags.timeZone is not set; tag names are written in the profile\'s own zone, so name one, such as UTC or Europe/Berlin', 2);
  return settings.timeZone;
}

function wall(seconds, timeZone) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(new Date(seconds * 1000));
  const p = Object.fromEntries(parts.map((x) => [x.type, x.value]));
  return { ...p, year: p.year.padStart(4, '0') };
}

// A name holds a wall time as three plain numbers: major the year after 2000, minor month * 100 + day, patch
// hour * 10000 + minute * 100 + second. Semver numbers carry no leading zero, and semver order is then time order.
const SHAPE = /^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/;
const nameOf = (t) => 'v' + (t.year - 2000) + '.' + (t.month * 100 + t.day) + '.' + (t.hour * 10000 + t.minute * 100 + t.second);
const real = (t) => Number.isSafeInteger(t.year) && t.year >= 2000 && t.month >= 1 && t.month <= 12 && t.day >= 1 && t.day <= new Date(Date.UTC(t.year, t.month, 0)).getUTCDate() && t.hour < 24 && t.minute < 60 && t.second < 60;

// The wall time a name of the shape holds, or null for any other name: v1, v1.2.3, a month 13 or a 30 February.
function wallOf(name) {
  const m = SHAPE.exec(name);
  if (!m) return null;
  const [major, minor, patch] = m.slice(1).map(Number);
  const t = { year: major + 2000, month: Math.floor(minor / 100), day: minor % 100, hour: Math.floor(patch / 10000), minute: Math.floor(patch / 100) % 100, second: patch % 100 };
  return real(t) ? t : null;
}

export const isTag = (name) => wallOf(name) !== null;

// Semver order of two names of the shape, which is the order of the seconds they hold; never their text order,
// which puts v27.930.235959 (30 September) after v27.1001.0 (1 October).
export function compareTags(a, b) {
  const [x, y] = [a, b].map((n) => SHAPE.exec(n).slice(1).map(Number));
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
}

const newestFirst = (names) => [...new Set(names.filter(isTag))].sort((a, b) => compareTags(b, a));

export function tagName(seconds, timeZone) {
  const p = wall(seconds, timeZone);
  const t = { year: Number(p.year), month: Number(p.month), day: Number(p.day), hour: Number(p.hour), minute: Number(p.minute), second: Number(p.second) };
  if (t.year < 2000) throw new TagError('a commit made ' + isoIn(seconds, timeZone) + ' has no tag name: names count the years from 2000', 2);
  return nameOf(t);
}

// One second later on the wall clock: v26.1211.121158 after v26.1211.121157, v27.101.0 after v26.1231.235959.
function later(name) {
  const t = wallOf(name);
  const d = new Date(Date.UTC(t.year, t.month - 1, t.day, t.hour, t.minute, t.second) + 1000);
  return nameOf({ year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(), hour: d.getUTCHours(), minute: d.getUTCMinutes(), second: d.getUTCSeconds() });
}

// The name a commit made at seconds takes: its own second in the zone, or the next second whose name no tag in
// taken holds, so names stay unique and a commit named after another one made in the same second gets the later name.
export function nameFor(seconds, timeZone, taken) {
  return free(tagName(seconds, timeZone), taken);
}

function free(name, taken) {
  while (taken.has(name)) name = later(name);
  return name;
}

// The shape saves tagged their commits with before the push tagged every commit: YYYYMMDD-HHMMSS, the second written
// in the zone the save ran in. renamed gives the same wall time in the new shape (20261211-121157 is v26.1211.121157),
// or null for a name of any other shape or one that is no real date and time. Only sync touches these names.
const OLD = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})$/;
export function renamed(name) {
  const m = OLD.exec(name);
  if (!m) return null;
  const [year, month, day, hour, minute, second] = m.slice(1).map(Number);
  const t = { year, month, day, hour, minute, second };
  return real(t) ? nameOf(t) : null;
}

export const isOldTag = (name) => renamed(name) !== null;

// The zone's offset from UTC at that second, as git writes it (+0900, -1000).
export function zoneOffset(seconds, timeZone) {
  const p = wall(seconds, timeZone);
  const minutes = Math.round((Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - seconds * 1000) / 60_000);
  const a = Math.abs(minutes);
  return (minutes < 0 ? '-' : '+') + String(Math.floor(a / 60)).padStart(2, '0') + String(a % 60).padStart(2, '0');
}

export function isoIn(seconds, timeZone) {
  const p = wall(seconds, timeZone);
  const o = zoneOffset(seconds, timeZone);
  return p.year + '-' + p.month + '-' + p.day + 'T' + p.hour + ':' + p.minute + ':' + p.second + o.slice(0, 3) + ':' + o.slice(3);
}

// The calendar day (YYYY-MM-DD) of an instant in milliseconds, in the zone; the day a log file is named by.
export function dayIn(ms, timeZone) {
  const p = wall(Math.floor(ms / 1000), timeZone);
  return p.year + '-' + p.month + '-' + p.day;
}

// The zone a profile's log days are written in: its manifest's snapshotTags.timeZone, else this machine's, also
// when no profile is chosen. A manifest that cannot be read is reported by the command that reads the profile, so
// here it leaves this machine's zone.
export function profileZone(dataRoot) {
  let profile;
  if (dataRoot) try { profile = JSON.parse(readFileSync(path.join(dataRoot, 'manifest.json'), 'utf8')); } catch { profile = undefined; }
  return tagSettings(profile).timeZone;
}

// What the retention keeps and deletes among these names: the newest keep names of the shape by semver order stay
// and every older one goes; a name of any other shape is in neither list.
export function retention(names, keep) {
  const ours = newestFirst(names);
  return { kept: ours.slice(0, keep), prune: ours.slice(keep) };
}

// git in dir, failing with exit 5 and the step's own words unless allowFail.
export async function gitAt(dir, env) {
  let git;
  try { git = await findGit(env); } catch (e) { throw new TagError(e.message + ' Profile tags need git.', 5); }
  return async (args, { allowFail = false } = {}) => {
    const r = await gitIn(git, dir, args, env);
    if (!r.ok && !allowFail) throw new TagError('git ' + args.find((a) => !a.startsWith('-') && !a.includes('=')) + ' failed in ' + dir + ': ' + (r.err.trim().slice(-2000) || 'no output'), 5);
    return r;
  };
}

const lines = (text) => text.split(/\r?\n/).filter(Boolean);

// The tags of the repository at dir and of its origin: name -> { commit, seconds } locally, name -> commit on
// origin (null when there is no origin, or, with optionalRemote, when origin cannot be reached).
export async function readTags(dir, env, { optionalRemote = false } = {}) {
  const git = await gitAt(dir, env);
  const local = new Map();
  const refs = await git(['for-each-ref', '--format=%(refname:strip=2)%09%(objectname)%09%(*objectname)%09%(committerdate:unix)%09%(*committerdate:unix)', 'refs/tags']);
  for (const line of lines(refs.out)) {
    const [name, object, peeled, date, peeledDate] = line.split('\t');
    local.set(name, { commit: peeled || object, seconds: Number(peeledDate || date) || null });
  }
  const url = await git(['remote', 'get-url', 'origin'], { allowFail: true });
  if (!url.ok) return { local, remote: null, origin: null };
  const ls = await git(['ls-remote', '--tags', 'origin'], { allowFail: optionalRemote });
  if (!ls.ok) return { local, remote: null, origin: url.out.trim(), unreachable: true };
  const remote = new Map();
  for (const line of lines(ls.out)) {
    const [sha, ref] = line.split('\t');
    const name = ref.replace(/^refs\/tags\//, '');
    if (name.endsWith('^{}')) remote.set(name.slice(0, -3), sha);
    else if (!remote.has(name)) remote.set(name, sha);
  }
  return { local, remote, origin: url.out.trim() };
}

// Every tag name here or on origin.
export const allNames = (state) => [...new Set([...state.local.keys(), ...(state.remote?.keys() ?? [])])];

// The commit a name points at, here or else on origin.
const commitOf = (state, name) => state.local.get(name)?.commit ?? state.remote?.get(name) ?? null;

// The tags of the shape on commit, here or on origin, newest first.
export const tagsOn = (state, commit) => newestFirst(allNames(state).filter((n) => state.local.get(n)?.commit === commit || state.remote?.get(n) === commit));

// Every tag of the shape, newest first, with its commit, the commit's time in the zone and where it lives.
export async function listTags(dir, env, settings, { optionalRemote = false } = {}) {
  const state = await readTags(dir, env, { optionalRemote });
  const git = await gitAt(dir, env);
  const tags = [];
  for (const name of newestFirst(allNames(state))) {
    const here = state.local.get(name);
    const there = state.remote?.get(name) ?? null;
    let seconds = here?.seconds ?? null;
    if (seconds === null && there) { const r = await git(['show', '-s', '--format=%ct', there], { allowFail: true }); seconds = r.ok ? Number(r.out.trim()) : null; }
    tags.push({ name, commit: here?.commit ?? there, date: seconds === null ? null : isoIn(seconds, settings.timeZone), local: Boolean(here), remote: state.remote ? Boolean(there) : null, ...(here && there && here.commit !== there ? { remoteCommit: there } : {}) });
  }
  const old = allNames(state).filter(isOldTag).sort();
  const others = allNames(state).filter((n) => !isTag(n) && !isOldTag(n)).sort();
  const { prune } = retention(tags.map((t) => t.name), settings.keep);
  return { origin: state.origin, tags, old, others, retention: { prune }, state };
}

// A shallow clone ends its history before the commits its tags reach, so every commit in it would look untagged.
export async function isShallow(dir, env) {
  const git = await gitAt(dir, env);
  return (await git(['rev-parse', '--is-shallow-repository'])).out.trim() === 'true';
}

// What a sync does. rename: each tag of the old shape becomes the name its digits give on the same commit (the next
// free second when another commit holds that name, or the tag of the shape the commit already carries), and the old
// name goes. create: the commits reachable from HEAD that no tag of either shape reaches yet (git rev-list HEAD --not
// <each tagged commit>), the newest keep of them at most, named oldest first by nameFor, so two commits made in one
// second get names one second apart in commit order. delete: then only the newest keep tags of the shape by semver
// order stay, counted here and on origin together, and the others go from both; a new name that would itself fall
// beyond them is not made, so an old name whose new one would is deleted, and the next sync plans nothing again.
export async function syncPlan(dir, env, settings, timeZone, state) {
  if (await isShallow(dir, env)) throw new TagError(dir + ' is a shallow clone, so its history stops before the commits its tags reach; fetch the whole history (git fetch --unshallow, or actions/checkout with fetch-depth: 0) and sync again', 2);
  const git = await gitAt(dir, env);
  const head = await git(['rev-parse', '--verify', '-q', 'HEAD^{commit}'], { allowFail: true });
  const ours = allNames(state).filter(isTag);
  const olds = allNames(state).filter(isOldTag).sort();
  const taken = new Set(allNames(state));
  let rename = [];
  for (const from of olds) {
    const commit = commitOf(state, from);
    const to = tagsOn(state, commit)[0] ?? rename.find((r) => r.commit === commit)?.to ?? free(renamed(from), taken);
    taken.add(to);
    rename.push({ from, to, commit, local: state.local.has(from), remote: Boolean(state.remote?.has(from)) });
  }
  let create = [];
  if (head.ok) {
    // A tagged commit this checkout lacks cannot be one HEAD reaches, so --ignore-missing leaves it out.
    const reached = [...new Set([...ours, ...olds].map((n) => commitOf(state, n)))];
    const out = lines((await git(['rev-list', '--topo-order', '--max-count=' + settings.keep, '--format=%ct', '--ignore-missing', head.out.trim(), '--not', ...reached])).out);
    const untagged = [];
    for (let i = 0; i < out.length; i += 2) untagged.push({ commit: out[i].replace(/^commit /, ''), seconds: Number(out[i + 1]) });
    for (const { commit, seconds } of untagged.reverse()) {
      const name = nameFor(seconds, timeZone, taken);
      taken.add(name);
      create.push({ name, commit, date: isoIn(seconds, timeZone), local: true, remote: Boolean(state.remote) });
    }
  }
  const { kept, prune } = retention([...ours, ...rename.map((r) => r.to), ...create.map((c) => c.name)], settings.keep);
  create = create.filter((c) => kept.includes(c.name));
  const drop = prune.filter((n) => ours.includes(n)).map((name) => ({ name, commit: commitOf(state, name), local: state.local.has(name), remote: Boolean(state.remote?.has(name)) }));
  for (const r of rename.filter((r) => !kept.includes(r.to))) drop.push({ name: r.from, commit: r.commit, local: r.local, remote: r.remote });
  rename = rename.filter((r) => kept.includes(r.to));
  return { create, rename, delete: drop };
}

// Makes tag changes: each of place, a name and its commit, put wherever it is missing, and each name in drop
// deleted wherever it is. origin changes first, in one atomic push, so a push origin refuses changes nothing there
// or here and the next run plans the same changes again; the tags here follow. Tags are lightweight and never
// signed, so no key is asked for.
export async function applyTags(dir, env, state, { place = [], drop = [] }) {
  const git = await gitAt(dir, env);
  if (state.remote) {
    const refspecs = [...place.filter((p) => !state.remote.has(p.name)).map((p) => p.commit + ':refs/tags/' + p.name), ...drop.filter((n) => state.remote.has(n)).map((n) => ':refs/tags/' + n)];
    if (refspecs.length) await git(['push', '-q', '--atomic', 'origin', ...refspecs]);
    for (const p of place) state.remote.set(p.name, p.commit);
    for (const n of drop) state.remote.delete(n);
  }
  for (const p of place.filter((p) => !state.local.has(p.name))) {
    await git(['-c', 'tag.gpgSign=false', 'tag', p.name, p.commit]);
    state.local.set(p.name, { commit: p.commit, seconds: null });
  }
  const here = drop.filter((n) => state.local.has(n));
  if (here.length) await git(['tag', '-d', ...here]);
  for (const n of here) state.local.delete(n);
}

