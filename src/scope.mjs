// A scope is scopes/<name>.json in a profile data root: the part of the profile one machine needs, such
// as a machine image that must stay small (docs/SCOPES.md, schemas/scope.schema.json). agenv load --scope
// <name> plans only what it names: its tools at the profile's pins, the profile files and list items it
// names, and its skills, copied whole from the profile's skill-link checkouts into <home>/.agents/skills
// so the machine keeps them once the checkouts are gone. A scope that names what a scoped load never
// restores, or anything the profile does not hold, is refused with exit 2 before anything is planned.
import { copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmdirSync, rmSync, statSync, symlinkSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { whichAll } from './adapters.mjs';
import { sha256 } from './canonical.mjs';
import { LISTS } from './lists.mjs';
import { expandTokens, run } from './runtime.mjs';
import { EXIT, validate } from './schema.mjs';
import { findSkills, scan } from '../scripts/skill-sources.mjs';

// The folder a profile keeps its scopes in, as the product manifest's profileLayout declares it.
const APP = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
export const SCOPES_DIR = JSON.parse(readFileSync(path.join(APP, 'manifest.json'), 'utf8')).profileLayout.scopes.repo;

export class ScopeError extends Error {
  constructor(message) { super(message); this.exitCode = EXIT.invalidInput; }
}

// What a scoped load never restores, even when its scope names it, and why.
const NEVER = {
  secrets: 'a secrets/ path holds credentials, which a scoped load never writes',
  held: 'a held record lives only in the data root and no program reads it from a live path',
  signingKeys: 'signing keys are credentials, which a scoped load never imports',
  ignored: "the ignored store keeps ledgers, evidence and notes for the person's own machines",
  backups: "backups/ holds the person's own copies",
  rollback: 'rollback copies under the state root belong to the machine that made them',
  desktopLaunchers: 'desktop launchers are for a person at a desktop',
  keepRunning: 'keepRunning tasks start programs at logon on a machine a person uses',
  'skillLinks.tasks': 'the skill link tasks relink checkouts every hour, and a scoped machine keeps copies',
  retiredPlugins: 'retired-plugin removals clean up a machine an earlier agenv release changed',
};
// The names a scope could give each of them: a top-level key, a list key or a tool id.
const NAMED = { secrets: 'secrets', held: 'held', signingKeys: 'signingKeys', 'signing-keys': 'signingKeys', ignored: 'ignored', ignoredSync: 'ignored', backups: 'backups', rollback: 'rollback', desktopLaunchers: 'desktopLaunchers', 'desktop-launchers': 'desktopLaunchers', keepRunning: 'keepRunning', 'skillLinks.tasks': 'skillLinks.tasks', retiredPlugins: 'retiredPlugins', 'retired-plugins': 'retiredPlugins' };
const KEYS = new Set(['$comment', 'tools', 'skills', 'files', 'lists']);
const under = (p, dir) => p === dir.replace(/\/$/, '') || p.startsWith(dir.replace(/\/$/, '') + '/');
const listOf = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);
const keysOf = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.keys(v) : []);

// Each name in the scope that a scoped load never restores, with its reason. A signing-key or held path
// is named for that before it is named as a secrets/ path.
function refusals(doc, profile) {
  const out = [];
  const add = (what, rule) => out.push(what + ' (' + NEVER[rule] + ')');
  for (const key of Object.keys(doc)) if (!KEYS.has(key) && NAMED[key]) add(key, NAMED[key]);
  for (const id of listOf(doc.tools)) if (NAMED[id]) add('tool ' + id, NAMED[id]);
  for (const repo of listOf(doc.files)) {
    const first = repo.split('/')[0];
    const rule = profile.signingKeys?.repo && under(repo, profile.signingKeys.repo) ? 'signingKeys' : (profile.held ?? []).some((h) => under(repo, h)) ? 'held' : ['secrets', 'ignored', 'backups', 'rollback'].includes(first) ? first : null;
    if (rule) add(repo, rule);
  }
  for (const key of keysOf(doc.lists)) if (NAMED[key]) add('list ' + key, NAMED[key]);
  return out;
}

