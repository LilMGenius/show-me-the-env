// The Winget scope of maintain.ps1: what it selects, whose processes it ends and what it reports.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { lines, maintainRun, windows } from './helpers/maintain.mjs';

// winget, the process table and Stop-Process as functions: a listing returns the packages still pending,
// an upgrade clears one unless it is sticky (as a package whose upgrade uses another install technology
// stays), list answers for the packages it tracks, and install starts tracking one.
const WINGET_FAKES = (pending, { sticky = [], crash = [], tracked = [], processes = [], exits = {} } = {}) => lines(
  '$global:pending = [Collections.Generic.List[object]]::new()',
  ...pending.map((p) => "$global:pending.Add([pscustomobject]@{ Name = 'App " + p.id + "'; Id = '" + p.id + "'; Version = '1.0.0'; Available = '1.1.0' })"),
  '$global:sticky = @(' + sticky.map((s) => "'" + s + "'").join(', ') + ')',
  '$global:tracked = [Collections.Generic.List[string]]::new()',
  ...tracked.map((id) => "$global:tracked.Add('" + id + "')"),
  '$global:crash = @(' + crash.map((s) => "'" + s + "'").join(', ') + ')',
  '$global:procs = @(' + processes.map((p) => "[pscustomobject]@{ ProcessId = " + p.pid + "; ParentProcessId = " + (p.parent ?? 1) + "; Name = 'held.exe'; ExecutablePath = '" + p.path + "' }").join(', ') + ')',
  '$global:procs += [pscustomobject]@{ ProcessId = $PID; ParentProcessId = 0; Name = "pwsh.exe"; ExecutablePath = "C:\\Program Files\\PowerShell\\7\\pwsh.exe" }',
  'function Get-CimInstance { $global:procs }',
  'function Stop-Process { $id = [int](Arg $args "-Id"); Record ("stop " + $id); $global:procs = @($global:procs | Where-Object { $_.ProcessId -ne $id }) }',
  'function winget {',
  '    $global:LASTEXITCODE = 0',
  '    if ($args[0] -eq "source") { "{""Name"":""winget"",""Explicit"":false}"; "{""Name"":""winget-font"",""Explicit"":true}"; return }',
  '    if ($args[0] -eq "list") { $id = Arg $args "--id"; if ($global:tracked.Contains($id)) { "Name Id Version Source"; "----------"; "App $id 1.0.0 winget" } else { "No installed package found matching input criteria."; $global:LASTEXITCODE = -1978335212 }; return }',
  '    Record ("winget " + ($args -join " "))',
  '    if ($args[0] -eq "install") { $global:tracked.Add((Arg $args "--id")); "Successfully installed"; return }',
  '    if ($args -contains "--id") {',
  '        $id = Arg $args "--id"',
  ...Object.entries(exits).map(([id, code]) => "        if ($id -eq '" + id + "') { $global:LASTEXITCODE = " + code + "; return }"),
  '        if ($global:sticky -contains $id) { "A newer version was found, but the install technology is different from the current version installed."; $global:LASTEXITCODE = -1978335189; return }',
  '        if ($global:crash -contains $id) { throw "the installer crashed" }',
  '        $global:pending.RemoveAll([Predicate[object]] { param($p) $p.Id -eq $id }) | Out-Null; "Successfully installed"; return',
  '    }',
  '    "Name Id Version Available"; "----------------------------"',
  '    foreach ($p in $global:pending) { $p.Name + "  " + $p.Id + "  " + $p.Version + "  " + $p.Available }',
  '    "" + $global:pending.Count + " upgrades available."',
  '}',
);

const HELD = 'C:\\Program Files\\Held';
const routesWith = (extra = {}) => ({ packages: [{ package: 'Example.Held', source: 'winget', adapter: 'held', version: '1.0.0', root: HELD }, { package: 'Example.Shell', source: 'winget', adapter: 'shell', version: '7.0.0', root: 'C:\\Program Files\\PowerShell' }], ...extra });
const untracked = { id: 'vendor-tool', pin: '1.0.0', version: '1.0.0', path: 'C:\\Program Files\\Untracked\\tool.exe', owner: 'vendor-installer', route: 'winget', package: 'Example.Untracked', source: 'winget', root: 'C:\\Program Files\\Untracked', steps: null, reason: null };

