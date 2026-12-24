#!/usr/bin/env node
// Keeps the ignored files a person chose (task ledgers first) the same on every machine they work on. The leader collects them into
// its private profile with agenv ignored (preview, then exactly that approval), then commits, pushes and sends only the files
// ignored/manifest.json lists, with the manifest and the store's two rules: a file anything else left in ignored/ stays on disk, out of
// every commit, and is named in the log. Each runner gets a commit whose whole tree is those files, never the profile: a runner holds
// no sign-in, key or token, so it never receives secrets/ or configs/. On the runner the commit lands in <runner root>/ignored by git's
// push-to-checkout (receive.denyCurrentBranch updateInstead), which writes each file as git keeps it and refuses while the runner
// changed one. The leader is the only writer: a file a runner changed or added is copied into <runner root>/ignored-kept/<stamp>/,
// checked, reported, and only then put back to the leader's copy. Every file the manifest lists is then hashed on the runner and
// compared with the manifest.
//   node scripts/ignored-sync.mjs [--data-root <profile>] [--root <folder>]... [--class <names>] [--host <ssh alias | local>]...
//                                 [--runner-root <folder>] [--agenv <bin/agenv.mjs>] [--no-collect] [--dry-run]
// Flags left out come from the profile's ignoredSync ({ roots, classes, runners: { root, hosts } }). --host local is a folder on this
// machine (a test's runner). --dry-run previews the collect and names the runners, writing nothing.
// Exit 0 when every step held, 1 when one failed, 2 on a usage error. A runner that does not answer is AWAY, which is no failure. A run
// over the profile's own settings lists what failed where the profile's skillLinks.alarms says (scripts/task-alarms.mjs).
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { awayReason, runnerRoots } from './runner-roots.mjs';
import { alarmId, writeAlarms } from './task-alarms.mjs';

const USAGE = 'usage: node scripts/ignored-sync.mjs [--data-root <profile>] [--root <folder>]... [--class <names>] [--host <ssh alias | local>]... [--runner-root <folder>] [--agenv <bin/agenv.mjs>] [--no-collect] [--dry-run]';
let values;
try {
  ({ values } = parseArgs({ options: { 'data-root': { type: 'string' }, root: { type: 'string', multiple: true }, class: { type: 'string' }, host: { type: 'string', multiple: true }, 'runner-root': { type: 'string' }, agenv: { type: 'string' }, 'no-collect': { type: 'boolean' }, 'dry-run': { type: 'boolean' } } }));
} catch (e) { console.error(e.message + '\n' + USAGE); process.exit(2); }
const home = os.homedir();
const dataRoot = path.resolve(values['data-root'] ?? process.env.AGENV_DATA_ROOT ?? path.join(home, '.agenv'));
let profileManifest;
try { profileManifest = JSON.parse(fs.readFileSync(path.join(dataRoot, 'manifest.json'), 'utf8').replace(/^\uFEFF/, '')); } catch (e) { console.error('no profile manifest in ' + dataRoot + ' (' + e.message + ')\n' + USAGE); process.exit(2); }
const spec = profileManifest.ignoredSync ?? {};
const token = (s) => String(s).replaceAll('{HOME}', home.replaceAll('\\', '/'));
const roots = (values.root ?? spec.roots ?? []).map((r) => path.resolve(token(r)));
const classes = values.class ?? spec.classes ?? 'ledger';
const hosts = values.host ?? spec.runners?.hosts ?? [];
if ((!values['no-collect'] && !roots.length) || !/^[\w,-]+$/.test(classes)) { console.error(USAGE); process.exit(2); }
let rootsByHost;
try { rootsByHost = runnerRoots(hosts, values['runner-root'] ?? spec.runners?.root ?? profileManifest.skillLinks?.runners?.root, { allowTilde: true, expand: token }); } catch (e) { console.error(e.message + '\n' + USAGE); process.exit(2); }

