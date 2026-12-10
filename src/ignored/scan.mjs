// Finds git repositories under the roots a person names and lists the ignored files in them that belong to a chosen class, leaving out
// what must not be copied: dependency and build output, anything shaped like a secret by name or by text, files that are not text and
// files larger than MAX_BYTES. Nothing is read from a place the person did not name, and nothing is written.
import { closeSync, openSync, readdirSync, readFileSync, readSync, statSync } from 'node:fs';
import path from 'node:path';
import { findGit, gitIn } from '../git.mjs';
import { looksSecret, secretNamed } from '../redact.mjs';
import { classOf, pathspecsOf } from './classes.mjs';

// Chosen, not measured: a ledger, an evidence note or a memo is text far below this size, and a text file above it is almost always a dump.
export const MAX_BYTES = 2 * 1024 * 1024;
// How deep under a root a repository is looked for (a root, a group of projects, a project, and one level more).
const MAX_DEPTH = 4;
const DEPENDENCY_OR_BUILD = new Set(['node_modules', 'dist', 'build', 'out', 'target', '.next', '.nuxt', '.cache', '.venv', 'venv', '__pycache__', 'coverage', '.gradle', '.git']);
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
function findRepos(root, depth, out, left) {
  let entries;
  try { entries = readdirSync(root, { withFileTypes: true }); } catch { return; }
  const dotGit = entries.find((e) => e.name === '.git');
  if (dotGit) {
    if (dotGit.isDirectory() || onBranch(root)) out.push(root); else left.notOnBranch++;
    return;
  }
  if (depth >= MAX_DEPTH) return;
  for (const e of entries) if (e.isDirectory() && !DEPENDENCY_OR_BUILD.has(e.name) && !MACHINE_OWN.test(e.name)) findRepos(path.join(root, e.name), depth + 1, out, left);
}

// Every file under a collapsed ignored folder, so a class inside an ignored folder is still seen. A folder holding a repository of
// its own (a clone the parent ignores) belongs to that repository, never to this one.
function expand(repo, folder, out) {
  const entries = readdirSync(path.join(repo, folder), { withFileTypes: true });
  if (entries.some((e) => e.name === '.git')) return;
  for (const e of entries) {
    const rel = folder + '/' + e.name;
    if (e.isDirectory()) { if (!DEPENDENCY_OR_BUILD.has(e.name)) expand(repo, rel, out); } else out.push(rel);
  }
}

// The ignored files of one repository, asked of git with the classes as pathspecs so it never walks a folder no class reaches into.
// The ceiling keeps git from reading a parent folder's repository when this one's .git is damaged, and a repository git cannot list
// stops the scan with its name, since an empty answer would read as a repository with nothing to keep.
async function ignoredIn(git, repo, specs, env) {
  const r = await gitIn(git, repo, ['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z', ...(specs.length ? ['--', ...specs] : [])], { ...env, GIT_CEILING_DIRECTORIES: path.dirname(repo) });
  if (!r.ok) throw new Error('git could not list the ignored files of ' + repo + ': ' + r.err.trim());
  const files = [];
  for (const name of r.out.split('\0').filter(Boolean)) {
    if (!name.endsWith('/')) { files.push(name); continue; }
    if (name.slice(0, -1).split('/').some((s) => DEPENDENCY_OR_BUILD.has(s))) { files.push(name); continue; }
    try { expand(repo, name.slice(0, -1), files); } catch { /* a folder that vanished while listing has nothing to keep */ }
  }
  return files;
}

function firstBlockHasNul(file) {
  const fd = openSync(file, 'r');
  try {
    const block = Buffer.alloc(8192);
    return block.subarray(0, readSync(fd, block, 0, block.length, 0)).includes(0);
  } finally { closeSync(fd); }
}

// repo is the repository's path from its root ('_root' for the root itself); file is the path inside it.
export async function scanRoots({ roots, classes, env = process.env }) {
  const git = await findGit(env);
  const specs = pathspecsOf(classes);
  const files = [];
  const repos = [];
  const left = { dependencyOrBuild: 0, secretShaped: 0, notText: 0, tooLarge: 0, notOnBranch: 0 };
  for (const root of roots) {
    const found = [];
    findRepos(root, 0, found, left);
    for (const repo of found) {
      const id = posix(path.relative(root, repo)) || '_root';
      if (repos.includes(id)) throw new Error('Roots ' + roots.join(' and ') + ' both hold ' + id + '; name roots whose repositories have distinct paths.');
      repos.push(id);
      for (const file of await ignoredIn(git, repo, specs, env)) {
        const bare = file.replace(/\/$/, '');
        if (bare.split('/').some((s) => DEPENDENCY_OR_BUILD.has(s))) { left.dependencyOrBuild++; continue; }
        const className = classOf(file, classes);
        if (!className) continue;
        if (secretNamed(file)) { left.secretShaped++; continue; }
        const abs = path.join(repo, file);
        let stat;
        try { stat = statSync(abs); } catch { continue; }
        if (!stat.isFile()) continue;
        if (stat.size > MAX_BYTES) { left.tooLarge++; continue; }
        // A file that is not text is told by its first block, so a folder of screenshots is not read whole.
        if (firstBlockHasNul(abs)) { left.notText++; continue; }
        const bytes = readFileSync(abs);
        if (looksSecret(bytes.toString('utf8'))) { left.secretShaped++; continue; }
        files.push({ repo: id, file, class: className, bytes: bytes.length, content: bytes });
      }
    }
  }
  return { files: files.sort((a, b) => (a.repo + '/' + a.file).localeCompare(b.repo + '/' + b.file)), repos: repos.sort(), left };
}
