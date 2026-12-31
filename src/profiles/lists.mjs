// The manifest lists on save and load: a load plans one action per item the machine lacks, runs its owner program's own command
// and reads the list again; a save reads each list from the machine and proposes the change in its preview. Each list is a module
// of its own (src/list-*.mjs), and src/profiles/sections.mjs says what save and load do with every section, lists or not.
import { digest, portable } from '../canonical.mjs';
import { claudeMarketplacesList, claudePluginsList } from '../list-claude.mjs';
import { chatgptConnectorsList, codexEnabledList, codexMarketplaceList, codexRemoteList } from '../list-codex.mjs';
import { envList, pathEntriesList } from '../list-environment.mjs';
import { chromeExtensionsList, ghExtensionsList, vscodeExtensionsList } from '../list-extensions.mjs';
import { gitList } from '../list-git.mjs';
import { keepRunningList } from '../list-keep-running.mjs';
import { readMcpServers } from '../list-mcp-servers.mjs';
import { npmGlobalsList } from '../list-npm-globals.mjs';
import { managerEntries, packageManagerLists } from '../list-package-managers.mjs';
import { norm } from '../list-program.mjs';
import { omoShimTaskList, separateTasks, skillTasksList } from '../list-repair-tasks.mjs';
import { sealedSecretsList } from '../list-sealed-secrets.mjs';
import { skillLinksList } from '../list-skill-links.mjs';
import { skillPackagesList } from '../list-skill-packages.mjs';
import { skillRepositoriesList } from '../list-skill-repositories.mjs';
import { windowsSettingsList } from '../list-windows-settings.mjs';
import { ownerEntries, wingetId } from '../list-winget.mjs';
import { expandTokens } from '../portable.mjs';
import { retiredReason } from '../retired-plugins.mjs';
import { supersededItems } from '../superseded.mjs';

const get = (obj, dotted) => dotted.split('.').reduce((o, k) => (o && typeof o === 'object' ? o[k] : undefined), obj);

// Each list: key is its dotted manifest path; items(profile, ctx) are the entries the profile
// declares, each with the id compared against the machine; read(ctx, profile) is what the machine
// holds; apply(ctx, entry) adds one entry; save(ctx, view) is what the manifest should hold after a
// save, or absent when save leaves the list to a person.
export const LISTS = [
  envList,
  pathEntriesList,
  gitList,
  npmGlobalsList,
  claudeMarketplacesList,
  claudePluginsList,
  codexEnabledList,
  codexRemoteList,
  codexMarketplaceList,
  skillPackagesList,
  skillRepositoriesList,
  skillLinksList,
  skillTasksList,
  omoShimTaskList,
  ghExtensionsList,
  ...packageManagerLists,
  vscodeExtensionsList,
  chatgptConnectorsList,
  chromeExtensionsList,
  sealedSecretsList,
  keepRunningList,
  windowsSettingsList,
];

// --- load ------------------------------------------------------------------------------------

const actionId = (list, id) => 'list:' + list + ':' + id;

// What an entry runs or sets beyond the name a person sees (a start command, a variable's value, a checkout's place), as
// one digest in its action's inputs, so an approval covers it and no value is printed. A field a list adds to its
// entries is covered without being named here, name and version aside, which the item already says; spec.resolves(ctx, entry)
// adds what only the machine can answer.
async function fingerprint(spec, ctx, { list, item: said, name, version, inputs, profile, after, block, person, permissions, ...values }) {
  const bound = { ...values, ...(await spec.resolves?.(ctx, values)) };
  return Object.keys(bound).length ? { fingerprint: digest(portable(bound, ctx.home)) } : {};
}

