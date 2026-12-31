// What one run of runner-skills.mjs publishes: each source at the commit its origin/main names, the scripts to install from it and
// the skills each host gets, its Codex plugin skills included.
// Node builtins only: the hidden runner task runs an installed copy of runner-skills.mjs with this file beside it.
import { execFile, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

// A run that asks for something that cannot be published. misused says the command line is at fault, so its usage is shown too.
export class PlanRefusal extends Error {
  constructor(message, misused = false) { super(message); this.misused = misused; }
}

export const git = (args, timeout = 1800000) => spawnSync('git', args, { encoding: 'utf8', windowsHide: true, timeout });
export const recordOrigin = (dir, url) => { if (url && git(['-C', dir, 'config', '--get', 'remote.origin.url']).status === 1) git(['-C', dir, 'remote', 'add', 'origin', url]); };

async function profileSources(manifest, exclude) {
  const home = os.homedir().replaceAll('\\', '/');
  if (!manifest.skillLinks?.discover) return { sources: (manifest.skillLinks?.sources ?? []).map((s) => s.replaceAll('{HOME}', home)) };
  const { discover, skillFolders } = await import(new URL('./skill-sources.mjs', import.meta.url).href);
  const found = await discover({ skillLinks: manifest.skillLinks, home: os.homedir(), publishing: true });
  const kept = found.linked.filter((l) => !exclude.some((x) => x === path.basename(l.checkout) || x.toLowerCase() === l.name.toLowerCase()));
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

// A source's checkout is its git top level, and its path inside that checkout is what a runner checks out and links, so a source
// deeper than <checkout>/skills (one skill folder of a nested plugin) is planned under its own repository, not its parent folder.
const checkoutOf = (dir) => {
  const real = fs.realpathSync.native(dir), top = git(['-C', real, 'rev-parse', '--show-toplevel']).stdout.trim();
  const repo = top ? path.resolve(top) : path.dirname(real), sub = path.relative(repo, real).replaceAll('\\', '/');
  return sub && !sub.startsWith('..') && !path.isAbsolute(sub) ? { repo, sub } : { repo: path.dirname(real), sub: path.basename(real) };
};

// Each repository's published main, fetched at once: the commit of each that answered, and why each other one did not.
async function fetchMains(repos) {
  const fresh = new Map(), unpublished = new Map();
  const exec = promisify(execFile);
  // Every source is fetched at once, and on 2026-12-25 one of fourteen passed 30 s on a machine at 90% load, so each gets four times that.
  const limit = 120_000;
  const opts = { encoding: 'utf8', windowsHide: true, timeout: limit, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' } };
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
  return { fresh, unpublished };
}

// One source at its commit, with the skill names that commit holds under its folders.
function plannedSource(repo, subs, fresh) {
  const name = path.basename(repo);
  const sha = fresh.get(repo) ?? git(['-C', repo, 'rev-parse', '--verify', '--quiet', 'origin/main^{commit}']).stdout.trim();
  const files = sha ? git(['-C', repo, 'ls-tree', '-r', '--name-only', sha, '--', ...subs]).stdout.split('\n').filter((f) => f.endsWith('/SKILL.md')) : [];
  // linked is the folders that still hold a skill at this commit; one whose last skill was deleted is checked out and links nothing.
  return { repo, name, subs, sha, skills: files.map((f) => f.split('/').at(-2)), linked: subs.filter((sub) => files.some((f) => f.startsWith(sub + '/'))) };
}

// Each install: a planned source by its checkout's name and a script path inside it that the planned commit holds.
const installsOf = (specs, plan, unpublished) => specs.map((spec) => {
  const [name, script, ...rest] = spec.split('=');
  const source = plan.find((p) => p.name === name);
  if (rest.length || !name || !script || !/^[\w.-]+$/.test(name) || !/^[\w./-]+\.m?js$/.test(script) || script.split('/').includes('..')) throw new PlanRefusal('--install takes <source>=<script>, got ' + spec, true);
  if (unpublished.has(name)) return { name, script };
  if (!source) throw new PlanRefusal('--install names ' + name + ', which is no planned source', true);
  if (git(['-C', source.repo, 'cat-file', '-e', source.sha + ':' + script]).status !== 0) throw new PlanRefusal('--install: ' + name + '@' + source.sha.slice(0, 9) + ' holds no ' + script);
  return { name, script };
});

const cache = path.join(os.homedir(), '.codex', 'plugins', 'cache');
const dirs = (d) => { try { return fs.readdirSync(d, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name); } catch { return []; } };
export const byVersion = (a, b) => a.localeCompare(b, 'en', { numeric: true });
const validPlugin = (spec) => typeof spec === 'string' && /^\w[\w.-]*\/\w[\w.-]*$/.test(spec);
function cachedPlugin(spec) {
  if (!validPlugin(spec)) throw new PlanRefusal('--plugin takes <plugin>/<skill>, got ' + spec, true);
  const [plugin, skill] = spec.split('/');
  for (const market of dirs(cache)) {
    if (!dirs(path.join(cache, market)).includes(plugin)) continue;
    const version = dirs(path.join(cache, market, plugin)).sort(byVersion).filter((v) => fs.existsSync(path.join(cache, market, plugin, v, 'skills', skill, 'SKILL.md'))).at(-1);
    if (version) return { plugin, skill, version, from: path.join(cache, market, plugin, version, 'skills', skill) };
  }
  return { plugin, skill, missing: true };
}

// The plugin copies of these specs, and what they leave for the sources to link.
function selection(specs, shipped, twice) {
  const plugins = [...new Set(specs)].map(cachedPlugin);
  const selected = plugins.map((p) => p.skill);
  if (new Set(selected.map((name) => name.toLowerCase())).size !== selected.length) throw new PlanRefusal('Two plugins select the same runner skill: ' + specs.join(', '));
  const toPlugins = [...new Set(shipped.filter((n) => selected.includes(n)))].sort();
  const skip = [...new Set([...twice, ...toPlugins])].sort();
  return { plugins, toPlugins, skip, expected: [...new Set(shipped.filter((n) => !skip.includes(n))), ...selected] };
}

export async function planRun({ values, hosts, readProfile }) {
  const excluded = new Set(values.exclude ?? []);
  const fromProfile = values['no-sources'] || values.source ? null : await profileSources(readProfile(), values.exclude ?? []);
  const sources = (values['no-sources'] ? [] : values.source ?? fromProfile.sources).map((s) => path.resolve(s)).filter((s) => fs.existsSync(s)).map(checkoutOf).filter((s) => !excluded.has(path.basename(s.repo)));
  // Each source checkout once, with every path inside it that holds its skills (its skills folder, an exported plugin's skills folder),
  // the commit its origin/main names, and the skill names that commit holds under them.
  const subsOf = new Map();
  for (const { repo, sub } of sources) subsOf.set(repo, [...new Set([...(subsOf.get(repo) ?? []), sub])]);
  const oddSub = [...subsOf.values()].flat().find((s) => !/^[\w./-]+$/.test(s) || s.split('/').includes('..'));
  if (oddSub !== undefined) throw new PlanRefusal('a skill folder path the runner checkout cannot take: ' + oddSub);
  if (!values['dry-run']) for (const { checkout, origin } of fromProfile?.unrecorded ?? []) recordOrigin(checkout, origin);
  // unpublished: the sources no commit could be read for, by checkout name. They stay on every host at the commit they hold.
  const { fresh, unpublished } = (fromProfile?.discovered || values.refresh) && !values['dry-run'] ? await fetchMains([...subsOf.keys()]) : { fresh: new Map(), unpublished: new Map() };
  const planned = [...subsOf].filter(([repo]) => !unpublished.has(path.basename(repo))).map(([repo, subs]) => plannedSource(repo, subs, fresh));
  const unready = planned.filter((p) => !p.sha);
  if (unready.length && !fromProfile) throw new PlanRefusal('no origin/main in ' + unready.map((p) => p.repo).join(', ') + '; fetch it first');
  for (const p of unready) unpublished.set(p.name, 'no origin/main in ' + p.repo);
  const plan = planned.filter((p) => p.sha);
  const shipped = plan.flatMap((p) => p.skills);
  const installs = installsOf(values.install ?? [], plan, unpublished);
  // With discovery, a skill name two sources ship at their origin/main links from neither on a runner either, and a source skill a
  // --plugin copy supplies is left to that copy. The checkouts themselves are not asked: a runner gets what is published, and one
  // checkout a week behind still held a skill its repository had moved elsewhere (2026-12-25).
  const twice = fromProfile?.discovered ? [...new Set(shipped.filter((n, i) => shipped.indexOf(n) !== i))].sort() : [];
  const profilePlugins = fromProfile?.pluginSpecs;
  const selectedPluginSpecs = [...new Set(values.plugin ?? [])].sort();
  const authoritativePluginSelection = fromProfile?.discovered && Array.isArray(profilePlugins)
    && JSON.stringify([...new Set(profilePlugins)].sort()) === JSON.stringify(selectedPluginSpecs);
  const retired = authoritativePluginSelection ? fromProfile.retired : [];
  if (retired.some((dir) => !/^[\w./ -]+$/.test(dir) || dir.split('/').includes('..'))) throw new PlanRefusal('invalid excluded runner source path');
  const additions = authoritativePluginSelection ? fromProfile.pluginsByHost : undefined;
  if (additions !== undefined && (!additions || typeof additions !== 'object' || Array.isArray(additions)
    || Object.entries(additions).some(([host, specs]) => !/^\w[\w.-]*$/.test(host) || !Array.isArray(specs)
      || !specs.every(validPlugin)))) {
    throw new PlanRefusal('skillLinks.runners.pluginsByHost must map SSH aliases to lists of plugin/skill names');
  }
  const shared = selection(values.plugin ?? [], shipped, twice);
  const byHost = new Map(hosts.map((host) => {
    const key = host.split('@').at(-1);
    const extra = additions && Object.hasOwn(additions, key) ? additions[key] : [];
    return [host, extra.length ? selection([...selectedPluginSpecs, ...extra], shipped, twice) : shared];
  }));
  return { sources: plan, unpublished, installs, retired, twice, authoritativePluginSelection, shared, byHost, profiled: Boolean(fromProfile), alerts: fromProfile?.alerts ?? [] };
}
