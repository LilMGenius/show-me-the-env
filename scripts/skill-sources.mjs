// Which checkouts are skill sources, decided here for every caller: the hourly skill link pass (scripts/link-skills.mjs --data-root),
// the runner task (scripts/runner-skills.mjs), agenv load's skillLinks list (src/list-skill-links.mjs), a scope's skill sets (src/scope.mjs) and
// verify.ps1. A hand-written skillLinks.sources list missed every checkout nobody added a line for: on 2026-12-11 the modules split out
// of one checkout and a checkout renamed in place each reached no agent until a person edited the list, and the check meant to catch
// it ran only when someone ran verify. skillLinks.discover = { roots, owners, prefer } finds them instead.
//
// A folder directly under a root is a source when all hold: it is a git checkout (a .git folder or file) whose folder name does not
// end in .local; its origin is a GitHub repository of one of the owners (any case); GitHub reports it neither archived nor a fork
// (gh api repos/<owner>/<repo>); it ships a skill (a SKILL.md found as link-skills finds skills) in one of its skill folders (see
// skillFolders); and skillLinks.exclude does not name its repository. One repository is one source: among several checkouts of one
// origin, serving() in scripts/checkouts.mjs names the one that serves it; when it names none, that is an alert and none serves. The
// roots are those of every machine the profile reaches, so one that is not here is skipped, and an alert only when none is here. A
// checkout whose GitHub state cannot be read is not linked and is an alert. A skill name two sources
// ship is an alert, and neither links it. A profile with skillLinks.sources and no discover keeps its list, read as before and asked
// nothing of GitHub.
//
// A source this machine holds a deployment of (<runner root>/skill-src/<name>, a worktree of <runner root>/<name>.git) stays a source
// once its checkout under a root is gone or ships no skill any more: the deployment's own origin, which the runner task records, says
// which repository it is. Without that, on 2026-12-24 five deployments had no checkout left to be published from, a sixth kept
// serving a skill its repository had deleted a week before, and nothing said so.
//
// Node builtins only: the skill link and runner tasks run installed copies of their scripts with this file beside them.
import { execFile, spawnSync } from 'node:child_process';
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { expandHome, gitHubRepo, here, originOf, serving } from './checkouts.mjs';
import { findSkills } from './plugin-skills.mjs';
import { localRunnerRoots } from './runner-roots.mjs';

export { findSkills };

export const CAUSES = Object.freeze({
  local: 'local worktree',
  owner: 'not an owner',
  archived: 'archived',
  fork: 'fork',
  none: 'no skills',
  other: 'another checkout serves the repository',
  root: 'a discover root that is not on this machine',
});

const lower = (s) => String(s).toLowerCase();
const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
const within = (parent, child) => { const rel = path.relative(parent, child); return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel)); };

// A JSON file a host reads, or null when it is not there; a file that is there and cannot be parsed is reported to problem.
function hostJson(file, problem) {
  let text;
  try { text = readFileSync(file, 'utf8'); } catch (e) { if (e.code !== 'ENOENT' && e.code !== 'ENOTDIR') problem(file + ' could not be read (' + e.message + ')'); return null; }
  try { return JSON.parse(text.replace(/^\uFEFF/, '')); } catch (e) { problem(file + ' is not JSON (' + e.message + ')'); return null; }
}

// The folders a checkout ships skills from: its skills/ folder, then the skills folder of each plugin its marketplace files export
// from inside the checkout (Codex's .agents/plugins/marketplace.json and Claude Code's .claude-plugin/marketplace.json, a plugin
// source given as a path or as { source: 'local', path }), which is the plugin's skills/ folder and any folder its manifest
// (.codex-plugin/plugin.json or .claude-plugin/plugin.json) names as "skills". A tree no marketplace exports, such as an imported
// upstream copy, ships nothing, and a folder inside one already listed is not listed again. A marketplace or manifest that is there
// and unreadable goes to problem, and the folders the other files name still count.
export function skillFolders(checkout, problem = () => {}) {
  const folders = [path.join(checkout, 'skills')];
  for (const market of [['.agents', 'plugins', 'marketplace.json'], ['.claude-plugin', 'marketplace.json']]) {
    const doc = hostJson(path.join(checkout, ...market), problem);
    for (const plugin of Array.isArray(doc?.plugins) ? doc.plugins : []) {
      const at = typeof plugin?.source === 'string' ? plugin.source : plugin?.source?.source === 'local' && typeof plugin.source.path === 'string' ? plugin.source.path : null;
      const root = at === null ? null : path.resolve(checkout, at);
      if (!root || !within(checkout, root)) continue;
      const named = ['.codex-plugin', '.claude-plugin'].flatMap((m) => [hostJson(path.join(root, m, 'plugin.json'), problem)?.skills ?? []].flat()).filter((s) => typeof s === 'string');
      for (const dir of ['skills', ...named].map((s) => path.resolve(root, s))) if (within(checkout, dir) && !folders.some((f) => within(f, dir))) folders.push(dir);
    }
  }
  return folders;
}

