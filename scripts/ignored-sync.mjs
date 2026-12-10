#!/usr/bin/env node
// Keeps the ignored files a person chose (task ledgers first) the same on every machine they work on. The leader collects them into
// its private profile with agenv ignored (preview, then exactly that approval), commits and pushes only ignored/, and sends each runner
// a commit whose whole tree is ignored/, never the profile: a runner holds no sign-in, key or token, so it never receives secrets/ or
// configs/. On the runner the commit lands in <runner root>/ignored by git's push-to-checkout (receive.denyCurrentBranch updateInstead),
// which writes each file as git keeps it and refuses while the runner changed one. The leader is the only writer: a file a runner
// changed or added is copied into <runner root>/ignored-kept/<stamp>/, checked, reported, and only then put back to the leader's copy.
// Every file the manifest lists is then hashed on the runner and compared with the manifest.
//   node scripts/ignored-sync.mjs [--data-root <profile>] [--root <folder>]... [--class <names>] [--host <ssh alias | local>]...
//                                 [--runner-root <folder>] [--agenv <bin/agenv.mjs>] [--no-collect] [--dry-run]
// Flags left out come from the profile's ignoredSync ({ roots, classes, runners: { root, hosts } }). --host local is a folder on this
// machine (a test's runner). --dry-run previews the collect and names the runners, writing nothing.
// Exit 0 when every step held, 1 when one failed, 2 on a usage error.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

const USAGE = 'usage: node scripts/ignored-sync.mjs [--data-root <profile>] [--root <folder>]... [--class <names>] [--host <ssh alias | local>]... [--runner-root <folder>] [--agenv <bin/agenv.mjs>] [--no-collect] [--dry-run]';
let values;
try {
  ({ values } = parseArgs({ options: { 'data-root': { type: 'string' }, root: { type: 'string', multiple: true }, class: { type: 'string' }, host: { type: 'string', multiple: true }, 'runner-root': { type: 'string' }, agenv: { type: 'string' }, 'no-collect': { type: 'boolean' }, 'dry-run': { type: 'boolean' } } }));
} catch (e) { console.error(e.message + '\n' + USAGE); process.exit(2); }
const home = os.homedir();
const dataRoot = path.resolve(values['data-root'] ?? process.env.AGENV_DATA_ROOT ?? path.join(home, '.agenv'));
let spec;
try { spec = JSON.parse(fs.readFileSync(path.join(dataRoot, 'manifest.json'), 'utf8')).ignoredSync ?? {}; } catch (e) { console.error('no profile manifest in ' + dataRoot + ' (' + e.message + ')\n' + USAGE); process.exit(2); }
const token = (s) => String(s).replaceAll('{HOME}', home.replaceAll('\\', '/'));
const roots = (values.root ?? spec.roots ?? []).map((r) => path.resolve(token(r)));
const classes = values.class ?? spec.classes ?? 'ledger';
const hosts = values.host ?? spec.runners?.hosts ?? [];
const runnerRoot = token(values['runner-root'] ?? spec.runners?.root ?? '').replaceAll('\\', '/').replace(/\/$/, '');
if ((!values['no-collect'] && !roots.length) || (hosts.length && !/^[A-Za-z]:\/[\w./ ~-]+$/.test(runnerRoot)) || hosts.some((h) => !/^\w[\w@.-]*$/.test(h)) || !/^[\w,-]+$/.test(classes)) { console.error(USAGE); process.exit(2); }

