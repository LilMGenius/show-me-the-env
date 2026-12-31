// agenv ignored: keeps the ignored files a person chose (ledgers, the .omo and .re0 work folders, evidence, notes) in their private
// profile, and puts them back on another machine. Without --approve it lists what it would do and a digest and changes nothing; with
// that digest it does exactly that. Nothing leaves this machine on its own: the copy goes into the profile folder, which the person
// publishes or not.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { DEFAULT_CLASSES, validateClasses } from '../ignored/classes.mjs';
import { MAX_PATH, scanRoots } from '../ignored/scan.mjs';
import { applyCollect, applyRestore, planCollect, planRestore } from '../ignored/store.mjs';
import { rebuildable } from '../rebuildable.mjs';
import { EXIT } from '../schema.mjs';
import { remoteOf } from '../profiles/snapshot.mjs';
import { dataRootOf, UsageError } from './context.mjs';

const USAGE = 'usage: agenv ignored --root <folder holding repositories>... [--class <names>] [--classes <file>] [--settled-before <time>] [--data-root <profile>] [--approve <digest>]\n       agenv ignored --restore --root <folder>... [--data-root <profile>] [--approve <digest>]';

// The classes in play: the defaults or a person's classes file, narrowed to the names --class lists.
function classes(values) {
  const all = chosen(values);
  if (!values.class) return all;
  const names = values.class.split(',').map((s) => s.trim()).filter(Boolean);
  const unknown = names.filter((n) => !(n in all));
  if (unknown.length) throw new UsageError('No class named ' + unknown.join(', ') + '; the classes are ' + Object.keys(all).join(', ') + '.');
  return Object.fromEntries(names.map((n) => [n, all[n]]));
}

function chosen(values) {
  if (!values.classes) return DEFAULT_CLASSES;
  let parsed;
  try { parsed = JSON.parse(readFileSync(path.resolve(values.classes), 'utf8')); } catch (e) { throw new UsageError('The classes file ' + values.classes + ' could not be read as JSON (' + (e.code ?? e.message) + ').'); }
  try { return validateClasses(parsed); } catch (e) { throw new UsageError(e.message); }
}

// --settled-before: only files that last changed before this time are copied, as milliseconds since 1970 or an ISO date. A preview and
// its approval given the same time agree while other files are being written; without it every file counts.
function settledBefore(values) {
  const value = values['settled-before'];
  if (value === undefined) return Infinity;
  const at = /^\d+$/.test(value) ? Number(value) : Date.parse(value);
  if (!Number.isFinite(at)) throw new UsageError('--settled-before takes a time, as milliseconds since 1970 or an ISO date, not ' + value + '.');
  return at;
}

// The profile may hold private notes, so it must be a private repository, as for secrets: a public, unknown or missing remote is refused.
async function profileIsPrivate(dataRoot, m) {
  let remote;
  try { remote = await (m.remoteOf ?? remoteOf)(dataRoot, m); } catch (e) { remote = { repository: null, visibility: null, error: e.message }; }
  if (remote.visibility === 'private') return null;
  return !remote.repository ? 'the profile folder has no GitHub origin remote' : remote.repository + ' is ' + (remote.visibility ?? 'of unknown visibility');
}

const approveLine = (values, digest) => 'agenv ignored' + (values.restore ? ' --restore' : '') + (values.classes ? ' --classes ' + path.resolve(values.classes) : '') + (values.class ? ' --class ' + values.class : '') + (values['settled-before'] ? ' --settled-before ' + values['settled-before'] : '') + ' ' + (values.root ?? []).map((r) => '--root ' + path.resolve(r)).join(' ') + (values['data-root'] ? ' --data-root ' + path.resolve(values['data-root']) : '') + ' --approve ' + digest;

const size = (bytes) => (bytes < 1024 * 1024 ? Math.ceil(bytes / 1024) + ' KiB' : (bytes / 1024 / 1024).toFixed(1) + ' MiB');
// One line per repository the cap cut, naming what it left out largest first; the preview carries it as capped[].line, which
// ignored-sync logs as it is.
const capLine = (c) => 'cap ' + c.repo + ': kept ' + c.kept + ' file(s) (' + size(c.keptBytes) + ') below its root'
  + (c.left ? '; left out ' + c.left + ' (' + size(c.leftBytes) + '), the largest first: ' + c.largest.map((f) => f.file + ' (' + size(f.bytes) + ')').join(', ') + (c.left > c.largest.length ? ', ...' : '') : '')
  + (c.unread ? '; ' + c.unread + ' folder(s) at depth ' + c.depth + ' and below not read' : '');