// The scope file --scope names, read and checked on its own: a missing or unparsable file, one naming
// nothing, one naming what a scoped load never restores and one the schema refuses all exit 2 with its path.
export function readScope({ dataRoot, name, profile }) {
  if (typeof name !== 'string' || !/^[a-z0-9][a-z0-9-]*$/.test(name)) throw new ScopeError('--scope takes the name of a file in ' + SCOPES_DIR + '/ of the profile, in lowercase letters, digits and hyphens: ' + JSON.stringify(name) + ' is not one');
  const file = path.join(dataRoot, SCOPES_DIR, name + '.json');
  let bytes;
  try { bytes = readFileSync(file); } catch (e) { throw new ScopeError(file + ': ' + (e.code === 'ENOENT' ? 'no such scope in this profile' : e.message)); }
  let doc;
  try { doc = JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, '')); } catch (e) { throw new ScopeError(file + ' is not JSON: ' + e.message); }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw new ScopeError(file + ' is not a scope: it holds no JSON object');
  const refused = refusals(doc, profile);
  if (refused.length) throw new ScopeError(file + ' names what a scoped load never restores: ' + refused.join('; '));
  const unknown = Object.keys(doc).filter((k) => !KEYS.has(k));
  if (unknown.length) throw new ScopeError(file + ' is not a valid scope: ' + unknown.join(', ') + ' is not one of its keys (' + [...KEYS].join(', ') + ')');
  const { ok, errors } = validate('scope', doc);
  if (!ok) {
    const names = listOf(doc.tools).length || listOf(doc.files).length || keysOf(doc.skills).some((k) => listOf(doc.skills[k]).length) || keysOf(doc.lists).some((k) => listOf(doc.lists[k]).length);
    if (!names) throw new ScopeError(file + ' names nothing: a scope names tools, skills, files or lists');
    throw new ScopeError(file + ' is not a valid scope: ' + errors.filter((x) => x.keyword !== 'anyOf' && !(x.path === '' && x.keyword === 'required')).map((x) => (x.path || '/') + ' ' + x.message).join('; '));
  }
  return { name, file, sha256: sha256(bytes), tools: doc.tools ?? [], skills: doc.skills ?? {}, files: doc.files ?? [], lists: doc.lists ?? {} };
}

// The skill-link sources of the profile by set, each as { checkout, dir }: a set is the folder name of a
// source's checkout. With skillLinks.discover it is the folder that serves a repository discovery finds
// under its roots, with every skill folder that repository ships from, read without asking GitHub (scan in
// scripts/skill-sources.mjs), since a machine image bakes with no GitHub access; a profile that lists its
// sources names the folder above each source's skills folder.
function skillSources(profile, ctx) {
  const sets = new Map();
  const add = (set, checkout, dir) => sets.set(set, [...(sets.get(set) ?? []), { checkout, dir }]);
  if (profile.skillLinks?.discover) {
    for (const c of scan({ skillLinks: profile.skillLinks, home: ctx.home, env: ctx.env ?? process.env }).candidates) for (const dir of c.sources) add(path.basename(c.checkout), c.checkout, dir);
    return sets;
  }
  for (const s of profile.skillLinks?.sources ?? []) {
    const dir = expandTokens(s, { home: ctx.home, cliProxyApiHome: ctx.cliProxyApiHome, windows: ctx.platform === 'win32' });
    add(path.basename(path.dirname(dir)), path.dirname(dir), dir);
  }
  return sets;
}

// The scope checked against the profile: each tool pinned under its tools, each file a files or dirs
// entry, each list one src/lists.mjs knows with items that list declares, and each skill set one of its
// skill-link sources. Returns, per list, the items as that list spells them.
export function checkScope(scope, profile, ctx) {
  const wrong = [];
  const pinned = new Set((profile.tools ?? []).map((t) => t.id));
  for (const id of scope.tools) if (!pinned.has(id)) wrong.push(id + ' is a tool the profile does not pin under tools');
  const entries = new Set([...(profile.files ?? []), ...(profile.dirs ?? [])].map((e) => e.repo));
  for (const repo of scope.files) if (!entries.has(repo)) wrong.push(repo + ' is not a files or dirs entry of the profile');
  const lists = new Map();
  for (const [key, names] of Object.entries(scope.lists)) {
    const spec = LISTS.find((l) => l.key === key);
    if (!spec?.read) { wrong.push('the list ' + key + ' is not one agenv load restores'); continue; }
    const declared = spec.items(profile, ctx).map((e) => e.item);
    const spelled = (n) => { try { return expandTokens(n, { home: ctx.home, cliProxyApiHome: ctx.cliProxyApiHome, windows: ctx.platform === 'win32' }); } catch { return n; } };
    const items = new Set();
    for (const n of names) {
      const hit = declared.find((d) => d === n || d === spelled(n));
      if (hit) items.add(hit);
      else wrong.push(n + ' is not an item of the list ' + key + ' in this profile on this platform');
    }
    lists.set(key, items);
  }
  const sets = skillSources(profile, ctx);
  const what = profile.skillLinks?.discover ? 'a folder under a skillLinks.discover root that serves its repository' : 'the checkout of any skillLinks source in the profile';
  for (const set of Object.keys(scope.skills)) {
    if (!sets.has(set)) wrong.push('the skill set ' + set + ' is not ' + what);
    else if (new Set(sets.get(set).map((s) => s.checkout)).size > 1) wrong.push('the skill set ' + set + ' names two skillLinks sources: ' + sets.get(set).map((s) => s.dir).join(', '));
  }
  if (wrong.length) throw new ScopeError(scope.file + ' names what the profile does not hold: ' + wrong.join('; '));
  return lists;
}