test('Winget leaves a held package and names every package winget still lists after the run', { skip: !windows }, (t) => {
  const fakes = WINGET_FAKES([{ id: 'Example.Held' }, { id: 'Example.Free' }, { id: 'Example.Sticky' }], { sticky: ['Example.Sticky'], processes: [{ pid: 501, path: HELD + '\\bin\\agent.exe' }] });
  const profile = { packageLists: { wingetPackages: ['Example.Held', 'Example.Free', 'Example.Sticky'] } };
  const r = maintainRun(t, { profile, routes: routesWith({ tools: [untracked] }), fakes, args: '-Scope Winget -Mode Apply' });
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /FAILED Winget: .*Example\.Held: held by PID 501; close them, or rerun with -StopHolders/);
  assert.match(r.out, /Example\.Sticky: winget still lists 1\.0\.0 with 1\.1\.0 available \(winget upgrade exited -1978335189: A newer version was found, but the install technology is different/);
  assert.doesNotMatch(r.out, /Example\.(Free|Untracked):/);
  assert.ok(r.calls.some((c) => c.startsWith('winget upgrade --id Example.Free --exact --source winget --silent')), r.calls.join('\n'));
  assert.ok(r.calls.some((c) => c.startsWith('winget install --id Example.Untracked --exact --source winget')), 'a pinned tool winget does not track gets its package installed over it');
  assert.ok(!r.calls.some((c) => /Example\.Held/.test(c) || c.startsWith('stop ')), 'nothing touches a held package without -StopHolders');
});

test('Winget with -StopHolders ends a package\'s holders right before its installer and hands off the PowerShell running it', { skip: !windows }, (t) => {
  const fakes = WINGET_FAKES([{ id: 'Example.Held' }, { id: 'Example.Shell' }], { processes: [{ pid: 501, path: HELD + '\\bin\\agent.exe' }] });
  const handOff = 'hand-off.txt';
  const profile = { packageLists: { wingetPackages: ['Example.Held', 'Example.Shell'] } };
  const r = maintainRun(t, { profile, routes: routesWith(), fakes, args: '-Scope Winget -Mode Apply -StopHolders -HandOff (Join-Path $PSScriptRoot "' + handOff + '")' });
  assert.equal(r.status, 0, r.out);
  const stop = r.calls.indexOf('stop 501');
  const upgrade = r.calls.findIndex((c) => c.startsWith('winget upgrade --id Example.Held'));
  assert.ok(stop >= 0 && upgrade > stop, 'the holder ends before the installer runs: ' + r.calls.join(' | '));
  assert.ok(!r.calls.some((c) => /Example\.Shell/.test(c)), 'the package holding this PowerShell is not upgraded from inside it');
  assert.equal(readFileSync(path.join(r.root, handOff), 'utf8').trim(), 'Example.Shell\twinget\tC:\\Program Files\\PowerShell\tupgrade');
});

test('Winget retries only an admin-required package and still reports ordinary and user-scope failures', { skip: !windows }, (t) => {
  const exits = { 'Example.Machine': -1978335207, 'Example.User': -1978335107, 'Example.Failed': 42 };
  const profile = { packageLists: { wingetPackages: Object.keys(exits) } };
  const fakes = WINGET_FAKES(Object.keys(exits).map((id) => ({ id })), { exits }) + lines(
    'function Start-Process {',
    '    param($FilePath, $Verb, $ArgumentList, $WindowStyle, $WorkingDirectory, [switch]$Wait, [switch]$PassThru, $ErrorAction)',
    '    Record ("child " + $FilePath.ToLowerInvariant() + " " + $Verb + " wait=" + $Wait + " result=" + $PassThru)',
    '    Record ("argv " + ($ArgumentList -join " "))',
    '    $global:pending.RemoveAll([Predicate[object]] { param($p) $p.Id -eq "Example.Machine" }) | Out-Null',
    '    [pscustomobject]@{ ExitCode = 0 }',
    '}',
  );
  const r = maintainRun(t, { profile, fakes, args: '-Scope Winget -Mode Apply' });
  assert.equal(r.status, 1, r.out);
  assert.deepEqual(r.calls.filter((c) => c.startsWith('child ')), [
    'child ' + path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe').toLowerCase() + ' RunAs wait=True result=True',
  ]);
  const encoded = r.calls.find((c) => c.startsWith('argv ')).split(' -EncodedCommand ')[1];
  const child = Buffer.from(encoded, 'base64').toString('utf16le');
  const payload = child.match(/FromBase64String\('([A-Za-z0-9+/=]+)'\)/)[1];
  const request = JSON.parse(Buffer.from(payload, 'base64').toString());
  assert.match(request.sid, /^S-1-/);
  assert.deepEqual(request.argv, [
    'upgrade', '--id', 'Example.Machine', '--exact', '--source', 'winget', '--silent',
    '--accept-package-agreements', '--accept-source-agreements', '--disable-interactivity', '--scope', 'machine',
  ]);
  assert.match(r.out, /Example\.Machine.*--scope machine.*exited 0/);
  assert.match(r.out, /Example\.User: .*exited -1978335107/);
  assert.match(r.out, /Example\.Failed: .*exited 42/);
  assert.doesNotMatch(r.out, /Example\.Machine: winget still lists/);
});