const say = (...a) => console.log(new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Seoul' }) + ' ' + a.join(' '));
let failed = 0;
const fail = (...a) => { failed++; say('FAIL', ...a); return null; };
const run = (exe, args, opts = {}) => spawnSync(exe, args, { encoding: 'utf8', windowsHide: true, timeout: 600_000, maxBuffer: 64 << 20, ...opts });
const git = (args, opts) => run('git', ['-C', dataRoot, ...args], opts);
const out = (r) => (r.stdout ?? '').trim();
// Windows PowerShell over a pipe reports its errors as CLIXML; the error strings in it are the reason.
const plain = (s) => (s.includes('#< CLIXML') ? [...s.matchAll(/<S S="Error">([\s\S]*?)<\/S>/g)].map((m) => m[1].replace(/_x000D__x000A_/g, ' ')).join('') : s);
const why = (r) => (plain(r.stderr || '').trim() || plain(r.stdout || '').trim() || r.error?.message || 'exit ' + r.status).slice(-400).replace(/\s*\r?\n\s*/g, ' | ');
const stamp = () => new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Seoul' }).replace(/[-: ]/g, '').slice(0, 12);

// The agenv this machine runs: --agenv, else the package beside an agenv command on PATH (npm puts its global shims there).
// An agenv before NARROW_SCAN read a ledger at any depth and walked worktrees and scratch clones, so an approval this script makes on
// its own would copy evidence folders whole into the profile; such a version is refused.
const NARROW_SCAN = [0, 110, 3];
function agenvEntry() {
  if (values.agenv) return path.resolve(values.agenv);
  for (const dir of (process.env.PATH ?? '').split(path.delimiter).filter(Boolean)) {
    for (const entry of [path.join(dir, 'node_modules', 'show-me-the-env', 'bin', 'agenv.mjs'), path.join(dir, '..', 'lib', 'node_modules', 'show-me-the-env', 'bin', 'agenv.mjs')]) if (fs.existsSync(entry)) return entry;
  }
  return null;
}
function versionOf(entry) {
  try { return JSON.parse(fs.readFileSync(path.join(path.dirname(entry), '..', 'package.json'), 'utf8')).version; } catch { return null; }
}
function atLeast(version, floor) {
  const v = String(version).split(/[.-]/).slice(0, floor.length).map(Number);
  for (let k = 0; k < floor.length; k++) if ((v[k] || 0) !== floor[k]) return (v[k] || 0) > floor[k];
  return true;
}

const leftOut = (p) => Object.entries(p.preview?.left ?? {}).filter(([, n]) => n).map(([k, n]) => n + ' ' + k).join(', ');
const answer = (r) => { try { return JSON.parse(r.stdout); } catch { return { status: 'failed', error: 'agenv printed no JSON: ' + why(r) }; } };
// A ledger can change between the preview and its approval, which then names another preview; the pair is tried three times.
function collect() {
  const entry = agenvEntry();
  if (!entry) return fail('collect: no agenv found; install show-me-the-env or pass --agenv');
  const version = versionOf(entry);
  if (!version || !atLeast(version, NARROW_SCAN)) return fail('collect: agenv ' + (version ?? 'of unknown version') + ' at ' + entry + ' predates the narrowed scan of ' + NARROW_SCAN.join('.') + '; update it, nothing was collected');
  const base = [entry, 'ignored', ...roots.flatMap((r) => ['--root', r]), '--class', classes, '--data-root', dataRoot, '--json'];
  for (let attempt = 1; attempt <= 3; attempt++) {
    const p = answer(run(process.execPath, base));
    const note = leftOut(p) ? ' (left out: ' + leftOut(p) + ')' : '';
    if (p.status === 'satisfied') return say('collect: the profile already holds every chosen file' + note);
    if (p.status !== 'needs-consent') return fail('collect:', p.error ?? (p.lines ?? []).join(' | '));
    say('collect: ' + p.preview.actions.length + ' file(s) to copy' + note + (values['dry-run'] ? '; dry run, not approved' : ''));
    if (values['dry-run']) return null;
    const d = answer(run(process.execPath, [...base, '--approve', p.preview.digest]));
    if (d.status === 'changed') return say('collect: copied ' + d.written.length + ' file(s) into ' + path.join(dataRoot, 'ignored'));
    if (d.status !== 'needs-consent') return fail('collect:', d.error ?? (d.lines ?? []).join(' | '));
  }
  return fail('collect: the files kept changing under three previews');
}

// A hidden task that signs would wait on a passphrase window nobody sees, so the key is tried first with prompting refused.
function signingBlock() {
  if (out(git(['config', '--get', 'commit.gpgsign'])) !== 'true') return null;
  const key = out(git(['config', '--get', 'user.signingkey']));
  if (!key) return 'commit.gpgsign is true but user.signingkey is unset';
  const r = run(out(git(['config', '--get', 'gpg.program'])) || 'gpg', ['--batch', '--pinentry-mode', 'error', '--local-user', key, '--detach-sign', '--armor', '--output', '-'], { input: 'agenv ignored-sync signing check' });
  return r.status === 0 ? null : 'the signing key would ask for its passphrase (' + why(r) + ')';
}

// Only ignored/ is committed, by path, so another session's staged or unstaged work in the profile stays where it is. The profile is
// brought up to its remote first when that is a fast-forward git can make around the other work, so the push lands.
function commitProfile() {
  if (git(['fetch', '-q', 'origin']).status === 0) git(['merge', '--ff-only', '-q', '@{upstream}']);
  const added = git(['add', '--', 'ignored']);
  if (added.status !== 0) return fail('profile: git add ignored failed:', why(added));
  if (git(['diff', '--cached', '--quiet', '--', 'ignored']).status === 0) return say('profile: ignored/ is committed as it is');
  const count = out(git(['diff', '--cached', '--name-only', '--', 'ignored'])).split('\n').filter(Boolean).length;
  const block = signingBlock();
  if (block) return fail('profile: ignored/ was left uncommitted, ' + block + '; the runners still receive it');
  const commit = git(['commit', '--only', '-q', '-m', 'chore(ignored): keep the ignored files this machine holds', '-m', '- ' + count + ' path(s) under ignored/ as agenv ignored wrote them', '--', 'ignored']);
  if (commit.status !== 0) return fail('profile: commit failed:', why(commit));
  const push = git(['push', '-q', 'origin', 'HEAD:main']);
  if (push.status !== 0) return fail('profile: committed ' + out(git(['rev-parse', '--short', 'HEAD'])) + ' but the push failed:', why(push));
  return say('profile: committed and pushed ' + count + ' path(s) as ' + out(git(['rev-parse', '--short', 'HEAD'])));
}

const MIRROR = 'refs/agenv/ignored-mirror';
const IDENT = { GIT_AUTHOR_NAME: 'agenv-ignored-sync', GIT_AUTHOR_EMAIL: 'agenv-ignored-sync@machine.invalid', GIT_COMMITTER_NAME: 'agenv-ignored-sync', GIT_COMMITTER_EMAIL: 'agenv-ignored-sync@machine.invalid' };
// The commit runners receive: ignored/ of the profile folder as the whole tree, built in a temporary index so the profile's own index
// is never touched, and made only when that tree changed. It carries no signature, since it only ever goes to a runner.
function mirrorCommit() {
  if (!fs.existsSync(path.join(dataRoot, 'ignored', 'manifest.json'))) return fail('mirror: the profile holds no ignored/manifest.json yet');
  const index = path.join(os.tmpdir(), 'agenv-ignored-sync-' + process.pid + '.index');
  try {
    const env = { ...process.env, GIT_INDEX_FILE: index };
    const added = git(['add', '--', 'ignored'], { env });
    if (added.status !== 0) return fail('mirror: git add failed:', why(added));
    const tree = out(git(['write-tree', '--prefix=ignored/'], { env }));
    const prev = out(git(['rev-parse', '--verify', '--quiet', MIRROR]));
    if (prev && out(git(['rev-parse', prev + '^{tree}'])) === tree) { say('mirror: unchanged at ' + prev.slice(0, 12)); return prev; }
    const made = git(['commit-tree', tree, ...(prev ? ['-p', prev] : []), '--no-gpg-sign', '-m', 'ignored files of the profile, ' + stamp()], { env: { ...process.env, ...IDENT } });
    const commit = out(made);
    if (made.status !== 0 || git(['update-ref', MIRROR, commit, ...(prev ? [prev] : [])]).status !== 0) return fail('mirror: commit failed:', why(made));
    say('mirror: ' + commit.slice(0, 12) + ' holds ' + out(git(['ls-tree', '-r', '--name-only', commit])).split('\n').length + ' path(s)');
    return commit;
  } finally { fs.rmSync(index, { force: true }); }
}

const sshExe = (() => { const g = path.join(process.env.ProgramFiles ?? 'C:/Program Files', 'Git', 'usr', 'bin', 'ssh.exe'); return fs.existsSync(g) ? g : 'ssh'; })();
// A PowerShell script on a runner over ssh, or on this machine for --host local. Windows PowerShell started from PowerShell 7 would
// inherit its module path and fail to load its own modules (Get-FileHash), so the local run drops that variable and rebuilds its own.
const localEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toLowerCase() !== 'psmodulepath'));
function ps(host, script) {
  const args = ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from("[Console]::OutputEncoding=[Text.Encoding]::UTF8; $ProgressPreference='SilentlyContinue'; $ErrorActionPreference='Stop'; $r='" + runnerRoot + "/ignored'; " + script, 'utf16le').toString('base64')];
  return host === 'local' ? run('powershell', args, { env: localEnv }) : run(sshExe, ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', host, 'powershell', ...args]);
}
const ENSURE = "if (-not (Test-Path -LiteralPath \"$r/.git\")) { git init -q -b main $r; 'created' }; foreach ($kv in @(@('receive.denyCurrentBranch', 'updateInstead'), @('core.autocrlf', 'false'))) { if ((git -C $r config --get $kv[0]) -ne $kv[1]) { git -C $r config $kv[0] $kv[1] } }; 'ready'";
const keepAside = (to) => "$k='" + to + "'; foreach ($line in @(git -C $r -c core.quotepath=false status --porcelain=v1 --untracked-files=all)) { $p = $line.Substring(3); $from = Join-Path $r $p; if (Test-Path -LiteralPath $from -PathType Leaf) { $dest = Join-Path $k $p; New-Item -ItemType Directory -Force (Split-Path -Parent $dest) | Out-Null; Copy-Item -LiteralPath $from -Destination $dest -Force; if ((Get-FileHash -LiteralPath $from).Hash -ne (Get-FileHash -LiteralPath $dest).Hash) { throw ('the copy of ' + $p + ' did not match') }; 'kept ' + $p } }; git -C $r reset -q --hard; git -C $r clean -q -fd";
const VERIFY = "$m = Get-Content -Raw -Encoding UTF8 -LiteralPath \"$r/manifest.json\" | ConvertFrom-Json; $ok = 0; foreach ($e in $m.files) { $f = Join-Path $r $e.path; if (-not (Test-Path -LiteralPath $f -PathType Leaf)) { 'missing ' + $e.path } elseif ((Get-FileHash -Algorithm SHA256 -LiteralPath $f).Hash.ToLower() -ne $e.sha256) { 'differs ' + $e.path } else { $ok++ } }; 'head ' + (git -C $r rev-parse HEAD); 'ok ' + $ok";