// A live skill can have a published worktree beside an editable checkout, or the managed worktree of a receiver.
// Only use an actual linked worktree of the expected repository. Neither stale desktop edits nor an unrelated
// folder of the same name should become the runtime. Publication still reads the upstream checkout's origin/main.
function linked(dir, common) {
  try {
    const gitFile = path.join(dir, '.git');
    if (!lstatSync(gitFile, { throwIfNoEntry: false })?.isFile()) return null;
    const line = readFileSync(gitFile, 'utf8').trim();
    if (!line.startsWith('gitdir: ')) return null;
    const gitDir = path.resolve(dir, line.slice(8));
    const expected = realpathSync.native(path.join(common, 'worktrees'));
    if (path.relative(expected, realpathSync.native(path.dirname(gitDir))) !== '' || !existsSync(path.join(gitDir, 'HEAD'))) return null;
    return realpathSync.native(dir);
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
    throw error;
  }
}

const manyDeployments = (name, checkouts) => ({ kind: 'ambiguous', checkouts, message: name + ' has multiple local deployments. Set skillLinks.runners.localRoot to select one.' });

function runtimeCheckout(checkout, roots, alerts) {
  const name = path.basename(checkout);
  const deployments = new Map();
  for (const root of roots) {
    const dir = path.join(root, 'skill-src', name);
    const identity = linked(dir, path.join(root, name + '.git'));
    if (identity && !deployments.has(identity)) deployments.set(identity, dir);
  }
  if (deployments.size > 1) {
    alerts.push(manyDeployments(name, [...deployments.values()]));
    return null;
  }
  if (deployments.size) return deployments.values().next().value;
  const published = path.join(path.dirname(checkout), '.published', name);
  return linked(published, path.join(checkout, '.git')) ? published : checkout;
}

// Each source this machine's runner folders hold as a worktree of the bare repository beside it, as { dir, name }, one reached through
// two configured roots once.
function deployments(roots) {
  const seen = new Set();
  return roots.flatMap((root) => {
    let entries;
    try { entries = readdirSync(path.join(root, 'skill-src'), { withFileTypes: true }); } catch { return []; }
    return entries.filter((e) => e.isDirectory() && !e.name.startsWith('_')).sort(byName)
      .map((e) => ({ dir: path.join(root, 'skill-src', e.name), name: e.name }))
      .filter(({ dir, name }) => { const identity = linked(dir, path.join(root, name + '.git')); return identity && !seen.has(identity) && seen.add(identity); });
  });
}

const exclusion = (skillLinks, owner, name) => Object.entries(skillLinks.exclude ?? {}).find(([k]) => lower(k) === lower(name) || lower(k) === lower(owner + '/' + name));

// The repositories skillLinks.repositories records that discovery would link here: one of another owner or one exclude names is not.
export const recorded = (skillLinks) => (skillLinks.repositories ?? []).filter((r) => {
  const [owner, name] = r.split('/');
  return (skillLinks.discover?.owners ?? []).some((o) => lower(o) === lower(owner)) && !exclusion(skillLinks, owner, name);
});