const say = (...a) => console.log(new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Seoul' }) + ' ' + a.join(' '));
const faults = [], away = [];
const fail = (what, ...a) => { faults.push({ id: alarmId(what.split(':')[0]), summary: [what, ...a].join(' ') }); say('FAIL', what, ...a); return null; };
const run = (exe, args, opts = {}) => spawnSync(exe, args, { encoding: 'utf8', windowsHide: true, timeout: 600_000, maxBuffer: 64 << 20, ...opts });
const git = (args, opts) => run('git', ['-C', dataRoot, ...args], opts);
const out = (r) => (r.stdout ?? '').trim();
// Windows PowerShell over a pipe reports its errors as CLIXML; the error strings in it are the reason.
const plain = (s) => (s.includes('#< CLIXML') ? [...s.matchAll(/<S S="Error">([\s\S]*?)<\/S>/g)].map((m) => m[1].replace(/_x000D__x000A_/g, ' ')).join('') : s);
const why = (r) => (plain(r.stderr || '').trim() || plain(r.stdout || '').trim() || r.error?.message || 'exit ' + r.status).slice(-400).replace(/\s*\r?\n\s*/g, ' | ');
const stamp = () => new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Seoul' }).replace(/[-: ]/g, '').slice(0, 12);

// The agenv this machine runs: --agenv, else the package beside an agenv command on PATH (npm puts its global shims there).
// An agenv before 0.110.3 read a ledger at any depth and walked worktrees and scratch clones, and one before NARROW_SCAN read every
// file under an ignored folder with no cap per repository and took no --settled-before, so an approval this script makes on its own
// could copy evidence folders whole into the profile or never match its preview; such a version is refused.
const NARROW_SCAN = [0, 112, 4];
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
const drops = (actions) => actions.filter((a) => a.action === 'drop').length;
// A file that changed in the last minute waits for the next run: it may still be being written, and the preview and its approval each
// scan the roots, about ten seconds apart on the leader (10-11 s, 2026-12-11), so both are given the same time and agree on the files
// that stood still. The first run that kept the .omo and .re0 work folders logged into one of them, and that file changed between
// each preview and its approval, so all three approvals named another preview (2026-12-11).
const SETTLE_MS = 60_000;
// A ledger can change between the preview and its approval, which then names another preview; the pair is tried three times.
function collect() {
  const entry = agenvEntry();
  if (!entry) return fail('collect: no agenv found; install show-me-the-env or pass --agenv');
  const version = versionOf(entry);
  if (!version || !atLeast(version, NARROW_SCAN)) return fail('collect: agenv ' + (version ?? 'of unknown version') + ' at ' + entry + ' predates the narrowed scan of ' + NARROW_SCAN.join('.') + '; update it, nothing was collected');
  const base = [entry, 'ignored', ...roots.flatMap((r) => ['--root', r]), '--class', classes, '--settled-before', String(Date.now() - SETTLE_MS), '--data-root', dataRoot, '--json'];
  for (let attempt = 1; attempt <= 3; attempt++) {
    const p = answer(run(process.execPath, base));
    const note = leftOut(p) ? ' (left out: ' + leftOut(p) + ')' : '';
    // What the per-repository cap left out, largest first, as agenv names it.
    if (attempt === 1) for (const c of p.preview?.capped ?? []) say('collect: ' + c.line);
    // A ledger past the size a copy is made at is in no profile and on no runner, so the run fails naming it and copies the rest.
    if (attempt === 1) for (const r of p.preview?.refused ?? []) fail('collect: not copied: ' + r.line);
    if (p.status === 'satisfied') return say('collect: the profile already holds every chosen file' + note);
    if (p.status !== 'needs-consent') return fail('collect:', p.error ?? (p.lines ?? []).join(' | '));
    const planned = p.preview.actions;
    say('collect: ' + (planned.length - drops(planned)) + ' file(s) to copy and ' + drops(planned) + ' to drop' + note + (values['dry-run'] ? '; dry run, not approved' : ''));
    if (values['dry-run']) return null;
    const d = answer(run(process.execPath, [...base, '--approve', p.preview.digest]));
    if (d.status === 'changed') return say('collect: copied ' + (d.written.length - drops(d.preview.actions)) + ' and dropped ' + drops(d.preview.actions) + ' file(s) in ' + path.join(dataRoot, 'ignored'));
    if (d.status !== 'needs-consent') return fail('collect:', d.error ?? (d.lines ?? []).join(' | '));
  }
  return fail('collect: the files kept changing under three previews');
}

// A hidden task that signs would wait on a passphrase window nobody sees, so the key is tried first with prompting refused.
const signs = () => out(git(['config', '--type=bool', '--get', 'commit.gpgsign'])) === 'true';
function signingBlock() {
  if (!signs()) return null;
  const key = out(git(['config', '--get', 'user.signingkey']));
  if (!key) return 'commit.gpgsign is true but user.signingkey is unset';
  const r = run(out(git(['config', '--get', 'gpg.program'])) || 'gpg', ['--batch', '--pinentry-mode', 'error', '--local-user', key, '--detach-sign', '--armor', '--output', '-'], { input: 'agenv ignored-sync signing check' });
  return r.status === 0 ? null : 'the signing key would ask for its passphrase (' + why(r) + ')';
}

// What a sync keeps of ignored/, as paths of the profile: its manifest, the store's two rules and every file the manifest lists. Adding
// the whole folder once committed a backup another tool had left there and sent it to every runner, so a file nothing lists stays on
// disk, out of every commit and away from every runner, and is named here. A listed file missing from the folder stops the commit and
// the send, so a deletion never travels and each runner keeps its last good copy.
function keptPaths() {
  const dir = path.join(dataRoot, 'ignored');
  let listed;
  try { listed = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')).files.map((e) => e.path); } catch (e) { return fail('kept: ignored/manifest.json lists no files this script reads (' + e.message + ')'); }
  const outside = listed.filter((p) => typeof p !== 'string' || /[\\:\0]/.test(p) || p.split('/').some((s) => !s || s === '.' || s === '..'));
  if (outside.length) return fail('kept: ignored/manifest.json names ' + outside.length + ' path(s) outside ignored/, so nothing was committed or sent: ' + outside.slice(0, 3).join(', '));
  const onDisk = new Set(fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((d) => d.isFile()).map((d) => path.relative(dir, path.join(d.parentPath, d.name)).split(path.sep).join('/')));
  const missing = listed.filter((p) => !onDisk.has(p));
  if (missing.length) return fail('kept: ' + missing.length + ' file(s) ignored/manifest.json lists are missing, so nothing was committed or sent: ' + missing.slice(0, 3).join(', '));
  const wanted = new Set(['manifest.json', '.gitignore', '.gitattributes', ...listed]);
  const strays = [...onDisk].filter((p) => !wanted.has(p));
  if (strays.length) say('kept: ' + strays.length + ' file(s) in ignored/ that its manifest does not list stay out: ' + strays.slice(0, 3).join(', ') + (strays.length > 3 ? ', ...' : ''));
  return [...wanted].filter((p) => onDisk.has(p)).map((p) => 'ignored/' + p);
}

// Pathspecs reach git literally, so no file name is read as a pattern, and every tree is built in a temporary index, so the profile's
// own index is never touched while it is made.
const LITERAL = { ...process.env, GIT_LITERAL_PATHSPECS: '1' };
const tempIndex = (name) => path.join(os.tmpdir(), 'agenv-ignored-sync-' + process.pid + '.' + name + '.index');
function indexSteps(name, steps) {
  const index = tempIndex(name);
  try {
    let last = '';
    for (const [args, input] of steps) {
      const r = git(args, { env: { ...LITERAL, GIT_INDEX_FILE: index }, input });
      if (r.status !== 0) return fail(name + ': git ' + args[0] + ' failed:', why(r));
      last = out(r);
    }
    return last || fail(name + ': git wrote no tree');
  } finally { fs.rmSync(index, { force: true }); }
}
// The tree of the kept paths alone, rooted at ignored/: what the profile commits there and what every runner receives.
function keptTree() {
  const kept = keptPaths();
  return kept && indexSteps('kept', [[['add', '--pathspec-from-file=-', '--pathspec-file-nul'], kept.join('\0')], [['write-tree', '--prefix=ignored/']]]);
}

// The profile's own index takes HEAD's ignored/ whenever they differ, after a commit here or one an earlier run could not finish, and
// none of its other entries change.
function alignIndex() {
  if (git(['diff', '--cached', '--quiet', '--', 'ignored'], { env: LITERAL }).status === 0) return;
  const r = git(['reset', '-q', '--', 'ignored'], { env: LITERAL });
  if (r.status !== 0) fail('profile: its index still differs from HEAD under ignored/:', why(r));
}

const PROFILE_SUBJECT = 'chore(ignored): keep the ignored files this machine holds';
const profileBody = (count) => '- ' + count + ' path(s) under ignored/, the files its manifest lists';

// An intervening personal commit can disappear from the final diff and still be sent with the history.
function onlySyncCommits(base, head) {
  const range = git(['rev-list', '--parents', base + '..' + head]);
  if (range.status !== 0 || !out(range)) return false;
  let tip = head;
  for (const line of out(range).split('\n')) {
    const [commit, parent, merge] = line.split(' ');
    if (commit !== tip || !parent || merge) return false;
    const diff = git(['diff-tree', '-r', '-z', '--no-renames', '--name-only', parent, commit]);
    const message = git(['show', '-s', '--no-show-signature', '--format=%B', commit]);
    if (diff.status !== 0 || message.status !== 0) return false;
    const files = diff.stdout.split('\0').filter(Boolean);
    if (!files.length || files.some((file) => !file.startsWith('ignored/'))) return false;
    if (out(message) !== PROFILE_SUBJECT + '\n\n' + profileBody(files.length)) return false;
    tip = parent;
  }
  return tip === base;
}

function pushProfile(upstream, commit) {
  const pushed = git(['push', '-q', '--no-follow-tags', '--recurse-submodules=no', '--', upstream.remote, commit + ':' + upstream.ref]);
  if (pushed.status !== 0) return fail('profile: committed ' + commit.slice(0, 7) + ' but the push failed:', why(pushed));
  return true;
}

// Fast-forward before reading ignored/. The incoming commit can itself change the manifest and its files.
function prepareProfile() {
  const branch = git(['symbolic-ref', '--quiet', 'HEAD']);
  if (branch.status !== 0) return fail('profile: expected a checked out branch');
  const tracking = git(['for-each-ref', '--format=%(upstream)%00%(upstream:remotename)%00%(upstream:remoteref)', out(branch)]);
  if (tracking.status !== 0) return fail('profile: cannot read upstream:', why(tracking));
  const [name, remote, ref] = out(tracking).split('\0');
  if (!name && git(['config', '--get', 'branch.' + out(branch).slice('refs/heads/'.length) + '.merge']).status !== 1) {
    return fail('profile: cannot resolve configured upstream');
  }
  let base;
  if (name) {
    if (!remote || !ref?.startsWith('refs/heads/')) return fail('profile: cannot resolve upstream branch');
    const fetched = git(['fetch', '-q', '--no-tags', '--no-recurse-submodules', '--', remote, ref]);
    if (fetched.status !== 0) return fail('profile: fetch failed:', why(fetched));
    const tip = git(['rev-parse', '--verify', name + '^{commit}']);
    if (tip.status !== 0) return fail('profile: cannot read fetched upstream:', why(tip));
    base = out(tip);
    const merged = git(['merge', '-q', '--ff-only', '--no-autostash', base]);
    if (merged.status !== 0) return fail('profile: cannot fast-forward to upstream:', why(merged));
  }
  const head = out(git(['rev-parse', '--verify', '-q', 'HEAD']));
  if (!head) return fail('profile: no commit to add ignored/ to');
  return { head, upstream: name ? { base, remote, ref } : null };
}

// Retry only verified snapshots before adding another. Pin each push to the commit we checked or just built.
function commitProfile(kept, { head, upstream }) {
  if (!upstream) say('profile: no upstream, keeping the snapshot local');
  else if (head !== upstream.base) {
    if (!onlySyncCommits(upstream.base, head)) return fail('profile: ahead of upstream with unverified commits, nothing pushed');
    if (!pushProfile(upstream, head)) return null;
    say('profile: retried pending ignored/ commits through ' + head.slice(0, 7));
  }
  if (out(git(['rev-parse', '--verify', '-q', head + ':ignored'])) === kept) { alignIndex(); return say('profile: ignored/ is committed as it is'); }
  const tree = indexSteps('profile', [[['read-tree', head]], [['rm', '-r', '-q', '-f', '--cached', '--ignore-unmatch', '--', 'ignored']], [['read-tree', '--prefix=ignored/', kept]], [['write-tree']]]);
  if (!tree) return null;
  const changes = git(['diff-tree', '-r', '-z', '--no-renames', '--name-only', head, tree]);
  if (changes.status !== 0) return fail('profile: cannot check changed paths:', why(changes));
  const count = changes.stdout.split('\0').filter(Boolean).length;
  const block = signingBlock();
  if (block) return fail('profile: ignored/ was left uncommitted, ' + block + '; the runners still receive it');
  // commit-tree signs only when asked, whatever commit.gpgsign says.
  const made = git(['commit-tree', tree, '-p', head, ...(signs() ? ['-S'] : []), '-m', PROFILE_SUBJECT, '-m', profileBody(count)]);
  const commit = out(made);
  if (made.status !== 0 || !commit) return fail('profile: commit failed:', why(made));
  const moved = git(['update-ref', '-m', 'commit: ' + PROFILE_SUBJECT, 'HEAD', commit, head]);
  if (moved.status !== 0) return fail('profile: HEAD moved while ' + commit.slice(0, 7) + ' was made, so it was left out:', why(moved));
  alignIndex();
  if (upstream && !pushProfile(upstream, commit)) return null;
  return say('profile: committed' + (upstream ? ' and pushed' : ' locally') + ' ' + count + ' path(s) as ' + commit.slice(0, 7));
}

const MIRROR = 'refs/agenv/ignored-mirror';
const IDENT = { GIT_AUTHOR_NAME: 'agenv-ignored-sync', GIT_AUTHOR_EMAIL: 'agenv-ignored-sync@machine.invalid', GIT_COMMITTER_NAME: 'agenv-ignored-sync', GIT_COMMITTER_EMAIL: 'agenv-ignored-sync@machine.invalid' };
// The commit runners receive: the kept tree as its whole tree, made only when that tree changed. It carries no signature, since it only
// ever goes to a runner.
function mirrorCommit(tree) {
  const prev = out(git(['rev-parse', '--verify', '--quiet', MIRROR]));
  if (prev && out(git(['rev-parse', prev + '^{tree}'])) === tree) { say('mirror: unchanged at ' + prev.slice(0, 12)); return prev; }
  const made = git(['commit-tree', tree, ...(prev ? ['-p', prev] : []), '--no-gpg-sign', '-m', 'ignored files of the profile, ' + stamp()], { env: { ...process.env, ...IDENT } });
  const commit = out(made);
  if (made.status !== 0 || git(['update-ref', MIRROR, commit, ...(prev ? [prev] : [])]).status !== 0) return fail('mirror: commit failed:', why(made));
  say('mirror: ' + commit.slice(0, 12) + ' holds ' + out(git(['ls-tree', '-r', '--name-only', commit])).split('\n').length + ' path(s)');
  return commit;
}

const sshExe = (() => { const g = path.join(process.env.ProgramFiles ?? 'C:/Program Files', 'Git', 'usr', 'bin', 'ssh.exe'); return fs.existsSync(g) ? g : 'ssh'; })();
// A PowerShell script on a runner over ssh, or on this machine for --host local. Windows PowerShell started from PowerShell 7 would
// inherit its module path and fail to load its own modules (Get-FileHash), so the local run drops that variable and rebuilds its own.
const localEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toLowerCase() !== 'psmodulepath'));
function ps(host, runnerRoot, script) {
  const args = ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from("[Console]::OutputEncoding=[Text.Encoding]::UTF8; $ProgressPreference='SilentlyContinue'; $ErrorActionPreference='Stop'; $r='" + runnerRoot + "/ignored'; " + script, 'utf16le').toString('base64')];
  return host === 'local' ? run('powershell', args, { env: localEnv }) : run(sshExe, ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', host, 'powershell', ...args]);
}
const ENSURE = "if (-not (Test-Path -LiteralPath \"$r/.git\")) { git init -q -b main $r; 'created' }; foreach ($kv in @(@('receive.denyCurrentBranch', 'updateInstead'), @('core.autocrlf', 'false'))) { if ((git -C $r config --get $kv[0]) -ne $kv[1]) { git -C $r config $kv[0] $kv[1] } }; 'ready'";
const keepAside = (to) => "$k='" + to + "'; foreach ($line in @(git -C $r -c core.quotepath=false status --porcelain=v1 --untracked-files=all)) { $p = $line.Substring(3); $from = Join-Path $r $p; if (Test-Path -LiteralPath $from -PathType Leaf) { $dest = Join-Path $k $p; New-Item -ItemType Directory -Force (Split-Path -Parent $dest) | Out-Null; Copy-Item -LiteralPath $from -Destination $dest -Force; if ((Get-FileHash -LiteralPath $from).Hash -ne (Get-FileHash -LiteralPath $dest).Hash) { throw ('the copy of ' + $p + ' did not match') }; 'kept ' + $p } }; git -C $r reset -q --hard; git -C $r clean -q -fd";
// Hashed through .NET: Get-FileHash took 6.1 ms a file on a runner and SHA256 itself 0.66 ms (201 ledgers, 2026-12-11), and a
// manifest holds thousands of files once the work folders are kept.
const VERIFY = "$m = Get-Content -Raw -Encoding UTF8 -LiteralPath \"$r/manifest.json\" | ConvertFrom-Json; $h = [Security.Cryptography.SHA256]::Create(); $ok = 0; foreach ($e in $m.files) { $f = Join-Path $r $e.path; if (-not (Test-Path -LiteralPath $f -PathType Leaf)) { 'missing ' + $e.path; continue }; $s = [IO.File]::OpenRead($f); try { $hex = [BitConverter]::ToString($h.ComputeHash($s)).Replace('-', '').ToLower() } finally { $s.Dispose() }; if ($hex -ne $e.sha256) { 'differs ' + $e.path } else { $ok++ } }; 'head ' + (git -C $r rev-parse HEAD); 'ok ' + $ok";

