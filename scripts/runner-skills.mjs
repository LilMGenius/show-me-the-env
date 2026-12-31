#!/usr/bin/env node
// Keeps each runner's skill folders linked to this machine's skill sources. A runner holds no sign-in, so it cannot clone a private
// skill repository: each source checkout's committed main is pushed to a bare copy on the runner, checked out there sparsely (its
// skill folders) and linked with link-skills into the runner user's ~/.agents/skills, where the Codex sessions a runner starts read
// their personal skills. Codex plugin skills a runner session names come from this machine's
// plugin cache, newest version, copied by plugin and version and linked beside them; a source skill of the same name is left to that
// copy, since the sessions name it by its plugin and one folder name holds one link. A folder an earlier hand copy left under a
// source skill's name is moved aside whole, never deleted, since link-skills refuses to displace what it did not create. A source
// named with --install <source>=<script> needs its full checkout. Expand that same skill source and run the installer
// there, so its hooks and the worker cannot diverge. The local publisher runs the script only at the same revision.
//   node scripts/runner-skills.mjs --host <ssh alias>... [--root <runner folder>] [--source <checkout>/skills ... | --no-sources]
//                                  [--exclude <checkout>]... [--plugin <plugin>/<skill>]... [--install <source>=<script>]...
//                                  [--data-root <profile>] [--refresh] [--dry-run]
// Without either source flag, read the profile: the sources its skillLinks.discover finds (scripts/skill-sources.mjs, installed
// beside this script), a skill name two of them ship left off every runner, or the skillLinks.sources it still lists. --exclude
// names a source's checkout folder or, for a discovered one, its repository. Discovery refreshes origin/main before publishing;
// --refresh does the same for a listed or explicit source. --dry-run uses the refs already on disk. A host
// named local runs every step on this machine instead of over ssh (ignored-sync reads the name the same way), so a sync can be tried
// against a folder of its own.
// Each source and each skill stands alone: one that cannot be fetched, pushed, moved or linked is named with its reason, the paths of
// the edits in its way included, and left as it is, while the rest goes on. A skill an enabled plugin of the host ships is linked by
// nothing here, and a link of these tasks under its name is taken away. A host that does not answer is AWAY, which is no failure.
// Exit 0 when every host that answered links every expected skill, 1 when one does not, 2 on a usage error. Each run ends with an end
// line, and a run over the profile's own runners lists what failed where the profile's skillLinks.alarms says (scripts/task-alarms.mjs).
//   node scripts/runner-skills.mjs --log-check <log> [--data-root <profile>]
// reads the last run the task wrote to <log> against the profile's skillLinks.runners: it exits 0 when that run ended within two
// hours and every runner that answered has its PASS line and one for each install, as does local for each install, and 1 naming the
// machine and the FAIL or missing line otherwise, so a machine whose install failed, or that no run reached, is reported where
// verification reads it.
import { execFile, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs, promisify } from 'node:util';
import { awayReason, runnerRoots } from './runner-roots.mjs';
import { encodePlan, readResults } from './runner-sources.mjs';
import { alarmId, wordsId, writeAlarms } from './task-alarms.mjs';

const USAGE = 'usage: node scripts/runner-skills.mjs --host <ssh alias>... [--root <runner folder>] [--source <checkout>/skills ... | --no-sources] [--exclude <checkout>]... [--plugin <plugin>/<skill>]... [--install <source>=<script>]... [--data-root <profile>] [--refresh] [--dry-run], or --log-check <log> [--data-root <profile>]';
let values;
try {
  ({ values } = parseArgs({ options: { host: { type: 'string', multiple: true }, root: { type: 'string' }, source: { type: 'string', multiple: true }, 'no-sources': { type: 'boolean' }, exclude: { type: 'string', multiple: true }, plugin: { type: 'string', multiple: true }, install: { type: 'string', multiple: true }, 'data-root': { type: 'string' }, refresh: { type: 'boolean' }, 'dry-run': { type: 'boolean' }, 'log-check': { type: 'string' } } }));
  if (values.source && values['no-sources']) throw new Error('--source and --no-sources are mutually exclusive');
} catch (e) { console.error(e.message + '\n' + USAGE); process.exit(2); }
const dataRoot = () => values['data-root'] ?? process.env.AGENV_DATA_ROOT ?? path.join(os.homedir(), '.agenv');
const readProfile = () => JSON.parse(fs.readFileSync(path.join(dataRoot(), 'manifest.json'), 'utf8').replace(/^\uFEFF/, ''));

// Keep the configured alias in reports. A publisher that is itself a runner uses the local transport only for
// its own registered alias. No localhost SSH alias, second install or separate machine-specific profile is needed.
function ownAlias() {
  if (!values['data-root'] && !process.env.AGENV_DATA_ROOT) return;
  const file = path.join(dataRoot(), 'secrets', 'machines.json');
  if (!fs.existsSync(file)) return;
  const { machines } = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  const matches = (machines ?? []).filter((m) => m.host?.toLowerCase() === os.hostname().toLowerCase());
  if (matches.length > 1) throw new Error('multiple machine registrations for this host');
  return matches[0]?.reach?.ssh;
}
const alias = ownAlias();
const isLocal = (host) => host === 'local' || host === alias;

