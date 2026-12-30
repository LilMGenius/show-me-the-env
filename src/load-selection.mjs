// Which actions of a load a person applies now: agenv load --pick <item> keeps only the named ones and
// --defer <item> leaves the named ones for a later load. The choice is made on the compiled plan, whose
// actions carry their dependencies, and goes into the plan, so a digest approves exactly what was shown.
// An item is named as the preview prints it (packageLists.wingetPackages Git.Git), or by its group: a tool
// or adapter id (vscode, files), a list or its parent (packageLists), or a folder of profile files.
import { canonical, digest, portable } from './canonical.mjs';
import { EXIT, parse } from './schema.mjs';

export class SelectionError extends Error {
  constructor(message, exitCode = EXIT.invalidInput) { super(message); this.exitCode = exitCode; }
}

const answers = (name, { action, target }) => {
  const list = action.inputs.list;
  return name === target || name === action.adapterId
    || (list !== undefined && (list === name || list.startsWith(name + '.')))
    || (action.adapterId === 'files' && target.startsWith(name.replace(/\/$/, '') + '/'));
};

// Both maps go from an action id to the item that put it there, or null when the person's own words did.
// Plan order puts every action after those it depends on, so one pass forward finds everything that waits
// for a deferred action, and one pass back finds everything a kept action needs.
function split(entries, { pick, defer }) {
  const named = (names, e) => names.some((n) => answers(n, e));
  const targets = new Map(entries.map((e) => [e.id, e.target]));
  const later = new Map();
  for (const e of entries) {
    const missing = e.dependsOn.find((d) => later.has(d));
    if (named(defer, e)) later.set(e.id, null);
    else if (missing) later.set(e.id, targets.get(missing));
  }
  const now = new Map(entries.filter((e) => !later.has(e.id) && (!pick.length || named(pick, e))).map((e) => [e.id, null]));
  for (const e of entries.toReversed()) {
    if (now.has(e.id)) for (const d of e.dependsOn) if (!now.has(d)) now.set(d, e.target);
  }
  return { now, later };
}

function narrow(whole, now, selection) {
  const actions = whole.plan.actions.filter((e) => now.has(e.action.actionId));
  const plan = { ...whole.plan, selection, actions };
  parse('plan', plan);
  const keys = new Set(actions.flatMap((e) => e.action.resourceKeys));
  const files = new Map([...whole.files].filter(([k]) => keys.has(k)));
  return { ...whole, plan, files, bytes: canonical(plan), digest: digest(plan) };
}

function choose(whole, { pick, defer, target, home }) {
  const entries = whole.plan.actions.map((e) => ({ ...e, id: e.action.actionId, target: target(e.action) }));
  const unknown = [...pick, ...defer].filter((n) => !entries.some((e) => answers(n, e)));
  // A list its owner could not read is planned as one blocked action under the list's name, so an item of
  // it is unknown for that reason, never because it is restored.
  const unread = entries.find((e) => e.blocked && unknown.some((n) => n.startsWith(e.target + ' ')));
  if (unread) throw new SelectionError(unread.blocked.reason, EXIT.failure);
  if (unknown.length) throw new SelectionError('no change in this load is named ' + unknown.map((n) => JSON.stringify(n)).join(', ') + '; it is misspelled or already restored. Run agenv load without --pick and --defer to see every name');
  const { now, later } = split(entries, { pick, defer });
  if (!now.size) throw new SelectionError('--pick and --defer leave nothing to apply');
  const names = (list) => [...new Set(list)].sort();
  const deferred = entries.filter((e) => !now.has(e.id)).map((e) => ({ actionId: e.id, adapterId: e.action.adapterId, operation: e.action.operation, target: e.target, ...(later.get(e.id) ? { waitsFor: later.get(e.id) } : {}) }));
  return {
    planned: narrow(whole, now, portable({ pick: names(pick), defer: names(defer) }, home)),
    deferred,
    neededBy: new Map([...now].filter(([, item]) => item)),
  };
}

// plan(leftOut) compiles the load; leftOut holds the tools whose install or update is deferred. A settings
// file skips its drift check only when its tool installs in the same load, so the plan is compiled again
// once it is known which tools do not.
export function selectPlan({ pick = [], defer = [], plan, target, home }) {
  const whole = plan(new Set());
  if (!pick.length && !defer.length) return { planned: whole, deferred: [], neededBy: new Map() };
  const options = { pick, defer, target, home };
  const first = choose(whole, options);
  const leftOut = new Set(first.deferred.filter((d) => ['install', 'update'].includes(d.operation)).map((d) => d.adapterId));
  return leftOut.size ? choose(plan(leftOut), options) : first;
}
