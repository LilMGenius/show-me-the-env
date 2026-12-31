// Finds git repositories under the roots a person names and lists the ignored files in them that belong to a chosen class, leaving out
// what must not be copied: what can be had again (src/rebuildable.mjs), anything shaped like a secret by name, place or text, files that are not text,
// files below a repository's root larger than MAX_BYTES and paths longer than MAX_PATH. Below a repository's root it keeps at most CAP,
// so a folder of thousands of run logs is neither read whole nor copied whole. A file at the root (a ledger) is kept up to
// LEDGER_MAX_BYTES and named as refused past it, never left out unseen. Nothing is read from a place the person did not name, and
// nothing is written.
import { closeSync, lstatSync, openSync, readdirSync, readFileSync, readSync, statSync } from 'node:fs';
import path from 'node:path';
import { findGit, gitIn } from '../git.mjs';
import { rebuildable, rebuildableBelow } from '../rebuildable.mjs';
import { looksSecret, secretNamed, secretPlaced } from '../redact.mjs';
import { classOf, pathspecsOf } from './classes.mjs';

// Chosen, not measured: a ledger, an evidence note or a memo is text far below this size, and a text file above it is almost always a dump.
// It holds below a repository's root only: on 2026-12-15 the leader's two done ledgers (8.27 MiB and 5.51 MiB, in two repositories)
// were in no profile and on no runner while every smaller ledger was, and a ledger is a record no machine can make again.
export const MAX_BYTES = 2 * 1024 * 1024;
// The most a file at the root is copied at: GitHub warns on a pushed file over 50 MiB and refuses one over 100 MiB
// (docs.github.com, About large files on GitHub), and the profile is a GitHub repository. A ledger past it is refused by name.
export const LEDGER_MAX_BYTES = 50 * 1024 * 1024;
// A copy lives at <profile>/ignored/<repository>/<file> and on a runner at <runner root>/ignored/<repository>/<file>, each prefix about
// 30 characters, and a Windows tool held to the 260-character path limit (git without core.longpaths) fails past it; 200 characters of
// <repository>/<file> leave room for either prefix and the temporary name a copy is first written under.
export const MAX_PATH = 200;
// What one repository keeps below its root. Chosen 2026-12-11 from the .omo and .re0 text of the 28 repositories on one machine that
// had any: at 1,000 files and 16 MiB, 20 of them fit whole and all of them come to about 10,000 files and 127 MiB, a profile far below
// the 1 GB GitHub recommends for a repository and a manifest a runner hashes through in seconds. A file at the root (a ledger) is never cut.
export const CAP = Object.freeze({ files: 1000, bytes: 16 * 1024 * 1024 });
// How deep under a root a repository is looked for (a root, a group of projects, a project, and one level more).
const MAX_DEPTH = 4;
// A folder whose name holds .local is this machine's own (a scratch clone, a landing copy): the names a profile's ignore file keeps out.
const MACHINE_OWN = /\.local/i;

const posix = (p) => p.split(path.sep).join('/');

// Whether a worktree (a .git file) is on a branch. A worktree on no branch is a landing or scratch view of a main checkout, so its
// ignored files are nobody's own work; one whose git folder cannot be read is on no branch anyone can name either.
function onBranch(dir) {
  try {
    const gitdir = readFileSync(path.join(dir, '.git'), 'utf8').match(/^gitdir:\s*(.+?)\s*$/m)?.[1];
    return Boolean(gitdir) && readFileSync(path.join(path.resolve(dir, gitdir), 'HEAD'), 'utf8').startsWith('ref:');
  } catch { return false; }
}

// A main checkout or a worktree on a branch is kept, and the search stops there: a repository's folders are its own files, and a
// repository cloned inside it is not the person's checkout.
function findRepos(root, depth, out, left, again) {
  let entries;
  try { entries = readdirSync(root, { withFileTypes: true }); } catch { return; }
  const dotGit = entries.find((e) => e.name === '.git');
  if (dotGit) {
    if (dotGit.isDirectory() || onBranch(root)) out.push(root); else left.notOnBranch++;
    return;
  }
  if (depth >= MAX_DEPTH) return;
  for (const e of entries) if (e.isDirectory() && !MACHINE_OWN.test(e.name) && !again(path.join(root, e.name))) findRepos(path.join(root, e.name), depth + 1, out, left, again);
}

const depthOf = (rel) => rel.split('/').length;
const mib = (bytes) => (bytes / 1048576).toFixed(2) + ' MiB';
const countAgain = (left, reason) => { left.rebuildable[reason] = (left.rebuildable[reason] ?? 0) + 1; };