// The last run in the task's log, read against the runners and installs the profile names. Every line a run writes opens with the
// Seoul time it was written; a line without one is what the run printed on a refusal (a usage error, a source with no origin/main).
function logCheck(file) {
  let runners;
  try { runners = readProfile().skillLinks?.runners; } catch (e) { console.log('runner skill check: no profile manifest in ' + dataRoot() + ' (' + e.message + ')'); return 2; }
  const hosts = (runners?.hosts ?? []).filter(Boolean), installs = (runners?.install ?? []).filter(Boolean).map((s) => String(s).split('=')[0]);
  if (!hosts.length) { console.log('the profile names no runner under skillLinks.runners, so no runner skill run is expected'); return 0; }
  let text;
  try { text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''); } catch { console.log('runner skill log ' + file + ' is missing: the agenv-runner-skills task never ran, so no runner of ' + hosts.join(', ') + ' is known to hold its skills or installs'); return 1; }
  const stamp = /^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}) (.*)$/;
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const timed = lines.map((l) => stamp.exec(l)).filter(Boolean).map((m) => ({ at: Date.parse(m[1].replace(' ', 'T') + '+09:00'), text: m[2] }));
  const refusal = lines.filter((l) => !stamp.test(l)).at(-1);
  const problems = [];
  const gone = new Set();
  if (!timed.length) problems.push('the last run wrote no line of its own' + (refusal ? ': ' + refusal : ''));
  else {
    const hours = (Date.now() - timed[0].at) / 3_600_000;
    if (hours > 2) problems.push('the last run is ' + hours.toFixed(1) + ' hours old: the agenv-runner-skills task stopped');
    if (!timed.some((l) => /^end /.test(l.text))) problems.push('the last run has no end line, so it was cut off' + (refusal ? ': ' + refusal : ''));
    if (!/^end every runner( that answered)? passed/.test(timed.at(-1)?.text ?? '')) problems.push('the last run did not finish successfully');
  }
  // The machine that runs the task installs from its own checkouts in the same run and writes the host local, unless the profile
  // names local as a runner, which already reads its install lines.
  const machines = installs.length && !hosts.some(isLocal) ? [...hosts, 'local'] : hosts;
  for (const host of machines) {
    const own = timed.filter((l) => l.text.startsWith(host + ' ')).map((l) => l.text);
    if (own.some((l) => l.startsWith(host + ' AWAY '))) { gone.add(host); continue; }
    if (!own.length && (hosts.includes(host) || !timed.length)) { if (timed.length) problems.push(host + ': no result in the last run'); continue; }
    for (const f of own.filter((l) => l.startsWith(host + ' FAIL'))) problems.push(f);
    if (hosts.includes(host) && !own.some((l) => /^\S+ (PASS|FAIL) ~\//.test(l))) problems.push(host + ': no skill folder result');
    for (const name of installs) if (!own.some((l) => new RegExp('^\\S+ (PASS|FAIL) install ' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ' ').test(l))) problems.push(host + ': no install ' + name + ' result');
  }
  if (problems.length) { console.log(problems.join('\n')); return 1; }
  const here = hosts.length - gone.size;
  console.log(here + ' runner' + (here === 1 ? '' : 's') + ' linked every expected skill' + (installs.length ? ' and passed install ' + installs.join(', ') + ', this machine included,' : '') + ' in the run of ' + new Date(timed[0].at).toLocaleString('sv-SE', { timeZone: 'Asia/Seoul' }) + (gone.size ? '; away: ' + [...gone].join(', ') : ''));
  return 0;
}
if (values['log-check']) process.exit(logCheck(values['log-check']));

const hosts = values.host ?? [];
if (!hosts.length) { console.error(USAGE); process.exit(2); }
let rootsByHost;
try { rootsByHost = runnerRoots(hosts, values.root ?? readProfile().skillLinks?.runners?.root); } catch (e) { console.error(e.message + '\n' + USAGE); process.exit(2); }

const home = os.homedir().replaceAll('\\', '/');
async function profileSources() {
  const manifest = readProfile();
  if (!manifest.skillLinks?.discover) return { sources: (manifest.skillLinks?.sources ?? []).map((s) => s.replaceAll('{HOME}', home)) };
  const { discover, skillFolders } = await import(new URL('./skill-sources.mjs', import.meta.url).href);
  const found = await discover({ skillLinks: manifest.skillLinks, home: os.homedir(), publishing: true });
  const kept = found.linked.filter((l) => !(values.exclude ?? []).some((x) => x === path.basename(l.checkout) || x.toLowerCase() === l.name.toLowerCase()));
  return {
    sources: kept.flatMap((l) => l.sources),
    unrecorded: kept.filter((l) => l.origin).map((l) => ({ checkout: l.checkout, origin: l.origin })),
    retired: found.excluded.filter((item) => item.reason.trim()).flatMap((item) => item.checkouts.flatMap((checkout) =>
      skillFolders(checkout).map((folder) => path.relative(path.dirname(checkout), folder).replaceAll('\\', '/')))),
    discovered: true,
    pluginSpecs: manifest.skillLinks?.runners?.plugins ?? [],
    pluginsByHost: manifest.skillLinks?.runners?.pluginsByHost,
    alerts: found.alerts.filter((a) => a.kind !== 'collision'),
  };
}
const git = (args, timeout = 1800000) => spawnSync('git', args, { encoding: 'utf8', windowsHide: true, timeout });
const recordOrigin = (dir, url) => { if (url && git(['-C', dir, 'config', '--get', 'remote.origin.url']).status === 1) git(['-C', dir, 'remote', 'add', 'origin', url]); };
const excluded = new Set(values.exclude ?? []);
// A source's checkout is its git top level, and its path inside that checkout is what a runner checks out and links, so a source
// deeper than <checkout>/skills (one skill folder of a nested plugin) is planned under its own repository, not its parent folder.
const checkoutOf = (dir) => {
  const real = fs.realpathSync.native(dir), top = git(['-C', real, 'rev-parse', '--show-toplevel']).stdout.trim();
  const repo = top ? path.resolve(top) : path.dirname(real), sub = path.relative(repo, real).replaceAll('\\', '/');
  return sub && !sub.startsWith('..') && !path.isAbsolute(sub) ? { repo, sub } : { repo: path.dirname(real), sub: path.basename(real) };
};
const fromProfile = values['no-sources'] || values.source ? null : await profileSources();
const sources = (values['no-sources'] ? [] : values.source ?? fromProfile.sources).map((s) => path.resolve(s)).filter((s) => fs.existsSync(s)).map(checkoutOf).filter((s) => !excluded.has(path.basename(s.repo)));
// Each source checkout once, with every path inside it that holds its skills (its skills folder, an exported plugin's skills folder),
// the commit its origin/main names, and the skill names that commit holds under them.
const subsOf = new Map();
for (const { repo, sub } of sources) subsOf.set(repo, [...new Set([...(subsOf.get(repo) ?? []), sub])]);
const oddSub = [...subsOf.values()].flat().find((s) => !/^[\w./-]+$/.test(s) || s.split('/').includes('..'));
if (oddSub !== undefined) { console.error('a skill folder path the runner checkout cannot take: ' + oddSub); process.exit(2); }
const say = (...a) => console.log(new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Seoul' }) + ' ' + a.join(' '));
// What this run could not do, each said as a FAIL line where it happened, and the hosts that did not answer.
const faults = [], away = [];
const fault = (id, said) => { faults.push({ id: alarmId(id), summary: said.replace(' FAIL ', ': ') }); say(said); };
// The sources no commit could be read for, by checkout name: they stay on every host at the commit they hold.
const unpublished = new Map();
const fresh = new Map();
if (!values['dry-run']) for (const { checkout, origin } of fromProfile?.unrecorded ?? []) recordOrigin(checkout, origin);
if ((fromProfile?.discovered || values.refresh) && !values['dry-run']) {
  const exec = promisify(execFile);
  // Every source is fetched at once, and on 2026-12-25 one of fourteen passed 30 s on a machine at 90% load, so each gets four times that.
  const limit = 120_000;
  const opts = { encoding: 'utf8', windowsHide: true, timeout: limit, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' } };
  const repos = [...subsOf.keys()];
  const ref = 'refs/agenv/publish/' + randomUUID();
  const refreshed = await Promise.allSettled(repos.map(async (repo) => {
    const at = (...args) => exec('git', ['-C', repo, ...args], opts);
    try {
      await at('fetch', '--no-tags', '--no-write-fetch-head', '--refmap=', 'origin', 'refs/heads/main:' + ref);
      const revision = await at('rev-parse', '--verify', ref + '^{commit}');
      fresh.set(repo, revision.stdout.trim());
    } finally {
      await at('update-ref', '-d', ref);
    }
  }));
  const failures = refreshed.flatMap((result, i) => result.status === 'rejected' ? [[repos[i], result.reason]] : []);
  const why = (error) => (error.killed ? 'no answer within ' + limit / 1000 + ' s' : error.stderr?.split(/\r?\n/).find((l) => /^(fatal|error|ssh|remote):/.test(l)) ?? error.message.split('\n')[0]);
  for (const [repo, error] of failures) unpublished.set(path.basename(repo), why(error));
}
const planned = [...subsOf].filter(([repo]) => !unpublished.has(path.basename(repo))).map(([repo, subs]) => {
  const name = path.basename(repo);
  const sha = fresh.get(repo) ?? git(['-C', repo, 'rev-parse', '--verify', '--quiet', 'origin/main^{commit}']).stdout.trim();
  const files = sha ? git(['-C', repo, 'ls-tree', '-r', '--name-only', sha, '--', ...subs]).stdout.split('\n').filter((f) => f.endsWith('/SKILL.md')) : [];
  // linked is the folders that still hold a skill at this commit; one whose last skill was deleted is checked out and links nothing.
  return { repo, name, subs, sha, skills: files.map((f) => f.split('/').at(-2)), linked: subs.filter((sub) => files.some((f) => f.startsWith(sub + '/'))) };
});
const unready = planned.filter((p) => !p.sha);
if (unready.length && !fromProfile) { console.error('no origin/main in ' + unready.map((p) => p.repo).join(', ') + '; fetch it first'); process.exit(2); }
for (const p of unready) unpublished.set(p.name, 'no origin/main in ' + p.repo);
const plan = planned.filter((p) => p.sha);
const shipped = plan.flatMap((p) => p.skills);
// Each install: a planned source by its checkout's name and a script path inside it that the planned commit holds.
const installs = (values.install ?? []).map((spec) => {
  const [name, script, ...rest] = spec.split('=');
  const source = plan.find((p) => p.name === name);
  if (rest.length || !name || !script || !/^[\w.-]+$/.test(name) || !/^[\w./-]+\.m?js$/.test(script) || script.split('/').includes('..')) { console.error('--install takes <source>=<script>, got ' + spec + '\n' + USAGE); process.exit(2); }
  if (unpublished.has(name)) return { name, script };
  if (!source) { console.error('--install names ' + name + ', which is no planned source\n' + USAGE); process.exit(2); }
  if (git(['-C', source.repo, 'cat-file', '-e', source.sha + ':' + script]).status !== 0) { console.error('--install: ' + name + '@' + source.sha.slice(0, 9) + ' holds no ' + script); process.exit(2); }
  return { name, script };
});
const cache = path.join(os.homedir(), '.codex', 'plugins', 'cache');
const dirs = (d) => { try { return fs.readdirSync(d, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name); } catch { return []; } };
const byVersion = (a, b) => a.localeCompare(b, 'en', { numeric: true });
const validPlugin = (spec) => typeof spec === 'string' && /^\w[\w.-]*\/\w[\w.-]*$/.test(spec);
function cachedPlugin(spec) {
  if (!validPlugin(spec)) { console.error('--plugin takes <plugin>/<skill>, got ' + spec + '\n' + USAGE); process.exit(2); }
  const [plugin, skill] = spec.split('/');
  for (const market of dirs(cache)) {
    if (!dirs(path.join(cache, market)).includes(plugin)) continue;
    const version = dirs(path.join(cache, market, plugin)).sort(byVersion).filter((v) => fs.existsSync(path.join(cache, market, plugin, v, 'skills', skill, 'SKILL.md'))).at(-1);
    if (version) return { plugin, skill, version, from: path.join(cache, market, plugin, version, 'skills', skill) };
  }
  return { plugin, skill, missing: true };
}
// With discovery, a skill name two sources ship at their origin/main links from neither on a runner either, and a source skill a
// --plugin copy supplies is left to that copy. The checkouts themselves are not asked: a runner gets what is published, and one
// checkout a week behind still held a skill its repository had moved elsewhere (2026-12-25).
const twice = fromProfile?.discovered ? [...new Set(shipped.filter((n, i) => shipped.indexOf(n) !== i))].sort() : [];
const profilePlugins = fromProfile?.pluginSpecs;
const selectedPluginSpecs = [...new Set(values.plugin ?? [])].sort();
const authoritativePluginSelection = fromProfile?.discovered && Array.isArray(profilePlugins)
  && JSON.stringify([...new Set(profilePlugins)].sort()) === JSON.stringify(selectedPluginSpecs);
const retired = authoritativePluginSelection ? fromProfile.retired : [];
if (retired.some((dir) => !/^[\w./ -]+$/.test(dir) || dir.split('/').includes('..'))) {
  console.error('invalid excluded runner source path');
  process.exit(2);
}
const additions = authoritativePluginSelection ? fromProfile.pluginsByHost : undefined;
if (additions !== undefined && (!additions || typeof additions !== 'object' || Array.isArray(additions)
  || Object.entries(additions).some(([host, specs]) => !/^\w[\w.-]*$/.test(host) || !Array.isArray(specs)
    || !specs.every(validPlugin)))) {
  console.error('skillLinks.runners.pluginsByHost must map SSH aliases to lists of plugin/skill names');
  process.exit(2);
}
function selection(specs) {
  const plugins = [...new Set(specs)].map(cachedPlugin);
  const selected = plugins.map((p) => p.skill);
  if (new Set(selected.map((name) => name.toLowerCase())).size !== selected.length) {
    console.error('Two plugins select the same runner skill: ' + specs.join(', '));
    process.exit(2);
  }
  const toPlugins = [...new Set(shipped.filter((n) => selected.includes(n)))].sort();
  const skip = [...new Set([...twice, ...toPlugins])].sort();
  return { plugins, toPlugins, skip, expected: [...new Set(shipped.filter((n) => !skip.includes(n))), ...selected] };
}
const shared = selection(values.plugin ?? []);
const byHost = new Map(hosts.map((host) => {
  const key = host.split('@').at(-1);
  const extra = additions && Object.hasOwn(additions, key) ? additions[key] : [];
  return [host, extra.length ? selection([...selectedPluginSpecs, ...extra]) : shared];
}));
const describe = ({ plugins }) => plugins.map((p) => p.plugin + ':' + p.skill + (p.missing ? ' (not in the plugin cache here)' : '@' + p.version)).join(', ') || 'none';
say('sources', plan.map((p) => p.name + '@' + p.sha.slice(0, 9) + ' ' + p.skills.length).join(', ') + ' | plugins', describe(shared) + (installs.length ? ' | installs ' + installs.map((i) => i.name + ':' + i.script).join(', ') : ''));
// The one skill folder of a runner user's home every link below goes into.
const skillRoot = '.agents/skills';
say('links into', '~/' + skillRoot);
if (retired.length) say('retire links from excluded runner sources', retired.join(', '));
for (const a of fromProfile?.alerts ?? []) say('discovery alert', a.message);
if (twice.length) say('left off every runner, shipped by two sources:', twice.join(', '));
if (shared.toPlugins.length) say('left to the plugin copy on every runner, which --plugin supplies:', shared.toPlugins.join(', '));
if (values['dry-run']) {
  if ([...byHost.values()].every((s) => s === shared)) say('dry run: would sync', shared.expected.length, 'skills to', [...rootsByHost].map(([host, root]) => host + ':' + root).join(', '));
  else for (const [host, root] of rootsByHost) say('dry run: would sync', byHost.get(host).expected.length, 'skills to', host + ':' + root, '| plugins', describe(byHost.get(host)));
  process.exit([...byHost.values()].some((s) => s.plugins.some((p) => p.missing)) ? 1 : 0);
}

// The ssh and scp this machine's git uses, so the runner aliases in ~/.ssh/config resolve the same way for all three.
const tool = (name) => { const g = path.join(process.env.ProgramFiles ?? 'C:/Program Files', 'Git', 'usr', 'bin', name + '.exe'); return fs.existsSync(g) ? g : name; };
const ssh = tool('ssh'), scp = tool('scp');
const clean = (s) => String(s ?? '').replace(/#< CLIXML[\s\S]*$/, '').trim();

const ps = (host, script, timeout = 900000) => {
  const shell = ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from("[Console]::OutputEncoding=[Text.Encoding]::UTF8; $ProgressPreference='SilentlyContinue'; " + script, 'utf16le').toString('base64')];
  const options = { encoding: 'utf8', windowsHide: true, timeout };
  return isLocal(host) ? spawnSync('powershell', shell, options) : spawnSync(ssh, ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', host, 'powershell', ...shell], options);
};
// Copies a file to the path <to>, or a folder into the folder <to> under its own name, on the host: scp for a runner, a plain copy for local.
const send = (host, from, to) => {
  if (!isLocal(host)) return spawnSync(scp, ['-q', '-r', '-o', 'BatchMode=yes', from, host + ':' + to], { encoding: 'utf8', windowsHide: true, timeout: 300000 }).status;
  try {
    const folder = fs.statSync(from).isDirectory();
    fs.cpSync(from, folder ? path.join(to, path.basename(from)) : to, { recursive: folder });
    return 0;
  } catch { return 1; }
};
// The files each runner runs from its own bin folder, sent when their bytes differ from the ones beside this script.
const SENT = ['link-skills.mjs', 'plugin-skills.mjs', 'runner-sources.mjs', 'task-alarms.mjs', 'checkouts.mjs'].map((name) => {
  const from = path.join(import.meta.dirname, name);
  return { name, from, hash: createHash('sha256').update(fs.readFileSync(from)).digest('hex').toUpperCase() };
});
const lines = (s) => clean(s).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
const short = (sha) => (sha ? sha.slice(0, 9) : 'nothing');
// The skill names a host's own enabled plugins list there. A list that cannot be read is said by the link pass, which leaves what it
// cannot judge, so nothing is dropped here.
const pluginNames = (host, root) => {
  try { return new Set(JSON.parse(lines(ps(host, "node '" + root + "/bin/plugin-skills.mjs' --host codex").stdout).at(-1)).names); } catch { return new Set(); }
};
for (const [name, reason] of unpublished) fault('source-' + name, 'FAIL fetch ' + name + ' ' + reason);
for (const [host, root] of rootsByHost) {
  const { plugins, skip } = byHost.get(host);
  const fail = (what, ...said) => fault([what, host].join('-'), host + ' FAIL ' + said.join(' '));
  if (!isLocal(host)) {
    const reached = ps(host, "'here'", 60000), gone = awayReason(reached);
    if (gone) { away.push({ host, reason: gone }); say(host, 'AWAY', gone + '; nothing was tried there'); continue; }
    if (reached.status !== 0) { fail('reach', 'reach', clean(reached.stderr || reached.error?.message || 'ssh exited ' + reached.status).slice(-300)); continue; }
  }
  say(host, 'prepare', lines(ps(host, "New-Item -ItemType Directory -Force '" + root + "/bin','" + root + "/skill-src' | Out-Null; " + plan.map((p) => "if (-not (Test-Path '" + root + '/' + p.name + ".git')) { git init --bare -q '" + root + '/' + p.name + ".git'; 'created " + p.name + "' }").join('; ')).stdout).join(' | ') || 'ready');
  const held = new Set(lines(ps(host, SENT.map((f) => "if ((Test-Path '" + root + '/bin/' + f.name + "') -and (Get-FileHash -Algorithm SHA256 '" + root + '/bin/' + f.name + "').Hash -eq '" + f.hash + "') { '" + f.name + "' }").join('; ')).stdout));
  const unsent = SENT.filter((f) => !held.has(f.name) && send(host, f.from, root + '/bin/' + f.name) !== 0);
  if (unsent.length) { fail('scripts', 'script copy', unsent.map((f) => f.name).join(', ')); continue; }

  // One source that cannot move is named and stays as it is, with the links it has. Everything after it runs for the rest.
  const unmoved = new Map();
  const stays = (p, what, ...said) => { unmoved.set(p.name, said.join(' ')); fail('source-' + p.name, what, p.name, ...said); };
  for (const p of plan) {
    // A stale sender cannot move an active runner back to an ancestor of its installed main.
    const pushed = git(['-C', p.repo, 'push', '-q', ...(isLocal(host) ? [] : ['--receive-pack=git receive-pack']), (isLocal(host) ? '' : host + ':') + root + '/' + p.name + '.git', p.sha + ':refs/skills/main']);
    if (pushed.status !== 0) stays(p, 'push', clean(pushed.stderr).slice(-300));
    // The deployment here outlives the checkout it was published from, and its own origin then says what it is (scripts/skill-sources.mjs).
    else if (isLocal(host)) recordOrigin(root + '/' + p.name + '.git', git(['-C', p.repo, 'config', '--get', 'remote.origin.url']).stdout.trim());
  }
  if (retired.length) {
    const flags = retired.map((dir) => " --retire-source '" + root + "/skill-src/" + dir + "'").join('');
    const result = ps(host, "node '" + root + "/bin/link-skills.mjs'" + flags + " --target (Join-Path $HOME '" + skillRoot + "') --apply; exit $LASTEXITCODE");
    if (result.status !== 0) fail('excluded', 'excluded source reconciliation', clean(result.stderr || result.stdout).slice(-300));
    else for (const line of lines(result.stdout)) say(host, line);
  }
  const moving = plan.filter((p) => !unmoved.has(p.name));
  if (moving.length) {
    const update = ps(host, "node '" + root + "/bin/runner-sources.mjs' " + encodePlan({ root, sources: moving.map(({ name, subs, sha }) => ({ name, subs, sha, full: installs.some((p) => p.name === name) })) }));
    const results = new Map(readResults(update.stdout).map((r) => [r.name, r]));
    for (const p of moving) {
      const r = results.get(p.name) ?? { status: 'failed', reason: clean(update.stderr || update.stdout || update.error?.message).slice(-250) || 'no result came back' };
      if (r.status === 'blocked') stays(p, 'source', 'was edited there and origin/main lacks the edit, so it stays at ' + short(r.head) + ': ' + r.paths.join(', '));
      else if (r.status === 'failed') stays(p, 'checkout', 'stays at ' + short(r.head) + ': ' + r.reason);
      else if (r.paths?.length) say(host, 'edited', p.name, 'holds edits origin/main lacks, which will stop its next update: ' + r.paths.join(', '));
    }
    say(host, 'checkout', moving.filter((p) => !unmoved.has(p.name)).map((p) => p.name + '@' + short(p.sha) + (results.get(p.name).status === 'updated' ? ' updated' : '')).join(' | ') || 'no source moved');
  }

  // What this host's own plugins list is linked by nobody here, whichever source or selection names it.
  const listed = pluginNames(host, root), own = (name) => listed.has(name.toLowerCase());
  const chosen = plugins.filter((p) => !own(p.skill));
  const standing = plan.filter((p) => !unmoved.has(p.name));
  const linking = [...new Set(standing.flatMap((p) => p.skills))].filter((n) => !skip.includes(n) && !own(n));
  if (linking.length) say(host, 'aside', lines(ps(host, "$names = @(" + linking.map((n) => "'" + n + "'").join(',') + "); $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'; foreach ($n in $names) { $p = Join-Path $HOME ('" + skillRoot + "/' + $n); $i = Get-Item -LiteralPath $p -Force -ErrorAction SilentlyContinue; if ($i -and -not $i.LinkType) { New-Item -ItemType Directory -Force '" + root + "/skill-src/_replaced' | Out-Null; $to = '" + root + "/skill-src/_replaced/' + $n + '-' + $stamp; Move-Item -LiteralPath $p -Destination $to; 'moved ' + $p + ' to ' + $to } }").stdout).join(' | ') || 'nothing in the way');
  const link = ps(host, "$o = @(node '" + root + "/bin/link-skills.mjs' --runner-root '" + root + "' " + standing.flatMap((p) => p.linked.map((sub) => "--source '" + root + '/skill-src/' + p.name + '/' + sub + "'")).join(' ') + " --target (Join-Path $HOME '" + skillRoot + "')" + skip.map((n) => " --skip '" + n + "'").join('') + chosen.map((p) => " --keep '" + p.skill + "'").join('')
    + (authoritativePluginSelection ? ' --retire-mirrors' : '') + " --prune --apply 2>&1 | ForEach-Object { [string]$_ }); $code = $LASTEXITCODE; $o; exit $code");
  const linked = lines(link.stdout), conflicts = linked.filter((l) => l.startsWith('conflict '));
  for (const line of linked.filter((l) => !/^(conflict|PASS|FAIL) ?/.test(l))) say(host, line);
  for (const line of conflicts) fail(wordsId('link', line), 'link', line.slice('conflict '.length));
  if (link.status === 0) say(host, 'link verified', linked.at(-1));
  else if (!conflicts.length) fail('link', 'link', clean(link.stderr || link.stdout || link.error?.message).slice(-380));
  for (const { name, script } of installs) {
    if (unmoved.has(name) || unpublished.has(name)) { fail('install-' + name, 'install ' + name, 'not run: the source did not reach this commit'); continue; }
    const wt = root + '/skill-src/' + name;
    const sha = plan.find((p) => p.name === name).sha;
    const result = ps(host, "$o = @(node '" + wt + '/' + script + "' 2>&1 | ForEach-Object { [string]$_ }); $code = $LASTEXITCODE; $at = git -C '" + wt + "' rev-parse HEAD; 'exit ' + $code + ' at ' + $at + ' | ' + ($o | Select-Object -Last 1); exit $code");
    const res = clean(result.stdout);
    if (result.status === 0 && res.startsWith('exit 0 at ' + sha + ' |')) say(host, 'PASS install ' + name, res);
    else fail('install-' + name, 'install ' + name, res);
  }
  // The plugin skills cost three shell calls and the copies a runner lacks, where each took three calls of its own: seventeen of them
  // took 13 to 21 s apiece on each runner from the leader on 2026-12-15, and the 03:05 run passed the task's 30 minutes. The first call
  // lists every skill folder the runner's _plugins holds, one makes the folders the copies go into, and the last links them all.
  const usable = chosen.filter((p) => !p.missing);
  if (usable.length) {
    const held = new Set(clean(ps(host, "Get-ChildItem '" + root + "/skill-src/_plugins' -Directory -ErrorAction SilentlyContinue | ForEach-Object { $v = $_.Name; Get-ChildItem -LiteralPath $_.FullName -Directory | Where-Object { Test-Path (Join-Path $_.FullName 'SKILL.md') } | ForEach-Object { $v + '/' + $_.Name } }").stdout).split(/\r?\n/).map((l) => l.trim()).filter(Boolean));
    const need = usable.filter((p) => !held.has(p.plugin + '-' + p.version + '/' + p.skill));
    if (need.length) ps(host, need.map((p) => "New-Item -ItemType Directory -Force '" + root + '/skill-src/_plugins/' + p.plugin + '-' + p.version + "' | Out-Null").join('; '));
    const copyFailed = new Set();
    for (const p of need) {
      if (send(host, p.from, root + '/skill-src/_plugins/' + p.plugin + '-' + p.version + '/') === 0) held.add(p.plugin + '-' + p.version + '/' + p.skill);
      else { fail('plugin-' + p.skill, 'plugin copy', p.plugin + ':' + p.skill); copyFailed.add(p); }
    }
    // The runner can hold a newer version than this machine's cache (another machine's run copied it), so each link goes to the newest
    // version folder there that carries the skill, the copy just made included.
    const wants = usable.filter((p) => !copyFailed.has(p)).map((p) => {
      const versions = [...held].filter((h) => h.endsWith('/' + p.skill)).map((h) => h.slice(0, -p.skill.length - 1)).filter((n) => n.startsWith(p.plugin + '-') && /^\d[\w.+-]*$/.test(n.slice(p.plugin.length + 1))).map((n) => n.slice(p.plugin.length + 1));
      const version = [p.version, ...versions].sort(byVersion).at(-1);
      return { p, version, want: (root + '/skill-src/_plugins/' + p.plugin + '-' + version + '/' + p.skill).replaceAll('/', '\\') };
    });
    // A junction is removed with Directory.Delete: Remove-Item asks to confirm a junction that has children, which the non-interactive
    // session turns into an error, so a link to an older version was never replaced. A real folder in the way is moved aside whole into
    // skill-src/_replaced, as a source skill's is, never deleted: each runner held one under ast-grep, ulw-execute and programming on
    // 2026-12-15, and the sync linked nothing there and failed those skills on every run.
    const linkAll = "$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'; $aside = '" + root + "/skill-src/_replaced'; function Set-PluginSkillLink([string]$s, [string]$t) { $l = Join-Path $HOME ('" + skillRoot + "/' + $s); $i = Get-Item -LiteralPath $l -Force -ErrorAction SilentlyContinue; if ($i -and $i.LinkType -and $i.Target -ne $t) { [System.IO.Directory]::Delete($l); $i = $null } elseif ($i -and -not $i.LinkType) { New-Item -ItemType Directory -Force $aside | Out-Null; $to = Join-Path $aside ($s + '-' + $stamp); Move-Item -LiteralPath $l -Destination $to; 'moved ' + $l + ' to ' + $to; $i = $null }; if (-not $i) { New-Item -ItemType Junction -Path $l -Target $t | Out-Null }; 'link ' + $s + '|' + (@((Get-Item -LiteralPath $l -Force -ErrorAction SilentlyContinue).Target) -join '|') }; " + wants.map((w) => "Set-PluginSkillLink '" + w.p.skill + "' '" + w.want + "'").join('; ');
    const said = clean(ps(host, linkAll).stdout).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    for (const line of said.filter((l) => l.startsWith('moved '))) say(host, 'aside', line);
    const linkedTo = new Map(said.filter((l) => l.startsWith('link ')).map((l) => { const [s, ...t] = l.slice('link '.length).split('|'); return [s, t.join('|')]; }));
    for (const { p, version, want } of wants) {
      const linked = linkedTo.get(p.skill) ?? '';
      const pointsAtWanted = linked.replace(/\\$/, '').toLowerCase() === want.toLowerCase();
      if (pointsAtWanted) say(host, 'plugin', p.plugin + ':' + p.skill, '-> ' + p.plugin + '-' + version);
      else fail('plugin-' + p.skill, 'plugin', p.plugin + ':' + p.skill, 'links ' + (linked || 'nothing') + ', wanted ' + want);
    }
  }
  const folders = clean(ps(host, "@(Get-ChildItem (Join-Path $HOME '" + skillRoot + "') -Directory | Where-Object { Test-Path (Join-Path $_.FullName 'SKILL.md') } | ForEach-Object { $_.Name }) -join ','").stdout);
  const there = new Set(folders.split(',').filter(Boolean)), missing = [...linking, ...chosen.map((p) => p.skill)].filter((n) => !there.has(n));
  if (missing.length) fail('missing', '~/' + skillRoot, there.size + ' skills, missing ' + missing.join(','));
  else say(host, 'PASS', '~/' + skillRoot, there.size + ' skills, every expected skill');
}
// This machine loads the profile and runs this task, and its sessions need each install as much as a runner's: on 2026-12-10 the
// runners held a harness install and this machine did not, until a person ran the script by hand. The script runs in the source's
// own checkout, which this machine's skill links point at; a profile naming local as a runner already ran it above.
if (!hosts.some(isLocal)) for (const { name, script } of installs) {
  const { repo, sha } = plan.find((p) => p.name === name) ?? {};
  if (!repo) { fault('install-' + name + '-local', 'local FAIL install ' + name + ' not run: the source could not be read'); continue; }
  if (git(['-C', repo, 'rev-parse', 'HEAD']).stdout.trim() !== sha) {
    fault('install-' + name + '-local', 'local FAIL install ' + name + ' source differs from the published commit ' + sha);
    continue;
  }
  const r = spawnSync(process.execPath, [path.join(repo, script)], { cwd: repo, encoding: 'utf8', windowsHide: true, timeout: 900000 });
  const last = clean([r.stdout, r.stderr, r.error?.message].filter(Boolean).join('\n')).split(/\r?\n/).filter((l) => l.trim()).at(-1) ?? '';
  const said = 'install ' + name + ' exit ' + r.status + ' at ' + git(['-C', repo, 'rev-parse', '--short', 'HEAD']).stdout.trim() + ' | ' + last;
  if (r.status === 0) say('local PASS ' + said);
  else fault('install-' + name + '-local', 'local FAIL ' + said);
}
// Only a run over the profile's own sources and runners speaks for the task; one a person narrowed leaves the list alone.
const own = fromProfile ? readProfile() : null;
if (own && JSON.stringify([...hosts].sort()) === JSON.stringify([...(own.skillLinks?.runners?.hosts ?? [])].sort())) {
  try { writeAlarms({ manifest: own, home: os.homedir(), source: 'agenv-runner-skills', log: path.join(os.homedir(), '.local', 'share', 'show-me-the-env', 'runner-skills.log'), faults, away }); }
  catch (e) { fault('alarms', 'local FAIL alarms ' + e.message); }
}
say('end', (faults.length ? faults.length + ' failed' : away.length ? 'every runner that answered passed' : 'every runner passed') + (away.length ? '; away: ' + away.map((a) => a.host).join(', ') : ''));
process.exit(faults.length ? 1 : 0);