// Only the tools, files and directories a scope names, for the tool planner and the file planner; no
// settings, held records or signing keys.
export function scopedProfile(profile, scope) {
  const files = new Set(scope.files);
  return { tools: (profile.tools ?? []).filter((t) => scope.tools.includes(t.id)), files: (profile.files ?? []).filter((f) => files.has(f.repo)), dirs: (profile.dirs ?? []).filter((d) => files.has(d.repo)) };
}

const byBytes = (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b));

// The files of a folder and its digest: sha256 over the lines "<sha256 of the file>  <relative posix
// path>", each ending in a newline, sorted in byte order. A .git entry is a checkout's own record and
// never part of a skill; a link inside the folder is refused, as scripts/link-skills.mjs refuses it.
export function folderDigest(dir) {
  const files = [];
  const walk = (rel) => {
    for (const e of readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      if (e.name === '.git') continue;
      const r = rel ? rel + '/' + e.name : e.name;
      if (e.isSymbolicLink()) throw new Error('a link inside ' + dir + ': ' + r);
      if (e.isDirectory()) walk(r);
      else if (e.isFile()) { const bytes = readFileSync(path.join(dir, r)); files.push({ path: r, size: bytes.length, sha256: sha256(bytes) }); }
    }
  };
  walk('');
  const lines = files.map((f) => f.sha256 + '  ' + f.path + '\n').sort(byBytes);
  return { files, count: files.length, bytes: files.reduce((n, f) => n + f.size, 0), sha256: sha256(lines.join('')) };
}

