// Loading a saved profile onto a machine, changing only what differs. planLoad computes, for each
// selected file, the bytes the profile wants on this machine (home tokens expanded) and compares
// them with what is there; only differing files become actions, each planned against the file's
// current digest. Tools the profile names that the inventory does not find become install
// actions, which run only once an adapter for them exists. applyLoad needs the plan digest as
// approval and runs the plan through the executor with owned writes, so each change has a
// rollback copy, a file that moved after planning is a conflict, and a second load of the same
// profile has nothing to do. Credentials are never written unless explicitly included, and the
// machine's own identity and local state are never touched (found by a downstream project).
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { PUBLIC, TRUST } from '../signing.mjs';
import { digest, sha256 } from '../canonical.mjs';
import { desktopLaunchersAdapter, launcherKey } from '../desktop-launchers.mjs';
import { execute } from '../executor.mjs';
import { applyKnownFolder, surveyKnownFolders } from '../platform/known-folders.mjs';
import { compilePlan } from '../planner.mjs';
import { expandTokens, fromPortable, TEXT_EXTENSIONS } from '../portable.mjs';
import { CODEX_CONFIG, CODEX_HOOKS, codexSettings, runnerCodexDefaults } from './codex.mjs';
import { keepPaths, mergeAgentCache, profileLivePath, putPaths, readProfileFiles, sameAt, sameWithAppWrites, signingAgent } from './files.mjs';
import { neverSaved } from './save-policy.mjs';
import { fileDigest, ownedWrite } from '../rollback.mjs';
import { dayIn } from '../profile-tags.mjs';
import { CLAUDE_SETTINGS, retireKey, withoutRetiredPlugins } from '../retired-plugins.mjs';
import { skillCopiesAdapter, skillKey } from '../skill-copies.mjs';

export class LoadError extends Error {
  constructor(code, message) { super(message); this.code = code; this.exitCode = 2; }
}

const within = (root, target) => {
  const rel = path.relative(path.resolve(root), path.resolve(target));
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
};

const liveText = (file) => (existsSync(file) ? readFileSync(file, 'utf8') : null);

function listTree(root, rel = '') {
  const out = [];
  for (const e of readdirSync(path.join(root, rel), { withFileTypes: true })) {
    const r = path.join(rel, e.name);
    if (e.isDirectory()) out.push(...listTree(root, r));
    else if (e.isFile()) out.push(r);
  }
  return out.sort();
}

const CPA_ACCOUNTS = 'secrets/cli-proxy-api-auth';

function runnerOwnsFile(repo, target, home, platform) {
  if (repo === CODEX_CONFIG) return false;
  const relative = path.relative(home, target).split(path.sep).join('/');
  const live = platform === 'win32' ? relative.toLowerCase() : relative;
  return repo === 'configs/wsl/.wslconfig' || repo.startsWith(CPA_ACCOUNTS + '/')
    || repo === 'configs/codex/opencodex.config.toml' || repo === 'configs/opencodex/config.json'
    || live === '.codex/opencodex.config.toml' || live === '.opencodex/config.json'
    || ['.wslconfig', '.codex/config.toml', '.gitconfig', '.config/git/config'].includes(live)
    || (live.startsWith('.cli-proxy-api/') && live.endsWith('.json'));
}

// A declaration is not a backup. A full recovery must also have the selected sources
// on disk. Even optional items can be absent in sparse checkouts or manifest-only copies.
// Count them without including any personal path, key ID or contents in reports.
export function profileCoverage(sources) {
  const { gaps, excluded } = missingEntries(sources);
  const missing = { files: 0, directories: 0, signing: 0 };
  for (const { kind } of gaps) missing[kind]++;
  return { complete: gaps.length === 0, missing, excluded };
}

// The profile paths a load should restore and the profile lacks: a missing optional entry is no gap for the
// machine, and a held record is never restored.
export const missingSources = (sources) => missingEntries(sources).gaps.filter(({ entry }) => !entry.optional && !entry.held).map(({ entry }) => entry.repo);

