#!/usr/bin/env node
// Node's link/stat primitives own identity and linking; no content-based claim of identity.
// https://nodejs.org/api/fs.html#fspromiseslinkexistingpath-newpath
//
// --source <skill directory>... links the named sources: the runner task's pass on each runner, and agenv load's for one source.
// --data-root <profile> is the skill link task's pass: scripts/skill-sources.mjs says which checkouts are sources (the profile's
// skillLinks.discover, or the sources it still lists), and they are junctioned into ~/.agents/skills and ~/.claude/skills, dangling
// links into a source, a target or a discover root are pruned, and --status <file> records the run. A skill name two sources ship,
// a checkout GitHub would not describe and a skill that could not link are alerts, and every other skill still links; the pass
// exits 1 on an alert or, without --apply, on a skill that has no link yet. --status-check <file> reads such a status in one line.
import { promises as fs, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: {
  source: { type: 'string', multiple: true }, target: { type: 'string', multiple: true },
  apply: { type: 'boolean', default: false }, 'link-mode': { type: 'string', default: 'hardlink' },
  prune: { type: 'boolean', default: false }, skip: { type: 'string', multiple: true },
  'retire-source': { type: 'string', multiple: true },
  'data-root': { type: 'string' }, status: { type: 'string' }, 'status-check': { type: 'string' },
} });
const defaultTargets = () => [path.join(os.homedir(), '.agents/skills'), path.join(os.homedir(), '.claude/skills')];
// A new link is made beside its name and renamed into place, so a session that listed the skill
// meets the old entry or the new one, never a missing name for longer than two renames, and a
// link that cannot be made leaves the old entry where it was.
async function linkBeside(op) {
  const staging = path.join(path.dirname(path.dirname(op.directory)), 'skill-link-staging.local');
  await fs.mkdir(staging, { recursive: true });
  const beside = path.join(staging, path.basename(op.directory) + '-' + process.pid);
  await fs.symlink(op.linkTarget, beside, 'junction');
  if (await fs.realpath(beside) !== op.skill) { await fs.rmdir(beside); throw new Error(`Identity check failed: ${beside}`); }
  return { beside, staging };
}
async function moveIntoPlace({ beside, staging }, directory, skill) {
  await fs.rename(beside, directory);
  await fs.rmdir(staging).catch(() => {});
  if (await fs.realpath(directory) !== skill) throw new Error(`Identity check failed: ${directory}`);
}
async function linkDestination(directory) {
  return path.resolve(path.dirname(directory), (await fs.readlink(directory)).replace(/^\\\\\?\\/, ''));
}
const linkKey = (file) => process.platform === 'win32' ? file.toLowerCase() : file;
// Windows can report UNKNOWN through a junction even when readlink names a working source.
// Only replace the exact source we own. Keep the old entry until the installed read succeeds.
async function checkJunction(directory, skill) {
  try {
    if (!await exists(directory)) return 'dangling';
    if (await fs.realpath(directory) !== skill) return 'foreign';
    await fs.readFile(path.join(directory, 'SKILL.md'));
    return 'ready';
  } catch (e) {
    if (e.code !== 'UNKNOWN' || await fs.realpath(await linkDestination(directory)) !== skill) throw e;
    await fs.readFile(path.join(skill, 'SKILL.md'));
    return 'unreadable';
  }
}
async function lstat(p) { try { return await fs.lstat(p, { bigint: true }); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } }
async function exists(p) { try { await fs.stat(p); return true; } catch (e) { if (e.code === 'ENOENT') return false; throw e; } }
// The device of the nearest existing ancestor, which is where a new link would be created.
async function deviceOf(p) { for (let at = p; ; at = path.dirname(at)) { const s = await lstat(at); if (s) return s.dev; if (path.dirname(at) === at) return null; } }
// Bytes git once committed at this path: an installed file holding them is an earlier link to
// this source left behind by a replacement, not someone's edit.
function committedBefore(repo, file, installed) {
  try {
    const blob = execFileSync('git', ['-C', repo, 'hash-object', '--', installed], { encoding: 'utf8', windowsHide: true }).trim();
    const history = execFileSync('git', ['-C', repo, 'log', '--all', '--format=', '--raw', '--no-abbrev', '--', path.relative(repo, file).split(path.sep).join('/')], { encoding: 'utf8', windowsHide: true });
    return history.split('\n').some((line) => line.split(' ').includes(blob));
  } catch { return false; }
}
async function files(p, repo, tracked) {
  const result = [];
  for (const item of await fs.readdir(p, { withFileTypes: true })) {
    const file = path.join(p, item.name);
    if (item.isSymbolicLink()) throw new Error(`Source contains a symlink: ${file}`);
    if (item.isDirectory()) result.push(...await files(file, repo, tracked));
    else if (item.isFile() && tracked.has(path.relative(repo, file).split(path.sep).join('/'))) result.push(file);
  }
  return result;
}
// A source is a skill, a folder of skills, or a tree of grouped folders (paperthin keeps
// skills/<group>/<skill>); every folder holding a SKILL.md is a skill and is not descended into.
async function findSkills(dir) {
  if (await lstat(path.join(dir, 'SKILL.md'))) return [dir];
  const found = [];
  for (const item of await fs.readdir(dir, { withFileTypes: true })) {
    if (item.isDirectory() && !item.name.startsWith('.') && item.name !== 'node_modules') found.push(...await findSkills(path.join(dir, item.name)));
  }
  return found;
}
// The names a skill took over, from the first column of its "## Former name" table, each with the scripts folder its row names
// in backticks (`scripts/<module>/`, when several retired skills each kept a scripts/scrub.mjs) or else the skill's own.
function formerNames(skillText) {
  const section = skillText.split(/^## /m).find((part) => /^Former names?\b/.test(part));
  if (!section) return [];
  return section.split('\n').map((line) => line.match(/^\|\s*`([a-z0-9][a-z0-9-]*)`\s*\|(.*)$/)).filter(Boolean)
    .map(([, name, rest]) => ({ name, folder: rest.match(/`(scripts\/[\w./-]*\/)`/)?.[1] ?? 'scripts' }));
}
// Removes a directory link entry alone; whatever it pointed at stays.
async function removeLinkEntry(link) {
  await fs.rm(link, { recursive: false, force: false }).catch(async e => { if (e.code === 'EISDIR' || e.code === 'EPERM' || e.code === 'ERR_FS_EISDIR') await fs.rmdir(link); else throw e; });
}
// What linking the sources takes: every skill each holds (a name in skip left out), the operations that link, relink, prune and
// redirect them, and the conflicts that stop one. With isolate, a source or skill that cannot be planned is a conflict and the
// rest is planned; without it, as the --source pass has always done, it throws.
async function planLinks({ sources, targets, junctionMode, prune, skip = [], pruneRoots = [], excludedSkills = new Set(), isolate = false }) {
  const operations = [];
  const conflicts = [];
  // Junctions retain the configured path across a root migration. All identity checks use the resolved directory.
  const roots = [];
  for (const s of sources) {
    const requested = path.resolve(s);
    try { roots.push({ requested, source: await fs.realpath(requested) }); }
    catch (e) { if (!isolate) throw e; conflicts.push(`${s}: ${e.message}`); }
  }
  let skills = [];
  for (const { source, requested } of roots) {
    try {
      const git = args => execFileSync('git', args, { cwd: source, encoding: 'utf8', windowsHide: true }).trim();
      const repo = await fs.realpath(git(['rev-parse', '--show-toplevel']));
      const tracked = new Set(git(['ls-files', '-z', '--full-name']).split('\0'));
      const found = await findSkills(source);
      if (!found.length) throw new Error(`No skill found: ${source}`);
      for (const skill of found) if (!skip.includes(path.basename(skill))) {
        const linkTarget = junctionMode && process.platform === 'win32' ? path.join(requested, path.relative(source, skill)) : skill;
        skills.push({ skill, linkTarget, source, repo, tracked });
      }
    } catch (e) { if (!isolate) throw e; conflicts.push(e.message); }
  }
  const names = new Map();
  for (const { skill } of skills) {
    const name = path.basename(skill);
    if (names.has(name)) {
      const message = `Two sources ship the skill ${name}: ${names.get(name)} and ${skill}`;
      if (!isolate) throw new Error(message);
      conflicts.push(message);
      continue;
    }
    names.set(name, skill);
  }
  skills = skills.filter(({ skill }) => names.get(path.basename(skill)) === skill);
  for (const { skill, linkTarget, source, repo, tracked } of skills) {
    try {
      const members = await files(skill, repo, tracked);
      // A directory link serves the folder whatever its git state, so a skill being written is
      // live in every host before its first commit; a hardlinked copy only carries tracked files.
      if (!junctionMode && !members.includes(path.join(skill, 'SKILL.md'))) throw new Error(`SKILL.md must be tracked: ${skill}`);
      for (const target of targets) {
        const directory = path.join(target, path.basename(skill));
        if (directory === skill || source.startsWith(directory + path.sep) || directory === linkTarget || linkTarget.startsWith(directory + path.sep)) throw new Error('Destination overlaps source');
        const dirInfo = await lstat(directory);
        // A hard link cannot cross filesystems; say so before anything is written, instead of
        // failing halfway or falling back to a copy that would not follow the source.
        if (!junctionMode && (await deviceOf(directory)) !== (await fs.stat(skill, { bigint: true })).dev) {
          conflicts.push(`Hard links cannot cross filesystems: ${skill} -> ${directory}; use --link-mode junction`);
          continue;
        }
        // One link at the directory carries every later change to the source: a checkout that
        // replaces file inodes, a file the source adds, and a file it deletes all arrive without
        // a rerun, which per-file hardlinks cannot do. The cost is that the source checkout must
        // stay where it is, so this mode is chosen rather than assumed.
        if (junctionMode) {
          if (dirInfo?.isSymbolicLink()) {
            const state = await checkJunction(directory, skill);
            if (state === 'ready') continue;
            if (state === 'unreadable') {
              operations.push({ kind: 'junction', directory, skill, linkTarget, existing: true, repair: true });
              continue;
            }
            if (state === 'foreign') {
              // A link into another checkout is that checkout's install, never displaced from here.
              conflicts.push(`Directory points elsewhere: ${directory} -> ${await fs.realpath(directory)}`);
              continue;
            }
            operations.push({ kind: 'relink', directory, skill, linkTarget });
            continue;
          }
          // A real directory of the same name is replaced only when it is an exact copy of this
          // skill; anything else is a person's directory and is left byte for byte as it is.
          if (dirInfo) {
            const installedFiles = [];
            const walk = async (d) => { for (const item of await fs.readdir(d, { withFileTypes: true })) { const f = path.join(d, item.name); if (item.isDirectory()) await walk(f); else installedFiles.push(path.relative(directory, f)); } };
            await walk(directory);
            const expected = new Set(members.map((f) => path.relative(skill, f)));
            let same = installedFiles.length === expected.size;
            for (const rel of installedFiles) if (same && (!expected.has(rel) || !(await fs.readFile(path.join(skill, rel))).equals(await fs.readFile(path.join(directory, rel))))) same = false;
            if (!same) { conflicts.push(`Kept a directory this source did not create: ${directory}`); continue; }
          }
          operations.push({ kind: 'junction', directory, skill, linkTarget, existing: Boolean(dirInfo) });
          continue;
        }
        if (dirInfo?.isSymbolicLink()) {
          const resolved = await fs.realpath(directory);
          if (resolved === skill || targets.some(root => path.join(root, path.basename(skill)) === resolved)) {
            // Preserve the previous directory link as a recoverable sibling before materializing file links.
            operations.push({ kind: 'directory', directory });
          } else { conflicts.push(`Directory points elsewhere: ${directory}`); continue; }
        }
        for (const file of members) {
          const destination = path.join(directory, path.relative(skill, file));
          let parent = path.dirname(destination);
          while (parent !== directory) {
            if ((await lstat(parent))?.isSymbolicLink()) throw new Error(`Nested destination link requires review: ${parent}`);
            parent = path.dirname(parent);
          }
          const a = await fs.stat(file, { bigint: true });
          const b = await lstat(destination);
          if (b && !b.isSymbolicLink() && a.dev === b.dev && a.ino === b.ino && !dirInfo?.isSymbolicLink()) continue;
          const stale = b && !(await fs.readFile(file)).equals(await fs.readFile(destination));
          if (stale && !committedBefore(repo, file, destination)) { conflicts.push(`Content conflict: ${destination}`); continue; }
          operations.push({ kind: 'file', file, destination, stale: Boolean(stale) });
        }
      }
    } catch (e) { if (!isolate) throw e; conflicts.push(`${skill}: ${e.message}`); }
  }
  // A skill a source deleted or renamed leaves its link dangling in every target; --prune removes
  // such a link when it named a source, another target root or a root sources are discovered under.
  // An explicit repository exclusion also retires links that still point to its skill folders.
  if (prune || excludedSkills.size) {
    const managed = [...roots.flatMap(({ source, requested }) => [source, requested]), ...targets, ...pruneRoots];
    const within = (p, roots) => roots.some(root => p === root || p.toLowerCase().startsWith(root.toLowerCase() + path.sep));
    for (const target of targets) {
      let entries = [];
      try { entries = await fs.readdir(target, { withFileTypes: true }); } catch (e) { if (e.code !== 'ENOENT') throw e; }
      for (const item of entries) {
        const directory = path.join(target, item.name);
        if (names.has(item.name) || !(await lstat(directory))?.isSymbolicLink()) continue;
        const pointed = await linkDestination(directory);
        if (excludedSkills.has(linkKey(pointed)) && linkKey(path.basename(pointed)) === linkKey(item.name)) {
          operations.push({ kind: 'exclude', directory, pointed });
        } else if (prune && within(pointed, managed) && !await exists(directory)) {
          operations.push({ kind: 'prune', directory, pointed });
        }
      }
    }
  }
  // A caller written before a skill was merged or renamed (a scheduled task, a running unit's
  // prompt, a rule) still runs <target>/<former name>/scripts/<file>. When --prune drops the link a
  // merge left dangling, a plain folder of that name takes its place, holding one junction, scripts,
  // to the new skill's scripts; with no SKILL.md in it no host lists a second skill, and --prune
  // leaves it, since it is no link. A name nothing holds stays free, and a folder of that name
  // holding anything else is someone's and stays as it is.
  if (junctionMode) {
    for (const { skill, linkTarget } of skills) {
      for (const { name: former, folder } of formerNames(await fs.readFile(path.join(skill, 'SKILL.md'), 'utf8'))) {
        const scripts = path.resolve(skill, folder);
        const destination = path.resolve(linkTarget, folder);
        if (names.has(former) || !(await exists(scripts))) continue;
        for (const target of targets) {
          const directory = path.join(target, former);
          const info = await lstat(directory);
          if (!info) continue;
          if (operations.some((op) => op.kind === 'prune' && op.directory === directory)) { operations.push({ kind: 'redirect', directory, scripts, destination }); continue; }
          if (info.isSymbolicLink()) continue;
          const link = path.join(directory, 'scripts');
          const entries = await fs.readdir(directory);
          if (entries.length !== 1 || entries[0] !== 'scripts' || !(await lstat(link))?.isSymbolicLink()) continue;
          if (await exists(link) && await fs.realpath(link) === scripts) continue;
          operations.push({ kind: 'redirect', directory, scripts, destination, existing: true });
        }
      }
    }
  }
  return { skills, names, operations, conflicts };
}

async function applyOne(op) {
  if (op.kind === 'exclude') {
    if (linkKey(await linkDestination(op.directory)) !== linkKey(op.pointed)) {
      throw new Error('Link changed during reconciliation: ' + op.directory);
    }
    await removeLinkEntry(op.directory);
    console.log(`Removed link to excluded skill: ${op.directory} -> ${op.pointed}`);
    return;
  }
  if (op.kind === 'prune' || op.kind === 'relink') {
    const prepared = op.kind === 'relink' ? await linkBeside(op) : null;
    // Removes the link entry alone; its target is already gone.
    await removeLinkEntry(op.directory);
    console.log(op.kind === 'prune' ? `Removed dangling link: ${op.directory} -> ${op.pointed}` : `Relinked dangling link: ${op.directory}`);
    if (op.kind === 'prune') return;
    await moveIntoPlace(prepared, op.directory, op.skill);
    return;
  }
  if (op.kind === 'redirect') {
    const link = path.join(op.directory, 'scripts');
    await fs.mkdir(op.directory, { recursive: true });
    if (op.existing) await removeLinkEntry(link);
    await fs.symlink(op.destination, link, 'junction');
    if (await fs.realpath(link) !== op.scripts) throw new Error(`Identity check failed: ${link}`);
    console.log(`Redirected former name: ${link} -> ${op.scripts}`);
    return;
  }
  if (op.kind === 'junction') {
    await fs.mkdir(path.dirname(op.directory), { recursive: true });
    if (op.repair && await checkJunction(op.directory, op.skill) !== 'unreadable') {
      throw new Error('Link changed during reconciliation: ' + op.directory);
    }
    const prepared = await linkBeside(op);
    let backup;
    if (op.existing) {
      // The installed directory is preserved whole rather than compared away: a junction
      // displaces content it did not write, and differing bytes stay readable for review.
      const backupRoot = path.join(path.dirname(path.dirname(op.directory)), 'skill-link-backups.local');
      await fs.mkdir(backupRoot, { recursive: true });
      backup = path.join(backupRoot, path.basename(op.directory) + '-' + Date.now());
      await fs.rename(op.directory, backup);
      console.log(`Previous copy preserved: ${backup}`);
    }
    try {
      await moveIntoPlace(prepared, op.directory, op.skill);
      await fs.readFile(path.join(op.directory, 'SKILL.md'));
    } catch (error) {
      if (backup) {
        const current = await lstat(op.directory);
        if (current?.isSymbolicLink() && await linkDestination(op.directory) === op.linkTarget) await removeLinkEntry(op.directory);
        if (!await lstat(op.directory)) await fs.rename(backup, op.directory);
      }
      throw error;
    }
    return;
  }
  if (op.kind === 'directory') {
    const backupRoot = path.join(path.dirname(path.dirname(op.directory)), 'skill-link-backups.local');
    await fs.mkdir(backupRoot, { recursive: true });
    const backup = path.join(backupRoot, path.basename(op.directory) + '-' + Date.now());
    await fs.rename(op.directory, backup);
    console.log(`Previous directory link preserved: ${backup}`);
    await fs.mkdir(op.directory, { recursive: true });
    return;
  }
  await fs.mkdir(path.dirname(op.destination), { recursive: true });
  // Create first: unsupported filesystems or cross-device links fail without touching the destination.
  const temporary = op.destination + '.link.local-' + process.pid;
  await fs.link(op.file, temporary);
  try {
    const previous = await lstat(op.destination);
    if (previous && !op.stale && !(await fs.readFile(op.file)).equals(await fs.readFile(op.destination))) throw new Error(`Destination changed during reconciliation: ${op.destination}`);
    if (previous) await fs.unlink(op.destination); // Preflight proved identical bytes or an earlier committed version; source stays intact.
    await fs.rename(temporary, op.destination);
  } catch (e) { await fs.unlink(temporary).catch(() => {}); throw e; }
  const a = await fs.stat(op.file, { bigint: true });
  const b = await fs.stat(op.destination, { bigint: true });
  if (a.dev !== b.dev || a.ino !== b.ino) throw new Error(`Identity check failed: ${op.destination}`);
}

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

// The --source pass: exactly the named sources, which stop it on any conflict.
async function sourcePass() {
  if (!values.source?.length) throw new Error('Use --source <repository skill directory>... [--target <agent skills root>] [--link-mode junction|hardlink] [--prune] [--skip <skill>]... [--apply], --data-root <profile> [--status <file>] [--apply], or --status-check <file>');
  if (!['junction', 'hardlink'].includes(values['link-mode'])) throw new Error('--link-mode accepts junction or hardlink');
  const junctionMode = values['link-mode'] === 'junction';
  if (values.prune && !junctionMode) throw new Error('--prune removes dangling directory links and needs --link-mode junction');
  const targets = (values.target ?? defaultTargets()).map(p => path.resolve(p));
  const { skills, operations, conflicts } = await planLinks({ sources: values.source, targets, junctionMode, prune: values.prune, skip: values.skip ?? [] });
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

const plural = (n, one, many = one + 's') => n + ' ' + (n === 1 ? one : many);

// The profile pass the skill link task runs: the sources skill-sources.mjs finds, linked by junction with pruning; what it did is
// written to --status, and it returns 1 on an alert or, without --apply, on a skill still without its link.
async function profilePass(dataRoot) {
  const { discover, findSkills, skillFolders } = await import('./skill-sources.mjs');
  const targets = (values.target ?? defaultTargets()).map(p => path.resolve(p));
  let manifest;
  try { manifest = JSON.parse(readFileSync(path.join(dataRoot, 'manifest.json'), 'utf8').replace(/^\uFEFF/, '')); } catch (e) { console.error(`Cannot read the profile manifest in ${dataRoot}: ${e.message}`); return 2; }
  const found = await discover({ skillLinks: manifest.skillLinks ?? {}, home: os.homedir() });
  const alerts = [...found.alerts];
  const pruneRoots = await Promise.all(found.roots.map(r => fs.realpath(r).catch(() => r)));
  const excludedSkills = new Set(found.excluded.filter(x => x.reason.trim()).flatMap(x =>
    x.checkouts.flatMap(checkout => skillFolders(checkout).flatMap(findSkills))).map(linkKey));
  const plan = await planLinks({ sources: found.linked.flatMap(l => l.sources), targets, junctionMode: true, prune: true, skip: found.collisions, pruneRoots, excludedSkills, isolate: true });
  for (const message of plan.conflicts) alerts.push({ kind: 'unlinked', message });
  const where = found.mode === 'discover' ? 'under ' + found.roots.join(', ') : 'listed in skillLinks.sources';
  const skills = found.linked.reduce((n, l) => n + l.count, 0);
  console.log(`skill sources ${where}: ${plural(found.linked.length, 'repository', 'repositories')} linked (${plural(skills, 'skill')}), ${found.excluded.length} excluded, ${found.skipped.length} skipped`);
  for (const l of found.linked) console.log(`linked ${l.repository ?? path.basename(l.checkout)}: ${l.checkout} (${plural(l.count, 'skill')})`);
  for (const x of found.excluded) console.log(`excluded ${x.repository}: ${x.reason || 'no reason given'}`);
  for (const k of found.skipped) console.log(`skipped ${k.checkout}: ${k.cause}`);
  console.log(`${plan.skills.length} skills; ${plan.operations.length} repairs; link=junction; mode=${values.apply ? 'apply' : 'audit'}`);
  const pending = values.apply ? 0 : plan.operations.filter(op => ['junction', 'relink', 'exclude'].includes(op.kind)).length;
  if (values.apply) {
    // One link that cannot be made is an alert; every other operation still runs.
    for (const op of plan.operations) {
      try { await applyOne(op); } catch (e) { alerts.push({ kind: 'unlinked', message: `${op.directory ?? op.destination}: ${e.message}` }); }
    }
    for (const { skill } of plan.skills) {
      for (const target of targets) {
        const at = path.join(target, path.basename(skill));
        const there = await fs.realpath(at).then(r => r === skill, () => false);
        if (!there && !alerts.some(a => a.message.includes(at))) alerts.push({ kind: 'unlinked', message: `${path.basename(skill)} from ${skill} has no link at ${at}` });
      }
    }
  } else for (const op of plan.operations) console.log((op.kind === 'prune' || op.kind === 'exclude' ? 'would prune ' : 'would link ') + op.directory);
  for (const a of alerts) console.log(`alert ${a.kind}: ${a.message}`);
  if (values.status) {
    const status = {
      ranAt: new Date().toISOString(),
      mode: found.mode,
      applied: values.apply,
      roots: found.roots,
      linked: found.linked.map(l => ({ repository: l.repository, checkout: l.checkout, sources: l.sources, skills: l.count })),
      excluded: found.excluded,
      skipped: found.skipped,
      alerts,
      pending,
    };
    mkdirSync(path.dirname(path.resolve(values.status)), { recursive: true });
    const temporary = path.resolve(values.status) + '.' + process.pid + '.tmp';
    writeFileSync(temporary, JSON.stringify(status, null, 2) + '\n');
    renameSync(temporary, path.resolve(values.status));
  }
  if (alerts.length) { console.log(`ALERT: ${plural(alerts.length, 'alert')}; the first: ${alerts[0].message}`); return 1; }
  if (pending) { console.log(`AUDIT: ${plural(pending, 'skill link change')}; run again with --apply`); return 1; }
  console.log(values.apply ? 'PASS: every skill of every source resolves to its checkout in every target' : 'PASS: every skill of every source is linked');
  return 0;
}

// One line from a status the profile pass wrote: 0 when it is clean, 1 on an alert or a status older than two hours (the task
// stopped), 2 when it cannot be read.
function statusCheck(file) {
  let s;
  try { s = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch (e) { console.log(`skill link status unreadable: ${e.message}`); return 2; }
  const ran = Date.parse(s?.ranAt);
  if (!Number.isFinite(ran) || !Array.isArray(s.linked) || !Array.isArray(s.excluded) || !Array.isArray(s.alerts)) { console.log(`skill link status unreadable: ${file} lacks ranAt, linked, excluded or alerts`); return 2; }
  const hours = (Date.now() - ran) / 3_600_000;
  if (hours > 2) { console.log(`skill link status is ${hours.toFixed(1)} hours old (${s.ranAt}): the agenv-skill-links task stopped`); return 1; }
  if (s.alerts.length) { console.log(`${s.alerts[0]?.message ?? JSON.stringify(s.alerts[0])} (${plural(s.alerts.length, 'alert')})`); return 1; }
  const skills = s.linked.reduce((n, l) => n + (Number(l.skills) || 0), 0);
  console.log(`${plural(s.linked.length, 'repository', 'repositories')} linked (${plural(skills, 'skill')}), ${s.excluded.length} excluded`);
  return 0;
}

if (values['status-check']) process.exitCode = statusCheck(values['status-check']);
else if (values['data-root']) process.exitCode = await profilePass(values['data-root']);
else if (values['retire-source']) await retireSources(values['retire-source']);
else await sourcePass();