// What the home holds where a skill's copy goes: nothing (null), a link (an earlier skill-link run's,
// which a copy replaces whatever it points at), a file, or a folder by its digest.
function stateOf(target) {
  let st;
  try { st = lstatSync(target); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
  if (st.isSymbolicLink()) return 'link';
  if (!st.isDirectory()) return 'file';
  try { return folderDigest(target).sha256; } catch { return 'unreadable'; }
}

async function headCommit(dir, ctx) {
  const env = ctx.env ?? process.env;
  const [git] = await whichAll('git', { env, platform: ctx.platform });
  if (!git) return null;
  const r = await run({ executable: git, args: ['-C', dir, 'rev-parse', 'HEAD'], env, timeoutMs: 30_000 });
  const sha = r.status === 'satisfied' ? r.stdout.text.trim() : '';
  return /^[0-9a-f]{40}$/.test(sha) ? sha : null;
}

export const skillKey = (name) => 'config:skill-copy/' + name;

// One entry per skill the scope names: where it comes from (any skill folder its set ships from), its
// checkout's HEAD commit, its files and digest, and what its target in the home holds now. A copy there
// that matches is satisfied; a checkout or skill that is not here is blocked, and the rest of the scope
// still plans.
export async function planSkills({ scope, profile, ctx }) {
  const sources = skillSources(profile, ctx);
  const root = path.join(ctx.home, '.agents', 'skills');
  const out = [];
  for (const [set, names] of Object.entries(scope.skills)) {
    const dirs = sources.get(set).map((s) => s.dir);
    const present = dirs.filter((d) => existsSync(d) && statSync(d).isDirectory());
    const here = present.length > 0;
    const found = present.flatMap(findSkills);
    const commit = here ? await headCommit(present[0], ctx) : null;
    for (const name of names) {
      const target = path.join(root, name);
      const blocked = (code, reason) => out.push({ set, name, target, commit, inputs: { set, skill: name }, block: { status: 'unsupported', code, reason } });
      if (!here) { blocked('checkout-missing', dirs[0] + ' is not here; clone that checkout and load again'); continue; }
      const matches = found.filter((f) => path.basename(f) === name);
      if (!matches.length) { blocked('skill-missing', 'no skill folder ' + name + ' (a folder holding SKILL.md) under ' + present.join(' or ')); continue; }
      if (matches.length > 1) { blocked('skill-ambiguous', 'the skill set ' + set + ' holds two skill folders named ' + name + ': ' + matches.join(', ')); continue; }
      let content;
      try { content = folderDigest(matches[0]); } catch (e) { blocked('skill-unreadable', e.message); continue; }
      const state = stateOf(target);
      out.push({ set, name, target, commit, source: matches[0], list: content.files, state, satisfied: state === content.sha256, inputs: { set, skill: name, commit, files: content.count, bytes: content.bytes, sha256: content.sha256 } });
    }
  }
  return out;
}

// How a skill action reads in a preview.
export const describeSkill = (i) => 'skill ' + i.set + '/' + i.skill + (i.sha256 ? ' at ' + (i.commit ? i.commit.slice(0, 12) : 'no commit') + ', ' + i.files + ' files, ' + i.bytes + ' bytes' : '');

// The receipt a load returns for each skill of its scope.
export const skillReceipt = (s, status) => ({ set: s.set, name: s.name, commit: s.commit ?? null, files: s.inputs.files ?? null, bytes: s.inputs.bytes ?? null, sha256: s.inputs.sha256 ?? null, status });

// A link entry alone is removed; whatever it points at stays (scripts/link-skills.mjs removeLinkEntry).
function removeLink(link) {
  try { rmSync(link); } catch (e) { if (['EISDIR', 'EPERM', 'ERR_FS_EISDIR'].includes(e.code)) rmdirSync(link); else throw e; }
}

function linkTarget(link) {
  try { return realpathSync(link); } catch { return path.resolve(path.dirname(link), readlinkSync(link)); }
}

// A folder moved aside, across volumes too.
function moveFolder(from, to) {
  mkdirSync(path.dirname(to), { recursive: true });
  try { renameSync(from, to); return; } catch (e) { if (e.code !== 'EXDEV') throw e; }
  cpSync(from, to, { recursive: true });
  rmSync(from, { recursive: true, force: true });
}

// What the executor runs for each planned skill. The copy is written from the files the plan read into
// a staging folder on the same volume, outside the skills folder so no agent lists a half-written skill
// (as scripts/link-skills.mjs stages its links), verified against the plan's digest, then renamed into
// place: the folder there before moves to rollback/<runId> under the state root, and a link there is
// removed with what it pointed at recorded. The journal holds an intent before the swap and a receipt
// after it, as owned file writes do; the intent names dir where theirs names file.
export function skillCopiesAdapter({ entries, journal, stateRoot, runId }) {
  return {
    async observe(keys) { return Object.fromEntries(keys.map((k) => [k, entries.has(k) ? stateOf(entries.get(k).target) : null])); },
    async apply(action) {
      const key = action.resourceKeys.find((k) => entries.has(k));
      const e = entries.get(key);
      const staging = path.join(path.dirname(path.dirname(e.target)), 'skill-copy-staging.local');
      const staged = path.join(staging, e.name + '-' + randomUUID());
      try {
        for (const f of e.list) {
          const to = path.join(staged, ...f.path.split('/'));
          mkdirSync(path.dirname(to), { recursive: true });
          copyFileSync(path.join(e.source, ...f.path.split('/')), to);
        }
        mkdirSync(staged, { recursive: true });
        const copied = folderDigest(staged);
        if (copied.sha256 !== e.inputs.sha256) return { status: 'failed', summary: e.source + ' changed after the plan was made; plan the load again' };
        const before = stateOf(e.target);
        const link = before === 'link' ? linkTarget(e.target) : null;
        const copy = before === null || link ? null : path.join(stateRoot, 'rollback', runId, sha256(key));
        journal.operation({ type: 'intent', runId, actionId: action.actionId, resourceKey: key, dir: e.target, before, after: e.inputs.sha256, copy, ...(link ? { link } : {}) });
        mkdirSync(path.dirname(e.target), { recursive: true });
        if (link) removeLink(e.target);
        else if (copy) moveFolder(e.target, copy);
        try { renameSync(staged, e.target); }
        catch (err) { if (copy) moveFolder(copy, e.target); else if (link) symlinkSync(link, e.target, 'junction'); throw err; }
        journal.operation({ type: 'receipt', runId, actionId: action.actionId, resourceKey: key, status: 'changed', after: e.inputs.sha256 });
        return { status: 'changed', summary: 'copied ' + describeSkill(e.inputs).slice(6) + ' to ' + e.target, changedResources: [key], rollbackCapability: 'reversible' };
      } finally {
        rmSync(staged, { recursive: true, force: true });
        try { rmdirSync(staging); } catch { /* another copy of this load is still staging there */ }
      }
    },
  };
}

// The scopes a profile holds, as agenv ui offers them: the name of each scopes/*.json in the data root,
// read with readScope and checked with checkScope against the profile in ctx, the context a load checks
// it in. One that fails carries the engine's sentence, the one agenv load --scope <name> exits 2 with,
// and cannot be loaded. A profile with no scopes folder holds none.
export function listScopes({ dataRoot, profile, ctx }) {
  const dir = path.join(dataRoot, SCOPES_DIR);
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch (e) { if (e.code === 'ENOENT') return []; throw e; }
  const names = entries.filter((e) => !e.isDirectory() && e.name.endsWith('.json')).map((e) => e.name.slice(0, -'.json'.length)).sort();
  return names.map((name) => {
    try {
      checkScope(readScope({ dataRoot, name, profile }), profile, ctx);
      return { name };
    } catch (e) {
      if (!(e instanceof ScopeError)) throw e;
      return { name, error: e.message };
    }
  });
}
