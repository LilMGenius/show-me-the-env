// Every list section of a profile manifest on save and load. Until this module the lists (npm
// globals, PATH entries, git config, Claude and Codex plugins, skill packages and links, package
// manager lists, VS Code extensions, MCP servers, ChatGPT connectors, Chrome extensions, the
// user environment) were read only by scripts/bootstrap.ps1 and written only by
// scripts/snapshot.ps1, so agenv load never planned them and agenv save never refreshed them.
// The readers, the install arguments and what counts as present are ported from those scripts:
// bootstrap.ps1 steps 2, 3, 4, 7, 8 and 9 and snapshot.ps1's list steps in this repository, and
// Get-PackageManagers, Get-McpServerLines, Get-ChromeExtensionLines and Get-ChatGptConnectors in
// the interim repository's scripts/common.ps1 at 3c8a77a, which holds the newer readers.
// A list item becomes one load action that runs its owner tool's own command (npm, claude,
// codex, the skills CLI, code, gh, git, uv and the rest), soft-ordered after every tool action of
// the same load, and is verified afterwards by reading the list again; save reads each list from
// the machine and proposes the change in its preview. COVERAGE names, for every top-level
// section a manifest may carry, what save and load do with it or why they do nothing, and
// uncovered() reports a section neither names, so a new section can no longer go unnoticed.
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { npmScriptFlags, ownPackageTrust } from '../npm-install.mjs';
import { pathToFileURL } from 'node:url';
import { digest, portable } from '../canonical.mjs';
import { runArgv, runSteps } from '../lifecycle.mjs';
import { createKeepRunningList } from '../list-keep-running.mjs';
import { createSkillRepositoriesList } from '../list-skill-repositories.mjs';
import { createWindowsSettingsList } from '../list-windows-settings.mjs';
import { isOwnHome } from '../platform/own-user.mjs';
import { retiredReason } from '../retired-plugins.mjs';
import { supersededItems } from '../superseded.mjs';
import { expandTokens, run } from '../runtime.mjs';
import { locateManagedCommand, managedEnv, pathKey, runManagedCommand } from '../managed-command.mjs';
import { gpgProgram, NO_GPG } from '../signing.mjs';
import { checkoutOf, expandCheckouts } from '../../scripts/checkouts.mjs';
import { discoverSync } from '../../scripts/skill-sources.mjs';

const handled = (how) => ({ how });
const excluded = (reason) => ({ excluded: reason });

// What save and load do with each top-level section, or why they do nothing. A section a manifest
// carries that is missing here, or whose save or load is missing, is reported by uncovered().
export const COVERAGE = Object.freeze({
  $comment: { save: excluded('a JSON comment, not machine state'), load: excluded('a JSON comment, not machine state') },
  files: { save: handled('src/profiles/save.mjs capture'), load: handled('src/profiles/load.mjs file actions') },
  dirs: { save: handled('src/profiles/save.mjs capture'), load: handled('src/profiles/load.mjs file actions') },
  tools: { save: handled('agenv save --select pins (withTools in src/profiles/manifest.mjs)'), load: handled('planTools in src/lifecycle.mjs') },
  held: { save: handled('withHeldAndKeys in src/commands/save.mjs'), load: excluded('a held record lives only in the data root; no program on the machine reads it from a live path') },
  signingKeys: { save: handled('exportSigning in src/signing.mjs'), load: handled('the signing-keys action in src/profiles/load.mjs') },
  env: { save: excluded('the manifest owns these values and their home tokens; snapshot.ps1 never read them back from a machine'), load: handled('lists: user environment variables') },
  npmGlobals: { save: handled('lists: npm ls -g'), load: handled('lists: npm install -g at the pinned version') },
  pathEntries: { save: excluded('a PATH holds entries from every installer, so an entry joins the profile on purpose; snapshot.ps1 never read PATH back'), load: handled('lists: user PATH') },
  git: { save: excluded('the identity a person declares; snapshot.ps1 never read git config back, and a machine may carry values another profile should not get'), load: handled('lists: git config --global and gpg.program') },
  claudePlugins: { save: handled('lists: enabledPlugins of configs/claude/settings.json'), load: handled('lists: claude plugin marketplace add, claude plugin install') },
  codexPlugins: { save: handled('lists: [plugins] tables of configs/codex/config.toml and codex plugin list'), load: handled('lists: codex plugin add for remote plugins, and for marketplace ones after codex plugin marketplace add from the address codexPlugins.marketplaces gives; enabled ones return with config.toml') },
  mcpServers: { save: handled('lists: one line per server of each source config'), load: excluded('the servers return with the source config files, which load writes as files') },
  chatgptConnectors: { save: handled('lists: the tool list Codex caches for the signed-in account'), load: handled('lists: each missing connector is planned for a person to reconnect') },
  chromeExtensions: { save: handled('lists: the named Chrome profile'), load: handled('lists: each missing extension is planned for a person to install from its store page') },
  skillPackages: { save: excluded('a source joins on purpose; the skills lock also lists sources added by hand, which skillInstall.note says are not restored'), load: handled('lists: the skills CLI with skillInstall.args') },
  skillInstall: { save: excluded('settings of skillPackages, written by a person'), load: handled('lists: read by the skillPackages handler') },
  skillLinks: { save: handled('lists: skillLinks.repositories, the repositories discovery links here (src/list-skill-repositories.mjs); its roots, owners, exclusions and legacy sources are a person\'s'), load: handled('lists: a clone of each recorded repository with no checkout here, junctions and Windows skill task reconciliation') },
  ghExtensions: { save: handled('lists: gh extension list'), load: handled('lists: gh extension install') },
  packageLists: { save: handled('lists: one reader per package manager'), load: handled('lists: one installer per package manager') },
  vscodeExtensions: { save: handled('lists: code --list-extensions'), load: handled('lists: code --install-extension') },
  windowsSettings: { save: handled('lists: the Windows features, boot, long path and winget settings that are on (src/list-windows-settings.mjs)'), load: handled('lists: one elevated process for every approved one that needs administrator rights') },
  desktopApps: { save: excluded('a detection list: each app installs through its tool adapter and its settings return as files'), load: excluded('bootstrap.ps1 only printed whether each was found; the tools section installs them') },
  cliProxyApi: { save: excluded('settings the cli-proxy-api adapter and its service task read; the release is pinned under tools'), load: excluded('settings the cli-proxy-api adapter and its service task read; the release is pinned under tools') },
  opencodex: { save: excluded('settings the opencodex adapter reads; the package is pinned under tools'), load: excluded('settings the opencodex adapter reads; the package is pinned under tools') },
  keepRunning: { save: handled('lists: each task this list registered that the profile lacks joins it (src/platform/keep-running.mjs)'), load: handled('lists: the hidden agenv-<id> logon task, a start until its health answers, and removal of a task whose entry left') },
  keepSuperseded: { save: excluded('a person\'s choice, made with agenv lists; save reads it before it warns of an item its maker replaced'), load: handled('lists: an item named here is installed although its maker replaced it (src/superseded.mjs)') },
  snapshotTags: { save: excluded('settings a person writes; agenv tags reads them to name and keep the profile tags (src/profile-tags.mjs), and no program on the machine holds them'), load: excluded('settings of the profile repository tags, which agenv tags reads; nothing on the machine is restored from them') },
  derived: { save: excluded('a record of what re-installs reproduce, never captured'), load: excluded('a record of what re-installs reproduce; bootstrap.ps1 step 8b (slides-grab install-runtime) has no agenv port yet') },
});

const get = (obj, dotted) => dotted.split('.').reduce((o, k) => (o && typeof o === 'object' ? o[k] : undefined), obj);
const norm = (s) => String(s).toLowerCase();
const gitSigning = /^(?:gpg\.|(?:commit|tag|push)\.gpgsign$|tag\.forcesignannotated$|user\.signingkey$)/i;

// The sections of profile that neither save nor load handles and no exclusion explains, as
// '<section> (save|load)'; packageLists keys need a list handler each, to pass verification.
export function uncovered(profile) {
  const out = [];
  for (const key of Object.keys(profile ?? {})) {
    const c = COVERAGE[key];
    for (const dir of ['save', 'load']) if (!c?.[dir] || !(c[dir].how || c[dir].excluded)) out.push(key + ' (' + dir + ')');
  }
  for (const sub of Object.keys(profile?.packageLists ?? {})) if (!LISTS.some((l) => l.key === 'packageLists.' + sub)) out.push('packageLists.' + sub + ' (save) (load)');
  return out;
}

// --- starting the programs that own each list -----------------------------------------------

const ownHome = isOwnHome;

const lines = (text) => String(text ?? '').split(/\r?\n/).map((l) => l.trimEnd()).filter(Boolean);
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));

// A reader returns { ok: true, have: [...] } or { ok: false, reason }. It looks its program up the
// way an install does, so the read after an install finds a program the same load put on PATH
// after agenv started.
const fromCommand = (argv, parse, opts = {}) => async (ctx) => {
  const r = await runManagedCommand(ctx, argv, { fresh: true, timeoutMs: opts.timeoutMs, env: opts.env?.(ctx) });
  if (r.missing) return { ok: false, missing: true, reason: argv[0] + ' is not on PATH' };
  if (r.status !== 'satisfied') return { ok: false, reason: r.reason };
  try { return { ok: true, have: parse(r.text) }; } catch (e) { return { ok: false, reason: argv.join(' ') + ' printed something agenv cannot read: ' + e.message }; }
};

// pnpm refuses every global command while its global bin folder is off PATH, so its calls put the
// folder pnpm names there (Invoke-WithPnpmBin in the interim common.ps1).
export const pnpmEnv = (ctx) => {
  const env = ctx.env ?? process.env;
  const home = env.PNPM_HOME ?? (ctx.platform === 'win32' ? path.join(env.LOCALAPPDATA ?? path.join(ctx.home, 'AppData', 'Local'), 'pnpm') : ctx.platform === 'darwin' ? path.join(ctx.home, 'Library', 'pnpm') : path.join(ctx.home, '.local', 'share', 'pnpm'));
  const k = pathKey(env);
  return { [k]: path.join(home, 'bin') + path.delimiter + home + path.delimiter + (env[k] ?? '') };
};

