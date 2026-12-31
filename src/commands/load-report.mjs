// What agenv load says: the actions, scope and warnings its --json answer carries, and the lines a person reads.
import { existsSync } from 'node:fs';
import path from 'node:path';
import { checkLines, restartLines } from '../load-check.mjs';
import { signingAgent } from '../profiles/files.mjs';
import { skillReceipt } from '../skill-copies.mjs';
import { archiveFor, describeArchive, listArchiveFor, unusedLines } from '../tool-archive.mjs';
import { targetOf } from './load-plan.mjs';

export function describeActions({ planned, neededBy }, { checked, checkedLists }, m) {
  return planned.plan.actions.map((a) => {
    const archive = archiveFor(checked, a.action) ?? listArchiveFor(checkedLists, a.action.inputs, m.home);
    return { actionId: a.action.actionId, adapterId: a.action.adapterId, operation: a.action.operation, target: targetOf(a.action, m), requires: a.requires, ...(neededBy.has(a.action.actionId) ? { neededBy: neededBy.get(a.action.actionId) } : {}), ...(a.blocked ? { blocked: a.blocked } : {}), ...(archive ? { archive } : {}) };
  });
}

// Each own copy of the scope: its pin, path and the version it reports, the other copies found with
// theirs, and its action's status (satisfied when it has none).
export function copiesWithStatus(own, copies, planned, status) {
  const actions = new Map(planned.plan.actions.filter((a) => own?.tools.has(a.action.adapterId) && a.action.operation !== 'configure').map((a) => [a.action.adapterId, a]));
  return copies.map((c) => ({ ...c, status: actions.has(c.id) ? status(actions.get(c.id)) : 'satisfied' }));
}

// The scope with its own copies and each of its skills with its receipt: set, name, source commit, files, bytes and
// folder sha256. status says how a planned action stands, before an apply or after it.
export function scopeReport({ scope, own }, { skills }, planned, copies, status) {
  if (!scope) return {};
  const actions = new Map(planned.plan.actions.filter((a) => a.action.adapterId === 'skill-copies').map((a) => [a.action.inputs.set + '/' + a.action.inputs.skill, a]));
  const receipts = skills.map((s) => {
    const action = actions.get(s.set + '/' + s.name);
    return skillReceipt(s, s.satisfied ? 'satisfied' : action ? status(action) : 'planned');
  });
  return { scope: { name: scope.name, file: scope.file, sha256: scope.sha256, ...(own ? { tools: copies } : {}), skills: receipts } };
}

export function signingWarnings({ scope, profile }, planned, dataRoot) {
  const agent = scope ? null : signingAgent(profile);
  if (!agent) return [];
  if (!agent.declared || !existsSync(path.join(dataRoot, agent.entry.repo))) {
    return [agent.collision && !agent.declared
      ? 'The gpg-agent.conf mapping conflicts with the standard path. Check the profile before restoring signing settings.'
      : 'No gpg-agent.conf in this signing profile. Agent settings are unchanged. Run agenv save on the configured source machine to capture them.'];
  }
  return planned.files.has('config:' + agent.entry.repo) ? ['An active gpg-agent needs a reload to use new settings. Reloading clears its cached passphrases.'] : [];
}

export const warningLines = (warnings) => warnings.map((message) => 'warning: ' + message);

// What a preview says before the changes themselves: what the scope holds, what is not copied, how each list stands,
// the sign-ins to review and what keeps the machine from matching.
export function findingLines({ scope, scopedLists }, { skills, checked, checkedLists, lists }, { planned, warnings, copies, login, check, actions }) {
  return [
    ...warningLines(warnings),
    ...(scope ? ['scope ' + scope.name + ' (' + scope.file + '): ' + scope.tools.length + ' tools, ' + scope.files.length + ' files, ' + [...scopedLists.values()].reduce((n, s) => n + s.size, 0) + ' list items, ' + skills.length + ' skills (' + skills.filter((s) => s.satisfied).length + ' already copied here)'] : []),
    ...copies.map((c) => c.id + ' ' + c.pin + ": agenv's own copy " + c.path + (c.version ? ' reports ' + c.version : ' is not here') + (c.others.length ? '; left as found: ' + c.others.map((o) => o.path + ' ' + (o.version ?? '(no version)')).join(', ') : '')),
    ...planned.derived.map((d) => 'not copied: ' + d.repo + ', which ' + d.owner + ' makes again on this machine'),
    ...unusedLines([...checked, ...checkedLists]),
    ...lists.report.map((l) => 'list ' + l.key + ': ' + l.declared + ' declared, ' + l.present + ' present, ' + l.missing + ' to add' + (l.note ? ' (' + l.note + ')' : '') + (l.skipped?.length ? '; left out: ' + l.skipped.join(', ') : '')),
    ...(login?.lines ?? []),
    ...checkLines(check, new Set(actions.filter((a) => a.blocked).map((a) => a.target))),
    ...restartLines(check.restart),
  ];
}

export const changeLines = (actions, deferred) => [
  ...actions.map((a) => a.operation + ' ' + a.target + (a.archive ? describeArchive(a.archive) : '') + (a.neededBy ? ' (needed by ' + a.neededBy + ')' : '') + (a.blocked ? ' (blocked, ' + a.blocked.status + ': ' + a.blocked.reason + ')' : a.requires !== 'none' ? ' (' + a.requires + ')' : '')),
  ...deferred.map((d) => 'not applied yet: ' + d.operation + ' ' + d.target + (d.waitsFor ? ' (waits for ' + d.waitsFor + ')' : '')),
];

// check is what a second reading found once the apply was done; wanted names what was applied.
export function resultLines({ warnings, results, check, wanted, run, restart, copies }) {
  return [
    ...warningLines(warnings),
    ...results.map((r) => r.status + ' ' + r.summary),
    ...checkLines(check),
    ...(check.leftOut.length ? [check.leftOut.length + ' not applied yet; agenv load shows them again'] : []),
    ...(check.matches ? ['read again: this machine matches the ' + wanted] : []),
    ...(run.log ? ['log: ' + run.log + (run.logError ? ' (incomplete: ' + run.logError + ')' : '')] : []),
    ...restartLines(check.restart.length ? check.restart : restart),
    ...copies.filter((c) => c.warning).map((c) => 'warning: ' + c.warning),
  ];
}

// One line per action start and end, and one per minute it keeps running, numbered against the plan.
export function progressLines(actions, write) {
  const target = new Map(actions.map((a) => [a.actionId, a.operation + ' ' + a.target]));
  let ended = 0;
  return (e) => {
    const what = target.get(e.actionId) ?? e.adapterId + ' ' + e.operation;
    if (e.type === 'start') write('[' + (ended + 1) + '/' + actions.length + '] ' + what);
    else if (e.type === 'running') write('  still ' + what + ' after ' + Math.round(e.elapsedMs / 60_000) + ' min');
    else if (e.type === 'end') { ended++; if (e.status !== 'changed' && e.status !== 'satisfied') write('  ' + e.status + ': ' + what); }
  };
}
