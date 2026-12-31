// How far a machine is from the chosen part of its profile, from one plan of it: the plan a preview shows, or the one made
// again after an apply. src/commands/load-plan.mjs reads the machine; this only sorts what it found, so the preview, the result,
// the CLI's text and the window say one thing. docs/LOAD-RESULT.md owns what each part means and how it ends the command.
import { EXIT, exitOf, worstExit } from './schema.mjs';

const UNREAD = new Set(['list-unreadable', 'repository-unreadable', 'offer-unreadable', 'probe-failed']);
const unanswered = (a) => UNREAD.has(a.blocked?.code) || (a.adapterId === 'lists' && a.blocked?.code === 'missing-manager');
const nameOf = (a) => a.operation + ' ' + a.target;
const row = (target, reason) => ({ target, ...(reason ? { reason } : {}) });
const report = (parts) => ({ matches: Object.values(parts).every((part) => !part.length), ...parts });

// actions: every change the plan of the whole scope holds; chosen: the ones --pick and --defer kept; deferred: the ones they
// left. picked: --pick was given, so nothing outside the picks counts. ended: how each action of an apply finished. failures:
// the tools whose detection failed. lists: planLists' unread, unsupported, separate and restart. restart: what this run turned on that
// a restart finishes. exitCode is what these findings ask for; a restart and a section another script applies ask for none, since
// the load did its part.
export function compare({ actions, chosen = actions, deferred = [], picked = false, ended = new Map(), failures = [], lists, missing = [], restart = [] }) {
  const kept = new Set(chosen.map(nameOf));
  const left = (a) => !kept.has(nameOf(a)) && (picked || deferred.some((d) => a.target === d.target || a.target.startsWith(d.target + ' ')));
  const parts = { differs: [], unread: [...lists.unread], missing, unsupported: lists.unsupported, separate: lists.separate, restart: [...new Set([...restart, ...lists.restart])], leftOut: [] };
  const statuses = picked ? [] : [...[...missing, ...lists.unread].map(() => 'failed'), ...lists.unsupported.map(() => 'unsupported')];
  const probes = new Map(failures.map((f) => [f.id, f.message]));
  for (const a of actions) {
    const probe = probes.get(a.adapterId);
    probes.delete(a.adapterId);
    if (left(a)) { parts.leftOut.push(a.target); continue; }
    // What a restart finishes is named there alone.
    if (restart.includes(a.adapterId)) continue;
    (probe || unanswered(a) ? parts.unread : parts.differs).push(row(a.target, probe ?? a.blocked?.reason));
    const end = ended.get(nameOf(a));
    statuses.push(end && exitOf(end) ? end : a.blocked?.status ?? 'failed');
  }
  for (const [id, reason] of probes) { parts.unread.push(row(id, reason)); if (!picked) statuses.push('failed'); }
  return { check: report(parts), exitCode: worstExit(statuses.map(exitOf)) };
}

// How each action of a run ended, by the name compare() knows it by.
export const endedBy = (actions, results) => {
  const names = new Map(actions.map((a) => [a.actionId, nameOf(a)]));
  return new Map(results.map((r) => [names.get(r.actionId), r.status]));
};

// The machine was changed and could not be read again, so nothing is claimed of it.
export const notRead = (reason, exitCode) => ({ check: report({ differs: [], unread: [row('this machine', reason)], missing: [], unsupported: [], separate: [], restart: [], leftOut: [] }), exitCode });

// How a preview with nothing to change ends. A command to run and a pending restart are steps for the person, so they exit 3 as
// every such step does, each under a status of its own: there is no plan to approve.
export function idle({ missing, unread, unsupported, separate, restart }) {
  if (missing.length || unread.length) return { status: 'failed', exitCode: EXIT.failure };
  if (unsupported.length) return { status: 'unsupported', exitCode: exitOf('unsupported') };
  if (separate.length) return { status: 'needs-command', exitCode: EXIT.userAction };
  return restart.length ? { status: 'needs-restart', exitCode: EXIT.userAction } : { status: 'satisfied', exitCode: EXIT.ok };
}

// The lines a person reads. listed: the changes a preview already prints with their reasons; without it, after an apply,
// every difference is named.
export const restartLines = (names) => (names.length ? ['restart Windows to finish ' + names.join(', ') + '; agenv does not restart it'] : []);

export function checkLines(check, listed = null) {
  const said = (r) => r.target + (r.reason ? ' (' + r.reason + ')' : '');
  return [
    ...(check.missing.length ? ['missing from the profile, so not restored: ' + check.missing.join(', ')] : []),
    ...check.unread.filter((r) => !listed?.has(r.target)).map((r) => 'could not be read: ' + said(r)),
    ...check.unsupported.map((r) => 'not possible on this machine: ' + said(r)),
    ...check.separate.map((r) => 'not applied by load: ' + said(r)),
    ...(listed ? [] : check.differs.map((r) => 'still differs from the profile: ' + said(r))),
  ];
}
