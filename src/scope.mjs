// A scope is scopes/<name>.json in a profile data root: the part of the profile one machine needs, such
// as a machine image that must stay small (docs/SCOPES.md, schemas/scope.schema.json). agenv load --scope
// <name> plans only what it names: its tools at the profile's pins, the profile files and list items it
// names, and its skills, copied whole (src/skill-copies.mjs) into <home>/.agents/skills from the profile's skill-link checkouts,
// or from the skills/ folder of an npm package its npmGlobals step installs (a set named npm:<package>),
// so the machine keeps them once the checkouts are gone. A scope that names what a scoped load never
// restores, or anything the profile does not hold, is refused with exit 2 before anything is planned.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sha256 } from './canonical.mjs';
import { npmName, npmPin } from './list-npm-globals.mjs';
import { pep503, uvExtras, uvFirst, uvItem } from './list-uv-tools.mjs';
import { expandTokens } from './portable.mjs';
import { LISTS } from './profiles/lists.mjs';
import { EXIT, validate } from './schema.mjs';
import { scan } from '../scripts/skill-sources.mjs';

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
  sealedSecrets: 'a person types each of these on the computer that keeps it, and a scoped machine keeps none',
  'skillLinks.tasks': 'the skill link tasks relink checkouts every hour, and a scoped machine keeps copies',
  retiredPlugins: 'retired-plugin removals clean up a machine an earlier agenv release changed',
};
// The names a scope could give each of them: a top-level key, a list key or a tool id.
const NAMED = { secrets: 'secrets', held: 'held', signingKeys: 'signingKeys', 'signing-keys': 'signingKeys', ignored: 'ignored', ignoredSync: 'ignored', backups: 'backups', rollback: 'rollback', desktopLaunchers: 'desktopLaunchers', 'desktop-launchers': 'desktopLaunchers', keepRunning: 'keepRunning', sealedSecrets: 'sealedSecrets', 'skillLinks.tasks': 'skillLinks.tasks', retiredPlugins: 'retiredPlugins', 'retired-plugins': 'retiredPlugins' };
const KEYS = new Set(['$comment', 'tools', 'skills', 'files', 'lists']);
// A skill set named npm:<package> is the skills/ folder of that npm package.
export const NPM = 'npm:';
const under = (p, dir) => p === dir.replace(/\/$/, '') || p.startsWith(dir.replace(/\/$/, '') + '/');
const listOf = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);
const keysOf = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.keys(v) : []);
const UV = 'packageLists.uvTools';