// The class files under the folders git collapsed (an ignored folder is listed whole), read a level at a time from the shallowest.
// The cap ranks shallower files first, so once the class files known down to one level reach it, no deeper file could be kept and the
// folders at that level are left unread; counted holds the class files known per depth and grows as the walk finds more. A folder that
// can be had again, a link and a folder holding a repository of its own (a clone the parent ignores) are never entered.
function walk(repo, folders, classes, limit, counted, left, reasonFor) {
  const found = [];
  let pending = folders;
  while (pending.length) {
    const depth = pending.reduce((low, f) => Math.min(low, depthOf(f)), Infinity);
    let known = 0;
    for (const [d, n] of counted) if (d > 1 && d <= depth) known += n;
    if (known >= limit) return { found, unread: pending.length, depth };
    const next = [];
    for (const folder of pending) {
      if (depthOf(folder) !== depth) { next.push(folder); continue; }
      let entries;
      try {
        if (!lstatSync(path.join(repo, folder)).isDirectory()) continue;
        entries = readdirSync(path.join(repo, folder), { withFileTypes: true });
      } catch { continue; /* a folder that vanished while listing has nothing to keep */ }
      if (entries.some((e) => e.name === '.git')) continue;
      for (const e of entries) {
        const rel = folder + '/' + e.name;
        if (e.isDirectory()) {
          const reason = reasonFor(rel, true);
          if (reason) countAgain(left, reason); else next.push(rel);
        } else if (e.isFile() && classOf(rel, classes)) {
          found.push(rel);
          counted.set(depth + 1, (counted.get(depth + 1) ?? 0) + 1);
        }
      }
    }
    pending = next;
  }
  return { found, unread: 0, depth: null };
}

// The ignored files of one repository, asked of git with the classes as pathspecs so it never walks a folder no class reaches into.
// The ceiling keeps git from reading a parent folder's repository when this one's .git is damaged, and a repository git cannot list
// stops the scan with its name, since an empty answer would read as a repository with nothing to keep.
async function ignoredIn(git, repo, specs, env) {
  const r = await gitIn(git, repo, ['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z', ...(specs.length ? ['--', ...specs] : [])], { ...env, GIT_CEILING_DIRECTORIES: path.dirname(repo) });
  if (!r.ok) throw new Error('git could not list the ignored files of ' + repo + ': ' + r.err.trim());
  return r.out.split('\0').filter(Boolean);
}

function firstBlockHasNul(file) {
  const fd = openSync(file, 'r');
  try {
    const block = Buffer.alloc(8192);
    return block.subarray(0, readSync(fd, block, 0, block.length, 0)).includes(0);
  } finally { closeSync(fd); }
}

// The text of a file that may be copied, or null with the reason counted: a file that is not text is told by its first block, so a
// folder of screenshots is not read whole, and a file whose text holds a key or token stays here.
function readable(abs, left) {
  try {
    if (firstBlockHasNul(abs)) { left.notText++; return null; }
    const bytes = readFileSync(abs);
    if (looksSecret(bytes.toString('utf8'))) { left.secretShaped++; return null; }
    return bytes;
  } catch { return null; /* a file that vanished while listing has nothing to keep */ }
}