export async function ignoredCommand(values, m) {
  if (values.archive !== undefined) {
    const { archive } = await import('../ignored/archive.mjs');
    try { return await archive(values, m); }
    catch (error) {
      if (error instanceof UsageError) throw error;
      throw new UsageError('Archive operation failed (' + (error.code ?? 'file or path verification') + '). Keep the original.', EXIT.failure);
    }
  }
  const roots = (values.root ?? []).map((r) => path.resolve(r));
  if (!roots.length) throw new UsageError('Name the folders that hold your repositories with --root <folder>.\n' + USAGE);
  const dataRoot = dataRootOf(values, m.env);
  const restore = Boolean(values.restore);
  let plan;
  let left = null;
  let capped = [];
  let refused = [];
  try {
    if (restore) plan = planRestore({ dataRoot, roots, again: rebuildable({ home: m.home, env: m.env }) });
    else {
      const chosenClasses = classes(values);
      const found = await scanRoots({ roots, classes: chosenClasses, env: m.env, home: m.home, settledBefore: settledBefore(values) });
      plan = planCollect({ dataRoot, files: found.files, scope: { classes: Object.keys(chosenClasses), repos: found.repos }, hold: new Set(found.held) });
      left = found.left;
      capped = found.capped.map((c) => ({ ...c, line: capLine(c) }));
      refused = found.refused;
    }
  } catch (e) {
    if (e instanceof UsageError) throw e;
    throw new UsageError(e.message, EXIT.failure);
  }
  // A long plan is shown as its first lines and a count per class; the digest covers every action.
  const SHOWN = 40;
  const lines = plan.actions.slice(0, SHOWN).map((a) => a.action + ' ' + a.path + ' (' + a.class + ')');
  if (plan.actions.length > SHOWN) {
    const perClass = {};
    for (const a of plan.actions) perClass[a.class] = (perClass[a.class] ?? 0) + 1;
    lines.push('... and ' + (plan.actions.length - SHOWN) + ' more; in all ' + plan.actions.length + ' (' + Object.entries(perClass).map(([c, n]) => n + ' ' + c).join(', ') + '). Narrow it with --class <names> or your own --classes file.');
  }
  for (const k of plan.kept ?? []) lines.push('keep ' + k.path + ': ' + k.why);
  for (const r of plan.rules ?? []) lines.push('store rule ' + r.path + ': lets every kept file into the profile repository and keeps its bytes');
  const notes = [];
  if (left) {
    const again = Object.entries(left.rebuildable);
    const parts = [...again, ['secret-shaped files', left.secretShaped], ['files that are not text', left.notText], ['files over the size limit', left.tooLarge], ['paths over ' + MAX_PATH + ' characters', left.pathTooLong], ['files changed after --settled-before, kept as the profile holds them until a later run', left.unsettled], ['files past the per-repository cap', left.overCap], ['worktrees on no branch', left.notOnBranch]].filter(([, n]) => n);
    if (parts.length) notes.push('left out: ' + parts.map(([w, n]) => n + ' ' + w).join(', '));
  }
  notes.push(...capped.map((c) => c.line));
  // A ledger past the size a copy is made at is no copy anywhere, so the run says so and fails instead of passing over it.
  notes.push(...refused.map((r) => 'not copied: ' + r.line));
  const settled = refused.length ? EXIT.failure : EXIT.ok;
  if (plan.elsewhere) notes.push(plan.elsewhere + ' copies belong to repositories that are not under these roots');
  const preview = { digest: plan.digest, actions: plan.actions.map(({ action, path: p, class: c, bytes, sha256 }) => ({ action, path: p, class: c, bytes, sha256 })), rules: (plan.rules ?? []).map(({ path: p, sha256 }) => ({ path: p, sha256 })), same: plan.same, kept: plan.kept ?? [], left, capped, refused };
  if (!plan.actions.length && !plan.rules?.length) return { status: 'satisfied', exitCode: settled, preview, lines: [...lines, ...notes, restore ? 'nothing to restore; every copy is already here or kept' : 'nothing to copy; the profile already holds every chosen file as it is'] };
  if (values.approve !== plan.digest) {
    const tail = values.approve ? 'that approval is for another preview' : (restore ? 'files are written into the repositories under your roots' : 'copies go into ' + path.join(dataRoot, 'ignored') + ', which must be a private repository');
    return { status: 'needs-consent', exitCode: EXIT.userAction, preview, next: approveLine(values, plan.digest), lines: [...lines, ...notes, tail + '; to do exactly this run: ' + approveLine(values, plan.digest)] };
  }
  if (!restore) {
    const why = await profileIsPrivate(dataRoot, m);
    if (why) return { status: 'failed', exitCode: EXIT.failure, preview, lines: ['nothing was copied: ' + why + ', and ignored files are kept only in a private repository'] };
  }
  const done = restore ? applyRestore({ plan }) : applyCollect({ dataRoot, plan });
  const verb = { restore: 'restored ', add: 'copied ', update: 'copied ', drop: 'dropped ' };
  return { status: 'changed', exitCode: settled, preview, written: done, lines: [...plan.actions.map((a) => verb[a.action] + a.path), ...notes] };
}
