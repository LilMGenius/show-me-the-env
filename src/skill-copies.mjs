// The skills a load scope names, copied whole into <home>/.agents/skills: what each is and where it comes from, the plan, the
// copy the executor makes and the receipt of each (docs/SCOPES.md). Which skills a scope names is src/scope.mjs's to say.
import { copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmdirSync, rmSync, statSync, symlinkSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { findSkills } from '../scripts/skill-sources.mjs';
import { whichAll } from './adapters.mjs';
import { sha256 } from './canonical.mjs';
import { npmGlobalRoot, npmName, npmPin } from './list-npm-globals.mjs';
import { run } from './runtime.mjs';
import { NPM, skillSources } from './scope.mjs';
import { folderDigest, removeLink } from './skill-folder.mjs';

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
// still plans. lists: the scope's list items as checkScope returned them, which name an npm: set's package.
export async function planSkills({ scope, profile, ctx, lists = new Map() }) {
  const sources = skillSources(profile, ctx);
  const root = path.join(ctx.home, '.agents', 'skills');
  const out = [];
  for (const [set, names] of Object.entries(scope.skills)) {
    if (set.startsWith(NPM)) {
      const item = [...(lists.get('npmGlobals') ?? [])].find((i) => npmName(i) === set.slice(NPM.length) && npmPin(i));
      out.push(...(await planNpmSkills({ set, names, item, root, ctx })));
      continue;
    }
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

// Each skill of an npm:<package> set: the folder <package>/skills/<name> in the folder npm installs
// global packages into (npmGlobalRoot in src/list-npm-globals.mjs), at the version the scope's npmGlobals item pins.
// The package may arrive with this same load, so the copy waits for that item's action (after) and finds
// the folder again when it runs; a skill the installed package lacks fails that step with its path. A
// package already here at its pin is judged now: a matching copy is satisfied, a missing skill blocked.
// The action's inputs hold the version, as a checkout skill's hold its commit.
async function planNpmSkills({ set, names, item, root, ctx }) {
  const pkg = set.slice(NPM.length);
  const version = npmPin(item);
  let modules;
  const folder = async (fresh) => {
    if (fresh || modules === undefined) modules = await npmGlobalRoot(ctx);
    if (!modules) return { problem: 'npm names no folder it installs global packages into, so ' + pkg + ' cannot be found' };
    const dir = path.join(modules, ...pkg.split('/'));
    let have = null;
    try { have = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')).version ?? null; } catch { have = null; }
    return have === version ? { dir } : { problem: (have ? dir + ' holds ' + pkg + ' ' + have : pkg + ' is not installed in ' + modules) + ', not ' + version + ' as the scope pins it' };
  };
  const out = [];
  for (const name of names) {
    const locate = async (fresh = true) => {
      const at = await folder(fresh);
      if (at.problem) return at;
      const source = path.join(at.dir, 'skills', name);
      return existsSync(path.join(source, 'SKILL.md')) ? { source } : { installed: true, problem: 'no skill folder ' + source + ' (a folder holding SKILL.md) in ' + pkg + ' ' + version };
    };
    const target = path.join(root, name);
    const entry = { set, name, target, npm: { pkg, version, locate }, after: ['list:npmGlobals:' + item], inputs: { set, skill: name, version } };
    const now = await locate(false);
    if (now.installed) { out.push({ ...entry, block: { status: 'unsupported', code: 'skill-missing', reason: now.problem } }); continue; }
    let content = null;
    if (now.source) { try { content = folderDigest(now.source); } catch { content = null; } }
    const state = stateOf(target);
    out.push({ ...entry, state, content, satisfied: content !== null && state === content.sha256 });
  }
  return out;
}

// How a skill action reads in a preview.
export const describeSkill = (i) => 'skill ' + i.set + '/' + i.skill + (i.sha256 ? ' at ' + (i.commit ? i.commit.slice(0, 12) : 'no commit') + ', ' + i.files + ' files, ' + i.bytes + ' bytes' : i.version ? ' at ' + i.version : '');

// The receipt a load returns for each skill of its scope; an npm: set's names the package version where a
// checkout's names its commit, and its files, bytes and sha256 once the folder was read (null before).
export function skillReceipt(s, status) {
  if (!s.npm) return { set: s.set, name: s.name, commit: s.commit ?? null, files: s.inputs.files ?? null, bytes: s.inputs.bytes ?? null, sha256: s.inputs.sha256 ?? null, status };
  const c = s.copied ?? s.content ?? null;
  return { set: s.set, name: s.name, version: s.npm.version, files: c?.count ?? null, bytes: c?.bytes ?? null, sha256: c?.sha256 ?? null, status };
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
// (as scripts/skill-link-apply.mjs stages its links), verified against the plan's digest, then renamed into
// place: the folder there before moves to rollback/<runId> under the state root, and a link there is
// removed with what it pointed at recorded. The journal holds an intent before the swap and a receipt
// after it, as owned file writes do; the intent names dir where theirs names file.
// An npm: skill's folder is found and read when its copy runs, after the npm step of the same load, and
// what was copied is kept on its entry (copied) for the receipt.
export function skillCopiesAdapter({ entries, journal, stateRoot, runId }) {
  return {
    async observe(keys) { return Object.fromEntries(keys.map((k) => [k, entries.has(k) ? stateOf(entries.get(k).target) : null])); },
    async apply(action) {
      const key = action.resourceKeys.find((k) => entries.has(k));
      const e = entries.get(key);
      let { source, list } = e;
      let want = e.inputs.sha256;
      let content = null;
      if (e.npm) {
        const found = await e.npm.locate();
        if (found.problem) return { status: 'failed', summary: found.problem };
        try { content = folderDigest(found.source); } catch (err) { return { status: 'failed', summary: err.message }; }
        ({ source } = found);
        list = content.files;
        want = content.sha256;
      }
      const staging = path.join(path.dirname(path.dirname(e.target)), 'skill-copy-staging.local');
      const staged = path.join(staging, e.name + '-' + randomUUID());
      try {
        for (const f of list) {
          const to = path.join(staged, ...f.path.split('/'));
          mkdirSync(path.dirname(to), { recursive: true });
          copyFileSync(path.join(source, ...f.path.split('/')), to);
        }
        mkdirSync(staged, { recursive: true });
        const copied = folderDigest(staged);
        if (copied.sha256 !== want) return { status: 'failed', summary: source + ' changed after the plan was made; plan the load again' };
        const before = stateOf(e.target);
        const link = before === 'link' ? linkTarget(e.target) : null;
        const copy = before === null || link ? null : path.join(stateRoot, 'rollback', runId, sha256(key));
        journal.operation({ type: 'intent', runId, actionId: action.actionId, resourceKey: key, dir: e.target, before, after: want, copy, ...(link ? { link } : {}) });
        mkdirSync(path.dirname(e.target), { recursive: true });
        if (link) removeLink(e.target);
        else if (copy) moveFolder(e.target, copy);
        try { renameSync(staged, e.target); }
        catch (err) { if (copy) moveFolder(copy, e.target); else if (link) symlinkSync(link, e.target, 'junction'); throw err; }
        journal.operation({ type: 'receipt', runId, actionId: action.actionId, resourceKey: key, status: 'changed', after: want });
        if (content) e.copied = { count: content.count, bytes: content.bytes, sha256: content.sha256 };
        return { status: 'changed', summary: 'copied ' + describeSkill(e.inputs).slice(6) + ' to ' + e.target, changedResources: [key], rollbackCapability: 'reversible' };
      } finally {
        rmSync(staged, { recursive: true, force: true });
        try { rmdirSync(staging); } catch { /* another copy of this load is still staging there */ }
      }
    },
  };
}
