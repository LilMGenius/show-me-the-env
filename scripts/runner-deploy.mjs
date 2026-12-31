// One run's work on one host: its scripts, its source checkouts, the links to them, the install scripts and the plugin copies.
// Whatever cannot be done is named and left as it is, while the rest goes on.
// Node builtins only: the hidden runner task runs an installed copy of runner-skills.mjs with this file beside it.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { byVersion, git, recordOrigin } from './runner-plan.mjs';
import { awayReason } from './runner-roots.mjs';
import { encodePlan, readResults } from './runner-sources.mjs';
import { wordsId } from './task-alarms.mjs';

// The one skill folder of a runner user's home every link below goes into.
export const skillRoot = '.agents/skills';

// The ssh and scp this machine's git uses, so the runner aliases in ~/.ssh/config resolve the same way for all three.
const tool = (name) => { const g = path.join(process.env.ProgramFiles ?? 'C:/Program Files', 'Git', 'usr', 'bin', name + '.exe'); return fs.existsSync(g) ? g : name; };
const ssh = tool('ssh'), scp = tool('scp');
export const clean = (s) => String(s ?? '').replace(/#< CLIXML[\s\S]*$/, '').trim();

// How this run reaches a host: over ssh, or directly for the machine it runs on.
function transport(host, local) {
  const ps = (script, timeout = 900000) => {
    const shell = ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from("[Console]::OutputEncoding=[Text.Encoding]::UTF8; $ProgressPreference='SilentlyContinue'; " + script, 'utf16le').toString('base64')];
    const options = { encoding: 'utf8', windowsHide: true, timeout };
    return local ? spawnSync('powershell', shell, options) : spawnSync(ssh, ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', host, 'powershell', ...shell], options);
  };
  // Copies a file to the path <to>, or a folder into the folder <to> under its own name, on the host: scp for a runner, a plain copy for local.
  const send = (from, to) => {
    if (!local) return spawnSync(scp, ['-q', '-r', '-o', 'BatchMode=yes', from, host + ':' + to], { encoding: 'utf8', windowsHide: true, timeout: 300000 }).status;
    try {
      const folder = fs.statSync(from).isDirectory();
      fs.cpSync(from, folder ? path.join(to, path.basename(from)) : to, { recursive: folder });
      return 0;
    } catch { return 1; }
  };
  return { ps, send };
}

// The files each runner runs from its own bin folder, sent when their bytes differ from the ones beside this script.
const sentFiles = () => ['link-skills.mjs', 'skill-link-plan.mjs', 'skill-link-plugins.mjs', 'skill-link-apply.mjs', 'skill-link-status.mjs', 'plugin-skills.mjs', 'runner-sources.mjs', 'task-alarms.mjs', 'checkouts.mjs'].map((name) => {
  const from = path.join(import.meta.dirname, name);
  return { name, from, hash: createHash('sha256').update(fs.readFileSync(from)).digest('hex').toUpperCase() };
});
const lines = (s) => clean(s).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
const short = (sha) => (sha ? sha.slice(0, 9) : 'nothing');
// The skill names a host's own enabled plugins list there. A list that cannot be read is said by the link pass, which leaves what it
// cannot judge, so nothing is dropped here.
const pluginNames = ({ ps, root }) => {
  try { return new Set(JSON.parse(lines(ps("node '" + root + "/bin/plugin-skills.mjs' --host codex").stdout).at(-1)).names); } catch { return new Set(); }
};

// The bare copies the sources are pushed to, and the scripts the host runs; false when one could not be sent.
function prepare({ root, ps, send, say, fail }, { sources }) {
  say('prepare', lines(ps("New-Item -ItemType Directory -Force '" + root + "/bin','" + root + "/skill-src' | Out-Null; " + sources.map((p) => "if (-not (Test-Path '" + root + '/' + p.name + ".git')) { git init --bare -q '" + root + '/' + p.name + ".git'; 'created " + p.name + "' }").join('; ')).stdout).join(' | ') || 'ready');
  const files = sentFiles();
  const held = new Set(lines(ps(files.map((f) => "if ((Test-Path '" + root + '/bin/' + f.name + "') -and (Get-FileHash -Algorithm SHA256 '" + root + '/bin/' + f.name + "').Hash -eq '" + f.hash + "') { '" + f.name + "' }").join('; ')).stdout));
  const unsent = files.filter((f) => !held.has(f.name) && send(f.from, root + '/bin/' + f.name) !== 0);
  if (unsent.length) fail('scripts', 'script copy', unsent.map((f) => f.name).join(', '));
  return !unsent.length;
}

// Brings each source on the host to this run's commit. Returns why each one that could not move stays, by name.
function moveSources({ host, local, root, ps, say, fail }, { sources, retired, installs }) {
  // One source that cannot move is named and stays as it is, with the links it has. Everything after it runs for the rest.
  const unmoved = new Map();
  const stays = (p, what, ...said) => { unmoved.set(p.name, said.join(' ')); fail('source-' + p.name, what, p.name, ...said); };
  for (const p of sources) {
    // A stale sender cannot move an active runner back to an ancestor of its installed main.
    const pushed = git(['-C', p.repo, 'push', '-q', ...(local ? [] : ['--receive-pack=git receive-pack']), (local ? '' : host + ':') + root + '/' + p.name + '.git', p.sha + ':refs/skills/main']);
    if (pushed.status !== 0) stays(p, 'push', clean(pushed.stderr).slice(-300));
    // The deployment here outlives the checkout it was published from, and its own origin then says what it is (scripts/skill-sources.mjs).
    else if (local) recordOrigin(root + '/' + p.name + '.git', git(['-C', p.repo, 'config', '--get', 'remote.origin.url']).stdout.trim());
  }
  if (retired.length) {
    const flags = retired.map((dir) => " --retire-source '" + root + "/skill-src/" + dir + "'").join('');
    const result = ps("node '" + root + "/bin/link-skills.mjs'" + flags + " --target (Join-Path $HOME '" + skillRoot + "') --apply; exit $LASTEXITCODE");
    if (result.status !== 0) fail('excluded', 'excluded source reconciliation', clean(result.stderr || result.stdout).slice(-300));
    else for (const line of lines(result.stdout)) say(line);
  }
  const moving = sources.filter((p) => !unmoved.has(p.name));
  if (moving.length) {
    const update = ps("node '" + root + "/bin/runner-sources.mjs' " + encodePlan({ root, sources: moving.map(({ name, subs, sha }) => ({ name, subs, sha, full: installs.some((p) => p.name === name) })) }));
    const results = new Map(readResults(update.stdout).map((r) => [r.name, r]));
    for (const p of moving) {
      const r = results.get(p.name) ?? { status: 'failed', reason: clean(update.stderr || update.stdout || update.error?.message).slice(-250) || 'no result came back' };
      if (r.status === 'blocked') stays(p, 'source', 'was edited there and origin/main lacks the edit, so it stays at ' + short(r.head) + ': ' + r.paths.join(', '));
      else if (r.status === 'failed') stays(p, 'checkout', 'stays at ' + short(r.head) + ': ' + r.reason);
      else if (r.paths?.length) say('edited', p.name, 'holds edits origin/main lacks, which will stop its next update: ' + r.paths.join(', '));
    }
    say('checkout', moving.filter((p) => !unmoved.has(p.name)).map((p) => p.name + '@' + short(p.sha) + (results.get(p.name).status === 'updated' ? ' updated' : '')).join(' | ') || 'no source moved');
  }
  return unmoved;
}

// Links the skills of every source that stands at its commit. Returns the names linked and the plugin copies still to link.
function linkSources(at, { sources, authoritativePluginSelection }, { plugins, skip }, unmoved) {
  const { root, ps, say, fail } = at;
  // What this host's own plugins list is linked by nobody here, whichever source or selection names it.
  const listed = pluginNames(at), own = (name) => listed.has(name.toLowerCase());
  const chosen = plugins.filter((p) => !own(p.skill));
  const standing = sources.filter((p) => !unmoved.has(p.name));
  const linking = [...new Set(standing.flatMap((p) => p.skills))].filter((n) => !skip.includes(n) && !own(n));
  if (linking.length) say('aside', lines(ps("$names = @(" + linking.map((n) => "'" + n + "'").join(',') + "); $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'; foreach ($n in $names) { $p = Join-Path $HOME ('" + skillRoot + "/' + $n); $i = Get-Item -LiteralPath $p -Force -ErrorAction SilentlyContinue; if ($i -and -not $i.LinkType) { New-Item -ItemType Directory -Force '" + root + "/skill-src/_replaced' | Out-Null; $to = '" + root + "/skill-src/_replaced/' + $n + '-' + $stamp; Move-Item -LiteralPath $p -Destination $to; 'moved ' + $p + ' to ' + $to } }").stdout).join(' | ') || 'nothing in the way');
  const link = ps("$o = @(node '" + root + "/bin/link-skills.mjs' --runner-root '" + root + "' " + standing.flatMap((p) => p.linked.map((sub) => "--source '" + root + '/skill-src/' + p.name + '/' + sub + "'")).join(' ') + " --target (Join-Path $HOME '" + skillRoot + "')" + skip.map((n) => " --skip '" + n + "'").join('') + chosen.map((p) => " --keep '" + p.skill + "'").join('')
    + (authoritativePluginSelection ? ' --retire-mirrors' : '') + " --prune --apply 2>&1 | ForEach-Object { [string]$_ }); $code = $LASTEXITCODE; $o; exit $code");
  const linked = lines(link.stdout), conflicts = linked.filter((l) => l.startsWith('conflict '));
  for (const line of linked.filter((l) => !/^(conflict|PASS|FAIL) ?/.test(l))) say(line);
  for (const line of conflicts) fail(wordsId('link', line), 'link', line.slice('conflict '.length));
  if (link.status === 0) say('link verified', linked.at(-1));
  else if (!conflicts.length) fail('link', 'link', clean(link.stderr || link.stdout || link.error?.message).slice(-380));
  return { linking, chosen };
}

function runInstalls({ root, ps, say, fail }, { sources, installs, unpublished }, unmoved) {
  for (const { name, script } of installs) {
    if (unmoved.has(name) || unpublished.has(name)) { fail('install-' + name, 'install ' + name, 'not run: the source did not reach this commit'); continue; }
    const wt = root + '/skill-src/' + name;
    const sha = sources.find((p) => p.name === name).sha;
    const result = ps("$o = @(node '" + wt + '/' + script + "' 2>&1 | ForEach-Object { [string]$_ }); $code = $LASTEXITCODE; $at = git -C '" + wt + "' rev-parse HEAD; 'exit ' + $code + ' at ' + $at + ' | ' + ($o | Select-Object -Last 1); exit $code");
    const res = clean(result.stdout);
    if (result.status === 0 && res.startsWith('exit 0 at ' + sha + ' |')) say('PASS install ' + name, res);
    else fail('install-' + name, 'install ' + name, res);
  }
}

// The plugin skills cost three shell calls and the copies a runner lacks, where each took three calls of its own: seventeen of them
// took 13 to 21 s apiece on each runner from the leader on 2026-12-15, and the 03:05 run passed the task's 30 minutes. The first call
// lists every skill folder the runner's _plugins holds, one makes the folders the copies go into, and the last links them all.
function linkPlugins({ root, ps, send, say, fail }, usable) {
  if (!usable.length) return;
  const held = new Set(clean(ps("Get-ChildItem '" + root + "/skill-src/_plugins' -Directory -ErrorAction SilentlyContinue | ForEach-Object { $v = $_.Name; Get-ChildItem -LiteralPath $_.FullName -Directory | Where-Object { Test-Path (Join-Path $_.FullName 'SKILL.md') } | ForEach-Object { $v + '/' + $_.Name } }").stdout).split(/\r?\n/).map((l) => l.trim()).filter(Boolean));
  const need = usable.filter((p) => !held.has(p.plugin + '-' + p.version + '/' + p.skill));
  if (need.length) ps(need.map((p) => "New-Item -ItemType Directory -Force '" + root + '/skill-src/_plugins/' + p.plugin + '-' + p.version + "' | Out-Null").join('; '));
  const copyFailed = new Set();
  for (const p of need) {
    if (send(p.from, root + '/skill-src/_plugins/' + p.plugin + '-' + p.version + '/') === 0) held.add(p.plugin + '-' + p.version + '/' + p.skill);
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
  const said = clean(ps(linkAll).stdout).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (const line of said.filter((l) => l.startsWith('moved '))) say('aside', line);
  const linkedTo = new Map(said.filter((l) => l.startsWith('link ')).map((l) => { const [s, ...t] = l.slice('link '.length).split('|'); return [s, t.join('|')]; }));
  for (const { p, version, want } of wants) {
    const linked = linkedTo.get(p.skill) ?? '';
    const pointsAtWanted = linked.replace(/\\$/, '').toLowerCase() === want.toLowerCase();
    if (pointsAtWanted) say('plugin', p.plugin + ':' + p.skill, '-> ' + p.plugin + '-' + version);
    else fail('plugin-' + p.skill, 'plugin', p.plugin + ':' + p.skill, 'links ' + (linked || 'nothing') + ', wanted ' + want);
  }
}

// What the host's skill folder holds once everything ran.
function checkFolder({ ps, say, fail }, linking, chosen) {
  const folders = clean(ps("@(Get-ChildItem (Join-Path $HOME '" + skillRoot + "') -Directory | Where-Object { Test-Path (Join-Path $_.FullName 'SKILL.md') } | ForEach-Object { $_.Name }) -join ','").stdout);
  const there = new Set(folders.split(',').filter(Boolean)), missing = [...linking, ...chosen.map((p) => p.skill)].filter((n) => !there.has(n));
  if (missing.length) fail('missing', '~/' + skillRoot, there.size + ' skills, missing ' + missing.join(','));
  else say('PASS', '~/' + skillRoot, there.size + ' skills, every expected skill');
}

// say prints a line of the run, fault records what could not be done, and away takes a host that did not answer.
export function deploy({ host, root, local, plan, say, fault, away }) {
  const at = { host, root, local, ...transport(host, local), say: (...said) => say(host, ...said), fail: (what, ...said) => fault([what, host].join('-'), host + ' FAIL ' + said.join(' ')) };
  if (!local) {
    const reached = at.ps("'here'", 60000), gone = awayReason(reached);
    if (gone) { away.push({ host, reason: gone }); at.say('AWAY', gone + '; nothing was tried there'); return; }
    if (reached.status !== 0) { at.fail('reach', 'reach', clean(reached.stderr || reached.error?.message || 'ssh exited ' + reached.status).slice(-300)); return; }
  }
  if (!prepare(at, plan)) return;
  const unmoved = moveSources(at, plan);
  const { linking, chosen } = linkSources(at, plan, plan.byHost.get(host), unmoved);
  runInstalls(at, plan, unmoved);
  linkPlugins(at, chosen.filter((p) => !p.missing));
  checkFolder(at, linking, chosen);
}
