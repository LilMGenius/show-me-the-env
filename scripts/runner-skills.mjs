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
// scripts/runner-plan.mjs decides what is published, scripts/runner-deploy.mjs carries it to one host and scripts/runner-log.mjs reads
// the log back.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { clean, deploy, skillRoot } from './runner-deploy.mjs';
import { logCheck } from './runner-log.mjs';
import { git, planRun, PlanRefusal } from './runner-plan.mjs';
import { runnerRoots } from './runner-roots.mjs';
import { alarmId, writeAlarms } from './task-alarms.mjs';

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
if (values['log-check']) process.exit(logCheck(values['log-check'], { dataRoot: dataRoot(), readProfile, isLocal }));

const hosts = values.host ?? [];
if (!hosts.length) { console.error(USAGE); process.exit(2); }
let rootsByHost;
try { rootsByHost = runnerRoots(hosts, values.root ?? readProfile().skillLinks?.runners?.root); } catch (e) { console.error(e.message + '\n' + USAGE); process.exit(2); }
let plan;
try { plan = await planRun({ values, hosts, readProfile }); } catch (e) {
  if (!(e instanceof PlanRefusal)) throw e;
  console.error(e.message + (e.misused ? '\n' + USAGE : ''));
  process.exit(2);
}
const { sources, installs, shared, byHost } = plan;
const say = (...a) => console.log(new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Seoul' }) + ' ' + a.join(' '));
// What this run could not do, each said as a FAIL line where it happened, and the hosts that did not answer.
const faults = [], away = [];
const fault = (id, said) => { faults.push({ id: alarmId(id), summary: said.replace(' FAIL ', ': ') }); say(said); };
const describe = ({ plugins }) => plugins.map((p) => p.plugin + ':' + p.skill + (p.missing ? ' (not in the plugin cache here)' : '@' + p.version)).join(', ') || 'none';
say('sources', sources.map((p) => p.name + '@' + p.sha.slice(0, 9) + ' ' + p.skills.length).join(', ') + ' | plugins', describe(shared) + (installs.length ? ' | installs ' + installs.map((i) => i.name + ':' + i.script).join(', ') : ''));
say('links into', '~/' + skillRoot);
if (plan.retired.length) say('retire links from excluded runner sources', plan.retired.join(', '));
for (const a of plan.alerts) say('discovery alert', a.message);
if (plan.twice.length) say('left off every runner, shipped by two sources:', plan.twice.join(', '));
if (shared.toPlugins.length) say('left to the plugin copy on every runner, which --plugin supplies:', shared.toPlugins.join(', '));
if (values['dry-run']) {
  if ([...byHost.values()].every((s) => s === shared)) say('dry run: would sync', shared.expected.length, 'skills to', [...rootsByHost].map(([host, root]) => host + ':' + root).join(', '));
  else for (const [host, root] of rootsByHost) say('dry run: would sync', byHost.get(host).expected.length, 'skills to', host + ':' + root, '| plugins', describe(byHost.get(host)));
  process.exit([...byHost.values()].some((s) => s.plugins.some((p) => p.missing)) ? 1 : 0);
}
for (const [name, reason] of plan.unpublished) fault('source-' + name, 'FAIL fetch ' + name + ' ' + reason);
for (const [host, root] of rootsByHost) deploy({ host, root, local: isLocal(host), plan, say, fault, away });
// This machine loads the profile and runs this task, and its sessions need each install as much as a runner's: on 2026-12-10 the
// runners held a harness install and this machine did not, until a person ran the script by hand. The script runs in the source's
// own checkout, which this machine's skill links point at; a profile naming local as a runner already ran it above.
if (!hosts.some(isLocal)) for (const { name, script } of installs) {
  const { repo, sha } = sources.find((p) => p.name === name) ?? {};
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
const own = plan.profiled ? readProfile() : null;
if (own && JSON.stringify([...hosts].sort()) === JSON.stringify([...(own.skillLinks?.runners?.hosts ?? [])].sort())) {
  try { writeAlarms({ manifest: own, home: os.homedir(), source: 'agenv-runner-skills', log: path.join(os.homedir(), '.local', 'share', 'show-me-the-env', 'runner-skills.log'), faults, away }); }
  catch (e) { fault('alarms', 'local FAIL alarms ' + e.message); }
}
say('end', (faults.length ? faults.length + ' failed' : away.length ? 'every runner that answered passed' : 'every runner passed') + (away.length ? '; away: ' + away.map((a) => a.host).join(', ') : ''));
process.exit(faults.length ? 1 : 0);