function sendTo(host, commit) {
  const ready = ps(host, ENSURE);
  if (ready.status !== 0) return fail(host, 'could not prepare ' + runnerRoot + '/ignored:', why(ready));
  const target = host === 'local' ? runnerRoot + '/ignored' : host + ':' + runnerRoot + '/ignored';
  const push = () => git(['push', '-q', ...(host === 'local' ? [] : ['--receive-pack=git receive-pack']), target, '+' + commit + ':refs/heads/main'], { env: { ...process.env, GIT_SSH_COMMAND: '"' + sshExe.replaceAll('\\', '/') + '" -o BatchMode=yes -o ConnectTimeout=15' } });
  let pushed = push();
  if (pushed.status !== 0) {
    // push-to-checkout refuses while the runner's copy differs from its last commit: what the runner changed is kept, then replaced.
    const kept = ps(host, keepAside(runnerRoot + '/ignored-kept/' + stamp()));
    if (kept.status !== 0) return fail(host, 'push refused (' + why(pushed) + ') and the runner copy could not be kept aside:', why(kept));
    say(host, out(kept).split(/\r?\n/).filter(Boolean).join(', ') || 'nothing to keep aside', 'in ' + runnerRoot + '/ignored-kept');
    pushed = push();
    if (pushed.status !== 0) return fail(host, 'push failed:', why(pushed));
  }
  const checked = ps(host, VERIFY);
  const lines = out(checked).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const head = lines.find((l) => l.startsWith('head '))?.slice(5);
  const ok = lines.find((l) => l.startsWith('ok '))?.slice(3);
  const wrong = lines.filter((l) => /^(missing|differs) /.test(l));
  if (checked.status !== 0 || head !== commit || wrong.length) return fail(host, 'check: head ' + (head ?? '?').slice(0, 12) + ' for ' + commit.slice(0, 12) + ', ' + (wrong.join(', ') || why(checked)));
  return say(host, 'PASS', ok + ' file(s) match the manifest at ' + commit.slice(0, 12));
}

if (!values['no-collect']) collect();
if (values['dry-run']) { say('dry run: would commit ignored/ in ' + dataRoot + ' and send it to ' + (hosts.join(', ') || 'no runner')); process.exit(failed ? 1 : 0); }
if (fs.existsSync(path.join(dataRoot, 'ignored'))) commitProfile();
const commit = hosts.length ? mirrorCommit() : null;
if (commit) for (const host of hosts) sendTo(host, commit);
process.exit(failed ? 1 : 0);
