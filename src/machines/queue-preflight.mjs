import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { whichAll } from '../adapters.mjs';
import { findGit, gitIn } from '../git.mjs';
import { run, RuntimeError } from '../runtime.mjs';

const MAIN = 'refs/remotes/origin/main';
const GIT_ENV = { GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' };
const captureError = (where, action) => new RuntimeError('dispatch-captures', 'captures for ' + path.basename(where) + ': ' + action);

// brief.mjs takes named checkouts and, under --scan, directories with an open TODO ledger.
function ledgerRepos(named, scan) {
  const repos = new Set(named.map((dir) => path.resolve(dir)));
  if (scan) for (const name of fs.readdirSync(scan)) {
    const dir = path.resolve(scan, name);
    if (fs.existsSync(path.join(dir, '.git')) && fs.readdirSync(dir).some((file) => /^TODO.*\.local\.md$/.test(file) && !file.endsWith('.done.local.md'))) repos.add(dir);
  }
  return repos;
}

// A tracked symlink is not a capture. Do not let the reader follow it outside the archive.
function removeLinks(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) fs.unlinkSync(file);
    else if (entry.isDirectory()) removeLinks(file);
  }
}

// One immutable view per checkout per dispatch pass, shared by its checks and discarded with the pass.
// Live passes fetch main; a shadow pass already promises not to fetch and uses the local remote-tracking ref.
export async function withDispatchChecks({ shadow, gitResult, tar, home = os.homedir() }, use) {
  let scratch, gitProgram, tarProgram;
  const repos = new Map();
  const mkdir = () => {
    scratch ??= fs.mkdtempSync(path.join(os.tmpdir(), 'agenv-dispatch-captures-'));
    return fs.mkdtempSync(path.join(scratch, 'docs-'));
  };
  const git = async (repo, args, action) => {
    const result = gitResult ? await gitResult(repo, args, GIT_ENV)
      : await gitIn(await (gitProgram ??= findGit()), repo, args, { ...process.env, ...GIT_ENV });
    // Git errors can include remote URLs, so keep only the operation and repository name.
    if (!result.ok) throw captureError(repo, action);
    return result.out;
  };
  const snapshot = async (repo) => {
    if (!fs.existsSync(path.join(repo, '.git'))) throw captureError(repo, 'no Git checkout');
    if (!shadow) await git(repo, ['fetch', '--quiet', '--no-tags', '--no-recurse-submodules', '--no-write-fetch-head', 'origin', '+refs/heads/main:' + MAIN], 'could not fetch origin/main');
    const docs = /^040000 tree ([a-f0-9]+)\tdocs\s*$/.exec(await git(repo, ['ls-tree', MAIN, '--', 'docs'], 'could not read docs at origin/main'))?.[1];
    const dir = mkdir();
    if (!docs) return dir;
    const archive = dir + '.tar';
    await git(repo, ['archive', '--format=tar', '--output=' + archive, docs], 'could not archive docs at origin/main');
    const unpack = tar ?? (await (tarProgram ??= whichAll('tar')))[0];
    if (!unpack) throw captureError(repo, 'tar was not found');
    const extracted = await run({ executable: unpack, args: ['-xf', '../' + path.basename(archive)], cwd: dir });
    if (extracted.status !== 'satisfied') throw captureError(repo, 'could not unpack docs at origin/main');
    fs.unlinkSync(archive);
    removeLinks(dir);
    return dir;
  };
  const captureArgs = async (program, args) => {
    if (!/^node(?:\.exe)?$/i.test(path.basename(program)) || path.basename(args[0] ?? '') !== 'brief.mjs') return args;
    const { values, positionals: [ref, ...named] } = parseArgs({ args: args.slice(1), allowPositionals: true, strict: false, options: {
      scan: { type: 'string' }, snapshots: { type: 'string', multiple: true }, surface: { type: 'string' }, prompt: { type: 'string' }, json: { type: 'boolean' },
    } });
    const structured = values.json ? args : [args[0], '--json', ...args.slice(1)];
    if (values.snapshots || !ref || (!named.length && !values.scan)) return structured;
    const flags = [];
    for (const repo of ledgerRepos(named, values.scan)) {
      if (!repos.has(repo)) repos.set(repo, snapshot(repo));
      flags.push('--snapshots', await repos.get(repo));
    }
    // With no explicit snapshot directories the brief falls back to live docs/.
    return [structured[0], ...(flags.length ? flags : ['--snapshots', mkdir()]), ...structured.slice(1)];
  };
  try {
    return await use(async (preflight, values) => {
      let block = null, unresolved;
      for (const command of [preflight.command, ...(preflight.also ?? [])]) {
        const result = await runCheck(command, values, { home, captureArgs });
        unresolved ??= result.unresolved;
        if (!result.ok) return unresolved ? { ...result, unresolved } : result;
        block ??= result.block;
      }
      return { ok: true, block, ...(unresolved ? { unresolved } : {}) };
    });
  } finally {
    if (scratch) fs.rmSync(scratch, { recursive: true, force: true });
  }
}

async function runCheck(command, values, { home, captureArgs }) {
  const args = [];
  for (const a of command) {
    const only = /^\{(\w+)\}$/.exec(a);
    if (only && !values[only[1]]) { if (args.at(-1)?.startsWith('--')) args.pop(); continue; }
    args.push(a.replace(/\{(\w+)\}/g, (m, k) => values[k] ?? m).replace(/^~(?=[\\/])/, home));
  }
  const [program, ...rest] = args;
  let resolved;
  try { resolved = await captureArgs(program, rest); }
  catch (e) {
    if (e instanceof RuntimeError && e.code === 'dispatch-captures') return { ok: false, exit: 1, why: e.message };
    if (e instanceof Error && e.syscall) return { ok: false, exit: 1, why: 'could not prepare dispatch captures: ' + e.code };
    throw e;
  }
  const r = await run({ executable: program === 'node' ? process.execPath : program, args: resolved, timeoutMs: 60_000 });
  let answer = null;
  try { answer = JSON.parse(r.stdout.text); } catch (e) { if (!(e instanceof SyntaxError)) throw e; }
  // A repo with no open entries can appear as a request without a ledger to brief.mjs.
  // Generated rows always name a ledger entry; the caller decides how to treat this signal.
  const unresolved = (r.exit === 0 || r.exit === 1) && Array.isArray(answer?.unresolved)
    && (answer.unresolved.length ? answer.unresolved.join('; ') : answer.ledger === false && values.ledgerEntry);
  if (r.exit === 0) return { ok: true, block: answer?.block ?? null, ...(unresolved ? { unresolved } : {}) };
  const said = Array.isArray(answer?.faults) && answer.faults.length ? answer.faults.join('; ') : r.stderr.text.trim() || r.stdout.text.trim() || (r.timedOut ? 'no answer in 60 s' : 'no output');
  return { ok: false, exit: r.exit, why: 'exit ' + (r.exit ?? r.error) + ', ' + said.replace(/\s+/g, ' ').slice(0, 400), ...(unresolved ? { unresolved } : {}) };
}