// What a scope's packageLists.uvTools item n makes of the profile item d: null when the two differ once both
// items' extras are set aside; else the extras n names that d does not hold (PEP 685 compared), or, when
// there are none, the spelling the load plans: d when n names all of d's extras, otherwise n with its extras
// as save writes them, so no brackets and [] both name the base package.
function narrowed(n, d) {
  const a = uvItem(n);
  const b = uvItem(d);
  if (a.name !== b.name || a.rest.join(' ') !== b.rest.join(' ')) return null;
  const have = new Set(b.extras.map(pep503));
  const want = uvExtras(a.extras);
  const missing = want.filter((x) => !have.has(x));
  if (missing.length) return { missing };
  return { spelled: want.length === have.size ? d : [uvFirst(a.name, want), ...a.rest].join(' ') };
}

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
export function skillSources(profile, ctx) {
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
// entry, each list one src/profiles/lists.mjs knows with items that list declares, and each skill set one of its
// skill-link sources, or an npm package the same scope's npmGlobals installs at a version the profile
// pins. A packageLists.uvTools item may name fewer of a profile item's extras (narrowed), and one profile
// item only once. Returns, per list, the items as that list spells them, a narrowed uv item as the load
// plans it (listProfile).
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
    const named = new Map();
    for (const n of names) {
      const hit = declared.find((d) => d === n || d === spelled(n));
      if (key !== UV) {
        if (hit) items.add(hit);
        else wrong.push(n + ' is not an item of the list ' + key + ' in this profile on this platform');
        continue;
      }
      const tries = hit ? [[hit, { spelled: hit }]] : declared.map((d) => [d, narrowed(n, d)]).filter(([, r]) => r);
      const [d, r] = tries.find(([, x]) => x.spelled) ?? tries[0] ?? [];
      if (!r) wrong.push(n + ' is not an item of the list ' + key + ' in this profile on this platform');
      else if (r.missing) wrong.push(n + ' names ' + (r.missing.length === 1 ? 'the extra ' : 'the extras ') + r.missing.join(', ') + ', which the item ' + d + ' of the list ' + key + ' in this profile does not hold');
      else if (named.has(d) && named.get(d).spelled !== r.spelled) wrong.push(named.get(d).n + ' and ' + n + ' both name the item ' + d + ' of the list ' + key + ', which a scope names once');
      else { named.set(d, { n, spelled: r.spelled }); items.add(r.spelled); }
    }
    lists.set(key, items);
  }
  const sets = skillSources(profile, ctx);
  const what = profile.skillLinks?.discover ? 'a folder under a skillLinks.discover root that serves its repository' : 'the checkout of any skillLinks source in the profile';
  for (const set of Object.keys(scope.skills)) {
    if (set.startsWith(NPM)) { const why = npmSetProblem(set, lists, profile, ctx); if (why) wrong.push(why); }
    else if (!sets.has(set)) wrong.push('the skill set ' + set + ' is not ' + what);
    else if (new Set(sets.get(set).map((s) => s.checkout)).size > 1) wrong.push('the skill set ' + set + ' names two skillLinks sources: ' + sets.get(set).map((s) => s.dir).join(', '));
  }
  if (wrong.length) throw new ScopeError(scope.file + ' names what the profile does not hold: ' + wrong.join('; '));
  return lists;
}

// The profile a scoped load plans and applies its list items from: the whole profile, with each
// packageLists.uvTools item the scope names with fewer extras spelled as checkScope planned it (lists), so
// its action installs only the scope's extras. A scope that narrows none leaves the profile as it is.
export function listProfile(profile, lists) {
  const named = [...(lists.get(UV) ?? [])];
  const items = profile.packageLists?.uvTools;
  if (!Array.isArray(items) || !named.length) return profile;
  const spelled = items.map((d) => (typeof d !== 'string' || named.includes(d) ? d : named.find((n) => narrowed(n, d)?.spelled === n) ?? d));
  return spelled.some((s, i) => s !== items[i]) ? { ...profile, packageLists: { ...profile.packageLists, uvTools: spelled } } : profile;
}

// What is wrong with an npm:<package> set, or null: its skills come from the package the scope's own
// npmGlobals step installs, so that list must name the package at the exact version the profile pins.
function npmSetProblem(set, lists, profile, ctx) {
  const pkg = set.slice(NPM.length);
  const pinned = LISTS.find((l) => l.key === 'npmGlobals').items(profile, ctx).map((e) => e.item).filter((i) => npmName(i) === pkg && npmPin(i));
  if (!pinned.length) return 'the skill set ' + set + ' names ' + pkg + ", which the profile's npmGlobals does not pin at a version (" + pkg + '@<version>)';
  if (![...(lists.get('npmGlobals') ?? [])].some((i) => pinned.includes(i))) return 'the skill set ' + set + ' needs ' + pinned[0] + " in this scope's lists.npmGlobals, the step that installs the package its skills come from";
  return null;
}

// Only the tools, files and directories a scope names, for the tool planner and the file planner; no
// settings, held records or signing keys.
export function scopedProfile(profile, scope) {
  const files = new Set(scope.files);
  return { tools: (profile.tools ?? []).filter((t) => scope.tools.includes(t.id)), files: (profile.files ?? []).filter((f) => files.has(f.repo)), dirs: (profile.dirs ?? []).filter((d) => files.has(d.repo)) };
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