// The local half of discovery: the candidate checkout of each repository under the roots, what was skipped or excluded on the way,
// the recorded repositories with no checkout or deployment here (missing), and the alerts that need no GitHub read. It never calls GitHub, so a scope resolves from it on a machine image with no GitHub access.
export function scan({ skillLinks = {}, home, env = process.env, publishing = false }) {
  const d = skillLinks.discover ?? {};
  const deployRoots = localRunnerRoots(skillLinks.runners);
  const localRoots = publishing ? [] : deployRoots;
  const roots = (d.roots ?? []).map((r) => expandHome(r, home));
  const owners = new Set((d.owners ?? []).map(lower));
  const exclude = Object.entries(skillLinks.exclude ?? {});
  const alerts = [];
  const skipped = [];
  const excluded = [];
  if (skillLinks.sources !== undefined) alerts.push({ kind: 'sources', message: 'skillLinks names both discover and sources; discovery decides and sources is ignored, so remove sources' });
  for (const [name, reason] of exclude) if (typeof reason !== 'string' || !reason.trim()) alerts.push({ kind: 'exclude-reason', repository: name, message: 'skillLinks.exclude names ' + name + ' without a reason; write why its skills stay off' });

  const groups = new Map();
  // Every repository this machine holds a checkout or a deployment of, linked or not.
  const held = new Set();
  const shipping = (checkout) => {
    const problems = [];
    const found = skillFolders(checkout, (message) => problems.push(message)).map((dir) => ({ dir, skills: findSkills(dir) })).filter((f) => f.skills.length);
    return found.length ? { sources: found.map((f) => f.dir), skills: found.flatMap((f) => f.skills), problems } : null;
  };
  // What each folder name under the roots is a checkout of, a checkout that ships no skill included.
  const origins = new Map();
  // The names whose deployments already raised an alert, so none of them is chosen further down.
  const undecided = new Set();
  for (const root of roots) {
    let entries;
    try { entries = readdirSync(root, { withFileTypes: true }); } catch (e) {
      if (e.code === 'ENOENT' && roots.some(here)) skipped.push({ checkout: root, cause: CAUSES.root });
      else alerts.push({ kind: 'root', code: e.code, message: 'the discover root ' + root + ' cannot be read (' + (e.code ?? e.message) + '), so nothing under it is linked' });
      continue;
    }
    for (const e of entries.filter((x) => x.isDirectory()).sort(byName)) {
      const editable = path.join(root, e.name);
      let checkout = editable;
      if (!here(path.join(checkout, '.git'))) continue;
      if (lower(e.name).endsWith('.local')) { skipped.push({ checkout, cause: CAUSES.local }); continue; }
      const repo = gitHubRepo(originOf(checkout, env));
      if (repo) held.add(lower(repo.owner + '/' + repo.name));
      if (!repo || !owners.has(lower(repo.owner))) { skipped.push({ checkout, cause: CAUSES.owner, ...(repo ? { repository: repo.owner + '/' + repo.name } : {}) }); continue; }
      const repository = repo.owner + '/' + repo.name;
      origins.set(lower(e.name), repo);
      checkout = runtimeCheckout(checkout, localRoots, alerts);
      if (!checkout) { undecided.add(lower(e.name)); continue; }
      const ships = shipping(checkout);
      if (!ships) { skipped.push({ checkout, cause: CAUSES.none, repository }); continue; }
      const key = lower(repository);
      if (!groups.has(key)) groups.set(key, { ...repo, repository, checkouts: [] });
      groups.get(key).checkouts.push({ root, checkout, editable, folder: e.name, ...ships });
    }
  }
  const served = new Set([...groups.values()].flatMap((g) => g.checkouts.map((c) => lower(path.basename(c.checkout)))));
  // A sparse deployment made before its marketplace file came along names no plugin folder; what it holds is what was published to it.
  const holding = (dir) => {
    const skills = findSkills(dir).filter((skill) => skill !== dir);
    return skills.length ? { sources: [...new Set(skills.map((skill) => path.dirname(skill)))], skills, problems: [] } : null;
  };
  const deployed = deployments(deployRoots);
  for (const { dir, name } of deployed) {
    if (served.has(lower(name)) || undecided.has(lower(name))) continue;
    if (deployed.some((d) => d.dir !== dir && lower(d.name) === lower(name))) {
      undecided.add(lower(name));
      alerts.push(manyDeployments(name, deployed.filter((d) => lower(d.name) === lower(name)).map((d) => d.dir)));
      continue;
    }
    const ships = shipping(dir) ?? holding(dir);
    if (!ships) continue;
    const recorded = gitHubRepo(originOf(dir, env)), repo = recorded ?? origins.get(lower(name));
    if (!repo || !owners.has(lower(repo.owner))) {
      alerts.push({ kind: 'unpublished', checkout: dir, message: name + ' is deployed at ' + dir + ' and no checkout under ' + roots.join(', ') + ' publishes it, so its skills stay at the commit it holds; '
        + (repo ? repo.owner + ' is not one of the owners' : 'record its repository with git -C "' + dir + '" remote add origin <url>, or remove the deployment') });
      continue;
    }
    const repository = repo.owner + '/' + repo.name, key = lower(repository);
    held.add(key);
    if (groups.has(key)) { skipped.push({ checkout: dir, cause: CAUSES.other, repository }); continue; }
    groups.set(key, { ...repo, repository, checkouts: [{ checkout: dir, editable: dir, folder: name, ...ships, ...(recorded ? {} : { origin: 'https://github.com/' + repository + '.git' }) }] });
  }
  const candidates = [];
  for (const g of groups.values()) {
    const named = exclusion(skillLinks, g.owner, g.name);
    if (named) { excluded.push({ repository: g.repository, checkouts: g.checkouts.map((c) => c.checkout), reason: typeof named[1] === 'string' ? named[1] : '' }); continue; }
    const chosen = serving(g.checkouts, g.name, d.prefer);
    if (!chosen) {
      alerts.push({ kind: 'ambiguous', repository: g.repository, checkouts: g.checkouts.map((c) => c.checkout), message: g.repository + ' has ' + g.checkouts.length + ' checkouts (' + g.checkouts.map((c) => c.folder).join(', ') + ') and none is named ' + g.name + ' or chosen by skillLinks.discover.prefer, so none is linked; name the one that serves it in prefer' });
      continue;
    }
    for (const c of g.checkouts) if (c !== chosen) skipped.push({ checkout: c.checkout, cause: CAUSES.other, repository: g.repository, servedBy: chosen.checkout });
    // The other checkouts of the same repository: a link into one of them is this source's own link, made while that one served it.
    const siblings = [...new Set(g.checkouts.flatMap((c) => [c.editable, c.checkout]))].filter((dir) => dir !== chosen.checkout);
    candidates.push({ repository: g.repository, owner: g.owner, name: g.name, checkout: chosen.checkout, siblings, sources: chosen.sources, skills: chosen.skills, problems: chosen.problems, ...(chosen.origin ? { origin: chosen.origin } : {}) });
  }
  // A root that is there and cannot be read may hold any of them, so none is called missing.
  const missing = alerts.some((a) => a.kind === 'root' && a.code !== 'ENOENT') ? [] : recorded(skillLinks).filter((r) => !held.has(lower(r)));
  return { roots, candidates, excluded, skipped, alerts, missing };
}