// The load actions for every list the profile declares, and one report row per list. installing
// names the tools this same load installs or updates: a list whose program is missing now but
// arrives with one of them is planned whole and runs after it; otherwise the list is one blocked
// action naming what is missing.
// only: under a load scope, the items to plan per list key, spelled as items() spells them
// (checkScope in src/scope.mjs); every other list and item is left out.
// unread names what a list could not tell although it was read, unsupported what this machine cannot take, and restart
// what is on only after a restart, separate the sections another script applies: none of them is an action.
export async function planLists({ profile, ctx, installing = new Set(), only = null }) {
  const desired = [];
  const report = [];
  const unread = [];
  const unsupported = [];
  const restart = [];
  const taken = new Set();
  const reads = new Map();
  for (const spec of LISTS) {
    if (get(profile, spec.profileKey ?? spec.key) === undefined || !spec.read || (only && !only.has(spec.key))) continue;
    const skipped = [...(spec.skipped?.(profile, ctx) ?? [])];
    const listed = spec.items(profile, ctx).filter((e) => !only || only.get(spec.key).has(e.item)).filter((e) => {
      const why = retiredReason(profile, spec.key, e.item);
      if (why) skipped.push(why);
      return !why;
    }).map((e) => ({ ...e, profile }));
    const entries = spec.refine ? await spec.refine(ctx, profile, listed) : listed;
    const row = { key: spec.key, declared: entries.length, present: 0, missing: 0 };
    const note = spec.note?.(ctx, profile);
    if (note) row.note = note;
    for (const reason of spec.unread?.(ctx, profile) ?? []) unread.push({ target: spec.key, reason });
    if (skipped.length) row.skipped = skipped;
    if (!entries.length) { report.push(row); continue; }
    if (!reads.has(spec.key)) reads.set(spec.key, await spec.read(ctx, profile, entries).catch((e) => ({ ok: false, reason: e.message })));
    const r = reads.get(spec.key);
    if (r.note) row.note = r.note;
    if (r.chromeProfileMatch) row.chromeProfileMatch = r.chromeProfileMatch;
    if (!r.ok && !(r.missing && spec.owner && (installing.has(spec.owner) || ownerEntries(ctx, profile, spec.owner).length))) {
      row.missing = entries.length;
      row.note = 'not read: ' + r.reason;
      desired.push({ id: 'list:' + spec.key, adapterId: 'lists', operation: 'configure', inputs: { list: spec.key }, writes: ['config:list/' + spec.key], permissions: [], block: { status: 'unsupported', code: r.missing ? 'missing-manager' : 'list-unreadable', reason: spec.key + ' (' + entries.length + ' listed) cannot be read: ' + r.reason } });
      report.push(row);
      continue;
    }
    restart.push(...(r.waiting ?? []));
    const absent = [];
    for (const e of entries) {
      let there = r.ok && !e.block && spec.present(e, r);
      let unread = null;
      if (r.ok && !e.block && !there && spec.confirm) try { there = await spec.confirm(ctx, e); } catch (err) { unread = { status: 'failed', code: 'list-unreadable', reason: err.message }; }
      if (there) { row.present++; continue; }
      // What this machine cannot take is no action, and it is not there either: it is named with its reason.
      if (r.ok && r.cannot?.[e.item]) { row.cannot = (row.cannot ?? 0) + 1; unsupported.push({ target: spec.key + ' ' + e.item, reason: r.cannot[e.item] }); continue; }
      const tool = spec.key === 'packageLists.wingetPackages' ? ctx.ownedApps?.get(norm(wingetId(e.item)[1])) : null;
      if (tool) { skipped.push(e.item + ' is the ' + tool + ' tool, which its pin installs'); row.declared--; continue; }
      absent.push(unread ? { ...e, block: unread } : e);
    }
    const { replaced, unread: unasked } = await supersededItems({ list: spec.key, items: absent.filter((e) => !e.block).map((e) => e.item), profile, ctx });
    skipped.push(...replaced.values());
    row.declared -= replaced.size;
    if (skipped.length) row.skipped = skipped;
    if (unasked) row.note = [row.note, unasked].filter(Boolean).join('; ');
    for (const e of absent) {
      if (replaced.has(e.item)) continue;
      row.missing++;
      const key = spec.resource(e.item);
      if (taken.has(key)) continue;
      taken.add(key);
      const problem = r.ok ? spec.problem?.(e, r) : null;
      const failure = typeof problem === 'string' ? { status: 'failed', code: 'list-unreadable', reason: problem } : problem;
      const block = e.block ?? failure ?? (e.person ? { status: 'needs-consent', code: 'person-step', reason: e.person + (r.note ? ' ' + r.note : '') } : null);
      desired.push({ id: actionId(spec.key, e.item), adapterId: 'lists', operation: spec.operation, ...(spec.owner ? { owner: spec.owner } : {}), inputs: { list: spec.key, item: e.item, ...(e.version ? { version: e.version } : {}), ...e.inputs, ...(block ? {} : await fingerprint(spec, ctx, e)) }, writes: [key], afterLists: [...(e.after ?? []), ...(spec.owner ? ownerEntries(ctx, profile, spec.owner) : [])], permissions: e.permissions ?? spec.permissions ?? ['network', 'write-home'], ...(block ? { block } : {}) });
    }
    report.push(row);
  }
  // An entry waits for the entry of another list it needs (a plugin for its marketplace) only when
  // that one is in the plan too.
  const ids = new Set(desired.map((d) => d.id));
  for (const d of desired) {
    d.after = (d.afterLists ?? []).map((a) => 'list:' + a).filter((a) => ids.has(a));
    delete d.afterLists;
    // A declaration alone cannot supply a missing manager. Its installer may be outside
    // this scope or winget itself may have failed to report a package list.
    const read = reads.get(d.inputs.list);
    if (!d.block && d.owner && read?.missing) {
      if (installing.has(d.owner)) d.needsOwner = true;
      else if (!ownerEntries(ctx, profile, d.owner).some((a) => ids.has('list:' + a))) {
        d.block = { status: 'unsupported', code: 'missing-manager', reason: read.reason };
      }
    }
  }
  // A scope names what it restores, and none of these sections can be named by one.
  const apart = only ? { separate: [], unread: [] } : await separateTasks(ctx, profile);
  return { desired, report, unread: [...unread, ...apart.unread], unsupported, restart, separate: apart.separate };
}

