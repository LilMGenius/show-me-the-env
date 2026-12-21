// The launchers the product manifest lists under desktopLaunchers, put on the Desktop by agenv load the
// way scripts/copy-desktop-launchers.ps1 puts them there for a checkout's bootstrap, so a machine that got
// agenv from npm, a native binary or an agent plugin and only ran load has them too. On Windows a Desktop
// entry is a hardlink to the launcher file of the agenv that runs the load: a real .cmd that
// agenv-update-all.cmd follows back to that copy of the product through the link's other name (docs/
// CONTRACT.md, Desktop launchers, says why that copy is the target). On macOS and Linux it is an executable
// copy, which agenv-update-all.command follows through the agenv command on PATH. A Desktop entry is
// replaced only when it is provably the product's: the launcher's current bytes, a tagged npm release,
// a version this machine's agenv installed (a receipt in its journal), a version the checkout committed, or a shortcut or
// wrapper copy-desktop-launchers.ps1 made for the launcher. Anything else may be a person's edit and is
// planned as blocked, naming the file. Nothing here runs a launcher.
import { randomUUID } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, linkSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { digest, sha256 } from './canonical.mjs';
import { runManagedCommand } from './managed-command.mjs';
import { isOwnHome } from './platform/own-user.mjs';
import { fileDigest, recordIntent, writeAtomic } from './rollback.mjs';
import { run } from './runtime.mjs';

export const launcherKey = (name) => 'config:desktop-launcher/' + name;

// How a planned launcher reads in a preview: where it goes and what load does there. The plan holds the
// home as {HOME}; a person reads this machine's path.
export function describeLauncher(i, { home, applicationRoot }) {
  const local = (p) => p.replaceAll('{HOME}', home);
  const source = path.join(applicationRoot, i.launcher);
  const what = i.link === 'hardlink' ? 'a hardlink to ' + source : 'a copy of ' + source;
  const how = { create: 'new: ' + what, relink: what + ' in place of a file with the same bytes', replace: what + ' in place of an earlier version', chmod: 'made executable', keep: null }[i.change];
  const parts = [how, i.shortcut ? 'removing the shortcut ' + local(i.shortcut) : null].filter(Boolean);
  return local(i.desktop) + (parts.length ? ' (' + parts.join(', ') + ')' : '');
}

