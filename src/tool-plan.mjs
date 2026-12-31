// Which tools a load installs, updates, repairs or configures, and in which order. src/lifecycle.mjs
// chooses each one's route.
import { declarationFor, newerVersion, preflight, toolState } from './lifecycle.mjs';

const stopped = (status, code, reason) => ({ status: 'blocked', blocked: { status, code, reason }, permissions: [], requires: [] });

// Which tools a profile's load must install or update, with every prerequisite a selected tool
// needs and nothing else: a missing prerequisite becomes its own action the tool waits for, and
// one already present adds nothing. Each entry carries the preflight, so a blocker is in the
// plan, with its reason, before anything runs.
// scope: the tool ids a load scope names (src/scope.mjs). Only those are planned, at the profile's pins,
// with no configure action; a prerequisite it does not name is never installed or updated: present at
// any version it satisfies the tool, and missing it blocks that tool with the reason.
export async function planTools({ registry, profile, inventory, ctx, scope = null }) {
  const observed = new Map((inventory?.tools ?? []).map((t) => [t.id, t]));
  const detect = async (id) => {
    // A detection that failed says nothing about the machine; it is kept as the failure, so no
    // install is planned over a copy that may be there.
    if (!observed.has(id)) observed.set(id, await registry.get(id).detect(ctx).catch((e) => ({ probeFailed: e.message ?? String(e) })));
    return observed.get(id);
  };
  const pins = new Map((profile.tools ?? []).map((t) => [t.id, t.version]));
  const entries = new Map();
  const visit = async (id, version, neededBy) => {
    if (entries.has(id)) { if (neededBy) entries.get(id).neededBy.push(neededBy); return entries.get(id); }
    const adapter = registry.get(id);
    const seen = adapter ? await detect(id) : observed.get(id);
    const entry = { id, version, neededBy: neededBy ? [neededBy] : [], after: [], state: toolState(seen), operation: null, preflight: null };
    entries.set(id, entry);
    if (seen?.probeFailed) {
      entry.operation = 'install';
      entry.preflight = stopped('failed', 'probe-failed', 'could not tell whether ' + id + ' is installed: ' + seen.probeFailed);
      return entry;
    }
    if (scope && !scope.has(id)) {
      if (!seen?.installed) {
        entry.operation = 'install';
        entry.preflight = stopped('unsupported', 'out-of-scope', id + ' is needed by ' + neededBy + ', and the scope does not name ' + id + '; add it to the scope or install it yourself');
      }
      return entry;
    }
    if (!adapter?.lifecycle) {
      // A tool with detection only: missing means an install no adapter can run yet, planned as
      // blocked with that reason so the rest of the load still runs.
      entry.operation = seen?.installed ? null : 'install';
      if (entry.operation) entry.preflight = stopped('unsupported', 'no-install-adapter', id + ' has no install route in agenv yet; install it yourself and load again');
      return entry;
    }
    // A prerequisite present at any version satisfies the tool that needs it; only a version the
    // profile itself pins turns a present copy into an update, and only upward: whichever installer keeps the copy
    // current may have taken it past the pin, which the next save moves (docs/LISTS.md, What a pin means).
    if (!seen?.installed) entry.operation = 'install';
    else if (pins.has(id) && version && !adapter.satisfies(seen.route?.version, version) && !newerVersion(seen.route?.version, version)) entry.operation = 'update';
    if (!entry.operation && seen?.installIssue) {
      entry.operation = 'repair';
      entry.version = seen.route.version;
      entry.inputs = { lifecyclePayload: seen.installIssue };
      entry.preflight = await preflight(adapter, 'repair', ctx, { ...entry.inputs, version: entry.version }, seen);
      return entry;
    }
    if (!entry.operation) return entry;
    // A prerequisite neither the profile nor its adapter pins cannot be installed at an exact
    // version: it is blocked with the reason, and what needs it waits behind it.
    if (!version) {
      entry.preflight = stopped('unsupported', 'unpinned', id + (neededBy ? ' is needed by ' + neededBy + ', but' : '') + ' neither the profile nor agenv names a version of it; pin it in the profile');
      return entry;
    }
    entry.preflight = await preflight(adapter, entry.operation, ctx, { version }, seen);
    for (const dep of entry.preflight.requires ?? []) {
      const d = await visit(dep, pins.get(dep) ?? registry.get(dep)?.defaultVersion ?? null, id);
      if (d.operation) entry.after.push(dep);
    }
    return entry;
  };
  for (const t of profile.tools ?? []) if (!scope || scope.has(t.id)) await visit(t.id, t.version, null);
  orderAfterInstalls(entries);
  blockBehind(entries);
  const configures = scope ? [] : await planConfigures({ registry, profile, ctx, detect, entries });
  return [...[...entries.values()].filter((e) => e.operation), ...configures].sort((a, b) => a.id.localeCompare(b.id) || (a.operation === 'configure') - (b.operation === 'configure'));
}

// A soft order: a tool runs after another this load really installs, and nothing is added for it.
function orderAfterInstalls(entries) {
  for (const e of entries.values()) {
    for (const id of e.preflight?.route?.orderAfter ?? []) {
      const d = entries.get(id);
      if (d?.operation && d.preflight?.status !== 'blocked' && !e.after.includes(id)) e.after.push(id);
    }
  }
}

// A tool waiting on a blocked prerequisite is blocked behind it, not failed when it runs.
function blockBehind(entries) {
  for (let changed = true; changed; ) {
    changed = false;
    for (const e of entries.values()) {
      if (e.preflight?.status === 'blocked') continue;
      const dep = e.after.map((a) => entries.get(a)).find((d) => d?.preflight?.status === 'blocked');
      if (dep) { e.preflight = { ...(e.preflight ?? {}), status: 'blocked', blocked: { status: dep.preflight.blocked.status, code: 'blocked-behind', reason: 'waits for ' + dep.id + ', which is blocked: ' + dep.preflight.blocked.reason } }; changed = true; }
    }
  }
}

// Settings a profile gives a selected tool become its configure action when the adapter has a
// configure route here that can say whether the machine already holds them; settings an adapter
// leaves to profile files (notApplicable) are the files adapter's.
async function planConfigures({ registry, profile, ctx, detect, entries }) {
  const configures = [];
  for (const t of profile.tools ?? []) {
    const inputs = profile.settings?.[t.id];
    const adapter = registry.get(t.id);
    if (!inputs || !adapter?.lifecycle) continue;
    const decl = declarationFor(adapter, 'configure', ctx.platform);
    if (!decl.supported || decl.kind !== 'route' || typeof decl.satisfied !== 'function') continue;
    const seen = await detect(t.id);
    const tool = entries.get(t.id);
    if (!tool?.operation && seen?.installed && (await decl.satisfied(seen, { ...inputs, version: t.version }, ctx))) continue;
    // The settings may be written through another tool's command, so they wait for the one this load installs or updates.
    const through = (typeof decl.orderAfter === 'function' ? decl.orderAfter(inputs) : decl.orderAfter).filter((id) => entries.get(id)?.operation && entries.get(id).preflight?.status !== 'blocked');
    const entry = { id: t.id, key: t.id + ':configure', version: t.version, inputs, neededBy: [], after: [...(tool?.operation ? [t.id] : []), ...through], state: toolState(seen), operation: 'configure', preflight: null };
    entry.preflight = await preflight(adapter, 'configure', ctx, { ...inputs, version: t.version }, seen?.installed || tool?.operation ? { ...seen, installed: true } : seen);
    configures.push(entry);
  }
  return configures;
}