// winget export is the inventory winget itself can reinstall from; a package from a source other
// than winget keeps the source as a prefix. It writes its file only after the search, but a run that
// failed may leave part of one, so the file counts only with exit 0.
async function readWinget(ctx) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'agenv-winget-'));
  try {
    const out = path.join(dir, 'export.json');
    const r = await runManagedCommand(ctx, ['winget', 'export', '--output', out, '--accept-source-agreements', '--disable-interactivity'], { fresh: true, timeoutMs: 300_000 });
    if (r.missing) return { ok: false, missing: true, reason: 'winget is not on PATH' };
    if (r.status !== 'satisfied') return { ok: false, reason: r.reason };
    if (!existsSync(out)) return { ok: false, reason: 'winget export wrote no file' };
    const { Sources } = readJson(out);
    if (!Array.isArray(Sources)) return { ok: false, reason: 'winget export wrote a file without its sources' };
    return { ok: true, have: Sources.flatMap((s) => (s.Packages ?? []).map((p) => (s.SourceDetails?.Name === 'winget' ? p.PackageIdentifier : s.SourceDetails?.Name + ':' + p.PackageIdentifier))) };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

// --- MCP servers, ChatGPT connectors and Chrome extensions, read from files ------------------

// One line per MCP server a host's config declares: name, transport and what it runs (the
// executable's file name, plus the package a runner such as npx fetches) or the address without its
// query (Get-McpServerLines in the interim common.ps1).
export function mcpServerLines(text, file) {
  const line = (name, command, args, url, transport) => {
    if (url) return name + ' ' + (transport === 'sse' ? 'sse' : 'http') + ' ' + String(url).replace(/\?.*$/, '');
    const leaf = String(command ?? '').split(/[\\/]/).pop();
    const pkg = /^(npx|bunx|uvx|pnpx)(\.cmd|\.exe)?$/i.test(leaf) ? (args ?? []).find((a) => !/^-/.test(String(a))) : null;
    return [name, 'stdio', leaf, pkg].filter(Boolean).join(' ');
  };
  if (/\.toml$/i.test(file)) {
    const str = String.raw`"((?:[^"\\]|\\.)*)"|'([^']*)'`;
    const value = (m) => (m[1] !== undefined ? m[1].replaceAll('\\\\', '\\') : m[2]);
    return [...text.matchAll(/^\[mcp_servers\.([^\].]+)\]\r?\n((?:(?!^\[)[\s\S])*)/gm)].map((m) => {
      const body = m[2];
      const field = (k) => { const f = body.match(new RegExp('^' + k + '\\s*=\\s*(?:' + str + ')', 'm')); return f ? value(f) : null; };
      const argsBody = body.match(/^args\s*=\s*\[([\s\S]*?)\]/m)?.[1] ?? '';
      return line(m[1], field('command'), [...argsBody.matchAll(new RegExp(str, 'g'))].map(value), field('url'), '');
    });
  }
  const json = JSON.parse(text.replace(/^\uFEFF/, ''));
  if (json.mcp) return Object.entries(json.mcp).map(([n, s]) => { const cmd = [].concat(s.command ?? []); return line(n, cmd[0], cmd.slice(1), s.url, s.type); });
  return Object.entries(json.mcpServers ?? {}).map(([n, s]) => line(n, s.command, s.args ?? [], s.httpUrl ?? s.url, s.type));
}

// Connectors the signed-in ChatGPT account has connected, from the newest tool list Codex caches;
// OpenAI's own built-in connectors are left out (Get-ChatGptConnectors).
function readConnectors(ctx) {
  const dir = path.join((ctx.env ?? process.env).CODEX_HOME ?? path.join(ctx.home, '.codex'), 'cache', 'codex_apps_tools');
  let files = [];
  try { files = readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => path.join(dir, f)); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  if (!files.length) return { ok: false, reason: 'no Codex apps cache at ' + dir + '; sign in to Codex first' };
  const newest = files.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];
  const tools = readJson(newest).tools ?? [];
  return { ok: true, have: [...new Set(tools.filter((t) => t.connector_id && !String(t.connector_id).startsWith('connector_openai_')).map((t) => String(t.connector_name).replace(/["\\]/g, '')))] };
}

// The extensions of the Chrome profile Chrome shows under a name, as "<id> <name>"; built-in and
// component ones (no manifest, or location 5 or 10) come with Chrome (Get-ChromeExtensionLines).
function readChrome(ctx, { profile: profileName, account } = {}, destination = false) {
  const env = ctx.env ?? process.env;
  const userData = ctx.platform === 'win32' ? path.join(env.LOCALAPPDATA ?? path.join(ctx.home, 'AppData', 'Local'), 'Google', 'Chrome', 'User Data') : ctx.platform === 'darwin' ? path.join(ctx.home, 'Library', 'Application Support', 'Google', 'Chrome') : path.join(ctx.home, '.config', 'google-chrome');
  const localState = path.join(userData, 'Local State');
  if (!existsSync(localState)) return { ok: false, reason: 'no Chrome user data at ' + userData };
  const profiles = readJson(localState).profile?.info_cache ?? {};
  const directories = Object.keys(profiles);
  const accountKey = typeof account === 'string' ? account.trim().toLowerCase() : '';
  const explicit = account !== undefined
    ? directories.filter((d) => accountKey && !profiles[d]?.is_signin_required &&
        typeof profiles[d]?.user_name === 'string' && profiles[d].user_name.trim().toLowerCase() === accountKey)
    : directories.filter((d) => profileName && profiles[d]?.name === profileName);
  // Only load may follow a renamed profile. Never save from a different account or expose its identity.
  const candidates = account !== undefined || explicit.length || !destination || !profileName ? explicit : directories.filter((d) => {
    const p = profiles[d];
    return p && !p.is_signin_required && (p.is_consented_primary_account === true || [p.gaia_id, p.user_name].some((v) => typeof v === 'string' && v.trim()));
  });
  if (candidates.length !== 1) return { ok: false, reason: account !== undefined
    ? 'cannot identify one signed-in Chrome profile, check chromeExtensions.account'
    : 'cannot identify one Chrome profile for ' + profileName + ', check chromeExtensions.profile' };
  const [dir] = candidates;
  if (!dir || /[\\/:]/.test(dir) || dir === '.' || dir === '..') return { ok: false, reason: 'invalid Chrome profile directory' };
  const settings = {};
  let read = false;
  for (const f of ['Preferences', 'Secure Preferences']) {
    const p = path.join(userData, dir, f);
    if (!existsSync(p)) continue;
    Object.assign(settings, readJson(p).extensions?.settings ?? {});
    read = true;
  }
  if (!read) return { ok: false, reason: 'no Chrome preferences for ' + dir };
  const chromeProfileMatch = account !== undefined ? 'account' : explicit.length ? 'name' : 'fallback';
  const note = chromeProfileMatch === 'account' ? 'in the Chrome profile matching the configured account'
    : chromeProfileMatch === 'name' ? 'in the Chrome profile ' + profileName : 'using the only signed-in Chrome profile (' + dir + ')';
  return { ok: true, note, chromeProfileMatch, have: Object.keys(settings).filter((id) => settings[id]?.manifest && ![5, 10].includes(settings[id].location)).map((id) => id + ' ' + String(settings[id].manifest.name).replace(/["\\]/g, '')) };
}

// --- the user environment and PATH -----------------------------------------------------------

const POWERSHELL = () => path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const winKey = (dir) => String(dir).trim().replace(/[\\/]+$/, '').replaceAll('/', '\\').toLowerCase();

// User-scope variables, read and written through .NET as Set-UserEnv in common.ps1 does, which also
// tells running programs the environment changed. Names and the value travel in variables, never
// in the command text. ctx.userEnv stands in for the registry in tests.
async function userEnvGet(ctx, names) {
  if (ctx.userEnv) return Object.fromEntries(names.map((n) => [n, ctx.userEnv.get(n) ?? null]));
  const script = "$o=@{}; foreach($n in ($env:AGENV_NAMES -split ',')){ $o[$n]=[Environment]::GetEnvironmentVariable($n,'User') }; $o | ConvertTo-Json -Compress";
  const r = await run({ executable: POWERSHELL(), args: ['-NoProfile', '-NonInteractive', '-Command', script], env: { ...process.env, AGENV_NAMES: names.join(',') }, timeoutMs: 60_000 });
  if (r.status !== 'satisfied') throw new Error('reading the user environment failed: ' + r.stderr.text.slice(-300));
  return JSON.parse(r.stdout.text.trim() || '{}');
}
async function userEnvSet(ctx, name, value) {
  if (ctx.userEnv) return ctx.userEnv.set(name, value);
  if (!ownHome(ctx.home)) throw new Error('refusing to change the user environment for a run acting on another home: ' + ctx.home);
  const r = await run({ executable: POWERSHELL(), args: ['-NoProfile', '-NonInteractive', '-Command', "[Environment]::SetEnvironmentVariable($env:AGENV_NAME, $env:AGENV_VALUE, 'User')"], env: { ...process.env, AGENV_NAME: name, AGENV_VALUE: value }, timeoutMs: 60_000 });
  if (r.status !== 'satisfied') throw new Error('setting ' + name + ' failed: ' + r.stderr.text.slice(-300));
}

// Whether a directory is on the PATH a new terminal reads: the user PATH on Windows, the marked
// startup block on POSIX (src/platform). ctx.userPath stands in for the Windows registry in tests.
async function onUserPath(ctx, dir) {
  if (ctx.platform === 'win32') {
    const value = ctx.userPath ? ctx.userPath() : (await import('../platform/windows-path.mjs')).readPath().user.value;
    return String(value ?? '').split(';').some((e) => e.trim() && winKey(e) === winKey(dir));
  }
  const { planPosixPath } = await import('../platform/posix-path.mjs');
  return planPosixPath({ platform: ctx.platform, home: ctx.home, dir, shell: (ctx.env ?? process.env).SHELL }).status === 'satisfied';
}

// --- the lists -------------------------------------------------------------------------------

// Each list: key is its dotted manifest path; items(profile, ctx) are the entries the profile
// declares, each with the id compared against the machine; read(ctx, profile) is what the machine
// holds; apply(ctx, entry) adds one entry; save(ctx, view) is what the manifest should hold after a
// save, or absent when save leaves the list to a person.
const item = (list, id, extra = {}) => ({ list, item: id, ...extra });
export const npmName = (spec) => {
  const at = spec.indexOf('@', 1); // Skip the leading @ in a scoped package name.
  return at === -1 ? spec : spec.slice(0, at);
};
const npmVersion = (spec) => spec.slice(spec.lastIndexOf('@') + 1);
// The exact version an npmGlobals item pins, or null for a name alone or a range.
export const npmPin = (spec) => {
  const at = String(spec ?? '').indexOf('@', 1);
  const version = at === -1 ? '' : spec.slice(at + 1);
  return /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(version) ? version : null;
};

// Under a scope on Linux and macOS ctx.ownNpm names agenv's own node ({ root, bin }, ownGlobals in
// src/own-copy.mjs): npmGlobals are read from and installed into that node's global prefix by its own
// npm, with its bin folder first on the child's PATH, as a scoped npm tool is. The read is the prefix's
// lib/node_modules folder, which is what npm ls -g --prefix reads.
const globalsRead = fromCommand(['npm', 'ls', '-g', '--depth=0', '--json'], (t) => Object.entries(JSON.parse(t).dependencies ?? {}).map(([n, d]) => n + '@' + d.version));
async function ownGlobalsRead(ctx) {
  const { root, bin } = ctx.ownNpm;
  if (!existsSync(path.join(bin, 'npm'))) return { ok: false, missing: true, reason: "agenv's own npm is not at " + path.join(bin, 'npm') + ' yet' };
  const modules = path.join(root, 'lib', 'node_modules');
  const have = [];
  let names = [];
  try { names = readdirSync(modules); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  for (const n of names.flatMap((n) => (n.startsWith('@') ? readdirSync(path.join(modules, n)).map((s) => n + '/' + s) : [n]))) {
    try { const v = readJson(path.join(modules, ...n.split('/'), 'package.json')).version; if (v) have.push(n + '@' + v); } catch { /* a folder npm left without a package.json is no package */ }
  }
  return { ok: true, have };
}
async function ownNpm(ctx, args) {
  const { root, bin } = ctx.ownNpm;
  const env = ctx.env ?? process.env;
  const r = await runArgv([path.join(bin, 'npm'), ...args.slice(0, -1), '--prefix', root, args.at(-1)], ctx, { timeoutMs: 900_000, env: { PATH: bin + ':' + (env.PATH ?? '') } });
  return { status: r.status, exit: r.exit, text: r.stdout.text, err: r.stderr.text, reason: r.status === 'satisfied' ? null : 'npm ' + args.slice(0, 2).join(' ') + ' exited ' + (r.exit ?? r.error) + ': ' + (r.stderr.text || r.stdout.text).trim().slice(-300) };
}

// The folder npm installs global packages into: the own node's lib/node_modules under a scope on Linux and
// macOS, otherwise the one npm root -g names; null when npm cannot name one.
export async function npmGlobalRoot(ctx) {
  if (ctx.ownNpm) return path.join(ctx.ownNpm.root, 'lib', 'node_modules');
  const r = await runManagedCommand(ctx, ['npm', 'root', '-g'], { fresh: true, timeoutMs: 60_000 });
  const dir = r.status === 'satisfied' ? lines(r.text).at(-1) : null;
  return dir && path.isAbsolute(dir) ? dir : null;
}
// okExits: exit codes the program uses to say the entry is already there. gapExits: exit codes that
// name a defect outside this machine, reported as that gap with its cause.
const manager = (key, argvOf, { owner = null, operation = 'configure', resource = (id) => 'package:' + key + '/' + id, env = null, timeoutMs = 900_000, okExits = [], gapExits = {} } = {}) => ({ owner, operation, resource, timeoutMs, async apply(ctx, entry) {
  const r = await runManagedCommand(ctx, argvOf(entry), { fresh: true, timeoutMs, env: env?.(ctx) });
  if (okExits.includes(r.exit)) return { ...r, status: 'satisfied' };
  return gapExits[r.exit] ? { ...r, gap: gapExits[r.exit](entry) } : r;
} });

const wingetId = (p) => (p.includes(':') ? p.split(/:(.*)/s) : ['winget', p]);
// What winget list exits with once it searched and found nothing (APPINSTALLER_CLI_ERROR_NO_APPLICATIONS_FOUND);
// any other failure says nothing about the package.
const WINGET_NONE_FOUND = 0x8a150014;
// winget export leaves out some installed packages (measured 2026-11-06 on the clean guest:
// Unity.Unity.6000, SlackTechnologies.Slack and Anthropic.Claude installed and absent from it), so
// an entry export does not show is asked of winget list by its id before it counts as missing.
async function wingetHas(ctx, p) {
  const [source, id] = wingetId(p);
  // A list manager's package counts as there when its program already runs here, however it was
  // installed (see managerEntries), so the source machine never gets a second copy from winget.
  const exe = Object.values(PACKAGE_LISTS).map((m) => m.exe).find((x) => x !== 'winget' && ownsId(x, id));
  // The .NET runtime brings the same dotnet program without an SDK, and dotnet --version answers only with
  // one (measured 2026-12-31: a desktop runtime from the same load hid the SDK the profile lists).
  if (exe === 'dotnet') {
    if ((await runManagedCommand(ctx, ['dotnet', '--version'], { fresh: true })).status === 'satisfied') return true;
  } else if (exe && (await locateManagedCommand(ctx, exe, true))) return true;
  const r = await runManagedCommand(ctx, ['winget', 'list', '--id', id, '--exact', '--source', source, '--accept-source-agreements', '--disable-interactivity'], { fresh: true, timeoutMs: 120_000 });
  if (r.status !== 'satisfied' && r.exit !== WINGET_NONE_FOUND) throw new Error('whether ' + p + ' is installed is unknown: ' + r.reason);
  return r.status === 'satisfied' && norm(r.text).includes(norm(id));
}
export const sourceKey = (s) => norm(String(s).replace(/\.git$/i, '').replace(/\/+$/, ''));

// A package another selected tool's adapter installs through npm (opencodex, codex, opencode) is
// pinned under tools, so npmGlobals leaves it to that adapter and two pins never fight.
export function toolOwnedPackages(profile, registry, ctx) {
  const owned = new Map();
  for (const t of profile.tools ?? []) {
    const a = registry?.get?.(t.id);
    for (const s of a?.sources ?? []) { const m = String(s).match(/npmjs\.com\/package\/((?:@[^/]+\/)?[^/?#]+)/); if (m) owned.set(m[1], t.id); }
    for (const d of a?.operations?.install ?? []) {
      let steps = [];
      // A route whose plan needs more of the machine than ctx gives names no package here.
      try { steps = d.supported && d.kind === 'route' ? d.plan(ctx, { version: t.version ?? '0.0.0' }) : []; } catch { steps = []; }
      for (const s of steps) if (s.run?.[0] === 'npm' && s.run[1] === 'install') for (const spec of s.run.slice(3)) owned.set(npmName(spec), t.id);
    }
  }
  return owned;
}

// Check declarations, not installed versions, paths or activation pointers. Equal versions still
// have two owners, so report both manifest locations rather than picking a winner.
export function pinConflicts(profile, ownedPackages) {
  const conflicts = [];
  const tools = new Map();
  for (const [i, { id }] of (profile.tools ?? []).entries()) {
    if (tools.has(id)) conflicts.push(`tools[${i}] repeats ${id} from tools[${tools.get(id)}]; keep one entry`);
    else tools.set(id, i);
  }
  const packages = new Map();
  if (Array.isArray(profile.npmGlobals)) for (const [i, spec] of profile.npmGlobals.entries()) {
    if (typeof spec !== 'string') continue;
    const name = npmName(spec);
    if (packages.has(name)) conflicts.push(`npmGlobals[${i}] repeats ${name} from npmGlobals[${packages.get(name)}]; keep one entry`);
    else packages.set(name, i);
    const id = ownedPackages.get(name);
    if (id) conflicts.push(`npmGlobals[${i}] declares ${name}, owned by tools[${tools.get(id)}] (${id}); keep its version only in tools`);
  }
  if (Object.hasOwn(profile.cliProxyApi ?? {}, 'release')) conflicts.push('cliProxyApi.release is obsolete; keep the release only in tools under cli-proxy-api');
  return conflicts;
}

// --- uv tool sources --------------------------------------------------------------------------

const uvToolList = fromCommand(['uv', 'tool', 'list', '--show-python'], (t) => lines(t).filter((l) => /^[A-Za-z0-9]/.test(l)).map((l) => { const py = l.match(/\[CPython (\d+\.\d+)/)?.[1]; return l.split(' ')[0] + (py ? ' python=' + py : ''); }));
// A Python package name as indexes compare it (PEP 503), which is also how extras compare (PEP 685).
export const pep503 = (name) => String(name).toLowerCase().replace(/[-_.]+/g, '-');

// A packageLists.uvTools item read as its parts: the name, the extras its first word names in brackets
// (<name>[a,b]; none for no brackets or []), and the words after it (from=<source>, python=X.Y).
export function uvItem(x) {
  const [first, ...rest] = String(x).split(' ');
  const m = first.match(/^([^[\]]*)\[([^[\]]*)\]$/);
  return { name: m ? m[1] : first, extras: m ? m[2].split(',').map((e) => e.trim()).filter(Boolean) : [], rest };
}
// Extras as save writes them: normalized as PEP 685 does, each once, sorted.
export const uvExtras = (extras) => [...new Set(extras.map(pep503))].sort();
// An item's first word with its extras, and no brackets when it names none.
export const uvFirst = (name, extras) => name + (extras.length ? '[' + extras.join(',') + ']' : '');

// The [tool] table's requirements array of the receipt uv keeps for each tool (uv-receipt.toml): inline
// tables of a requirement's name and where it comes from. Read without a TOML library, since that array
// holds only strings, arrays, inline tables, booleans and numbers.
function uvRequirements(text) {
  const start = text.search(/^requirements\s*=\s*\[/m);
  if (start < 0) throw new Error('it names no requirements');
  let i = text.indexOf('[', start);
  const fail = (what) => { throw new Error('it does not read as TOML at ' + JSON.stringify(text.slice(i, i + 24)) + ' (' + what + ')'); };
  const skip = () => { for (;;) { while (/\s/.test(text[i] ?? '')) i++; if (text[i] !== '#') return; while (i < text.length && text[i] !== '\n') i++; } };
  const ESC = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', '"': '"', '\\': '\\' };
  const value = () => {
    skip();
    const c = text[i];
    if (c === '"') {
      let out = '';
      for (i++; text[i] !== '"'; i++) {
        if (i >= text.length) fail('a string');
        if (text[i] !== '\\') { out += text[i]; continue; }
        const e = text[++i];
        if (e === 'u' || e === 'U') { const n = e === 'u' ? 4 : 8; out += String.fromCodePoint(parseInt(text.slice(i + 1, i + 1 + n), 16)); i += n; }
        else if (ESC[e] !== undefined) out += ESC[e];
        else fail('an escape');
      }
      i++;
      return out;
    }
    if (c === "'") { const end = text.indexOf("'", i + 1); if (end < 0) fail('a string'); const out = text.slice(i + 1, end); i = end + 1; return out; }
    if (c === '[' || c === '{') {
      const table = c === '{';
      const out = table ? {} : [];
      for (i++; ;) {
        skip();
        if (text[i] === (table ? '}' : ']')) { i++; return out; }
        if (table) { const k = key(); skip(); if (text[i] !== '=') fail('a key'); i++; out[k] = value(); } else out.push(value());
        skip();
        if (text[i] === ',') i++;
        else if (text[i] !== (table ? '}' : ']')) fail(table ? 'a table' : 'an array');
      }
    }
    const m = text.slice(i).match(/^(true|false|[-+]?\d[\d_.eE+-]*)/);
    if (!m) fail('a value');
    i += m[0].length;
    return m[0] === 'true' ? true : m[0] === 'false' ? false : Number(m[0].replaceAll('_', ''));
  };
  const key = () => { skip(); if (text[i] === '"' || text[i] === "'") return value(); const m = text.slice(i).match(/^[A-Za-z0-9_-]+/); if (!m) fail('a key'); i += m[0].length; return m[0]; };
  return value();
}

// A git source as uv's receipt writes it (the repository address, ?rev=, ?tag= or ?branch=, ?subdirectory=,
// and a full commit after #) in the spelling uv tool install --from takes: git+<address>@<ref>, with
// #subdirectory=<folder>. A full commit is preferred to the reference it came from.
function gitFrom(git) {
  const hash = git.indexOf('#');
  const commit = hash >= 0 && /^[0-9a-f]{40}$/.test(git.slice(hash + 1)) ? git.slice(hash + 1) : null;
  const bare = hash >= 0 ? git.slice(0, hash) : git;
  const q = bare.indexOf('?');
  const query = new URLSearchParams(q >= 0 ? bare.slice(q + 1) : '');
  const address = q >= 0 ? bare.slice(0, q) : bare;
  const ref = commit ?? query.get('rev') ?? query.get('tag') ?? query.get('branch');
  const sub = query.get('subdirectory');
  return (address.startsWith('git+') ? '' : 'git+') + address + (ref ? '@' + ref : '') + (sub ? '#subdirectory=' + sub : '');
}

// Where a tool came from by its receipt: { from } for a git or URL source, { local } for a path on this
// machine, neither for an index such as PyPI, each with the extras that requirement names (uvExtras). The
// requirement that names the tool is the one it came from; the rest are what --with added, never saved.
function uvSource(text, name) {
  const requirements = uvRequirements(text);
  const own = Array.isArray(requirements) ? requirements.find((r) => r && typeof r === 'object' && pep503(r.name) === pep503(name)) : null;
  if (!own) throw new Error('no requirement there names ' + name);
  const extras = uvExtras(Array.isArray(own.extras) ? own.extras.filter((e) => typeof e === 'string') : []);
  if (typeof own.git === 'string') return { from: gitFrom(own.git), extras };
  if (typeof own.url === 'string') return { from: own.url + (own.subdirectory ? '#subdirectory=' + own.subdirectory : ''), extras };
  const local = own.path ?? own.directory ?? own.editable ?? own.virtual;
  return typeof local === 'string' ? { local, extras } : { extras };
}

// What save keeps of each uv tool: '<name> python=X.Y' as uv tool list --show-python reports it, with
// from=<source> before the Python when the tool's receipt in the folder uv tool dir names holds a git or URL
// source, and the extras that receipt's own requirement names in brackets after the name,
// '<name>[a,b] from=<source> python=X.Y'. A tool from an index with no extras keeps that spelling, so an
// unchanged machine saves an unchanged profile, and so does one whose receipt cannot be read; one whose
// receipt names a path only this machine has keeps its extras without its source. notes says which, and
// save prints them.
async function uvToolsWithSources(ctx) {
  const listed = await uvToolList(ctx);
  if (!listed.ok) return listed;
  const r = await runManagedCommand(ctx, ['uv', 'tool', 'dir'], { fresh: true, timeoutMs: 60_000 });
  const dir = r.status === 'satisfied' ? lines(r.text)[0] : null;
  if (!dir || !path.isAbsolute(dir)) return { ...listed, notes: [(r.reason ?? 'uv tool dir named no folder') + '; each uv tool is saved by name and Python, without the source it was installed from'] };
  const notes = [];
  const have = listed.have.map((entry) => {
    const [name, ...rest] = entry.split(' ');
    const file = path.join(dir, name, 'uv-receipt.toml');
    let source;
    try { source = uvSource(readFileSync(file, 'utf8'), name); }
    catch (e) { notes.push(name + ' is saved without the source it was installed from: ' + file + ' cannot be read (' + (e.code ?? e.message) + ')'); return entry; }
    if (source.local) notes.push(name + ' is saved without its source: it was installed from ' + source.local + ', a path on this machine');
    return [uvFirst(name, source.extras), ...(source.from ? ['from=' + source.from] : []), ...rest].join(' ');
  });
  return { ok: true, have, notes };
}

// The argv that installs a packageLists.uvTools item (entry.archive: the file --tool-archive brought for it,
// placed by src/tool-archive.mjs). An item without extras, given no file or a single wheel, keeps the argv
// it had before extras were saved.
function uvInstall(p, e) {
  const { name, extras, rest } = uvItem(p);
  const py = rest.find((x) => x.startsWith('python='))?.slice(7);
  const python = py ? ['--python', py] : [];
  const spec = uvFirst(name, extras);
  if (e?.archive?.wheels) return ['uv', 'tool', 'install', '--no-index', '--find-links', e.archive.path, spec, ...python];
  const from = e?.archive ? (extras.length ? pathToFileURL(e.archive.path).href : e.archive.path) : rest.find((x) => x.startsWith('from='))?.slice(5);
  if (!from) return ['uv', 'tool', 'install', spec, ...python];
  return ['uv', 'tool', 'install', '--from', extras.length ? spec + ' @ ' + from : from, name, ...python];
}

// --- rustup components -------------------------------------------------------------------------

const rustupToolchainNames = fromCommand(['rustup', 'toolchain', 'list'], (t) => lines(t).filter((l) => !/^no installed toolchains/i.test(l)).map((l) => l.split(' ')[0]));
// rustup names a toolchain <channel>[-<date>]-<host>, and its components carry that host in their names.
const rustupHost = (toolchain) => /^(?:stable|beta|nightly|\d+\.\d+(?:\.\d+)?(?:-beta(?:\.\d+)?)?)(?:-\d{4}-\d{2}-\d{2})?-(.+)$/.exec(toolchain)?.[1] ?? null;

// Every component of every toolchain rustup lists, as '<toolchain> <component>'. It reads everything installed, as
// the toolchain list does, and not only declared items: a toolchain's components are this machine's own inventory,
// put there by rustup component add or by the rustup profile the toolchain was installed with, so the machine a save
// runs on is their source as it is for every package list, and a load adds whatever a machine whose rustup profile
// installs fewer lacks; the ones a toolchain install brings read as there once it ran. rustup lists a component with
// the target it is built for (rust-analyzer-x86_64-pc-windows-msvc); the toolchain's own host is cut, so the item
// names the component as rustup component add takes it, and a cross target's (rust-std-wasm32-unknown-unknown) keeps
// its target. A toolchain rustup toolchain link added (a local build) has no components and is passed over.
async function readRustupComponents(ctx) {
  const toolchains = await rustupToolchainNames(ctx);
  if (!toolchains.ok) return toolchains;
  const have = [];
  for (const t of toolchains.have) {
    const r = await runManagedCommand(ctx, ['rustup', 'component', 'list', '--installed', '--toolchain', t], { fresh: true, timeoutMs: 120_000 });
    if (r.missing) return { ok: false, missing: true, reason: 'rustup is not on PATH' };
    if (r.status !== 'satisfied') {
      if (/does not support components/.test(r.err + r.text)) continue;
      return { ok: false, reason: r.reason };
    }
    const host = rustupHost(t);
    for (const c of lines(r.text)) have.push(t + ' ' + (host && c.endsWith('-' + host) ? c.slice(0, -host.length - 1) : c));
  }
  return { ok: true, have };
}
const rustupComponentAdd = (p) => { const [toolchain, component] = p.split(' '); return ['rustup', 'component', 'add', '--toolchain', toolchain, component]; };

// --- go-installed tools ---------------------------------------------------------------------------

// The folder go install writes into: GOBIN, else the bin folder of GOPATH's first entry. go env prints one value per
// line and an empty line for one that is unset.
async function goBin(ctx) {
  const r = await runManagedCommand(ctx, ['go', 'env', 'GOBIN', 'GOPATH'], { fresh: true, timeoutMs: 60_000 });
  if (r.missing) return { ok: false, missing: true, reason: 'go is not on PATH' };
  if (r.status !== 'satisfied') return { ok: false, reason: r.reason };
  const [gobin = '', gopath = ''] = String(r.text).split(/\r?\n/).map((l) => l.trim());
  const first = gopath.split(ctx.platform === 'win32' ? ';' : ':').find(Boolean);
  const dir = gobin || (first ? path.join(first, 'bin') : '');
  return dir ? { ok: true, dir } : { ok: false, reason: 'go env names neither GOBIN nor GOPATH' };
}

// Every binary in that folder, as '<package path>@<module version>', which go install takes back. It reads everything
// installed, as uv tool list does for uv, and not only declared items: go install writes only into this folder and go
// version -m reports only the Go binaries in it, so the folder is this machine's inventory of go-installed tools and a
// save keeps it as it keeps every package list. The package path is the main package's (path), since a module's own
// path names a folder with no command in it when the command sits below it (golangci-lint's is .../cmd/golangci-lint);
// the version is its module's (mod). A binary built from a local checkout reports (devel), a version go install cannot
// fetch, and is left out with a note.
async function readGoTools(ctx) {
  const bin = await goBin(ctx);
  if (!bin.ok) return bin;
  if (!existsSync(bin.dir)) return { ok: true, have: [] };
  const r = await runManagedCommand(ctx, ['go', 'version', '-m', bin.dir], { fresh: true, timeoutMs: 120_000 });
  if (r.status !== 'satisfied') return { ok: false, reason: r.reason };
  const have = [];
  const notes = [];
  for (const block of String(r.text).split(/\r?\n(?=\S)/)) {
    const file = /^(.*): go\S+/.exec(block)?.[1];
    const pkg = /^\tpath\t(\S+)/m.exec(block)?.[1];
    const version = /^\tmod\t\S+\t(\S+)/m.exec(block)?.[1];
    if (!file || !pkg) continue;
    if (!version || version === '(devel)') notes.push(path.basename(file) + ' is left out: it was built from a local checkout (' + pkg + ' at ' + (version ?? 'no version') + '), which go install cannot fetch');
    else have.push(pkg + '@' + version);
  }
  return { ok: true, have, notes };
}

const PACKAGE_LISTS = {
  // A uv tool runs in an environment of one Python; it is saved as '<name> python=<major.minor>' from uv tool
  // list --show-python and installed on that Python, since another one may have no wheel for its native
  // dependencies (measured 2026-11-06 on the clean guest: graphifyy and rembg failed building tree-sitter and
  // scikit-image without C++ tools). An entry saved before that, the name alone, is the tool by name.
  // A tool installed from a git or URL source is saved as '<name> from=<source> python=<major.minor>' and
  // installed with uv tool install --from <source>, since its name alone installs whatever PyPI holds
  // under that name; given a wheel (--tool-archive uv:<name>=<wheel>, entry.archive) it installs from that
  // file instead. A tool installed with extras is saved as '<name>[a,b] ...' and installed with them: from an
  // index as uv tool install <name>[a,b], from a source or a wheel through the PEP 508 direct reference
  // --from '<name>[a,b] @ <source or the wheel's file URL>' <name>. Given a wheelhouse (entry.archive.wheels,
  // the folder it was unpacked into) it installs <name>[a,b] with --no-index --find-links <folder>, so uv
  // asks no index. A tool still counts as there by its name, whatever extras it was installed with.
  uvTools: { exe: 'uv', name: (x) => uvItem(x).name, read: uvToolList, saveRead: uvToolsWithSources, install: uvInstall },
  rustupToolchains: { exe: 'rustup', read: fromCommand(['rustup', 'toolchain', 'list'], (t) => lines(t).map((l) => l.split(' ')[0])), install: (p) => ['rustup', 'toolchain', 'install', p] },
  // '<toolchain> <component>' (readRustupComponents); a component waits for its toolchain's install in the same load.
  rustupComponents: { exe: 'rustup', read: readRustupComponents, install: rustupComponentAdd, after: (p) => ['packageLists.rustupToolchains:' + p.split(' ')[0]] },
  // '<package path>@<module version>' (readGoTools), installed at that version, so one at another version is reinstalled.
  goTools: { exe: 'go', read: readGoTools, install: (p) => ['go', 'install', p] },
  chocoPackages: { exe: 'choco', read: fromCommand(['choco', 'list', '--limit-output'], (t) => lines(t).map((l) => l.split('|')[0]).filter((n) => n !== 'chocolatey')), install: (p) => ['choco', 'install', '-y', p] },
  dotnetTools: { exe: 'dotnet', read: fromCommand(['dotnet', 'tool', 'list', '-g'], (t) => lines(t).slice(2).map((l) => l.split(/\s+/)[0])), install: (p) => ['dotnet', 'tool', 'install', '-g', p] },
  bunGlobals: { exe: 'bun', read: fromCommand(['bun', 'pm', 'ls', '-g'], (t) => lines(t).map((l) => l.match(/^[^\w@]+\s(@?[^@\s]+)@\S+$/)?.[1]).filter(Boolean)), install: (p) => ['bun', 'add', '-g', p] },
  pnpmGlobals: { exe: 'pnpm', env: pnpmEnv, read: fromCommand(['pnpm', 'ls', '-g', '--depth=0', '--json'], (t) => [].concat(JSON.parse(t)).flatMap((x) => Object.keys(x?.dependencies ?? {})), { env: pnpmEnv }), install: (p) => ['pnpm', 'add', '-g', p] },
  // An editor-sized package outlasts the 15 minutes other managers get: measured 2026-11-06 on the
  // clean Windows guest, winget took 36 minutes for Unity.Unity.6000 (22 to download 3.85 GB, 14 for
  // its silent installer to write 16 GB), all of it progress, so winget gets 90. An install that
  // finds the package already there and nothing newer exits 0x8A15002B (UPDATE_NOT_APPLICABLE). One
  // whose download does not match its own manifest's hash exits 0x8A150011 (INSTALLER_HASH_MISMATCH),
  // a defect of that manifest in winget-pkgs that an admin run may not override (measured 2026-11-06:
  // Bandisoft.Bandizip on the clean guest).
  wingetPackages: { exe: 'winget', read: readWinget, confirm: wingetHas, okExits: [0x8a15002b], gapExits: { [0x8a150011]: (e) => 'upstream-manifest: the winget-pkgs manifest of ' + e.item + ' names an installer hash its download does not match; it installs once that manifest is fixed upstream' }, timeoutMs: 90 * 60_000, install: (p) => { const [source, id] = wingetId(p); return ['winget', 'install', '--id', id, '--exact', '--source', source, '--accept-package-agreements', '--accept-source-agreements', '--disable-interactivity']; } },
  condaEnvs: { exe: 'conda', read: fromCommand(['conda', 'env', 'list', '--json'], (t) => Object.entries(JSON.parse(t).envs_details ?? {}).filter(([, v]) => !v.base).map(([p, v]) => v.name || path.basename(p))), install: null },
};

const { spec: keepRunning, checkKeepRunning } = createKeepRunningList({ exec: runManagedCommand, locate: locateManagedCommand, item });
export { checkKeepRunning };

// --- Codex plugins from a marketplace the profile names -------------------------------------------

// A failed account lookup can still exit zero with a valid local listing (HOOK-CASES, CASE-44).
// Never treat an unreadable catalog as an authoritative empty inventory, even on save.
const codexSignedIn = (ctx) => existsSync(path.join((ctx.env ?? process.env).CODEX_HOME ?? path.join(ctx.home, '.codex'), 'auth.json'));
const codexInstalled = (remote) => async (ctx) => {
  const r = await runManagedCommand(ctx, ['codex', 'plugin', 'list', '--json'], { fresh: true });
  if (r.missing) return { ok: false, missing: true, reason: r.reason };
  const unread = (reason) => ({ ok: false, reason: reason + ', check codex plugin list --json and retry' });
  if (/invalid (?:local )?catalog snapshot/i.test(r.err ?? '')) return unread('Codex reported an invalid catalog snapshot');
  if (r.status !== 'satisfied') return unread('Codex plugin listing failed');
  if (remote && /failed to list remote marketplace plugins/i.test(r.err)) return unread('Codex could not list remote plugins');
  let installed;
  try { installed = JSON.parse(r.text)?.installed; } catch { return unread('Codex returned invalid JSON'); }
  if (!Array.isArray(installed) || installed.some((x) => typeof x?.installed !== 'boolean' || typeof x.pluginId !== 'string' || !x.pluginId)) return unread('Codex returned an incomplete plugin list');
  return { ok: true, have: installed.filter((x) => x.installed).map((x) => x.pluginId), installed };
};
const remoteInstalled = codexInstalled(true);
const localInstalled = codexInstalled(false);
const CODEXCLAW = 'codexclaw@codexclaw';
const CODEXCLAW_SOURCE = 'https://github.com/lidge-jun/codexclaw';

async function readMarketplacePlugins(ctx, _profile, entries) {
  const result = await localInstalled(ctx);
  if (!result.ok || !entries.some((e) => e.item === CODEXCLAW) || !result.have.includes(CODEXCLAW)) return result;
  const review = (reason) => ({ ...result, clawProblem: {
    status: 'needs-consent', code: 'person-step',
    reason: 'CodexClaw ' + reason + '. Check the plugin and its MCP settings in Codex, restart Codex and review the hook prompts.',
  } });
  if (!result.installed.some((p) => p.pluginId === CODEXCLAW && p.installed && p.enabled === true)) return review('is installed but Codex does not report it enabled');
  const mcp = await runManagedCommand(ctx, ['codex', 'mcp', 'list', '--json'], { fresh: true });
  if (mcp.status !== 'satisfied') return review('MCP registration could not be read with codex mcp list --json');
  let servers;
  try { servers = JSON.parse(mcp.text); } catch { return review('MCP listing returned invalid JSON'); }
  if (!Array.isArray(servers) || !servers.some((s) => s?.name === 'codexclaw' && s.enabled === true)) return review('MCP server is absent or disabled');
  return result;
}

// The marketplaces Codex has added: the [marketplaces.<name>] tables of its config.toml, the configured marketplace
// sources codex plugin marketplace add writes to (and the lazycodex adapter reads its pin from).
function codexMarketplaces(ctx) {
  const file = path.join((ctx.env ?? process.env).CODEX_HOME ?? path.join(ctx.home, '.codex'), 'config.toml');
  let text = '';
  try { text = readFileSync(file, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  return [...text.matchAll(/^\[marketplaces\."?([^"\]]+)"?\]/gm)].map((m) => m[1]);
}

// A source codex plugin marketplace add takes: a local path, owner/repo or a Git URL, each holding a slash. The
// profile's other values for a marketplace (bundled, builtin-remote) name one Codex provides itself, with no address.
const marketplaceAddress = (value) => (typeof value === 'string' && /[\\/]/.test(value) ? value : null);

// A skill package is added by the skills CLI with skillInstall's arguments; one given its archive
// (--tool-archive skills:<source>=<file>, entry.archive) is installed from that file instead, with no npx
// and no request (src/skill-archive.mjs).
const skillsCli = manager('skills', (e) => e.argv, { owner: 'node', resource: (id) => 'config:skills/' + sourceKey(id) });
async function addSkillPackage(ctx, entry) {
  if (!entry.archive) return skillsCli.apply(ctx, entry);
  const { installSkillArchive } = await import('../skill-archive.mjs');
  return installSkillArchive(ctx, entry);
}

// The gpg git signs with on Windows, with its folder on PATH, since commit.gpgsign fails every commit
// while gpg cannot be started (bootstrap.ps1 step 4). The profile declares a path of the machine it was
// saved on, so each machine uses that path only when it is there and otherwise its own gpg.
const declaredGpg = (p, ctx) => (ctx.platform === 'win32' && !ctx.runner ? p.git?.gpgProgram?.windows ?? null : null);
const gpgHere = async (ctx, configured) => gpgProgram({ configured, platform: ctx.platform, env: await managedEnv(ctx, {}, true) });
const gpgEntries = (gpg) => [item('git', 'gpg.program=' + gpg, { gpg }), item('git', 'PATH ' + path.win32.dirname(gpg.replaceAll('/', '\\')), { gpg, dir: true })];

export const LISTS = [
  {
    key: 'env',
    note: (ctx) => (ctx.platform === 'win32' ? null : 'not restored on ' + ctx.platform + ': a POSIX shell reads variables from its own startup files, and agenv writes only PATH there'),
    items: (p, ctx) => (ctx.platform !== 'win32' ? [] : Object.keys(p.env ?? {}).filter((n) => !/_POSIX$/.test(n)).map((n) => item('env', n, { value: expandTokens(p.env[n], { home: ctx.home, cliProxyApiHome: ctx.cliProxyApiHome, windows: true }) }))),
    read: async (ctx, p) => ({ ok: true, values: await userEnvGet(ctx, Object.keys(p.env ?? {}).filter((n) => !/_POSIX$/.test(n))) }),
    present: (e, r) => r.values[e.item] === e.value,
    operation: 'configure', resource: (id) => 'config:env/' + id, permissions: ['write-home'],
    async apply(ctx, e) { await userEnvSet(ctx, e.item, e.value); return { status: 'satisfied' }; },
  },
  {
    key: 'pathEntries',
    items: (p, ctx) => (p.pathEntries ?? []).map((e) => { const dir = expandTokens(e, { home: ctx.home, cliProxyApiHome: ctx.cliProxyApiHome, windows: ctx.platform === 'win32' }); return item('pathEntries', dir); }),
    read: async (ctx, p) => {
      const dirs = (p.pathEntries ?? []).map((e) => expandTokens(e, { home: ctx.home, cliProxyApiHome: ctx.cliProxyApiHome, windows: ctx.platform === 'win32' }));
      const on = {};
      for (const d of dirs) on[d] = await onUserPath(ctx, d);
      return { ok: true, values: on };
    },
    present: (e, r) => r.values[e.item] === true,
    operation: 'configure', resource: (id) => 'path:user/' + id, permissions: ['path'],
    async apply(ctx, e) { await runSteps([{ pathAdd: e.item }], ctx); return { status: 'satisfied' }; },
  },
  {
    key: 'git',
    owner: 'git',
    // git.config pairs, and on Windows the declared gpg with its folder (gpgEntries).
    items: (p, ctx) => {
      const config = Object.entries(p.git?.config ?? {}).filter(([key]) => !ctx.runner || !gitSigning.test(key));
      const checkout = (name) => checkoutOf(name, { skillLinks: p.skillLinks, home: ctx.home, env: ctx.env }).replaceAll('\\', '/');
      const out = config.map(([k, v]) => {
        try { return item('git', k + '=' + v, { name: k, value: expandCheckouts(v, checkout) }); } catch (e) { return item('git', k + '=' + v, { block: { status: 'failed', code: 'checkout-missing', reason: k + ': ' + e.message } }); }
      });
      const gpg = declaredGpg(p, ctx);
      return gpg ? [...out, ...gpgEntries(gpg)] : out;
    },
    // The plan names the gpg this machine has. One that is nowhere yet arrives with Git for Windows from
    // the winget list of the same load (agenv's own git is MinGit, which ships none), so both entries wait
    // for it and apply looks again; without that entry the reason is the plan's.
    refine: async (ctx, p, listed) => {
      const gpg = declaredGpg(p, ctx);
      if (!listed.some((e) => e.gpg)) return listed;
      const found = await gpgHere(ctx, gpg);
      if (found === gpg) return listed;
      if (found) return listed.map((e) => (e.gpg ? { ...e, ...gpgEntries(found.replaceAll('\\', '/'))[e.dir ? 1 : 0] } : e));
      const gitForWindows = (p.packageLists?.wingetPackages ?? []).find((x) => /^(winget:)?Git\.Git$/i.test(x));
      if (gitForWindows) return listed.map((e) => (e.gpg ? { ...e, after: ['packageLists.wingetPackages:' + gitForWindows] } : e));
      const block = { status: 'unsupported', code: 'missing-manager', reason: gpg + ' is not on this machine, and ' + NO_GPG + '; install Git for Windows or GnuPG and load again' };
      return [...listed.filter((e) => !e.gpg), { ...listed.find((e) => e.gpg), block }];
    },
    entryFor: (ctx, p, id) => {
      const [, kind, at] = (declaredGpg(p, ctx) && id.match(/^(gpg\.program=|PATH )(.+)$/)) || [];
      if (!kind) return null;
      // Spelled as refine spells it, since the approval covers the entry's path to the letter.
      const file = expandTokens(at, { home: ctx.home, windows: true }).replaceAll('\\', '/');
      return kind === 'PATH ' ? gpgEntries(file + '/gpg.exe')[1] : gpgEntries(file)[0];
    },
    read: async (ctx, p) => {
      const r = await runManagedCommand(ctx, ['git', 'config', '--global', '-z', '--get-regexp', '.'], { fresh: true });
      if (r.missing) return { ok: false, missing: true, reason: 'git is not on PATH' };
      // Without a global file or a value in it git exits 1 in silence; a file it cannot open or parse is
      // named on stderr, with exit 1 or 128 (git 2.56).
      if (r.status !== 'satisfied' && !(r.exit === 1 && !r.err.trim())) return { ok: false, reason: r.reason };
      const values = {};
      for (const l of r.text.split('\0').filter(Boolean)) { const at = l.indexOf('\n'); values[norm(at < 0 ? l : l.slice(0, at))] = at < 0 ? 'true' : l.slice(at + 1); }
      const gpg = declaredGpg(p, ctx) && (await gpgHere(ctx, declaredGpg(p, ctx)));
      const dirOn = gpg ? await onUserPath(ctx, path.win32.dirname(gpg.replaceAll('/', '\\'))) : false;
      return { ok: true, values, gpg, dirOn };
    },
    present: (e, r) => (e.dir ? r.dirOn : e.gpg ? Boolean(r.gpg) && winKey(r.values['gpg.program'] ?? '') === winKey(r.gpg) : r.values[norm(e.name)] === e.value),
    operation: 'configure', resource: (id) => (id.startsWith('PATH ') ? 'path:user/' + id.slice(5) : 'config:git/' + id.split('=')[0]), permissions: ['write-home'],
    async apply(ctx, e) {
      const gpg = e.gpg ? await gpgHere(ctx, e.gpg) : null;
      if (e.gpg && !gpg) return { status: 'failed', reason: e.gpg + ' is not on this machine, and ' + NO_GPG };
      if (e.dir) { await runSteps([{ pathAdd: path.win32.dirname(gpg.replaceAll('/', '\\')) }], ctx); return { status: 'satisfied' }; }
      if (gpg) return runManagedCommand(ctx, ['git', 'config', '--global', 'gpg.program', gpg.replaceAll('\\', '/')], { fresh: true });
      return runManagedCommand(ctx, ['git', 'config', '--global', e.name, e.value], { fresh: true });
    },
  },
  {
    key: 'npmGlobals',
    owner: 'node',
    // Only the declared packages are tracked; one installed by hand joins the manifest on purpose,
    // and a package a selected tool installs is pinned there instead.
    // Installed into agenv's own node, each item holds that node's folder, so the digest binds where it goes.
    items: (p, ctx) => (p.npmGlobals ?? []).filter((s) => !ctx.ownedPackages?.has(npmName(s))).map((s) => item('npmGlobals', s, { name: npmName(s), version: npmVersion(s), ...(ctx.ownNpm ? { inputs: { own: ctx.ownNpm.root } } : {}) })),
    skipped: (p, ctx) => (p.npmGlobals ?? []).filter((s) => ctx.ownedPackages?.has(npmName(s))).map((s) => s + ' is pinned by the ' + ctx.ownedPackages.get(npmName(s)) + ' tool'),
    read: (ctx, p) => (ctx.ownNpm ? ownGlobalsRead(ctx) : globalsRead(ctx, p)),
    present: (e, r) => r.have.includes(e.item),
    operation: 'install', resource: (id) => 'package:npm/' + npmName(id), permissions: ['network', 'write-home'],
    // Two declared packages can ship one command name (basedpyright and pyright both install a
    // pyright shim), and npm refuses the second either way round, so the source machine holds both
    // only through a forced install. The second is forced only when the shim npm names belongs to
    // another package this profile declares; any other existing file still stops the install.
    async apply(ctx, e) {
      const npm = (args) => (ctx.ownNpm ? ownNpm(ctx, args) : runManagedCommand(ctx, ['npm', ...args], { fresh: true, timeoutMs: 900_000 }));
      const version = (await npm(['--version'])).text;
      const policy = e.name === 'show-me-the-env' && Number(version.split('.')[0]) >= 12
        ? await npm(['config', 'get', '--global', 'allow-scripts']) : null;
      const flags = npmScriptFlags(version, ownPackageTrust(e.item, policy?.status === 'satisfied' ? policy.text : undefined));
      const spec = ctx.ownNpm ? [...flags, e.item] : [e.item, ...flags];
      const r = await npm(['install', '-g', ...spec]);
      const file = r.status === 'satisfied' ? null : (r.err + r.text).match(/File exists: (.+?)\r?\n/)?.[1]?.trim();
      if (!file || !existsSync(file)) return r;
      const declared = (e.profile.npmGlobals ?? []).map(npmName).filter((n) => n !== e.name);
      const shim = readFileSync(file, 'utf8');
      const owner = declared.find((n) => new RegExp('node_modules[\\\\/]' + n.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&') + '[\\\\/]').test(shim));
      if (!owner) return r;
      const forced = await npm(['install', '-g', '--force', ...spec]);
      return forced.status === 'satisfied' ? forced : { ...forced, reason: forced.reason + ' (forced past the ' + path.basename(file) + ' shim ' + owner + ' installed)' };
    },
    // A package a pinned tool installs keeps its version in that pin alone, so save drops it here.
    save: (ctx, { declared, have }) => declared.filter((s) => !ctx.ownedPackages?.has(npmName(s))).map((s) => have.find((h) => npmName(h) === npmName(s))).filter(Boolean),
  },
  {
    key: 'claudePlugins.marketplaces',
    owner: 'claude-code',
    items: (p) => Object.entries(p.claudePlugins?.marketplaces ?? {}).map(([n, spec]) => item('claudePlugins.marketplaces', n, { spec: String(spec).replace(/^(github|git):/, '') })),
    read: fromCommand(['claude', 'plugin', 'marketplace', 'list', '--json'], (t) => JSON.parse(t).map((m) => m.name)),
    present: (e, r) => r.have.includes(e.item),
    ...manager('claude-marketplace', (e) => ['claude', 'plugin', 'marketplace', 'add', e.spec], { owner: 'claude-code', resource: (id) => 'config:claude-marketplace/' + id }),
  },
  {
    key: 'claudePlugins.enabled',
    owner: 'claude-code',
    // A @builtin plugin ships inside Claude Code, which claude plugin list does not print; its on
    // or off state returns with settings.json.
    items: (p) => (p.claudePlugins?.enabled ?? []).filter((id) => !id.endsWith('@builtin')).map((id) => item('claudePlugins.enabled', id, { after: ['claudePlugins.marketplaces:' + id.split('@')[1]] })),
    skipped: (p) => (p.claudePlugins?.enabled ?? []).filter((id) => id.endsWith('@builtin')).map((id) => id + ' ships with Claude Code'),
    // A plugin from a marketplace settings.json names on a private GitHub repository installs only
    // once this machine can clone it, which needs the person's GitHub sign-in (measured 2026-11-06
    // on the clean guest: a private plugin failed as not found in its marketplace, whose repository
    // answers 404 without one).
    async refine(ctx, p, entries) {
      const settings = ctx.dataRoot ? path.join(ctx.dataRoot, 'configs', 'claude', 'settings.json') : null;
      if (!settings || !existsSync(settings)) return entries;
      const known = readJson(settings).extraKnownMarketplaces ?? {};
      const privateRepo = new Map();
      for (const [name, m] of Object.entries(known)) {
        if (p.claudePlugins?.marketplaces?.[name] || m?.source?.source !== 'github' || !m.source.repo) continue;
        const r = await (ctx.fetch ?? fetch)('https://github.com/' + m.source.repo, { method: 'HEAD', redirect: 'manual' }).catch(() => null);
        if (r?.status === 404) privateRepo.set(name, m.source.repo);
      }
      return entries.map((e) => { const repo = privateRepo.get(e.item.split('@')[1]); return repo ? { ...e, person: 'sign in to GitHub on this machine (gh auth login, then gh auth setup-git) so Claude Code can clone the private marketplace ' + repo + ', then load again to install ' + e.item } : e; });
    },
    read: fromCommand(['claude', 'plugin', 'list', '--json'], (t) => JSON.parse(t).map((x) => x.id)),
    present: (e, r) => r.have.includes(e.item),
    ...manager('claude-plugin', (e) => ['claude', 'plugin', 'install', e.item], { owner: 'claude-code', resource: (id) => 'config:claude-plugin/' + id }),
    // The plugins settings.json turns on, as snapshot.ps1 read them.
    saveReads: false,
    save: (ctx, { file }) => { const s = file('configs/claude/settings.json'); return s === null ? null : Object.entries(JSON.parse(s).enabledPlugins ?? {}).filter(([, on]) => on).map(([id]) => id); },
  },
  {
    key: 'codexPlugins.enabled',
    // They return with config.toml, which load writes as a file.
    items: () => [],
    save: (ctx, { file }) => { const s = file('configs/codex/config.toml'); return s === null ? null : [...s.matchAll(/^\[plugins\."([^"]+)"\]/gm)].map((m) => m[1]); },
  },
  {
    key: 'codexPlugins.remote',
    owner: 'codex',
    // Kept per ChatGPT account on OpenAI's side, so the signed-in account gains whichever it lacks.
    // The catalog answers only a Codex signed in with ChatGPT, and a sign-in is a person's step that
    // agenv never copies between machines, so before it each plugin waits for that person.
    items: (p, ctx) => {
      const signedIn = codexSignedIn(ctx);
      return (p.codexPlugins?.remote ?? []).map((id) => item('codexPlugins.remote', id, signedIn ? {} : { person: 'sign in to Codex with ChatGPT (codex login), then load again to add ' + id }));
    },
    read: remoteInstalled,
    present: (e, r) => r.have.includes(e.item),
    ...manager('codex-plugin', (e) => ['codex', 'plugin', 'add', e.item], { owner: 'codex', resource: (id) => 'config:codex-plugin/' + id }),
    save: (ctx, { have }) => {
      const ids = have.filter((id) => id.endsWith('@openai-curated-remote'));
      if (!ids.length && !codexSignedIn(ctx)) throw new Error('sign in with codex login before saving remote plugins');
      return ids;
    },
  },
  {
    key: 'codexPlugins.marketplace',
    owner: 'codex',
    // A plugin from a Git or local marketplace, each <plugin>@<marketplace> resolved against the address
    // codexPlugins.marketplaces gives that marketplace. It puts a plugin on a machine that takes no config.toml,
    // such as one a scope loads without that file, where codexPlugins.enabled never arrives. A person adds each
    // item and save leaves the list as written. Only an explicit CodexClaw scope can request this change
    // on a runner, where the rest of the Codex configuration belongs to that machine.
    items: (p, ctx) => (p.codexPlugins?.marketplace ?? []).filter((id) =>
      !ctx.runner || (id === CODEXCLAW && ctx.scopedPlugins?.has(id))).map((id) => {
      const marketplace = id.slice(id.indexOf('@') + 1);
      const source = p.codexPlugins?.marketplaces?.[marketplace];
      const address = marketplaceAddress(source ?? (id === CODEXCLAW ? CODEXCLAW_SOURCE : undefined));
      if (!address) return item('codexPlugins.marketplace', id, { person: 'the profile gives no address for the marketplace ' + marketplace + ' in codexPlugins.marketplaces, as a local path, owner/repo or Git URL that codex plugin marketplace add takes; give it one there and load again, or run codex plugin add ' + id });
      return item('codexPlugins.marketplace', id, { marketplace, address, inputs: { marketplace, address } });
    }),
    read: readMarketplacePlugins,
    present: (e, r) => r.have.includes(e.item) && !(e.item === CODEXCLAW && r.clawProblem),
    problem: (e, r) => e.item === CODEXCLAW ? r.clawProblem : null,
    operation: 'configure', resource: (id) => 'config:codex-plugin/' + id,
    // Two codex steps, each given the 15 minutes manager() gives one.
    timeoutMs: 2 * 900_000,
    async apply(ctx, e) {
      if (!codexMarketplaces(ctx).includes(e.marketplace)) {
        const added = await runManagedCommand(ctx, ['codex', 'plugin', 'marketplace', 'add', e.address], { fresh: true, timeoutMs: 900_000 });
        if (added.status !== 'satisfied') return added;
      }
      return runManagedCommand(ctx, ['codex', 'plugin', 'add', e.item], { fresh: true, timeoutMs: 900_000 });
    },
  },
  {
    key: 'skillPackages',
    owner: 'node',
    // A source the skills lock records is kept; moving it to a newer version is skillInstall.update.
    items: (p) => (p.skillPackages ?? []).map((s) => item('skillPackages', s.source, { argv: skillArgv(p, s.source) })),
    read: async (ctx) => {
      const lock = path.join(ctx.home, '.agents', '.skill-lock.json');
      if (!existsSync(lock)) return { ok: true, have: [] };
      return { ok: true, have: Object.values(readJson(lock).skills ?? {}).map((s) => sourceKey(s.sourceUrl ?? '')) };
    },
    present: (e, r) => r.have.includes(sourceKey(e.item)),
    ...skillsCli,
    apply: addSkillPackage,
  },
  createSkillRepositoriesList({ item, discovered, linkSkills }),
  {
    key: 'skillLinks',
    // Each source's skills junctioned into the agent skill roots by the same script the hidden
    // agenv-skill-links task runs; its audit says how many links are missing. With skillLinks.discover
    // the sources are the ones scripts/skill-sources.mjs finds, and a skill name two of them ship is
    // linked by neither; a profile that lists its sources keeps its list.
    items: (p, ctx) => {
      if (p.skillLinks?.discover) return discovered(p, ctx).linked.flatMap((l) => l.sources.map((s) => item('skillLinks', s)));
      return (p.skillLinks?.sources ?? []).map((s) => { const dir = expandTokens(s, { home: ctx.home, cliProxyApiHome: ctx.cliProxyApiHome, windows: ctx.platform === 'win32' }); return item('skillLinks', dir, existsSync(dir) ? {} : { block: { status: 'unsupported', code: 'checkout-missing', reason: dir + ' is not here; clone that checkout and load again' } }); });
    },
    // What discovery could not link is shown beside the list's counts.
    note: (ctx, p) => {
      const alerts = p?.skillLinks?.discover ? discovered(p, ctx).alerts : [];
      return alerts.length ? alerts.length + ' discovery alert' + (alerts.length === 1 ? '' : 's') + ': ' + alerts.map((a) => a.message).join('; ') : null;
    },
    // A root this machine does not have is another machine's; a repository or a root that would not answer may hold skills.
    unread: (ctx, p) => (p.skillLinks?.discover ? discovered(p, ctx).alerts : []).filter((a) => a.kind === 'github' || (a.kind === 'root' && a.code !== 'ENOENT')).map((a) => a.message),
    read: async (ctx, p) => {
      const values = {};
      for (const e of LISTS.find((l) => l.key === 'skillLinks').items(p, ctx).filter((x) => !x.block)) {
        const r = await linkSkills(ctx, e.item, false, unlinked(p, ctx));
        if (r.missing) return { ok: false, missing: true, reason: 'node is not on PATH' };
        if (r.status === 'satisfied') values[e.item] = Number(r.text.match(/(\d+) repairs/)?.[1] ?? NaN);
        else if (r.err?.startsWith('Skill link conflict: ')) {
          // Keep the affected paths within the plan's 1024-character reason.
          const reason = r.err.trim().replaceAll(ctx.home, '{HOME}');
          values[e.item] = { status: 'conflict', code: 'skill-conflict', reason: reason.length <= 1024 ? reason : reason.slice(0, 1019) + ' ...' };
        }
        else values[e.item] = { status: 'failed', code: 'list-unreadable', reason: r.reason };
      }
      return { ok: true, values };
    },
    present: (e, r) => r.values[e.item] === 0,
    problem: (e, r) => (typeof r.values[e.item] === 'object' ? r.values[e.item] : null),
    operation: 'configure', resource: (id) => 'config:skill-links/' + id, permissions: ['write-home'],
    apply: (ctx, e) => linkSkills(ctx, e.item, true, unlinked(e.profile, ctx)),
  },
  {
    key: 'skillLinks.tasks',
    profileKey: 'skillLinks',
    // Task drift is independent of link drift, including when the last source is removed.
    items: (p, ctx) => ctx.platform === 'win32' && ctx.dataRoot && ownHome(ctx.home) ? [item('skillLinks.tasks', 'Windows skill tasks', { inputs: { settings: digest({ dataRoot: ctx.dataRoot, skillLinks: p.skillLinks }) } })] : [],
    read: async (ctx) => {
      const r = await repairSkillTasks(ctx, true);
      return r.missing ? { ok: false, missing: true, reason: r.reason } : { ok: true, current: r.status === 'satisfied' };
    },
    present: (e, r) => r.current,
    operation: 'configure', resource: () => 'config:scheduled-tasks/skill-links', permissions: ['write-home'],
    async apply(ctx, e) {
      if (digest(readJson(path.join(ctx.dataRoot, 'manifest.json')).skillLinks ?? null) !== digest(e.profile.skillLinks)) return { status: 'failed', reason: 'profile skillLinks changed; plan the load again' };
      return repairSkillTasks(ctx, false);
    },
  },
  {
    key: 'omoShims.task',
    profileKey: 'tools',
    // Every omo release deletes the cache folder its installer's shims in ~/.local/bin name, so a
    // profile that installs LazyCodex also gets the hidden agenv-omo-shims task, which repoints them
    // at logon and hourly. scripts/repair-omo-shim-task.ps1 owns its action, triggers and installed
    // runner; a preview calls only its read-only check.
    items: (p, ctx) => ctx.platform === 'win32' && ownHome(ctx.home) && (p.tools ?? []).some((t) => t?.id === 'lazycodex') ? [item('omoShims.task', 'omo shim repair task')] : [],
    read: async (ctx) => {
      const r = await repairOmoShimTask(ctx, true);
      return r.missing ? { ok: false, missing: true, reason: r.reason } : { ok: true, current: r.status === 'satisfied' };
    },
    present: (e, r) => r.current,
    operation: 'configure', resource: () => 'config:scheduled-tasks/omo-shims', permissions: ['write-home'],
    apply: (ctx) => repairOmoShimTask(ctx, false),
  },
  {
    key: 'ghExtensions',
    owner: 'gh',
    items: (p) => (p.ghExtensions ?? []).map((x) => item('ghExtensions', x)),
    read: fromCommand(['gh', 'extension', 'list'], (t) => lines(t).map((l) => l.split('\t')[1]).filter(Boolean)),
    present: (e, r) => r.have.map(norm).includes(norm(e.item)),
    ...manager('gh-extension', (e) => ['gh', 'extension', 'install', e.item], { owner: 'gh', resource: (id) => 'config:gh-extension/' + id }),
    save: (ctx, { have }) => have,
  },
  ...Object.entries(PACKAGE_LISTS).map(([sub, m]) => ({
    key: 'packageLists.' + sub,
    // m.after: the entries of other lists an item waits for when the same load plans them.
    items: (p) => (p.packageLists?.[sub] ?? []).map((x) => item('packageLists.' + sub, x, { ...(m.after ? { after: m.after(x) } : {}), ...(m.install ? {} : { block: { status: 'unsupported', code: 'no-installer', reason: 'a conda environment is created from its exported file, which agenv save does not write yet; export it with conda env export and run conda env create --file configs/conda/envs/' + x + '.yml' } }) })),
    read: m.read,
    ...(m.saveRead ? { saveRead: m.saveRead } : {}),
    present: (e, r) => { const name = m.name ?? ((x) => x); return r.have.map((x) => norm(name(x))).includes(norm(name(e.item))); },
    ...(m.confirm ? { confirm: (ctx, e) => m.confirm(ctx, e.item) } : {}),
    ...manager(m.exe, (e) => m.install(e.item, e), { owner: m.exe === 'winget' ? null : m.exe, resource: (id) => 'package:' + m.exe + '/' + id, env: m.env, okExits: m.okExits ?? [], gapExits: m.gapExits ?? {}, ...(m.timeoutMs ? { timeoutMs: m.timeoutMs } : {}) }),
    save: (ctx, { have }) => have,
  })),
  {
    key: 'vscodeExtensions',
    owner: 'vscode',
    items: (p) => (p.vscodeExtensions ?? []).map((x) => item('vscodeExtensions', x)),
    read: fromCommand(['code', '--list-extensions'], (t) => lines(t).map(norm)),
    present: (e, r) => r.have.includes(norm(e.item)),
    ...manager('vscode-extension', (e) => ['code', '--install-extension', e.item], { owner: 'vscode', resource: (id) => 'config:vscode-extension/' + norm(id) }),
    save: (ctx, { have }) => have,
  },
  {
    key: 'chatgptConnectors.list',
    // A connection is an OAuth grant to the account, so each missing one is a step for a person.
    items: (p) => (p.chatgptConnectors?.list ?? []).map((x) => item('chatgptConnectors.list', x, { person: 'connect ' + x + ' in ChatGPT (Settings, Apps) with the account Codex signs in with' })),
    read: async (ctx) => readConnectors(ctx),
    present: (e, r) => r.have.includes(e.item),
    operation: 'auth', resource: (id) => 'config:chatgpt-connector/' + id, permissions: [],
    save: (ctx, { have }) => have,
  },
  {
    key: 'chromeExtensions.list',
    // Chrome installs an extension only from the Web Store with a person's click.
    items: (p) => (p.chromeExtensions?.list ?? []).map((x) => item('chromeExtensions.list', x, { person: 'install ' + x.slice(x.indexOf(' ') + 1) + ' from https://chromewebstore.google.com/detail/' + x.split(' ')[0] })),
    read: async (ctx, p) => readChrome(ctx, p.chromeExtensions, true),
    saveRead: async (ctx, p) => readChrome(ctx, p.chromeExtensions),
    present: (e, r) => r.have.some((x) => x.split(' ')[0] === e.item.split(' ')[0]),
    operation: 'configure', resource: (id) => 'config:chrome-extension/' + id.split(' ')[0], permissions: [],
    save: (ctx, { have }) => have,
  },
  keepRunning,
  createWindowsSettingsList({ item }),
];

function skillArgv(profile, source) {
  const si = profile.skillInstall ?? {};
  const cli = (si.cli ?? 'npx -y skills@latest').split(/\s+/).filter(Boolean);
  const args = si.args ?? ['add', '<source>', '--global', '--agent', '*', '-y'];
  return [...cli, ...args.map((a) => a.replaceAll('<source>', source))];
}

// One discovery per profile, home and PATH for a minute, so a plan, its reads and its applies link
// what one discovery found and ask GitHub once. again, the environment to run in, discovers anew after a
// clone, and what GitHub said of the other repositories in this load still holds.
const discoveries = new Map();
function discovered(p, ctx, again) {
  const env = again ?? ctx.env ?? process.env;
  if (again) discoveries.clear();
  const key = digest({ skillLinks: p.skillLinks ?? null, home: ctx.home, path: env[pathKey(env)] ?? '' });
  const had = discoveries.get(key);
  if (had && Date.now() - had.at < 60_000) return had.result;
  const result = discoverSync({ skillLinks: p.skillLinks, home: ctx.home, env, known: (ctx.githubStates ??= new Map()) });
  discoveries.set(key, { at: Date.now(), result });
  return result;
}
const unlinked = (p, ctx) => (p.skillLinks?.discover ? discovered(p, ctx).collisions : []);

function linkSkills(ctx, source, apply, skip = []) {
  const script = path.join(ctx.applicationRoot, 'scripts', 'link-skills.mjs');
  const targets = [path.join(ctx.home, '.agents', 'skills'), path.join(ctx.home, '.claude', 'skills')];
  return runManagedCommand(ctx, ['node', script, '--source', source, ...targets.flatMap((t) => ['--target', t]), ...skip.flatMap((n) => ['--skip', n]), '--link-mode', 'junction', '--prune', ...(apply ? ['--apply'] : [])], { fresh: true, timeoutMs: 300_000 });
}

// Each repair script owns its task's action, triggers and installed files. Run them serially
// because both maintain the installed link-skills.mjs; a preview calls only their read-only check.
async function repairSkillTasks(ctx, check) {
  const failures = [];
  for (const name of ['skill-links', 'runner-skills']) {
    const script = path.join(ctx.applicationRoot, 'scripts', 'repair-' + name + '-task.ps1');
    const r = await runManagedCommand(ctx, ['pwsh', '-NoProfile', '-NonInteractive', '-File', script, '-DataRoot', ctx.dataRoot, ...(check ? ['-Check'] : [])], { fresh: true });
    if (r.missing) return r;
    if (r.status !== 'satisfied') failures.push(name + ': ' + r.reason);
  }
  return failures.length ? { status: 'failed', reason: failures.join('; ') } : { status: 'satisfied' };
}

function repairOmoShimTask(ctx, check) {
  const script = path.join(ctx.applicationRoot, 'scripts', 'repair-omo-shim-task.ps1');
  return runManagedCommand(ctx, ['pwsh', '-NoProfile', '-NonInteractive', '-File', script, ...(check ? ['-Check'] : [])], { fresh: true });
}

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

// The winget packages that install a list's owner program. A list waits for such an entry of the
// same load, since the program reaches a new terminal's PATH only once that installer ran (measured
// 2026-11-06 on the clean guest: VS Code's bin folder joined the user PATH with the winget entry,
// after 26 extension installs had already found no code).
// A list owned by a tool finds that tool's packages in its adapter (ctx.registry). A package list's owner is its
// manager's command (rustup, uv, ...), which has no adapter; an id ending in * matches any
// version suffix (the .NET SDK is one winget package per major version).
const WINGET_OWNERS = { rustup: ['Rustlang.Rustup'], go: ['GoLang.Go'], uv: ['astral-sh.uv'], bun: ['Oven-sh.Bun'], dotnet: ['Microsoft.DotNet.SDK.*'], pnpm: ['pnpm.pnpm'], choco: ['Chocolatey.Chocolatey'], conda: ['Anaconda.Miniconda3', 'Anaconda.Anaconda3'] };
const ownsId = (owner, id) => (WINGET_OWNERS[owner] ?? []).some((o) => (o.endsWith('*') ? norm(id).startsWith(norm(o.slice(0, -1))) : norm(id) === norm(o)));
const isOwner = (ctx, owner, id) => { const a = ctx.registry?.get(owner); return ownsId(owner, id) || [...(a?.packages?.winget ?? []), ...(a?.suppliedBy?.winget ?? [])].some((x) => norm(x) === norm(id)); };
const ownerEntries = (ctx, profile, owner) => (profile.packageLists?.wingetPackages ?? []).filter((x) => isOwner(ctx, owner, x.replace(/^winget:/, ''))).map((x) => 'packageLists.wingetPackages:' + x);

// The load actions for every list the profile declares, and one report row per list. installing
// names the tools this same load installs or updates: a list whose program is missing now but
// arrives with one of them is planned whole and runs after it; otherwise the list is one blocked
// action naming what is missing.
// only: under a load scope, the items to plan per list key, spelled as items() spells them
// (checkScope in src/scope.mjs); every other list and item is left out.
// unread names what a list could not tell although it was read, unsupported what this machine cannot take, and restart
// what is on only after a restart: none of them is an action.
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
  return { desired, report, unread, unsupported, restart };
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
  // MCP servers: one list per agent, derived from the config file each one names under sources. The
  // servers come back only with that file (COVERAGE.mcpServers), so a list whose file the profile does
  // not hold restores nothing and is emptied: skipping it kept a deleted server in the profile with no
  // save ever correcting it (Gemini and Kiro, measured 2026-12-10).
  for (const [agent, repo] of Object.entries(profile.mcpServers?.sources ?? {})) {
    if (!Array.isArray(profile.mcpServers[agent])) continue;
    const text = file(repo);
    if (text === null) { values['mcpServers.' + agent] = []; continue; }
    try { values['mcpServers.' + agent] = mcpServerLines(text, repo); } catch (e) { skipped.push({ key: 'mcpServers.' + agent, reason: repo + ': ' + e.message }); }
  }
  if (Array.isArray(values['packageLists.wingetPackages'])) values['packageLists.wingetPackages'] = [...values['packageLists.wingetPackages'], ...(await managerEntries(ctx, profile, values['packageLists.wingetPackages']))];
  return { values, skipped, notes };
}

// A manager whose package list the profile keeps, installed here some other way than winget (uv's
// own installer, bun's install script, the .NET SDK with Visual Studio; measured 2026-11-06 on the
// source machine), is saved as its winget package, so a new PC installs it before its list.
async function managerEntries(ctx, profile, winget) {
  const out = [];
  for (const [sub, m] of Object.entries(PACKAGE_LISTS)) {
    if (m.exe === 'winget' || !m.install || !(profile.packageLists?.[sub] ?? []).length) continue;
    // Two lists of one manager (rustup's toolchains and components) add its package once.
    if ([...winget, ...out].some((x) => ownsId(m.exe, x.replace(/^winget:/, ''))) || !(await locateManagedCommand(ctx, m.exe, true))) continue;
    let id = WINGET_OWNERS[m.exe]?.[0];
    if (id?.endsWith('*')) {
      const r = await runManagedCommand(ctx, [m.exe, '--version'], { fresh: true, timeoutMs: 60_000 });
      const major = r.status === 'satisfied' ? String(r.text).match(/^(\d+)\./m)?.[1] : null;
      id = major ? id.slice(0, -1) + major : null;
    }
    if (id) out.push(id);
  }
  return out;
}