function sendTo(host, runnerRoot, commit) {
  const ready = ps(host, runnerRoot, ENSURE);
  const gone = host === 'local' ? null : awayReason(ready);
  if (gone) { away.push({ host, reason: gone }); return say(host, 'AWAY', gone + '; nothing was sent there'); }
  if (ready.status !== 0) return fail(host, 'could not prepare ' + runnerRoot + '/ignored:', why(ready));
  const target = host === 'local' ? runnerRoot + '/ignored' : host + ':' + runnerRoot + '/ignored';
  const push = () => git(['push', '-q', ...(host === 'local' ? [] : ['--receive-pack=git receive-pack']), target, '+' + commit + ':refs/heads/main'], { env: { ...process.env, GIT_SSH_COMMAND: '"' + sshExe.replaceAll('\\', '/') + '" -o BatchMode=yes -o ConnectTimeout=15' } });
  let pushed = push();
  if (pushed.status !== 0) {
    // push-to-checkout refuses while the runner's copy differs from its last commit: what the runner changed is kept, then replaced.
    const kept = ps(host, runnerRoot, keepAside(runnerRoot + '/ignored-kept/' + stamp()));
    if (kept.status !== 0) return fail(host, 'push refused (' + why(pushed) + ') and the runner copy could not be kept aside:', why(kept));
    say(host, out(kept).split(/\r?\n/).filter(Boolean).join(', ') || 'nothing to keep aside', 'in ' + runnerRoot + '/ignored-kept');
    pushed = push();
    if (pushed.status !== 0) return fail(host, 'push failed:', why(pushed));
  }
  const checked = ps(host, runnerRoot, VERIFY);
  const lines = out(checked).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const head = lines.find((l) => l.startsWith('head '))?.slice(5);
  const ok = lines.find((l) => l.startsWith('ok '))?.slice(3);
  const wrong = lines.filter((l) => /^(missing|differs) /.test(l));
  if (checked.status !== 0 || head !== commit || wrong.length) return fail(host, 'check: head ' + (head ?? '?').slice(0, 12) + ' for ' + commit.slice(0, 12) + ', ' + (wrong.join(', ') || why(checked)));
  return say(host, 'PASS', ok + ' file(s) match the manifest at ' + commit.slice(0, 12));
}