// The executor's adapter for list actions: each runs its owner program, then the list is read
// again and the action changed only when the entry is there now.
// archives: the files --tool-archive brought for list items, placed where this run reads them, by list
// and item (placeListArchives in src/tool-archive.mjs); an action whose plan names one gets it as its
// entry's archive.
// planned: the run's own plan entries. A list that applies several items in one step gets the ones this run
// approved, as entry.approved, so what --pick or --defer left out never runs with them.
export function listAdapter({ profile, ctx, archives = new Map(), planned = [] }) {
  return {
    idempotent: {},
    async observe(keys) { return Object.fromEntries(keys.map((k) => [k, null])); },
    // The executor's deadline covers the install and the read after it: the install's own timeout
    // plus the longest list read (winget export's 5 minutes) and a minute's margin.
    deadlineMs(action) {
      const spec = LISTS.find((l) => l.key === action.inputs.list);
      return spec?.timeoutMs ? spec.timeoutMs + 6 * 60_000 : undefined;
    },
    async apply(action) {
      const spec = LISTS.find((l) => l.key === action.inputs.list);
      // The plan writes a path under the home as {HOME}, so the entry is matched in either form.
      const local = expandTokens(action.inputs.item, { home: ctx.home, cliProxyApiHome: ctx.cliProxyApiHome, windows: ctx.platform === 'win32' });
      const entry = spec?.items(profile, ctx).find((e) => e.item === action.inputs.item || e.item === local) ?? spec?.entryFor?.(ctx, profile, action.inputs.item);
      if (!spec?.apply || !entry) return { status: 'failed', summary: 'no list entry ' + action.inputs.list + ' ' + action.inputs.item + ' in this profile' };
      if ((await fingerprint(spec, ctx, entry)).fingerprint !== action.inputs.fingerprint) return { status: 'conflict', summary: action.inputs.list + ' ' + entry.item + ': what it runs or sets here changed after the plan was made; preview the load again' };
      const archive = action.inputs.archive ? archives.get(action.inputs.list + '\n' + entry.item) : null;
      if (action.inputs.archive && !archive) return { status: 'failed', summary: action.inputs.list + ' ' + entry.item + ': the plan installs it from an archive this run was not given' };
      const approved = planned.filter((a) => !a.blocked && a.action.inputs.list === spec.key).map((a) => a.action.inputs.item);
      const out = await spec.apply(ctx, { ...entry, profile, approved, ...(archive ? { archive } : {}) });
      if (out.gap) return { status: 'unsupported', summary: out.gap };
      if (out.status !== 'satisfied') return { status: 'failed', summary: action.inputs.list + ' ' + entry.item + ': ' + out.reason };
      const after = await spec.read(ctx, profile, [entry]);
      const problem = after.ok && spec.problem?.(entry, after);
      if (problem) return { status: 'failed', summary: problem.reason ?? problem };
      // An installer that returns before it registers the package (Claude's setup exits while its
      // updater finishes, measured 2026-11-06 on the clean guest) shows up a little later, so a
      // confirm is asked again for up to two minutes.
      let there = after.ok && spec.present(entry, after);
      let unread = after.ok ? '' : ': ' + after.reason;
      for (let i = 0; !there && spec.confirm && i < 9; i++) {
        if (i) await new Promise((r) => setTimeout(r, ctx.settleMs ?? 15_000));
        try { there = await spec.confirm(ctx, entry); unread = ''; } catch (e) { unread = ': ' + e.message; }
      }
      if (!there) return { status: 'failed', summary: action.inputs.list + ' ' + entry.item + ' ran, but reading the list again does not show it' + unread };
      return { status: 'changed', summary: 'added ' + entry.item + ' to ' + action.inputs.list + (out.note ? '; ' + out.note : ''), changedResources: action.resourceKeys };
    },
  };
}