test('a failed administrator retry fails Winget even if the package disappears from the listing', { skip: !windows }, (t) => {
  const profile = { packageLists: { wingetPackages: ['Example.Machine'] } };
  const fakes = WINGET_FAKES([{ id: 'Example.Machine' }], { exits: { 'Example.Machine': -1978335207 } }) + lines(
    'function Start-Process { $global:pending.Clear(); [pscustomobject]@{ ExitCode = 37 } }',
  );
  const r = maintainRun(t, { profile, fakes, args: '-Scope Winget -Mode Apply' });
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /FAILED Winget: Example\.Machine: .*exited 37/);
});

test('Winget Audit lists pending packages and their holders and changes nothing', { skip: !windows }, (t) => {
  const fakes = WINGET_FAKES([{ id: 'Example.Held' }], { processes: [{ pid: 501, path: HELD + '\\bin\\agent.exe' }] });
  const profile = { packageLists: { wingetPackages: ['Example.Held'] } };
  const r = maintainRun(t, { profile, routes: routesWith({ tools: [untracked] }), fakes, args: '-Scope Winget -Mode Audit' });
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /Example\.Held installed=1\.0\.0 available=1\.1\.0 source=winget\s+held by PID 501 C:\\Program Files\\Held\\bin\\agent\.exe/);
  assert.match(r.out, /Example\.Untracked .*vendor-tool runs a copy winget does not track/);
  assert.deepEqual(r.calls.filter((c) => !c.startsWith('winget upgrade --source')), []);
});

test('Winget leaves one installer in charge when two IDs use the same tool folder', { skip: !windows }, (t) => {
  const root = 'C:\\Program Files\\Example';
  const tool = { ...untracked, id: 'example', package: 'Example.LTS', root };
  const routes = { tools: [tool], packages: [{ adapter: 'example', package: 'Example.Current', root }] };
  const profile = { packageLists: { wingetPackages: ['Example.Current'] } };
  const r = maintainRun(t, {
    profile, routes, fakes: WINGET_FAKES([{ id: 'Example.Current' }]), args: '-Scope Winget -Mode Apply',
  });
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /Example\.LTS: Example\.Current already owns/);
  assert.ok(r.calls.some((c) => c.startsWith('winget upgrade --id Example.Current')));
  assert.ok(!r.calls.some((c) => c.includes('winget install --id Example.LTS')));
});

// Task Scheduler as functions: the running tasks a Schedule.Service object answers, each with the process
// it started, a state that is not running, and a start that records itself.
const TASK_FAKES = (running) => lines(
  '$global:runningTasks = @(' + running.map((t) => "[pscustomobject]@{ Name = '" + t.name + "'; Path = '\\" + t.name + "'; EnginePID = " + t.engine + " }").join(', ') + ')',
  '$global:service = [pscustomobject]@{}',
  '$global:service | Add-Member -MemberType ScriptMethod -Name Connect -Value { }',
  '$global:service | Add-Member -MemberType ScriptMethod -Name GetRunningTasks -Value { param($Flags) $global:runningTasks }',
  'function New-Object { if ($args -contains "Schedule.Service") { return $global:service }; Microsoft.PowerShell.Utility\\New-Object @args }',
  'function Get-ScheduledTask { [pscustomobject]@{ State = "Ready" } }',
  'function Start-ScheduledTask { Record ("start-task " + (Arg $args "-TaskPath") + (Arg $args "-TaskName")) }',
);
const NODE = 'C:\\Program Files\\Node';
// A watcher task as Task Scheduler runs it: its own process (conhost) starts cmd, which starts node from
// the package folder being replaced.
const WATCHER = [{ pid: 601, parent: 600, path: NODE + '\\node.exe' }, { pid: 600, parent: 599, path: 'C:\\Windows\\System32\\cmd.exe' }, { pid: 599, parent: 4, path: 'C:\\Windows\\System32\\conhost.exe' }];
const nodeRoutes = { packages: [{ package: 'Example.Node', source: 'winget', adapter: 'node', version: '1.0.0', root: NODE }] };

