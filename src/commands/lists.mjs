// agenv lists: add an item to, or take one out of, a list a person keeps in the profile manifest (npmGlobals,
// pathEntries, skillPackages, codexPlugins.marketplace), or start or stop keeping a list agenv save fills whole
// (src/profiles/list-edits.mjs).
// Like save and load it prints the change and its digest and writes only when --approve names that digest; the
// write changes manifest.json by that one span and keeps every other byte, and it commits nothing.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { ListChangeError, planListChange, TAKES } from '../profiles/list-edits.mjs';
import { writeAtomic } from '../rollback.mjs';
import { EXIT, validate } from '../schema.mjs';
import { approveCommand, profileRoot, UsageError } from './context.mjs';

const VERBS = ['add', 'remove'];

export async function lists(values, m) {
  const [verb, key, item, ...extra] = m.args ?? [];
  if (!VERBS.includes(verb) || !key || extra.length) throw new UsageError(TAKES + (verb === undefined ? '' : ', not: ' + (m.args ?? []).join(' ')));
  const { dataRoot } = profileRoot(values, m.env);
  const file = path.join(dataRoot, 'manifest.json');
  const text = readFileSync(file, 'utf8');
  // The product manifest of an agenv checkout or install passes the profile schema, whose top level is open,
  // and declares what a profile may carry (profileLayout); it is never a profile itself.
  if (JSON.parse(text).profileLayout !== undefined) throw new UsageError(file + ' is the product manifest of agenv itself, not a profile; name a profile checkout with --data-root');
  let plan;
  try { plan = planListChange({ text, verb, key, item, home: m.home, dataRoot }); }
  catch (e) { if (e instanceof ListChangeError) throw new UsageError(e.message); throw e; }
  const after = JSON.parse(plan.text);
  const { ok, errors } = validate('profile-manifest', after);
  if (!ok) throw new UsageError('the change would leave ' + file + ' an invalid profile manifest: ' + errors.map((x) => (x.path || '/') + ' ' + x.message).join('; '));
  if (verb === 'add' && key === 'npmGlobals') await mustNotBePinned(JSON.parse(text), after, m);
  const what = plan.item === null ? (verb === 'add' ? 'start keeping ' : 'stop keeping ') + key : verb + ' ' + plan.item + (verb === 'add' ? ' to ' : ' from ') + key;
  const preview = { verb, key, item: plan.item, change: plan.change, before: plan.before, after: plan.after, digest: plan.digest };
  const base = { dataRoot, preview };
  if (values.approve !== plan.digest) {
    const next = approveCommand(['lists', verb, key, ...(item === undefined ? [] : [item])], values, ['data-root'], plan.digest);
    const stale = values.approve !== undefined ? [values.approve + ' is not the digest of this preview, so nothing changed'] : [];
    return { status: 'needs-consent', exitCode: EXIT.userAction, ...base, next: next.argv, lines: [...stale, what + ' in ' + file, ...plan.change, 'to write this change run: ' + next.line] };
  }
  writeAtomic(file, Buffer.from(plan.text, 'utf8'));
  const done = plan.item === null ? (verb === 'add' ? 'started keeping ' : 'stopped keeping ') + key : (verb === 'add' ? 'added ' + plan.item + ' to ' : 'removed ' + plan.item + ' from ') + key;
  return { status: 'changed', exitCode: EXIT.ok, ...base, written: ['manifest.json'], lines: ['wrote ' + file + ': ' + done] };
}

// A package a pinned tool installs keeps its version in that pin alone (pinConflicts in src/profiles/lists.mjs), which
// save refuses to run past, so an npmGlobals item that would add such a conflict is refused here.
async function mustNotBePinned(before, after, m) {
  const [{ builtinRegistry }, { pinConflicts, toolOwnedPackages }] = await Promise.all([import('../inventory.mjs'), import('../profiles/lists.mjs')]);
  const registry = await builtinRegistry();
  const ctx = { env: m.env, platform: m.platform, arch: m.arch, home: m.home };
  const had = new Set(pinConflicts(before, toolOwnedPackages(before, registry, ctx)));
  const added = pinConflicts(after, toolOwnedPackages(after, registry, ctx)).filter((c) => !had.has(c));
  if (added.length) throw new UsageError(added.join('; '));
}