// gh as a terminal finds it: a batch file on Windows (a shim) runs through cmd.exe, anything else is started directly.
function ghCommand(env) {
  if (process.platform !== 'win32') return { file: 'gh' };
  const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH');
  const exts = String(env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean);
  for (const dir of String(key ? env[key] : '').split(';').map((x) => x.replace(/^"|"$/g, '')).filter(Boolean)) {
    for (const ext of exts) {
      const file = path.join(dir, 'gh' + ext);
      if (existsSync(file)) return /^\.(bat|cmd)$/i.test(ext) ? { file: env.ComSpec ?? env.COMSPEC ?? 'cmd.exe', batch: file } : { file };
    }
  }
  return null;
}

const SAFE = /^[A-Za-z0-9._-]+$/;
function invocation(cmd, c) {
  const args = ['api', 'repos/' + c.owner + '/' + c.name];
  if (cmd.batch) return { file: cmd.file, args: ['/d', '/s', '/c', '""' + cmd.batch + '" ' + args.join(' ') + '"'], verbatim: true };
  return { file: cmd.file, args, verbatim: false };
}

// What gh answered, as { archived, fork } or { error }.
function stateOf({ status, stdout, stderr, error }) {
  if (error) return { error: error.code === 'ENOENT' ? 'gh is not on PATH' : error.message };
  if (status !== 0) return { error: String(stderr || stdout || '').trim().split(/\r?\n/).pop() || 'gh exited ' + status };
  let answer;
  try { answer = JSON.parse(stdout); } catch { return { error: 'gh printed something that is not JSON' }; }
  if (typeof answer?.archived !== 'boolean' || typeof answer?.fork !== 'boolean') return { error: 'gh answered without archived and fork' };
  return { archived: answer.archived, fork: answer.fork };
}

const options = (env, verbatim) => ({ encoding: 'utf8', windowsHide: true, env, timeout: 60_000, maxBuffer: 8 * 1024 * 1024, windowsVerbatimArguments: verbatim });

function readSync(cmd, c, env) {
  if (!cmd) return { error: 'gh is not on PATH' };
  if (!SAFE.test(c.owner) || !SAFE.test(c.name)) return { error: 'the repository name cannot be asked for' };
  const { file, args, verbatim } = invocation(cmd, c);
  return stateOf(spawnSync(file, args, options(env, verbatim)));
}

