#!/usr/bin/env node
// Links skill sources into the agent skill folders: which pass runs, and what it reports. scripts/skill-link-plan.mjs plans the
// links, scripts/skill-link-apply.mjs makes them and scripts/skill-link-plugins.mjs knows what the hosts' plugins ship.
//
// --source <skill directory>... links the named sources: the runner task's pass on each runner, and agenv load's for one source.
// --data-root <profile> is the skill link task's pass: scripts/skill-sources.mjs says which checkouts are sources (the profile's
// skillLinks.discover, or the sources it still lists), and they are junctioned into ~/.agents/skills and ~/.claude/skills, dangling
// links into a source, a target or a discover root are pruned, and --status <file> records the run. A skill name two sources ship,
// a checkout GitHub would not describe, a repository the profile records with no checkout here and a skill that could not link are alerts, and every other skill still links; the pass
// exits 1 on an alert or, without --apply, on a skill that has no link yet. --status-check <file> reads such a status in one line.
//
// Both passes link no skill an enabled plugin of the folder's own host already ships (scripts/plugin-skills.mjs), and take away a link
// of theirs that is there. The profile pass also keeps the plugin skills one host borrows from another (Claude Code running a Codex
// plugin's skill) at the version installed there.
//
// --runner-root <runner folder> is the runner task's pass over the sources deployed there: like the profile pass, a skill that cannot
// link is named and every other one still links. --retire-mirrors drops each link to a plugin copy under the runner folder whose skill
// no --keep <skill> names.
import { existsSync, promises as fs, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { skillRoots } from './plugin-skills.mjs';
import { applyOne, exists, linkKey, lower, lstat, removeTree, within } from './skill-link-apply.mjs';
import { findSkills, planLinks } from './skill-link-plan.mjs';
import { hostSkills, mirrorAt, mirrorsOf, planMirrors, unlinkedCopies } from './skill-link-plugins.mjs';
import { plural, statusCheck, writeStatus } from './skill-link-status.mjs';
import { alarmId, wordsId, writeAlarms } from './task-alarms.mjs';

const { values } = parseArgs({ options: {
  source: { type: 'string', multiple: true }, target: { type: 'string', multiple: true },
  apply: { type: 'boolean', default: false }, 'link-mode': { type: 'string', default: 'hardlink' },
  prune: { type: 'boolean', default: false }, skip: { type: 'string', multiple: true },
  'retire-source': { type: 'string', multiple: true },
  'runner-root': { type: 'string' }, keep: { type: 'string', multiple: true }, 'retire-mirrors': { type: 'boolean', default: false },
  'known-folders': { type: 'boolean', default: false },
  'data-root': { type: 'string' }, status: { type: 'string' }, 'status-check': { type: 'string' },
} });
const defaultTargets = () => [path.join(os.homedir(), '.agents/skills'), path.join(os.homedir(), '.claude/skills')];

// Runner mirrors are linked worktrees of a sibling bare repository. A directory that merely
// shares the checkout name has no claim on a link, nor does an untracked personal skill.
async function retireSources(sources) {
  const excludedSkills = new Set();
  for (const source of sources) {
    if (!await exists(source)) continue;
    let repo = path.resolve(source);
    while (path.basename(path.dirname(repo)) !== 'skill-src' && path.dirname(repo) !== repo) repo = path.dirname(repo);
    if (path.dirname(repo) === repo || !(await lstat(path.join(repo, '.git')))?.isFile()) continue;
    const git = (...args) => execFileSync('git', ['-C', source, ...args], { encoding: 'utf8', windowsHide: true });
    if (path.relative(repo, git('rev-parse', '--show-toplevel').trim())) continue;
    const bare = path.resolve(repo, '../..', path.basename(repo) + '.git');
    if (path.relative(bare, git('rev-parse', '--path-format=absolute', '--git-common-dir').trim())) continue;
    for (const file of git('ls-tree', '-r', '-z', '--name-only', 'refs/skills/main', '--', '.').split('\0')) {
      if (path.basename(file) === 'SKILL.md') excludedSkills.add(linkKey(path.dirname(path.resolve(source, file))));
    }
  }
  const { operations } = await planLinks({ sources: [], targets: values.target ?? [], excludedSkills });
  for (const op of operations) {
    if (values.apply) await applyOne(op);
    else console.log('would prune ' + op.directory);
  }
}

// The scheduled pass can run alongside either form of profile. Runner deployments and
// single-source loads do not ask it to maintain the current account's folders.
async function knownFolderPass(showIdle = false) {
  const installed = new URL('./src/platform/known-folders.mjs', import.meta.url);
  const { maintainKnownFolders } = await import(existsSync(installed)
    ? installed.href : '../src/platform/known-folders.mjs');
  const ctx = { home: os.homedir(), env: process.env, platform: process.platform };
  const { alerts, updates } = await maintainKnownFolders(ctx, values.apply);
  for (const line of updates) console.log(line);
  if (showIdle && !alerts.length && !updates.length && process.platform === 'win32') console.log('Windows personal folders: nothing to change');
  return alerts;
}

async function standaloneKnownFolders() {
  const alerts = await knownFolderPass(true);
  for (const a of alerts) console.log('alert ' + a.kind + ': ' + a.message);
  return alerts.length ? 1 : 0;
}

// The --source pass: exactly the named sources, which stop it on any conflict.
async function sourcePass() {
  if (!values.source?.length) throw new Error('Use --source <repository skill directory>... [--target <agent skills root>] [--link-mode junction|hardlink] [--prune] [--skip <skill>]... [--apply], --data-root <profile> [--status <file>] [--apply], --runner-root <runner folder> [--source <directory>]... [--keep <skill>]... [--retire-mirrors] [--apply], or --status-check <file>');
  if (!['junction', 'hardlink'].includes(values['link-mode'])) throw new Error('--link-mode accepts junction or hardlink');
  const junctionMode = values['link-mode'] === 'junction';
  if (values.prune && !junctionMode) throw new Error('--prune removes dangling directory links and needs --link-mode junction');
  const targets = (values.target ?? defaultTargets()).map(p => path.resolve(p));
  const names = new Set((await Promise.all(values.source.map(s => findSkills(path.resolve(s)).catch(() => [])))).flat().map(dir => lower(path.basename(dir))));
  const { shipped, held, unread } = hostSkills(targets, names);
  for (const host of unread) console.log(`The ${host} plugin list could not be read, so no skill its cache holds is linked there`);
  const { skills, operations, conflicts } = await planLinks({ sources: values.source, targets, junctionMode, prune: values.prune, skip: values.skip ?? [], shipped, held, owned: values.source.map(s => path.resolve(s)) });
  if (conflicts.length) {
    console.error('Skill link conflict: ' + conflicts.join('\n'));
    process.exitCode = 1;
    return;
  }
  console.log(`${skills.length} skills; ${operations.length} repairs; link=${values['link-mode']}; mode=${values.apply ? 'apply' : 'audit'}`);
  if (values.apply) {
    for (const op of operations) await applyOne(op);
    console.log(junctionMode
      ? 'PASS: every target resolves to the source directory; no rerun is needed after checkout or file replacement'
      : 'PASS: all repaired files share source device and inode; rerun after checkout or atomic file replacement');
  } else for (const op of operations) console.log(op.destination ?? op.directory);
}

// The runner task's pass on one machine. What cannot link is named line by line and the exit is 1, and everything else is done.
async function runnerPass(root) {
  const targets = (values.target ?? defaultTargets()).map(p => path.resolve(p));
  const deployed = path.join(path.resolve(root), 'skill-src'), mirrors = [mirrorsOf(root)];
  const keep = new Set((values.keep ?? []).map(lower));
  const { shipped, held, unread } = hostSkills(targets);
  // A skill the profile selects for this machine is linked by name whatever an unread list may hold.
  for (const target of targets) held.set(target, new Set([...(held.get(target) ?? []), ...keep]));
  const obsolete = (pointed, name) => values['retire-mirrors'] && !keep.has(lower(name)) && mirrorAt(pointed, name, mirrors) !== null;
  const plan = await planLinks({ sources: values.source ?? [], targets, junctionMode: true, prune: values.prune, skip: values.skip ?? [], pruneRoots: [deployed], isolate: true,
    shipped, held, owned: [deployed, ...skillRoots().map(r => r.dir)], takesOver: obsolete, obsolete });
  const conflicts = [...plan.conflicts, ...unread.map(host => `the ${host} plugin list could not be read, so its duplicate skills were left as they are`)];
  for (const op of plan.operations) {
    if (!values.apply) { console.log(`would ${op.kind} ${op.directory}`); continue; }
    try { await applyOne(op); } catch (e) { conflicts.push(`${op.directory}: ${e.message}`); }
  }
  for (const line of plan.kept) console.log('kept ' + line);
  for (const line of conflicts) console.log('conflict ' + line);
  console.log(`${conflicts.length ? 'FAIL' : 'PASS'}: ${plural(plan.skills.length, 'skill')}, ${plural(plan.operations.length, 'change')}, ${plural(conflicts.length, 'conflict')}`);
  return conflicts.length ? 1 : 0;
}

// The profile pass the skill link task runs: the sources skill-sources.mjs finds, linked by junction with pruning; what it did is
// written to --status, and it returns 1 on an alert or, without --apply, on a skill still without its link.
async function profilePass(dataRoot) {
  const { discover, findSkills, skillFolders } = await import('./skill-sources.mjs');
  const { localRunnerRoots } = await import('./runner-roots.mjs');
  const targets = (values.target ?? defaultTargets()).map(p => path.resolve(p));
  let manifest;
  try { manifest = JSON.parse(readFileSync(path.join(dataRoot, 'manifest.json'), 'utf8').replace(/^\uFEFF/, '')); } catch (e) { console.error(`Cannot read the profile manifest in ${dataRoot}: ${e.message}`); return 2; }
  const folders = values['known-folders'] ? await knownFolderPass() : [];
  const found = await discover({ skillLinks: manifest.skillLinks ?? {}, home: os.homedir() });
  const alerts = [...found.alerts, ...folders];
  for (const repository of found.missing) alerts.push({ kind: 'uncloned', repository, message: `${repository} is recorded in skillLinks.repositories and has no checkout under ${found.roots.join(', ')}, so its skills are missing here; agenv load clones it` });
  // Both names of each root: a link keeps the configured path, and once its folder is gone only that text is left to compare.
  const pruneRoots = (await Promise.all(found.roots.map(async r => [path.resolve(r), await fs.realpath(r).catch(() => r)]))).flat();
  const excludedSkills = new Set(found.excluded.filter(x => x.reason.trim()).flatMap(x =>
    x.checkouts.flatMap(checkout => skillFolders(checkout).flatMap(findSkills))).map(linkKey));
  const deployed = localRunnerRoots(manifest.skillLinks?.runners).map(root => path.join(path.resolve(root), 'skill-src'));
  const mirrors = deployed.map(dir => path.join(dir, '_plugins')).filter(existsSync);
  const { plugins, shipped, held, unread } = hostSkills(targets);
  for (const host of unread) alerts.push({ kind: 'plugins', skill: host, message: `the ${host} plugin list could not be read, so its duplicate skills were left as they are` });
  const borrowed = await planMirrors({ targets, mirrors, plugins, shipped, held, unread });
  const checkouts = found.linked.flatMap(l => [l.checkout, ...(l.siblings ?? [])]);
  const siblingsOf = new Map(await Promise.all(found.linked.flatMap(l => l.sources.map(async s => [await fs.realpath(s).catch(() => s), l.siblings ?? []]))));
  // A link another checkout of this source's repository served, or a plugin copy no host's plugin stands behind, is this source's to take.
  const takesOver = (pointed, name, source) => lower(path.basename(pointed)) === lower(name) && (within(pointed, siblingsOf.get(source) ?? []) || mirrorAt(pointed, name, mirrors) !== null);
  const plan = await planLinks({ sources: found.linked.flatMap(l => l.sources), targets, junctionMode: true, prune: true, skip: found.collisions, pruneRoots: [...pruneRoots, ...deployed], excludedSkills, isolate: true,
    shipped, held, owned: [...deployed, ...checkouts, ...skillRoots().map(r => r.dir)], takesOver });
  plan.operations.unshift(...borrowed.operations);
  plan.kept.push(...borrowed.kept);
  for (const message of plan.conflicts) alerts.push({ kind: 'unlinked', message });
  const where = found.mode === 'discover' ? 'under ' + found.roots.join(', ') : 'listed in skillLinks.sources';
  const skills = found.linked.reduce((n, l) => n + l.count, 0);
  console.log(`skill sources ${where}: ${plural(found.linked.length, 'repository', 'repositories')} linked (${plural(skills, 'skill')}), ${found.excluded.length} excluded, ${found.skipped.length} skipped`);
  for (const l of found.linked) console.log(`linked ${l.repository ?? path.basename(l.checkout)}: ${l.checkout} (${plural(l.count, 'skill')})`);
  for (const x of found.excluded) console.log(`excluded ${x.repository}: ${x.reason || 'no reason given'}`);
  for (const k of found.skipped) console.log(`skipped ${k.checkout}: ${k.cause}`);
  console.log(`${plan.skills.length} skills; ${plan.operations.length} repairs; link=junction; mode=${values.apply ? 'apply' : 'audit'}`);
  const pending = values.apply ? 0 : plan.operations.filter(op => ['junction', 'relink', 'exclude', 'retire', 'mirror'].includes(op.kind)).length;
  if (values.apply) {
    // One link that cannot be made is an alert; every other operation still runs.
    for (const op of plan.operations) {
      try { await applyOne(op); } catch (e) { alerts.push({ kind: 'unlinked', message: `${op.directory ?? op.destination}: ${e.message}` }); }
    }
    for (const { skill } of plan.skills) {
      for (const target of targets) {
        const at = path.join(target, path.basename(skill));
        if (shipped.get(target)?.has(lower(path.basename(skill))) || held.get(target)?.has(lower(path.basename(skill)))) continue;
        const there = await fs.realpath(at).then(r => r === skill, () => false);
        if (!there && !alerts.some(a => a.message.includes(at))) alerts.push({ kind: 'unlinked', message: `${path.basename(skill)} from ${skill} has no link at ${at}` });
      }
    }
  } else for (const op of plan.operations) console.log((['prune', 'exclude', 'retire'].includes(op.kind) ? 'would prune ' : 'would link ') + op.directory);
  // Copies go last, listed one line each, once no link needs them.
  for (const copy of await unlinkedCopies(targets, mirrors)) {
    console.log((values.apply ? 'removing' : 'would remove') + ' the plugin copy no skill folder links: ' + copy);
    if (values.apply) try { await removeTree(copy); } catch (e) { alerts.push({ kind: 'copy', skill: path.basename(copy), message: `${copy} could not be removed: ${e.message}` }); }
  }
  for (const line of plan.kept) console.log('kept ' + line);
  if (values.apply && values.status) {
    const beside = path.dirname(path.resolve(values.status));
    try {
      writeAlarms({ manifest, home: os.homedir(), source: 'agenv-skill-links', log: path.join(beside, 'skill-links.log'), faults: alerts.map(a => ({ id: a.repository || a.skill ? alarmId(a.kind, a.repository ?? a.skill) : wordsId(a.kind, a.message), summary: a.message })) });
      omoShimAlarm(manifest, path.join(beside, 'omo-shims.log'));
    } catch (e) { alerts.push({ kind: 'alarms', message: e.message }); }
  }
  for (const a of alerts) console.log(`alert ${a.kind}: ${a.message}`);
  if (values.status) {
    writeStatus(values.status, {
      ranAt: new Date().toISOString(),
      mode: found.mode,
      applied: values.apply,
      roots: found.roots,
      linked: found.linked.map(l => ({ repository: l.repository, checkout: l.checkout, sources: l.sources, skills: l.count })),
      excluded: found.excluded,
      skipped: found.skipped,
      alerts,
      kept: plan.kept,
      pending,
    });
  }
  if (alerts.length) { console.log(`ALERT: ${plural(alerts.length, 'alert')}; the first: ${alerts[0].message}`); return 1; }
  if (pending) { console.log(`AUDIT: ${plural(pending, 'skill link change')}; run again with --apply`); return 1; }
  console.log(values.apply ? 'PASS: every skill of every source resolves to its checkout in every target' : 'PASS: every skill of every source is linked');
  return 0;
}

// The omo shim task is a PowerShell function that knows no profile, so this pass, which runs beside it every hour, lists its last run:
// anything but its closing count in the log is a failure, and a log that stopped moving leaves the list late.
function omoShimAlarm(manifest, log) {
  if (!existsSync(log)) return;
  const said = readFileSync(log, 'utf8').replace(/^\uFEFF/, '').trim().split(/\r?\n/).at(-1) ?? '';
  const faults = /^OmoShims Apply: \d+ shim/.test(said) ? [] : [{ id: 'omo-shims', summary: 'the omo shim task failed: ' + (said || 'it wrote nothing').slice(0, 200) }];
  writeAlarms({ manifest, home: os.homedir(), source: 'agenv-omo-shims', log, faults, at: statSync(log).mtimeMs });
}

if (values['status-check']) process.exitCode = statusCheck(values['status-check']);
else if (values['data-root']) process.exitCode = await profilePass(values['data-root']);
else if (values['retire-source']) await retireSources(values['retire-source']);
else if (values['runner-root']) process.exitCode = await runnerPass(values['runner-root']);
else if (values['known-folders']) {
  process.exitCode = await standaloneKnownFolders();
  if (values.source?.length) await sourcePass();
} else await sourcePass();