if (!values['no-collect']) collect();
if (values['dry-run']) { say('dry run: would commit the files ignored/manifest.json lists in ' + dataRoot + ' and send them to ' + ([...rootsByHost].map(([host, root]) => host + ':' + root).join(', ') || 'no runner')); process.exit(faults.length ? 1 : 0); }
const hasManifest = fs.existsSync(path.join(dataRoot, 'ignored', 'manifest.json'));
const profile = hasManifest ? prepareProfile() : null;
const kept = profile ? keptTree() : null;
if (kept) commitProfile(kept, profile);
if (hosts.length && !hasManifest) fail('mirror: the profile holds no ignored/manifest.json yet');
const commit = hosts.length && kept ? mirrorCommit(kept) : null;
if (commit) for (const [host, root] of rootsByHost) sendTo(host, root, commit);
if (!values.root && !values.class && !values.host && !values['no-collect']) {
  try { writeAlarms({ manifest: profileManifest, home, source: 'agenv-ignored-sync', log: path.join(home, '.local', 'share', 'show-me-the-env', 'ignored-sync.log'), faults, away }); } catch (e) { fail('alarms:', e.message); }
}
// The scheduled task runs this under conhost --headless, which reports 0 whatever this returns, so the task check
// (scripts/repair-ignored-sync-task.ps1 -Check) reads the FAIL lines of the log this run wrote.
process.exit(faults.length ? 1 : 0);
