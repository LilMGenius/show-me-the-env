// Profile tags. The commit an approved save makes in the profile repository is tagged with the second it was
// made, YYYYMMDD-HHMMSS in the profile's time zone, and the tag is pushed wherever the commit is pushed, so a
// machine image can later restore from the commit one tag names. Only the newest snapshotTags.keep tags of that
// shape are kept, locally and on origin, newest by name, which is time order; a tag of any other name is never
// touched. Both keys live in the profile manifest, so every machine that saves into one profile keeps the same
// number and writes names in the same zone (docs/CONTRACT.md, Profile tags); the kept number a profile does not
// name is the product manifest's snapshotDefaults.tagKeep.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { APPLICATION_ROOT } from './commands/context.mjs';
import { findGit, gitIn } from './git.mjs';

export const TAG = /^\d{8}-\d{6}$/;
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

function wall(seconds, timeZone) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(new Date(seconds * 1000));
  const p = Object.fromEntries(parts.map((x) => [x.type, x.value]));
  return { ...p, year: p.year.padStart(4, '0') };
}

export function tagName(seconds, timeZone) {
  const p = wall(seconds, timeZone);
  return p.year + p.month + p.day + '-' + p.hour + p.minute + p.second;
}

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

// The zone a profile's tag names and log days are written in: its manifest's snapshotTags.timeZone, else
// this machine's, also when no profile is chosen. A manifest that cannot be read is reported by the command
// that reads the profile, so here it leaves this machine's zone.
export function profileZone(dataRoot) {
  let profile;
  if (dataRoot) try { profile = JSON.parse(readFileSync(path.join(dataRoot, 'manifest.json'), 'utf8')); } catch { profile = undefined; }
  return tagSettings(profile).timeZone;
}

// What the retention keeps and deletes among these names: prune is what it deletes now, nextSave what the next
// save, which adds one newer tag, deletes.
export function retention(names, keep) {
  const ours = [...new Set(names.filter((n) => TAG.test(n)))].sort().reverse();
  return { prune: ours.slice(keep), nextSave: ours.slice(keep - 1) };
}

// git in dir, failing with exit 5 and the step's own words unless allowFail.
export async function gitAt(dir, env) {
  let git;
  try { git = await findGit(env); } catch (e) { throw new TagError(e.message + ' Profile tags need git.', 5); }
  return async (args, { allowFail = false } = {}) => {
    const r = await gitIn(git, dir, args, env);
    if (!r.ok && !allowFail) throw new TagError('git ' + args.find((a) => !a.startsWith('-') && !a.includes('=')) + ' failed in ' + dir + ': ' + (r.err.trim().slice(-300) || 'no output'), 5);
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

// Every tag of the pattern, newest first, with its commit, the commit's time in the zone and where it lives.
export async function listTags(dir, env, settings, { optionalRemote = false } = {}) {
  const state = await readTags(dir, env, { optionalRemote });
  const git = await gitAt(dir, env);
  const tags = [];
  for (const name of allNames(state).filter((n) => TAG.test(n)).sort().reverse()) {
    const here = state.local.get(name);
    const there = state.remote?.get(name) ?? null;
    let seconds = here?.seconds ?? null;
    if (seconds === null && there) { const r = await git(['show', '-s', '--format=%ct', there], { allowFail: true }); seconds = r.ok ? Number(r.out.trim()) : null; }
    tags.push({ name, commit: here?.commit ?? there, date: seconds === null ? null : isoIn(seconds, settings.timeZone), local: Boolean(here), remote: state.remote ? Boolean(there) : null, ...(here && there && here.commit !== there ? { remoteCommit: there } : {}) });
  }
  const others = allNames(state).filter((n) => !TAG.test(n)).sort();
  const { prune, nextSave } = retention(tags.map((t) => t.name), settings.keep);
  return { origin: state.origin, tags, others, retention: { prune, nextSave }, state };
}

// Puts name on commit where it is missing: the local tag (never signed, so no key is asked for) and origin's.
export async function placeTag(dir, env, state, name, commit) {
  const git = await gitAt(dir, env);
  if (!state.local.has(name)) { await git(['-c', 'tag.gpgSign=false', 'tag', name, commit]); state.local.set(name, { commit, seconds: null }); }
  if (state.remote && !state.remote.has(name)) { await git(['push', '-q', 'origin', 'refs/tags/' + name + ':refs/tags/' + name]); state.remote.set(name, commit); }
}

// Deletes these tags wherever they are, locally and on origin.
export async function dropTags(dir, env, state, names) {
  const git = await gitAt(dir, env);
  const here = names.filter((n) => state.local.has(n));
  if (here.length) await git(['tag', '-d', ...here]);
  const there = state.remote ? names.filter((n) => state.remote.has(n)) : [];
  if (there.length) await git(['push', '-q', 'origin', ...there.map((n) => ':refs/tags/' + n)]);
}

// The date a save's commit carries: now, or the next second no tag of the pattern holds yet, so a second save
// within one second gets its own tag one second later and names stay unique and in commit order.
export function commitSecond(nowMs, state, timeZone) {
  const taken = new Set(allNames(state));
  let seconds = Math.floor(nowMs / 1000);
  while (taken.has(tagName(seconds, timeZone))) seconds++;
  return { seconds, name: tagName(seconds, timeZone), gitDate: '@' + seconds + ' ' + zoneOffset(seconds, timeZone) };
}

// After a save's commit landed and was pushed: tag it, push the tag, then delete what the retention no longer keeps.
export async function tagSavedCommit(dir, env, settings, commit, name) {
  const state = await readTags(dir, env);
  await placeTag(dir, env, state, name, commit);
  const { prune } = retention(allNames(state), settings.keep);
  await dropTags(dir, env, state, prune);
  return { tag: name, pruned: prune, keep: settings.keep };
}