const entryOf = (file) => {
  try { return lstatSync(file, { bigint: true }); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
};
// Equal bytes are not identity; the same volume serial and file id are, which statSync answers as dev and
// ino (copy-desktop-launchers.ps1 reads them through fsutil, ssotize-local's identity.mjs through statSync).
const identity = (file) => { const s = statSync(file, { bigint: true }); return s.dev + ':' + s.ino; };
const contents = (file) => { const s = entryOf(file); return s === null ? null : s.isFile() ? fileDigest(file) : 'not-a-file'; };
const released = (history, launcher, digest) => Array.isArray(history?.[launcher]) && history[launcher].includes(digest);
// What a launcher action was judged against: the Desktop entry, the shortcut it removes and the product's
// file. The executor reads it again before the change, so one that moved since the plan is a conflict.
const launcherState = (e) => digest({ desktop: contents(e.destination), shortcut: e.shortcut ? contents(e.shortcut) : null, source: contents(e.source) });
const block = (e, status, code, reason) => ({ ...e, block: { status, code, reason: reason.slice(0, 1024) } });

// Windows PowerShell ships with every Windows and reaches the shell's known folders and shortcuts; its
// output is set to UTF-8 so a path outside ASCII arrives as it is.
async function windowsPowerShell(env, script, vars = {}) {
  const exe = path.join(env.SystemRoot ?? env.SYSTEMROOT ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const r = await run({ executable: exe, args: ['-NoProfile', '-NonInteractive', '-Command', '[Console]::OutputEncoding = New-Object Text.UTF8Encoding $false; ' + script], env: { ...env, ...vars }, timeoutMs: 60_000 });
  if (r.status !== 'satisfied') throw new Error('Windows PowerShell ' + (r.timedOut ? 'gave no answer within 60 s' : 'exited ' + (r.exit ?? r.error)) + ': ' + (r.stderr.text || r.stdout.text).trim().slice(-300));
  return r.stdout.text.trim();
}

const shortcutTarget = (env, file) => windowsPowerShell(env, '(New-Object -ComObject WScript.Shell).CreateShortcut($env:AGENV_SHORTCUT).TargetPath', { AGENV_SHORTCUT: file });

// The wrapper copy-desktop-launchers.ps1 -Shortcut writes on macOS and Linux runs the launcher where it
// lies, its path single-quoted with each ' written as '"'"'.
const wrapperTarget = (text) => text.match(/^#!\/bin\/bash\nexec \/bin\/bash '((?:[^']|'"'"')*)' "\$@"\n$/)?.[1].replaceAll(`'"'"'`, "'") ?? null;

// The Desktop the launchers go to. On Windows it is this account's Desktop known folder, a redirected one
// included, which only the shell answers; a run acting for another home (a test's or a sandbox's,
// platform/own-user.mjs) uses that home's own Desktop and never the account's. Linux takes XDG_DESKTOP_DIR
// from user-dirs.dirs, whose value is "$HOME/<folder>" or an absolute path (freedesktop xdg-user-dirs),
// read from another home's own .config, since an XDG_CONFIG_HOME a sandbox left set is the account's.
async function desktopFolder({ home, platform, env }) {
  if (platform === 'win32') return isOwnHome(home) ? windowsPowerShell(env, "[Environment]::GetFolderPath('DesktopDirectory')") : path.join(home, 'Desktop');
  if (platform === 'linux') {
    const file = path.join(env.XDG_CONFIG_HOME && isOwnHome(home) ? env.XDG_CONFIG_HOME : path.join(home, '.config'), 'user-dirs.dirs');
    const value = existsSync(file) ? readFileSync(file, 'utf8').match(/^XDG_DESKTOP_DIR="([^"]*)"/m)?.[1] : undefined;
    if (value?.startsWith('$HOME/')) return path.join(home, value.slice('$HOME/'.length));
    if (value && path.isAbsolute(value)) return value;
  }
  return path.join(home, 'Desktop');
}

// Whether bytes on the Desktop are a version of the launcher the product shipped: one this machine's agenv
// installed (a receipt in its journal) or, in a product checkout, one the launcher's git history holds,
// tested as copy-desktop-launchers.ps1 does (the file hashed as that path's blob, found in its log).
async function shipped({ e, have, root, receipts, ctx }) {
  if (receipts().some((op) => op.type === 'receipt' && op.resourceKey === launcherKey(e.name) && op.after === have)) return { known: true };
  if (!existsSync(path.join(root, '.git'))) return { known: false };
  // git -C names the checkout only while no inherited GIT_DIR or GIT_WORK_TREE points elsewhere.
  const env = Object.fromEntries(Object.entries(ctx.env).filter(([k]) => !/^GIT_/i.test(k)));
  const git = (args) => runManagedCommand({ ...ctx, env }, ['git', '-C', root, ...args], { timeoutMs: 60_000 });
  const blob = await git(['hash-object', '--path', e.launcher, '--', e.destination]);
  if (blob.status !== 'satisfied') return { known: false, unread: blob.reason };
  const log = await git(['log', '--format=', '--raw', '--no-abbrev', '--', e.launcher]);
  if (log.status !== 'satisfied') return { known: false, unread: log.reason };
  return { known: log.text.split('\n').some((line) => line.includes(' ' + blob.text.trim() + ' ')) };
}

async function judge(e, { windows, folder, root, history, receipts, ctx }) {
  if (!entryOf(e.source)?.isFile()) return block(e, 'failed', 'launcher-missing', 'the product manifest lists ' + e.launcher + ', and ' + e.source + ' is missing');
  if (windows) {
    const lnk = path.join(folder, path.parse(e.name).name + '.lnk');
    if (entryOf(lnk)?.isFile()) {
      // A shortcut to the launcher names the same file, whichever spelling (an 8.3 alias) it keeps.
      const target = await shortcutTarget(ctx.env, lnk);
      if (target && entryOf(target)?.isFile() && identity(target) === identity(e.source)) e.shortcut = lnk;
    }
  }
  const want = fileDigest(e.source);
  const there = entryOf(e.destination);
  if (!there) e.install = 'create';
  else if (!there.isFile()) return block(e, 'conflict', 'not-a-file', e.destination + ' is not a file, so no launcher agenv put there; move it away to have load put the launcher there');
  else if (windows && identity(e.destination) === identity(e.source)) e.install = null;
  else {
    const bytes = readFileSync(e.destination);
    const have = sha256(bytes);
    const wrapper = windows ? null : wrapperTarget(bytes.toString('utf8'));
    if (have === want) e.install = windows ? 'relink' : there.mode & 0o100n ? null : 'chmod';
    else if (wrapper !== null) e.install = entryOf(wrapper)?.isFile() && identity(wrapper) === identity(e.source) ? null : 'replace';
    else if (released(history, e.launcher, have)) e.install = 'replace';
    else {
      const v = await shipped({ e, have, root, receipts, ctx });
      if (!v.known) return block(e, 'conflict', 'launcher-edited', e.destination + ' differs from ' + e.source + ' and from every known version of ' + e.launcher + (v.unread ? ' (its history could not be read: ' + v.unread + ')' : '') + ", so it may be a person's edit or another copy of agenv's; move it away to have load put the launcher there");
      e.install = 'replace';
    }
  }
  if (!e.install && !e.shortcut) return null;
  if (e.install && windows && statSync(folder, { bigint: true }).dev !== statSync(e.source, { bigint: true }).dev) return block(e, 'unsupported', 'other-volume', 'a hardlink needs ' + e.destination + ' on the volume that holds ' + e.source);
  return { ...e, sha256: want, state: launcherState(e) };
}

// One entry per launcher of this platform that needs a change (create, relink, replace or make executable
// its Desktop file, or remove a shortcut to it) or that is blocked, with the reason. A launcher already in
// place gives none, and so does a machine without a Desktop folder (a server, a container, WSL), since load
// makes no Desktop. receipts returns this machine's journal operations, read only when a Desktop file needs it.
export async function planDesktopLaunchers({ applicationRoot, profile, home, platform, env, receipts }) {
  const windows = platform === 'win32';
  const { desktopLaunchers: pairs = [], desktopLauncherHistory: history } = JSON.parse(readFileSync(path.join(applicationRoot, 'manifest.json'), 'utf8'));
  const tools = new Set((profile?.tools ?? []).map((t) => t.id));
  const selected = pairs.filter((pair) => !pair.tool || tools.has(pair.tool));
  const entries = (folder) => selected.map((pair) => {
    const launcher = windows ? pair.windows : pair.posix;
    const name = path.basename(launcher);
    return { launcher, name, source: path.join(applicationRoot, launcher), destination: folder ? path.join(folder, name) : name, mode: windows ? 'hardlink' : 'copy', install: null, shortcut: null };
  });
  let folder;
  try { folder = await desktopFolder({ home, platform, env }); }
  catch (err) { return entries(null).map((e) => block(e, 'failed', 'desktop-unknown', 'the Desktop folder could not be read: ' + err.message)); }
  if (!folder || !entryOf(folder)?.isDirectory()) return [];
  let operations;
  const read = () => (operations ??= receipts());
  const out = [];
  for (const e of entries(folder)) {
    try {
      const planned = await judge(e, { windows, folder, root: applicationRoot, history, receipts: read, ctx: { env, platform, home } });
      if (planned) out.push(planned);
    } catch (err) {
      out.push(block(e, 'failed', 'launcher-unreadable', e.destination + ' could not be compared with ' + e.source + ': ' + err.message));
    }
  }
  return out;
}

function hardlink(source, destination, canReplace) {
  const staged = destination + '.agenv-' + randomUUID();
  linkSync(source, staged);
  try {
    if (identity(staged) !== identity(source)) throw new Error(staged + ' did not become a link to ' + source);
    if (canReplace && !canReplace()) return false;
    renameSync(staged, destination);
  } finally {
    rmSync(staged, { force: true });
  }
  if (identity(destination) !== identity(source)) throw new Error(destination + ' is not ' + source + ' after linking');
  return true;
}

function isRetiredLauncherLink(file, applicationRoot, launcher) {
  if (file.nlink === 1n) return true;
  if (file.nlink !== 2n) return false;
  const modules = path.dirname(applicationRoot);
  const prefix = '.' + path.basename(applicationRoot) + '-';
  return readdirSync(modules, { withFileTypes: true }).some((entry) => {
    if (!entry.isDirectory() || !entry.name.startsWith(prefix) || !/^[a-zA-Z0-9]{8}$/.test(entry.name.slice(prefix.length))) return false;
    const old = entryOf(path.join(modules, entry.name, launcher));
    return old?.isFile() && old.dev === file.dev && old.ino === file.ino;
  });
}

// npm replaces the source inode even when it ships identical bytes. At postinstall, npm may still hold
// the previous package under its retired name. The release manifest attests earlier launcher bytes.
// Load handles new launchers and tool-specific launcher selection with its normal plan and journal.
export async function refreshDesktopLauncherLinks({ applicationRoot, home, platform, env }) {
  if (platform !== 'win32') return [];
  const folder = await desktopFolder({ home, platform, env });
  if (!folder || !entryOf(folder)?.isDirectory()) return [];
  const { desktopLaunchers: pairs = [], desktopLauncherHistory: history } = JSON.parse(readFileSync(path.join(applicationRoot, 'manifest.json'), 'utf8'));
  const changed = [];
  for (const pair of pairs) {
    if (pair.tool) continue;
    const source = path.join(applicationRoot, pair.windows);
    const destination = path.join(folder, path.basename(pair.windows));
    const from = entryOf(source);
    const to = entryOf(destination);
    if (!from?.isFile() || !to?.isFile() || to.dev !== from.dev || to.ino === from.ino) continue;
    if (!isRetiredLauncherLink(to, applicationRoot, pair.windows)) continue;
    const want = fileDigest(source);
    const have = contents(destination);
    if (have !== want && !released(history, pair.windows, have)) continue;
    const canReplace = () => {
      const current = entryOf(destination);
      return current?.isFile() && current.dev === to.dev && current.ino === to.ino
        && isRetiredLauncherLink(current, applicationRoot, pair.windows)
        && contents(destination) === have && contents(source) === want;
    };
    if (hardlink(source, destination, canReplace)) changed.push(destination);
  }
  return changed;
}

// A removal as an owned write: the intent's after is null, which src/rollback.mjs reads as the file being
// gone, so a rollback puts the copy kept under rollback/<runId> back while the file is still absent.
function removeOwned({ journal, stateRoot, runId, actionId, resourceKey, file }) {
  const dir = path.join(stateRoot, 'rollback', runId);
  mkdirSync(dir, { recursive: true });
  const copy = path.join(dir, sha256(resourceKey));
  copyFileSync(file, copy);
  journal.operation({ type: 'intent', runId, actionId, resourceKey, file, before: fileDigest(file), after: null, copy });
  rmSync(file);
  journal.operation({ type: 'receipt', runId, actionId, resourceKey, status: 'changed', after: null });
}

// What the executor runs for each planned launcher. Each change is an owned write (src/rollback.mjs): an
// intent with a copy of what it replaces, the change, then a receipt whose digest a later load reads as a
// version agenv installed here. A link is staged beside its target and moved over it only once it proves to
// be the launcher, so a failed step leaves the earlier entry in place.
export function desktopLaunchersAdapter({ entries, journal, stateRoot, runId }) {
  return {
    async observe(keys) {
      return Object.fromEntries(keys.map((k) => [k, entries.has(k) ? launcherState(entries.get(k)) : null]));
    },
    async apply(action) {
      const key = action.resourceKeys.find((k) => entries.has(k));
      const e = entries.get(key);
      const steps = [];
      if (e.install) {
        const bytes = readFileSync(e.source);
        recordIntent({ journal, stateRoot, runId, actionId: action.actionId, resourceKey: key, file: e.destination, bytes });
        if (e.mode === 'hardlink') {
          hardlink(e.source, e.destination);
          steps.push('linked ' + e.destination + ' to ' + e.source);
        } else {
          if (fileDigest(e.destination) !== sha256(bytes)) writeAtomic(e.destination, bytes);
          chmodSync(e.destination, 0o755);
          steps.push(e.install === 'chmod' ? 'made ' + e.destination + ' executable' : 'copied ' + e.source + ' to ' + e.destination);
        }
        journal.operation({ type: 'receipt', runId, actionId: action.actionId, resourceKey: key, status: 'changed', after: fileDigest(e.destination) });
      }
      if (e.shortcut) {
        removeOwned({ journal, stateRoot, runId, actionId: action.actionId, resourceKey: key + '#shortcut', file: e.shortcut });
        steps.push('removed the shortcut ' + e.shortcut);
      }
      return { status: 'changed', summary: steps.join('; '), changedResources: [key], rollbackCapability: 'reversible' };
    },
  };
}