function readAsync(cmd, c, env) {
  if (!cmd) return Promise.resolve({ error: 'gh is not on PATH' });
  if (!SAFE.test(c.owner) || !SAFE.test(c.name)) return Promise.resolve({ error: 'the repository name cannot be asked for' });
  const { file, args, verbatim } = invocation(cmd, c);
  return new Promise((resolve) => execFile(file, args, options(env, verbatim), (err, stdout, stderr) => {
    resolve(stateOf({ status: err ? (typeof err.code === 'number' ? err.code : null) : 0, stdout, stderr, error: err && typeof err.code !== 'number' ? err : null }));
  }));
}

// The skill names two sources ship: an alert each, and a name neither links.
function withCollisions(result) {
  const shipping = new Map();
  for (const l of result.linked) for (const s of l.skills) shipping.set(path.basename(s), [...(shipping.get(path.basename(s)) ?? []), { folder: s, by: l.repository ?? l.checkout }]);
  result.collisions = [...shipping].filter(([, at]) => at.length > 1).map(([name]) => name).sort();
  for (const name of result.collisions) result.alerts.push({ kind: 'collision', skill: name, folders: shipping.get(name).map((s) => s.folder), message: 'the skill ' + name + ' is in ' + shipping.get(name).map((s) => s.by).join(' and ') + ', so neither links it until one of them renames or drops it' });
  for (const l of result.linked) l.count = l.skills.filter((s) => !result.collisions.includes(path.basename(s))).length;
  return result;
}

// A profile that lists its sources: each as written, with no GitHub read.
function listed({ skillLinks, home }) {
  const linked = [];
  const alerts = [];
  for (const s of skillLinks.sources ?? []) {
    const source = expandHome(s, home);
    const skills = findSkills(source);
    if (!here(source)) alerts.push({ kind: 'missing', message: source + ' is listed in skillLinks.sources and is not here; clone it or remove the line' });
    else if (!skills.length) alerts.push({ kind: 'missing', message: 'no skill under ' + source + ', which skillLinks.sources lists' });
    else linked.push({ repository: null, checkout: path.dirname(source), sources: [source], skills });
  }
  return withCollisions({ mode: 'sources', roots: [], linked, excluded: [], skipped: [], alerts, missing: [] });
}

function finish(scanned, states) {
  const linked = [];
  const skipped = [...scanned.skipped];
  const alerts = [...scanned.alerts];
  scanned.candidates.forEach((c, i) => {
    const s = states[i];
    if (s.error) alerts.push({ kind: 'github', repository: c.repository, checkout: c.checkout, message: c.repository + ' at ' + c.checkout + ': GitHub could not be read (' + s.error + '), so it is not linked and the links it already has stay' });
    else if (s.archived) skipped.push({ checkout: c.checkout, cause: CAUSES.archived, repository: c.repository });
    else if (s.fork) skipped.push({ checkout: c.checkout, cause: CAUSES.fork, repository: c.repository });
    else {
      const { problems, ...source } = c;
      for (const problem of problems) alerts.push({ kind: 'plugin', repository: c.repository, checkout: c.checkout, message: c.repository + ': ' + problem + ', so the skills it names are not linked' });
      linked.push(source);
    }
  });
  skipped.sort((a, b) => (a.checkout < b.checkout ? -1 : a.checkout > b.checkout ? 1 : 0));
  return withCollisions({ mode: 'discover', roots: scanned.roots, linked, excluded: scanned.excluded, skipped, alerts, missing: scanned.missing });
}

// The sources of a profile's skillLinks: { mode, roots, linked: [{ repository, checkout, sources, skills, count }], excluded, skipped,
// alerts, collisions, missing }: one entry per repository, its sources the skill folders it ships from. linked is what every caller
// links; collisions are the names none of them links; missing is scan's. known keeps what GitHub said per repository, for a caller
// that discovers again.
export function discoverSync({ skillLinks = {}, home, env = process.env, known = new Map() }) {
  if (!skillLinks.discover) return listed({ skillLinks, home });
  const scanned = scan({ skillLinks, home, env });
  const cmd = scanned.candidates.length ? ghCommand(env) : null;
  return finish(scanned, scanned.candidates.map((c) => {
    const state = known.get(lower(c.repository)) ?? readSync(cmd, c, env);
    if (!state.error) known.set(lower(c.repository), state);
    return state;
  }));
}

// The same, with the GitHub reads made at once.
export async function discover({ skillLinks = {}, home, env = process.env, publishing = false }) {
  if (!skillLinks.discover) return listed({ skillLinks, home });
  const scanned = scan({ skillLinks, home, env, publishing });
  const cmd = scanned.candidates.length ? ghCommand(env) : null;
  return finish(scanned, await Promise.all(scanned.candidates.map((c) => readAsync(cmd, c, env))));
}