// The files one repository keeps, and what the cap left out of it. A file at the root is always kept. Below it the files are ranked
// shallowest first and, at one depth, newest first; the first cap.files of them that are text and hold no secret are kept, and while
// those come to more than cap.bytes the largest goes, so what is left out is named largest first. A file that changed after
// settledBefore keeps its place unread and comes back as held: the profile keeps whatever copy of it it has until a later scan, so a
// file being written is neither copied half-written nor dropped, and its place is not given to another file for one run.
function keepIn(repo, id, names, classes, cap, settledBefore, left, ledgerMax, refused, again) {
  const listed = [];
  const folders = [];
  const reasonFor = rebuildableBelow(repo, again);
  for (const name of names) {
    const bare = name.replace(/\/$/, '');
    const reason = reasonFor(bare, name.endsWith('/'));
    if (reason) { countAgain(left, reason); continue; }
    if (name.endsWith('/')) folders.push(bare); else if (classOf(bare, classes)) listed.push(bare);
  }
  const counted = new Map();
  for (const rel of listed) counted.set(depthOf(rel), (counted.get(depthOf(rel)) ?? 0) + 1);
  const walked = walk(repo, folders, classes, cap.files, counted, left, reasonFor);
  const ranked = [];
  for (const file of [...listed, ...walked.found]) {
    if (secretNamed(file) || secretPlaced(file)) { left.secretShaped++; continue; }
    if ((id + '/' + file).length > MAX_PATH) { left.pathTooLong++; continue; }
    let stat;
    try { stat = statSync(path.join(repo, file)); } catch { continue; }
    if (!stat.isFile()) continue;
    if (depthOf(file) === 1 ? stat.size > ledgerMax : stat.size > MAX_BYTES) {
      if (depthOf(file) === 1) refused.push({ repo: id, file, bytes: stat.size, line: id + '/' + file + ' is ' + mib(stat.size) + ', past the ' + mib(ledgerMax) + ' a ledger is copied at, so it is not copied: archive its closed entries into a second file' });
      else left.tooLarge++;
      continue;
    }
    ranked.push({ file, class: classOf(file, classes), bytes: stat.size, mtime: stat.mtimeMs, depth: depthOf(file), unsettled: stat.mtimeMs > settledBefore });
  }
  ranked.sort((a, b) => a.depth - b.depth || (a.depth > 1 ? b.mtime - a.mtime : 0) || a.file.localeCompare(b.file));
  const kept = [];
  const over = [];
  let below = 0;
  for (const r of ranked) {
    if (r.depth > 1 && below >= cap.files) { over.push(r); continue; }
    if (r.unsettled) kept.push({ repo: id, file: r.file, class: r.class, bytes: r.bytes, depth: r.depth, held: true });
    else {
      const content = readable(path.join(repo, r.file), left);
      if (!content) continue;
      kept.push({ repo: id, file: r.file, class: r.class, bytes: content.length, content, depth: r.depth });
    }
    if (r.depth > 1) below++;
  }
  const largestFirst = (a, b) => b.bytes - a.bytes || a.file.localeCompare(b.file);
  const dropped = new Set();
  let bytes = kept.reduce((sum, k) => sum + (k.depth > 1 ? k.bytes : 0), 0);
  for (const k of kept.filter((x) => x.depth > 1).sort(largestFirst)) {
    if (bytes <= cap.bytes) break;
    dropped.add(k);
    bytes -= k.bytes;
  }
  over.push(...dropped);
  left.overCap += over.length;
  const out = kept.filter((k) => !dropped.has(k));
  const held = out.filter((k) => k.held).map((k) => id + '/' + k.file);
  left.unsettled += held.length;
  const files = out.filter((k) => !k.held).map(({ depth, ...k }) => k);
  if (!over.length && !walked.unread) return { kept: files, held, cut: null };
  const cut = {
    repo: id,
    kept: out.filter((k) => k.depth > 1).length,
    keptBytes: bytes,
    left: over.length,
    leftBytes: over.reduce((sum, o) => sum + o.bytes, 0),
    largest: over.sort(largestFirst).slice(0, 10).map((o) => ({ file: o.file, bytes: o.bytes })),
    unread: walked.unread,
    depth: walked.depth,
  };
  return { kept: files, held, cut };
}

// repo is the repository's path from its root ('_root' for the root itself); file is the path inside it. capped names each repository
// the cap cut: what it kept and left out below its root, and how many folders the walk left unread. held lists, as profile paths, the
// files that last changed after settledBefore (milliseconds since 1970): one may still be being written, and a preview and its
// approval each scan, so they agree only on files that stood still between them. refused names each file at a root past ledgerMax,
// { repo, file, bytes, line }, which no copy holds.
export async function scanRoots({ roots, classes, env = process.env, home, cap = CAP, settledBefore = Infinity, ledgerMax = LEDGER_MAX_BYTES }) {
  const git = await findGit(env);
  const again = rebuildable({ home, env });
  const specs = pathspecsOf(classes);
  const files = [];
  const repos = [];
  const capped = [];
  const held = [];
  const refused = [];
  const left = { rebuildable: {}, secretShaped: 0, notText: 0, tooLarge: 0, pathTooLong: 0, unsettled: 0, overCap: 0, notOnBranch: 0 };
  for (const root of roots) {
    const found = [];
    findRepos(root, 0, found, left, again);
    for (const repo of found) {
      const id = posix(path.relative(root, repo)) || '_root';
      if (repos.includes(id)) throw new Error('Roots ' + roots.join(' and ') + ' both hold ' + id + '; name roots whose repositories have distinct paths.');
      repos.push(id);
      const { kept, held: waiting, cut } = keepIn(repo, id, await ignoredIn(git, repo, specs, env), classes, cap, settledBefore, left, ledgerMax, refused, again);
      files.push(...kept);
      held.push(...waiting);
      if (cut) capped.push(cut);
    }
  }
  const byPath = (a, b) => (a.repo + '/' + a.file).localeCompare(b.repo + '/' + b.file);
  return { files: files.sort(byPath), repos: repos.sort(), left, capped: capped.sort((a, b) => a.repo.localeCompare(b.repo)), held: held.sort(), refused: refused.sort(byPath) };
}
