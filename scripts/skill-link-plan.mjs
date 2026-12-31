// What linking skill sources into the agent skill folders takes, read and never written: the operations scripts/skill-link-apply.mjs
// carries out, and the conflicts that stop one.
// Node builtins only: the hidden tasks and each runner run an installed copy of link-skills.mjs with this file beside it.
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { checkJunction, exists, linkDestination, linkKey, lower, lstat, within } from './skill-link-apply.mjs';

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
export async function findSkills(dir) {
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

// Every skill the sources hold (a name in skip left out) with the source and repository it comes from, one per name.
async function sourceSkills({ sources, junctionMode, skip, isolate }) {
  const conflicts = [];
  // Junctions retain the configured path across a root migration. All identity checks use the resolved directory.
  const roots = [];
  for (const s of sources) {
    const requested = path.resolve(s);
    try { roots.push({ requested, source: await fs.realpath(requested) }); }
    catch (e) { if (!isolate) throw e; conflicts.push(`${s}: ${e.message}`); }
  }
  const held = [];
  for (const { source, requested } of roots) {
    try {
      const git = args => execFileSync('git', args, { cwd: source, encoding: 'utf8', windowsHide: true }).trim();
      const repo = await fs.realpath(git(['rev-parse', '--show-toplevel']));
      const tracked = new Set(git(['ls-files', '-z', '--full-name']).split('\0'));
      const found = await findSkills(source);
      if (!found.length) throw new Error(`No skill found: ${source}`);
      for (const skill of found) if (!skip.includes(path.basename(skill))) {
        const linkTarget = junctionMode && process.platform === 'win32' ? path.join(requested, path.relative(source, skill)) : skill;
        held.push({ skill, linkTarget, source, repo, tracked });
      }
    } catch (e) { if (!isolate) throw e; conflicts.push(e.message); }
  }
  const names = new Map();
  for (const { skill } of held) {
    const name = path.basename(skill);
    if (names.has(name)) {
      const message = `Two sources ship the skill ${name}: ${names.get(name)} and ${skill}`;
      if (!isolate) throw new Error(message);
      conflicts.push(message);
      continue;
    }
    names.set(name, skill);
  }
  return { roots, names, skills: held.filter(({ skill }) => names.get(path.basename(skill)) === skill), conflicts };
}

// Whether an installed directory holds exactly the skill's own files.
async function exactCopy(directory, skill, members) {
  const installedFiles = [];
  const walk = async (d) => { for (const item of await fs.readdir(d, { withFileTypes: true })) { const f = path.join(d, item.name); if (item.isDirectory()) await walk(f); else installedFiles.push(path.relative(directory, f)); } };
  await walk(directory);
  const expected = new Set(members.map((f) => path.relative(skill, f)));
  if (installedFiles.length !== expected.size) return false;
  for (const rel of installedFiles) if (!expected.has(rel) || !(await fs.readFile(path.join(skill, rel))).equals(await fs.readFile(path.join(directory, rel)))) return false;
  return true;
}

// What one skill needs at one target to be a junction there: an operation, a conflict, or neither when it is one already.
// One link at the directory carries every later change to the source: a checkout that
// replaces file inodes, a file the source adds, and a file it deletes all arrive without
// a rerun, which per-file hardlinks cannot do. The cost is that the source checkout must
// stay where it is, so this mode is chosen rather than assumed.
async function junctionStep({ skill, linkTarget, source }, { directory, dirInfo, members, takesOver }) {
  if (dirInfo?.isSymbolicLink()) {
    const state = await checkJunction(directory, skill);
    if (state === 'ready') return {};
    if (state === 'unreadable') return { operation: { kind: 'junction', directory, skill, linkTarget, existing: true, repair: true } };
    if (state === 'dangling') return { operation: { kind: 'relink', directory, skill, linkTarget } };
    const pointed = await linkDestination(directory);
    if (takesOver(pointed, path.basename(skill), source)) return { operation: { kind: 'relink', directory, skill, linkTarget, pointed } };
    // A link into another checkout is that checkout's install, never displaced from here.
    return { conflict: `Directory points elsewhere: ${directory} -> ${await fs.realpath(directory)}` };
  }
  // A real directory of the same name is replaced only when it is an exact copy of this
  // skill; anything else is a person's directory and is left byte for byte as it is.
  if (dirInfo && !await exactCopy(directory, skill, members)) return { conflict: `Kept a directory this source did not create: ${directory}` };
  return { operation: { kind: 'junction', directory, skill, linkTarget, existing: Boolean(dirInfo) } };
}

// What one skill needs at one target for each of its tracked files to be a hard link to the source's.
async function hardlinkSteps({ skill, repo }, { directory, dirInfo, members, targets }) {
  // A hard link cannot cross filesystems; say so before anything is written, instead of
  // failing halfway or falling back to a copy that would not follow the source.
  if ((await deviceOf(directory)) !== (await fs.stat(skill, { bigint: true })).dev) {
    return { operations: [], conflicts: [`Hard links cannot cross filesystems: ${skill} -> ${directory}; use --link-mode junction`] };
  }
  const operations = [], conflicts = [];
  if (dirInfo?.isSymbolicLink()) {
    const resolved = await fs.realpath(directory);
    if (resolved !== skill && !targets.some(root => path.join(root, path.basename(skill)) === resolved)) return { operations, conflicts: [`Directory points elsewhere: ${directory}`] };
    // Preserve the previous directory link as a recoverable sibling before materializing file links.
    operations.push({ kind: 'directory', directory });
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
  return { operations, conflicts };
}

// The links to take away from each target. A skill a source deleted or renamed leaves its link dangling in every target; --prune
// removes such a link when it named a source, another target root or a root sources are discovered under.
// An explicit repository exclusion also retires links that still point to its skill folders.
async function linksToRemove({ targets, names, managed, prune, excludedSkills, shipped, owned, obsolete }) {
  const operations = [], kept = [];
  for (const target of targets) {
    let entries = [];
    try { entries = await fs.readdir(target, { withFileTypes: true }); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    for (const item of entries) {
      const directory = path.join(target, item.name);
      const link = (await lstat(directory))?.isSymbolicLink();
      if (shipped.get(target)?.has(lower(item.name))) {
        const pointed = link ? await linkDestination(directory) : null;
        if (pointed && within(pointed, owned)) operations.push({ kind: 'retire', directory, pointed, why: 'an enabled plugin of this host ships ' + item.name });
        else if (await lstat(path.join(directory, 'SKILL.md')).catch(() => null)) kept.push(directory + ' has the name of a skill an enabled plugin ships, and ' + (pointed ? 'points at ' + pointed : 'is a real folder') + ', which these tasks did not make');
        continue;
      }
      if (names.has(item.name) || !link) continue;
      const pointed = await linkDestination(directory);
      if (excludedSkills.has(linkKey(pointed)) && linkKey(path.basename(pointed)) === linkKey(item.name)) {
        operations.push({ kind: 'exclude', directory, pointed });
      } else if (obsolete(pointed, item.name)) {
        operations.push({ kind: 'retire', directory, pointed, why: 'no plugin selection names ' + item.name });
      } else if (prune && within(pointed, managed) && !await exists(directory)) {
        operations.push({ kind: 'prune', directory, pointed });
      }
    }
  }
  return { operations, kept };
}

// A caller written before a skill was merged or renamed (a scheduled task, a running unit's
// prompt, a rule) still runs <target>/<former name>/scripts/<file>. When --prune drops the link a
// merge left dangling, a plain folder of that name takes its place, holding one junction, scripts,
// to the new skill's scripts; with no SKILL.md in it no host lists a second skill, and --prune
// leaves it, since it is no link. A name nothing holds stays free, and a folder of that name
// holding anything else is someone's and stays as it is.
async function formerNameRedirects({ skills, names, targets, pruned }) {
  const operations = [];
  for (const { skill, linkTarget } of skills) {
    for (const { name: former, folder } of formerNames(await fs.readFile(path.join(skill, 'SKILL.md'), 'utf8'))) {
      const scripts = path.resolve(skill, folder);
      const destination = path.resolve(linkTarget, folder);
      if (names.has(former) || !(await exists(scripts))) continue;
      for (const target of targets) {
        const directory = path.join(target, former);
        const info = await lstat(directory);
        if (!info) continue;
        if (pruned.has(directory)) { operations.push({ kind: 'redirect', directory, scripts, destination }); continue; }
        if (info.isSymbolicLink()) continue;
        const link = path.join(directory, 'scripts');
        const entries = await fs.readdir(directory);
        if (entries.length !== 1 || entries[0] !== 'scripts' || !(await lstat(link))?.isSymbolicLink()) continue;
        if (await exists(link) && await fs.realpath(link) === scripts) continue;
        operations.push({ kind: 'redirect', directory, scripts, destination, existing: true });
      }
    }
  }
  return operations;
}

// What linking the sources takes: every skill each holds (a name in skip left out), the operations that link, relink, prune and
// redirect them, and the conflicts that stop one. With isolate, a source or skill that cannot be planned is a conflict and the
// rest is planned; without it, as the --source pass has always done, it throws.
// shipped and held name, for a target, the skills its host's plugins ship and the entries another rule keeps: neither is linked, and
// a link under a shipped name goes when it points under one of the owned roots. takesOver says a link that points elsewhere is this
// source's to replace, and obsolete that a link no source claims has nothing left to serve.
export async function planLinks({ sources, targets, junctionMode, prune, skip = [], pruneRoots = [], excludedSkills = new Set(), isolate = false,
  shipped = new Map(), held = new Map(), owned = [], takesOver = () => false, obsolete = () => false }) {
  const { roots, names, skills, conflicts } = await sourceSkills({ sources, junctionMode, skip, isolate });
  const operations = [];
  const kept = [];
  for (const found of skills) {
    const { skill, linkTarget, source, repo, tracked } = found;
    try {
      const members = await files(skill, repo, tracked);
      // A directory link serves the folder whatever its git state, so a skill being written is
      // live in every host before its first commit; a hardlinked copy only carries tracked files.
      if (!junctionMode && !members.includes(path.join(skill, 'SKILL.md'))) throw new Error(`SKILL.md must be tracked: ${skill}`);
      for (const target of targets) {
        const directory = path.join(target, path.basename(skill));
        if (shipped.get(target)?.has(lower(path.basename(skill))) || held.get(target)?.has(lower(path.basename(skill)))) continue;
        if (directory === skill || source.startsWith(directory + path.sep) || directory === linkTarget || linkTarget.startsWith(directory + path.sep)) throw new Error('Destination overlaps source');
        const dirInfo = await lstat(directory);
        if (junctionMode) {
          const { operation, conflict } = await junctionStep(found, { directory, dirInfo, members, takesOver });
          if (operation) operations.push(operation);
          if (conflict) conflicts.push(conflict);
        } else {
          const steps = await hardlinkSteps(found, { directory, dirInfo, members, targets });
          operations.push(...steps.operations);
          conflicts.push(...steps.conflicts);
        }
      }
    } catch (e) { if (!isolate) throw e; conflicts.push(`${skill}: ${e.message}`); }
  }
  if (prune || excludedSkills.size || shipped.size) {
    const managed = [...roots.flatMap(({ source, requested }) => [source, requested]), ...targets, ...pruneRoots];
    const gone = await linksToRemove({ targets, names, managed, prune, excludedSkills, shipped, owned, obsolete });
    operations.push(...gone.operations);
    kept.push(...gone.kept);
  }
  if (junctionMode) operations.push(...await formerNameRedirects({ skills, names, targets, pruned: new Set(operations.filter((op) => op.kind === 'prune').map((op) => op.directory)) }));
  return { skills, names, operations, conflicts, kept };
}