// --- save ------------------------------------------------------------------------------------

// What each list the manifest keeps holds on this machine now, for the save preview: values maps a
// dotted manifest path to its new list, skipped names each list left as it was and why. file(repo)
// is the text a save writes at that profile path (or the data root's current copy). notes names, per
// list, what its reader saved in an older spelling and why (a uv tool whose source it could not read).
export async function readLists({ profile, ctx, file }) {
  const values = {};
  const skipped = [];
  const notes = [];
  const declaredAt = (key) => get(profile, key);
  for (const spec of LISTS) {
    if (!spec.save || !Array.isArray(declaredAt(spec.key))) continue;
    let r = { ok: true, have: [] };
    if (spec.read && spec.saveReads !== false) r = await (spec.saveRead ?? spec.read)(ctx, profile).catch((e) => ({ ok: false, reason: e.message }));
    if (!r.ok) { skipped.push({ key: spec.key, reason: r.reason }); continue; }
    for (const note of r.notes ?? []) notes.push({ key: spec.key, note });
    try {
      const next = spec.save(ctx, { declared: declaredAt(spec.key), have: r.have ?? [], file });
      if (next === null) skipped.push({ key: spec.key, reason: 'its source file is not in this save' });
      else {
        values[spec.key] = next;
        const { replaced, unread } = await supersededItems({ list: spec.key, items: next, profile, ctx });
        for (const note of [...replaced.values(), ...(unread ? [unread] : [])]) notes.push({ key: spec.key, note });
      }
    } catch (e) { skipped.push({ key: spec.key, reason: e.message }); }
  }
  const mcp = readMcpServers(profile, file);
  Object.assign(values, mcp.values);
  skipped.push(...mcp.skipped);
  if (Array.isArray(values['packageLists.wingetPackages'])) values['packageLists.wingetPackages'] = [...values['packageLists.wingetPackages'], ...(await managerEntries(ctx, profile, values['packageLists.wingetPackages']))];
  return { values, skipped, notes };
}