function missingEntries({ dataRoot, profile, includeSecrets = false, runner = false,
  platform = process.platform, home, cliProxyApiHome, scope = null }) {
  const gaps = [];
  const excluded = { protected: 0, role: 0 };
  const inspect = (entry, kind) => {
    if (entry.windowsOnly && platform !== 'win32') return;
    if (runner && (kind === 'signing' || entry.keyMaterial || entry.repo.replace(/\/$/, '') === CPA_ACCOUNTS)) {
      excluded.role++;
      return;
    }
    if (!includeSecrets && (kind === 'signing' || entry.repo.startsWith('secrets/'))) {
      excluded.protected++;
      return;
    }
    if (runner && home && entry.live && runnerOwnsFile(entry.repo, expandTokens(entry.live,
      { home, cliProxyApiHome, windows: platform === 'win32' }), home, platform)) {
      excluded.role++;
      return;
    }
    const source = path.resolve(dataRoot, entry.repo);
    const info = within(dataRoot, source) && statSync(source, { throwIfNoEntry: false });
    const present = kind === 'files' ? info && info.isFile() : info && info.isDirectory();
    if (!present || (kind === 'signing' && ![PUBLIC, TRUST].every((name) =>
      statSync(path.join(source, name), { throwIfNoEntry: false })?.isFile()))) gaps.push({ entry, kind });
  };
  for (const file of profile.files ?? []) inspect(file, 'files');
  for (const dir of profile.dirs ?? []) inspect(dir, 'directories');
  // Held entries stay in this profile. Check their presence without mapping them to the home.
  if (!scope) for (const repo of profile.held ?? []) inspect({ repo, held: true }, 'files');
  if (!scope && profile.signingKeys?.keys?.length) inspect(profile.signingKeys, 'signing');
  return { gaps, excluded };
}

function wanted({ dataRoot, profile, home, platform, includeSecrets, runner, skip }) {
  const out = [];
  // A parent directory can also supply a file declared separately as key material.
  const keyRoots = runner ? [...(profile.files ?? []), ...(profile.dirs ?? [])]
    .filter((entry) => entry.keyMaterial).map((entry) => entry.repo) : [];
  if (runner && profile.signingKeys) keyRoots.push(profile.signingKeys.repo);
  const pathApi = platform === 'win32' ? path.win32 : path.posix;
  const protectedRepo = (repo) => keyRoots.some((root) => {
    const rel = pathApi.relative(root, repo);
    return rel !== '..' && !rel.startsWith('..' + pathApi.sep) && !pathApi.isAbsolute(rel);
  });
  const add = (repo, live, rewrite, omit, only) => {
    if (runner && (protectedRepo(repo) || ['the GnuPG key store', 'a private key'].includes(neverSaved(live, repo)))) return;
    const src = path.join(dataRoot, repo);
    if (!existsSync(src)) return;
    if (skip(repo, live)) return;
    const raw = readFileSync(src);
    out.push({ repo, live, omit, only, bytes: rewrite ? Buffer.from(fromPortable(raw.toString('utf8'), home)) : raw });
  };
  for (const f of profile.files ?? []) {
    if (f.windowsOnly && platform !== 'win32') continue;
    if (f.repo.startsWith('secrets/') && !includeSecrets) continue;
    add(f.repo, f.live, Boolean(f.rewritePaths), f.omit, f.only);
  }
  for (const d of profile.dirs ?? []) {
    if (d.repo.startsWith('secrets/') && !includeSecrets) continue;
    if (runner && (d.repo.replace(/\/$/, '') === CPA_ACCOUNTS || protectedRepo(d.repo))) continue;
    if (!existsSync(path.join(dataRoot, d.repo))) continue;
    for (const rel of listTree(path.join(dataRoot, d.repo))) {
      const posix = rel.split(path.sep).join('/');
      add(path.posix.join(d.repo, posix), d.live.replace(/\/$/, '') + '/' + posix, TEXT_EXTENSIONS.has(path.extname(rel).toLowerCase()));
    }
  }
  return out;
}