test('Winget starts an agenv task again once the package whose holder it ended is replaced', { skip: !windows }, (t) => {
  const fakes = WINGET_FAKES([{ id: 'Example.Node' }], { processes: WATCHER }) + TASK_FAKES([{ name: 'agenv-watch', engine: 599 }, { name: 'other-task', engine: 4 }]);
  const profile = { packageLists: { wingetPackages: ['Example.Node'] } };
  const r = maintainRun(t, { profile, routes: nodeRoutes, fakes, args: '-Scope Winget -Mode Apply -StopHolders' });
  assert.equal(r.status, 0, r.out);
  const at = (c) => r.calls.findIndex((x) => x.startsWith(c));
  assert.ok(at('stop 601') >= 0 && at('winget upgrade --id Example.Node') > at('stop 601') && at('start-task \\agenv-watch') > at('winget upgrade --id Example.Node'), r.calls.join(' | '));
  assert.deepEqual(r.calls.filter((c) => c.startsWith('stop ') || c.startsWith('start-task')), ['stop 601', 'start-task \\agenv-watch'], 'only the holder ends, and only the agenv task it belongs to starts again');
});

test('a task whose holder a scope ended starts again when the run ends, even after that scope failed', { skip: !windows }, (t) => {
  const fakes = WINGET_FAKES([{ id: 'Example.Node' }], { crash: ['Example.Node'], processes: WATCHER }) + TASK_FAKES([{ name: 'agenv-watch', engine: 599 }]);
  const profile = { packageLists: { wingetPackages: ['Example.Node'] } };
  const r = maintainRun(t, { profile, routes: nodeRoutes, fakes, args: '-Scope Winget -Mode Apply -StopHolders' });
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /FAILED Winget: the installer crashed/);
  assert.deepEqual(r.calls.filter((c) => c.startsWith('stop ') || c.startsWith('start-task')), ['stop 601', 'start-task \\agenv-watch']);
});

test('Winget updates only profile-listed packages and an empty profile is a no-op', { skip: !windows }, (t) => {
  const fakes = WINGET_FAKES([{ id: 'Profile.Selected' }, { id: 'Machine.Only' }]);
  const selected = maintainRun(t, { profile: { packageLists: { wingetPackages: ['Profile.Selected'] } }, fakes, args: '-Scope Winget -Mode Apply' });
  assert.equal(selected.status, 0, selected.out);
  assert.ok(selected.calls.some((c) => c.startsWith('winget upgrade --id Profile.Selected')));
  assert.ok(!selected.calls.some((c) => c.includes('Machine.Only')), selected.calls.join('\n'));
  const empty = maintainRun(t, { profile: {}, fakes, args: '-Scope Winget -Mode Apply' });
  assert.equal(empty.status, 0, empty.out);
  assert.deepEqual(empty.calls, []);
});

test('Winget binds an explicit profile package to its named source', { skip: !windows }, (t) => {
  const fakes = WINGET_FAKES([{ id: 'Store.Id' }]);
  const r = maintainRun(t, { profile: { packageLists: { wingetPackages: ['msstore:Store.Id'] } }, fakes, args: '-Scope Winget -Mode Apply' });
  assert.equal(r.status, 0, r.out);
  assert.ok(r.calls.some((c) => c.startsWith('winget upgrade --id Store.Id --exact --source msstore')));
  assert.ok(r.calls.some((c) => c.startsWith('winget upgrade --source msstore')));
  assert.ok(!r.calls.some((c) => c.includes('source export')));
});