// toolPlan is what planTools (src/tool-plan.mjs) found the profile's tools need; without it a
// tool the inventory does not find becomes a plain install action for its adapter.
// lists is what planLists (src/profiles/lists.mjs) found missing from the profile's manifest lists; each
// entry runs after every tool action of this load, since a tool it installs may bring the program
// that owns the list (npm with node, claude with claude-code).
// launchers is what planDesktopLaunchers (src/desktop-launchers.mjs) found the Desktop lacks of the
// product's desktop launchers, each judged against the Desktop entry and the product file as found.
// skills and scope come only with a load scope: skills is what planSkills (src/skill-copies.mjs) found of the
// skills it names, and scope ({ name, sha256 }) goes into the plan, so its digest names the scope.
// leftOut holds the tools whose install this load defers (src/load-selection.mjs): their settings files
// keep the drift check.
export function planLoad({ dataRoot, profile, home, platform = process.platform, arch = process.arch, cliProxyApiHome, documents, includeSecrets = false, runner = false, inventory = null, toolPlan = null, support, profileRevision = null, overrides = [], signing = null, lists = [], retired = [], launchers = [], skills = [], knownFolders = [], scope = null, leftOut = new Set() }) {
  const os = { win32: 'windows', darwin: 'macos', linux: 'linux' }[platform];
  const expand = (live) => expandTokens(live, { home, cliProxyApiHome, windows: platform === 'win32' });
  const files = new Map();
  const desired = [];
  const observed = {};
  // Settings are written after the software of the same load: every file action runs after every
  // tool action ends (soft, so a failed install never stops its settings), and a file whose owning
  // tool installs or updates in this load is not drift-checked, since that installer may write it
  // first (measured 2026-11-04: opencodex's install rewrote ~/.codex/opencodex.config.toml).
  const toolActs = (toolPlan ?? []).filter((t) => t.operation && t.operation !== 'configure');
  const softAfterTools = toolActs.map((t) => 'tool:' + t.id);
  const installing = new Set(toolActs.filter((t) => ['install', 'update'].includes(t.operation)).map((t) => t.id));
  const table = readProfileFiles();
  const agent = signingAgent(profile, table);
  // A settings file is written after the list actions of the tool that owns it as well (measured
  // 2026-11-06: claude plugin install rewrote ~/.claude/settings.json after the load had written it).
  // And after every vendor installer the load runs through winget or Chocolatey, since one may write into
  // another app's settings (measured 2026-11-06: Miniconda3 added its prompts to Windows Terminal's).
  const installers = lists.filter((l) => ['packageLists.wingetPackages', 'packageLists.chocoPackages'].includes(l.inputs?.list)).map((l) => l.id);
  const ownLists = (repo) => { const o = ownerOf(repo); return [...installers, ...(o ? lists.filter((l) => l.owner === o).map((l) => l.id) : [])]; };
  const ownerOf = (repo) => Object.entries(table).find(([, v]) => [...v.files, ...v.dirs].some((e) => repo === e.repo || repo.startsWith(e.repo.replace(/\/$/, '') + '/')))?.[0] ?? null;
  const unchecked = new Set();
  // A file the owning adapter declares derived (adapters/profile-files.json) is made again on the target by
  // that adapter's own operations, so a load never copies it, even from a manifest an older save wrote.
  // How each adapter's app writes into its own settings file, by repo path (adapters/profile-files.json).
  const appWrites = new Map(Object.values(table).flatMap((v) => v.files.filter((f) => f.appWrites).map((f) => [f.repo, f.appWrites])));
  const derivedRepos = new Map(Object.entries(table).flatMap(([id, v]) => (v.derived ?? []).map((d) => [d.repo, { owner: id, reason: d.reason }])));
  const derived = [];
  const skip = (repo, live) => runner && !derivedRepos.has(repo) && runnerOwnsFile(repo, expand(live), home, platform);
  for (const w of wanted({ dataRoot, profile, home, platform, includeSecrets, runner, skip })) {
    if (derivedRepos.has(w.repo)) { derived.push({ repo: w.repo, ...derivedRepos.get(w.repo) }); continue; }
    const target = profileLivePath(w.repo, w.live, { home, cliProxyApiHome, platform, documents });
    // A profile writes only under the home, or the CLIProxyAPI home it names; a live path that
    // climbs out or is absolute elsewhere is refused before anything is planned.
    if (![home, cliProxyApiHome].filter(Boolean).some((root) => within(root, target))) throw new LoadError('outside-home', w.repo + ' would be written to ' + target + ', outside the home this load writes to');
    const runnerDefaults = runner && w.repo === CODEX_CONFIG;
    const agentCache = agent?.declared && w.repo === agent.entry.repo && w.live === agent.entry.live;
    const codexMerge = w.repo === CODEX_CONFIG || w.repo === CODEX_HOOKS;
    if (w.repo === CLAUDE_SETTINGS) w.bytes = Buffer.from(withoutRetiredPlugins(w.bytes.toString('utf8')));
    // What a load keeps of the live file is read again when the file is written, since an installer of the
    // same load may write it after planning (measured 2026-12-14: claude install wrote installMethod into
    // ~/.claude.json, and the mcpServers write planned before it dropped the field).
    const merge = !(agentCache || codexMerge || w.only?.length || w.omit?.length) ? null : (live) => {
      let text = w.bytes.toString('utf8');
      if (agentCache && live !== null) text = mergeAgentCache(text, live);
      if (runnerDefaults) text = runnerCodexDefaults(text, live);
      else if (codexMerge) text = codexSettings(w.repo, text, live);
      if (text === null) return null;
      if (w.omit?.length && live !== null) text = keepPaths(text, live, w.omit);
      if (w.only?.length && live !== null) text = putPaths(text, live, w.only);
      return Buffer.from(text);
    };
    // The machine's own values at the fields the profile omits are kept (adapters/profile-files.json).
    if ((w.only?.length || w.omit?.length) && existsSync(target) && sameAt(w.bytes.toString('utf8'), readFileSync(target, 'utf8'), { only: w.only ?? [], omit: w.omit ?? [] })) continue;
    if (merge) {
      const merged = merge(liveText(target));
      if (merged === null) continue;
      w.bytes = merged;
    }
    if (appWrites.has(w.repo) && existsSync(target) && sameWithAppWrites(w.bytes.toString('utf8'), readFileSync(target, 'utf8'), appWrites.get(w.repo))) continue;
    const want = sha256(w.bytes);
    const have = fileDigest(target);
    if (want === have) continue;
    const key = 'config:' + w.repo;
    const fresh = !runnerDefaults && w.repo !== CODEX_HOOKS && !(w.repo === CODEX_CONFIG && have) && installing.has(ownerOf(w.repo)) && !leftOut.has(ownerOf(w.repo));
    if (fresh) unchecked.add(key);
    observed[key] = { digest: fresh ? null : have };
    files.set(key, { target, bytes: w.bytes, merge });
    // The live file is a second resource key: two profile files may name one live file, and sharing
    // it keeps the executor from running both writes at once, so the later one in plan order finds
    // the file changed and stops as a conflict whatever --jobs is (scripts/benchmark.mjs plants this).
    desired.push({ id: w.repo, adapterId: 'files', operation: 'configure', inputs: { repo: w.repo, live: w.live, sha256: want }, writes: [key], reads: ['file:' + target], soft: [...softAfterTools, ...ownLists(w.repo)], permissions: ['write-home'] });
  }
  // Signing keys the profile names and gpg here does not list as secret keys are imported once
  // every secrets/ file of this load is written, since their secret key files are among them.
  // signing is what heldKeys (src/signing.mjs) found on this machine.
  const sk = profile.signingKeys;
  if (!runner && sk && includeSecrets && signing && existsSync(path.join(dataRoot, sk.repo))) {
    const missing = sk.keys.filter((k) => !signing.held.includes(k));
    // agenv's own git is MinGit, which ships no gpg; Git for Windows or GnuPG from the winget list of
    // the same load brings the gpg the profile names, so the import waits for that entry instead.
    const gpgLists = lists.filter((l) => l.inputs?.list === 'packageLists.wingetPackages' && /^(winget:)?(Git\.Git|GnuPG\.GnuPG|GnuPG\.Gpg4win)$/i.test(l.inputs.item ?? '') && !l.block).map((l) => l.id);
    const configured = platform === 'win32' && profile.git?.gpgProgram?.windows;
    const providers = toolActs.filter((t) => t.preflight?.status !== 'blocked' &&
      (t.id === 'gpg' || (configured && t.id === 'git' && t.preflight?.route?.owner !== 'agenv')));
    const available = signing.gpg || (configured && existsSync(configured));
    const block = available || providers.length || (configured && gpgLists.length) ? {} : { block: { status: 'unsupported', code: 'missing-manager', reason: 'no usable gpg for the signing keys, install Git for Windows or GnuPG and load again' } };
    // Import must stop if a key write or the planned gpg.program change fails. Other secrets
    // and tools still order the import without making it depend on unrelated operations.
    const after = desired.filter((d) => d.id.startsWith(sk.repo + '/')).map((d) => d.id);
    after.push(...lists.filter((l) => l.writes.includes('config:git/gpg.program')).map((l) => l.id));
    if (!available && providers.length + gpgLists.length === 1) after.push(...providers.map((t) => 'tool:' + t.id), ...gpgLists);
    if (missing.length) desired.push({ id: 'signing-keys', adapterId: 'signing-keys', operation: 'auth', inputs: { repo: sk.repo, keys: missing.join(','), ...(configured ? { configuredGpg: configured } : {}) }, writes: ['config:gpg/signing-keys'], after, soft: [...softAfterTools, ...gpgLists, ...desired.filter((d) => d.id.startsWith('secrets/')).map((d) => d.id)], permissions: ['write-home'], ...block });
  }
  if (toolPlan) {
    for (const t of toolPlan) {
      const pf = t.preflight;
      // A configure action writes the tool's settings and runs after the install or update of the
      // same tool (after). Its drift check covers the settings it writes, never the package an
      // earlier action in this plan installs, which would read as a conflict; the adapter's
      // configure route already judged at plan time whether the settings need writing.
      const configure = t.operation === 'configure';
      const key = (configure ? 'config:' : 'package:') + t.id + (configure ? '/settings' : '');
      observed[key] = { digest: configure ? null : t.state };
      desired.push({ id: (configure ? 'config:' : 'tool:') + t.id, adapterId: t.id, operation: t.operation, inputs: { ...(t.inputs ?? {}), ...(t.version ? { version: t.version } : {}) }, writes: [key], after: t.after.map((a) => 'tool:' + a), permissions: [...new Set(['network', ...(pf?.permissions ?? [])])], ...(pf?.status === 'blocked' ? { block: pf.blocked } : {}) });
    }
  } else {
    const found = new Set((inventory?.tools ?? []).filter((t) => t.installed).map((t) => t.id));
    for (const tool of profile.tools ?? []) {
      if (inventory && !found.has(tool.id)) desired.push({ id: 'tool:' + tool.id, adapterId: tool.id, operation: 'install', inputs: { version: tool.version }, writes: ['package:' + tool.id], permissions: ['network'] });
    }
  }
  for (const l of lists) {
    const after = [...(l.after ?? [])];
    if (platform === 'win32' && l.needsOwner && installing.has(l.owner)) after.push('tool:' + l.owner);
    desired.push({ ...l, after, soft: [...softAfterTools, ...(l.soft ?? [])] });
  }
  // The plugin an earlier release of the product installed is removed by every load that finds it,
  // whatever the profile says (retired are the installs src/retired-plugins.mjs found). Removing
  // a retired Codex plugin also edits config.toml, which belongs to the runner. It runs after
  // that host's settings file, which the host's own command rewrites, and after hook repair puts the current
  // plugin there.
  for (const r of retired) {
    if (runner && r.host === 'codex') continue;
    const key = retireKey(r);
    observed[key] = { digest: 'present' };
    desired.push({ id: key, adapterId: 'retired-plugins', operation: 'uninstall', inputs: { host: r.host, plugin: r.id }, writes: [key], soft: desired.filter((d) => d.id === (r.host === 'claude' ? CLAUDE_SETTINGS : CODEX_CONFIG) || d.adapterId === 'hook-repair').map((d) => d.id), permissions: ['write-home'] });
  }
  const launcherEntries = new Map();
  for (const l of launchers) {
    const key = launcherKey(l.name);
    if (!l.block) { launcherEntries.set(key, l); observed[key] = { digest: l.state }; }
    desired.push({ id: key, adapterId: 'desktop-launchers', operation: 'configure', inputs: { launcher: l.launcher, desktop: l.destination, link: l.mode, ...(l.block ? {} : { change: l.install ?? 'keep', sha256: l.sha256, ...(l.shortcut ? { shortcut: l.shortcut } : {}) }) }, writes: [key], reads: path.isAbsolute(l.destination) ? ['file:' + l.destination] : [], permissions: ['write-home'], ...(l.block ? { block: l.block } : {}) });
  }
  // Each skill a scope names whose copy here is missing or differs is copied whole; one whose checkout or
  // folder is not here is planned blocked, so the rest still runs. An npm: skill waits for the npmGlobals
  // action that installs its package when this plan holds one.
  const skillEntries = new Map();
  const listIds = new Set(lists.map((l) => l.id));
  for (const s of skills) {
    if (s.satisfied) continue;
    const key = skillKey(s.name);
    if (!s.block) { skillEntries.set(key, s); observed[key] = { digest: s.state }; }
    const after = (s.after ?? []).filter((a) => listIds.has(a));
    desired.push({ id: 'skill:' + s.set + '/' + s.name, adapterId: 'skill-copies', operation: 'configure', inputs: s.inputs, writes: [key], ...(after.length ? { after } : {}), permissions: ['write-home'], ...(s.block ? { block: s.block } : {}) });
  }
  const folderEntries = new Map();
  for (const row of knownFolders) {
    const key = 'path:known-folders/' + row.folder;
    if (!row.reason) {
      folderEntries.set(key, row);
      observed[key] = { digest: digest(row) };
    }
    desired.push({ id: key, adapterId: 'known-folders', operation: 'configure',
      inputs: { folder: row.folder, ...(row.target ? { target: row.target, change: row.linkId ? 'attributes' : row.oldId ? 'replace-empty' : row.recreated ? 'recreate' : 'create' } : {}) },
      writes: [key], permissions: ['write-home'],
      ...(row.reason ? { block: { status: 'conflict', code: 'known-folder-kept', reason: (row.legacy + ': ' + row.reason).slice(0, 1024) } } : {}) });
  }
  const compiled = compilePlan({ profileRevision, platform: { os, arch: arch === 'arm64' ? 'arm64' : 'x64' }, desired, observed, support, approvedPermissions: ['write-home'], overrides, home, scope });
  return { ...compiled, files, unchecked, derived, launchers: launcherEntries, skills: skillEntries, knownFolders: folderEntries };
}

// onProgress receives every executor event (start, running, end) as it happens, for a person
// watching the command; the load log under the state root receives the same events, filed by the
// day in timeZone (the profile's snapshotTags.timeZone; this machine's zone when none is given).
export async function applyLoad({ planned, approval, stateRoot, journal, knownFolderContext, jobs = 1, signal, adapters = {}, runId, actionTimeoutMs, heartbeatMs, timeZone, onProgress = () => {} }) {
  if (approval !== planned.digest) throw new LoadError('approval-mismatch', 'approval does not name this plan');
  const id = runId ?? 'load-' + planned.digest.slice(0, 12) + '-' + Date.now();
  const filesAdapter = {
    async observe(keys) { return Object.fromEntries(keys.map((k) => [k, planned.files.has(k) && !planned.unchecked?.has(k) ? fileDigest(planned.files.get(k).target) : null])); },
    async apply(action) {
      const key = action.resourceKeys.find((k) => planned.files.has(k));
      const { target, bytes, merge } = planned.files.get(key);
      const out = ownedWrite({ journal, stateRoot, runId: id, actionId: action.actionId, resourceKey: key, file: target, bytes: merge?.(liveText(target)) ?? bytes });
      return { status: out.status, summary: 'wrote ' + action.inputs.repo, changedResources: out.status === 'changed' ? [key] : [], rollbackCapability: 'reversible' };
    },
  };
  const log = runLog(stateRoot, id, timeZone);
  const launchers = desktopLaunchersAdapter({ entries: planned.launchers ?? new Map(), journal, stateRoot, runId: id });
  const skillCopies = skillCopiesAdapter({ entries: planned.skills ?? new Map(), journal, stateRoot, runId: id });
  const folders = {
    async observe([key]) {
      const [row] = await surveyKnownFolders(knownFolderContext, [planned.knownFolders.get(key).folder]);
      return { [key]: row ? digest(row) : null };
    },
    async apply(action) {
      const [key] = action.resourceKeys;
      const result = await applyKnownFolder(knownFolderContext, planned.knownFolders.get(key));
      return { ...result, changedResources: result.status === 'changed' ? [key] : [] };
    },
  };
  const run = await execute({ plan: planned.plan, adapters: { ...adapters, files: filesAdapter, 'desktop-launchers': launchers, 'skill-copies': skillCopies, 'known-folders': folders }, jobs, lockRoot: path.join(stateRoot, 'locks'), signal, consented: true, ...(actionTimeoutMs ? { actionTimeoutMs } : {}), ...(heartbeatMs ? { heartbeatMs } : {}), onEvent: (e) => { log.write(e); onProgress(e); } });
  return { ...run, runId: id, ...log.kept() };
}

// One JSON line per action start and end, and one per minute an action keeps running, under <state root>/logs,
// so a load that stops or stalls names the step it was on and how long each step took. A run writes one file,
// named for the day it began in the profile's zone, which the result names. It carries ids, adapters, operations, statuses, durations and the
// cause of an action that did not complete, never file contents or settings values.
function runLog(stateRoot, runId, timeZone) {
  let file = null;
  let failure = null;
  return {
    write(e) {
      file ??= path.join(stateRoot, 'logs', 'load-' + dayIn(e.at, timeZone) + '.jsonl');
      try {
        mkdirSync(path.dirname(file), { recursive: true });
        appendFileSync(file, JSON.stringify({ runId, ...e, at: new Date(e.at).toISOString() }) + '\n');
      } catch (error) {
        // A log that cannot be written never stops the load it describes; the result says it is incomplete.
        failure ??= error.message;
      }
    },
    kept: () => ({ ...(file ? { log: file } : {}), ...(failure ? { logError: failure } : {}) }),
  };
}
