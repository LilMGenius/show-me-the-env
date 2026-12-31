import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRegistry } from '../src/adapters.mjs';
import { lifecycleAdapter, notApplicable, route, unsupported, userAction } from '../src/lifecycle.mjs';
import { brew, winget } from '../src/managers.mjs';
import { installRoot, updateRoutes } from '../scripts/update-routes.mjs';

const app = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const windows = process.platform === 'win32';
const read = (p) => JSON.parse(readFileSync(path.join(app, p), 'utf8'));
const lines = (...l) => l.join('\n') + '\n';

// --- which route updates a pinned tool (scripts/update-routes.mjs) --------------------------------

const SRC = 'https://example.net/docs';
const na = notApplicable('fixture', SRC);
function tool(id, { update, install = unsupported('fixture', SRC), observation }) {
  return lifecycleAdapter({ id, commands: [id], sources: [SRC], detect: async () => observation, operations: { install, update, configure: na, repair: na, auth: na, service: na, uninstall: na } });
}
const copy = (manager, realPath, version = '1.0.0') => ({ installed: true, route: { manager, realPath, version } });
const absent = { installed: false, route: null };
const win = { platform: 'win32', arch: 'x64', home: 'C:\\Profiles\\example', env: { ProgramFiles: 'C:\\Program Files', 'ProgramFiles(x86)': 'C:\\Program Files (x86)', LOCALAPPDATA: 'C:\\Profiles\\example\\AppData\\Local', SystemRoot: 'C:\\Windows' } };
const wingetRoute = (verb, id) => route({ os: ['windows'], manager: 'winget', owner: 'vendor-installer', pin: 'exact', source: SRC, plan: (ctx, { version }) => winget(verb, id, version) });
const npmRoute = route({ os: ['windows', 'macos', 'linux'], manager: 'npm', owner: 'npm', pin: 'exact', source: SRC, npmPackage: 'example-tool', plan: (ctx, { version }) => [{ run: ['npm', 'install', '-g', 'example-tool@' + version] }] });
const tableRoute = route({ os: ['windows', 'macos', 'linux'], name: 'fixture archive', manager: 'tar', owner: 'agenv', pin: 'table', source: SRC, plan: () => [] });
const ROW_KEYS = ['id', 'pin', 'version', 'path', 'owner', 'route', 'package', 'source', 'root', 'steps', 'reason'];

test('a pinned tool is updated by the route whose owner installed its copy, or named with the reason none does', async () => {
  const registry = createRegistry([
    tool('vendor-tool', { update: [wingetRoute('upgrade', 'Example.Tool')], observation: copy('vendor-installer', 'C:\\Program Files\\Example\\bin\\tool.exe', '2.0.0') }),
    tool('foreign-tool', { update: [npmRoute], observation: copy('standalone', 'C:\\Profiles\\example\\.tool\\bin\\tool.exe') }),
    tool('npm-tool', { update: [npmRoute], observation: copy('npm', 'C:\\Profiles\\example\\AppData\\Roaming\\npm\\node_modules\\example-tool\\tool.js') }),
    tool('archive-tool', { update: [tableRoute], observation: copy('agenv', 'C:\\Profiles\\example\\.local\\share\\agenv\\tools\\archive-tool\\v1\\tool.exe') }),
    tool('self-updating', { update: notApplicable('the app updates itself', SRC), observation: copy('vendor-installer', 'C:\\Program Files\\App\\app.exe') }),
    tool('person-step', { update: [userAction({ os: ['windows'], instruction: 'run example --update yourself', source: SRC })], observation: copy('msix', 'C:\\Windows\\System32\\example.exe') }),
    tool('absent-tool', { update: [wingetRoute('upgrade', 'Example.Absent')], observation: absent }),
    tool('plugin-tool', { update: [route({ os: ['windows'], manager: 'codex', pin: 'exact', source: SRC, plan: () => [] })], observation: copy('codex-plugin', 'C:\\Profiles\\example\\.codex\\plugins\\cache\\market\\plugin\\1.0.0') }),
    tool('own-scope', { update: [tableRoute], observation: copy(null, 'C:\\Profiles\\example\\Release_1\\release.exe') }),
  ]);
  const ids = ['vendor-tool', 'foreign-tool', 'npm-tool', 'archive-tool', 'self-updating', 'person-step', 'absent-tool', 'plugin-tool', 'own-scope', 'unknown-tool'];
  const out = await updateRoutes({ registry, profile: { tools: ids.map((id) => ({ id, version: '1.0.0' })) }, ctx: win, covered: ['own-scope'] });
  const by = Object.fromEntries(out.tools.map((t) => [t.id, t]));
  assert.deepEqual(ids.map((id) => [id, by[id].route]), [['vendor-tool', 'winget'], ['foreign-tool', 'none'], ['npm-tool', 'npm'], ['archive-tool', 'none'], ['self-updating', 'self'], ['person-step', 'none'], ['absent-tool', 'absent'], ['plugin-tool', 'plugin'], ['own-scope', 'covered'], ['unknown-tool', 'none']]);
  assert.deepEqual([by['vendor-tool'].package, by['vendor-tool'].source, by['vendor-tool'].root], ['Example.Tool', 'winget', 'C:\\Program Files\\Example']);
  assert.match(by['foreign-tool'].reason, /^standalone owns this copy, and the foreign-tool update route on windows changes only a copy npm installed$/);
  assert.match(by['archive-tool'].reason, /fixture archive route installs a version agenv names \(table pin\)/);
  assert.equal(by['self-updating'].reason, 'the app updates itself');
  assert.equal(by['person-step'].reason, 'only a person updates it: run example --update yourself');
  assert.match(by['unknown-tool'].reason, /no adapter/);
  // maintain.ps1 reads these rows under Set-StrictMode, where a missing key is an error.
  for (const t of out.tools) for (const k of ROW_KEYS) assert.ok(Object.hasOwn(t, k), t.id + ' lacks ' + k);
});

test('every winget package an adapter names carries the folder its detected copy lives in', async () => {
  const registry = createRegistry([
    tool('install-only', { update: unsupported('fixture', SRC), install: [wingetRoute('install', 'Example.Other')], observation: copy('vendor-installer', 'C:\\Program Files\\Other\\cmd\\other.exe') }),
    tool('not-here', { update: [wingetRoute('upgrade', 'Example.Gone')], observation: absent }),
  ]);
  const out = await updateRoutes({ registry, profile: { tools: [] }, ctx: win });
  assert.deepEqual(out.packages, [{ package: 'Example.Other', source: 'winget', adapter: 'install-only', version: '1.0.0', root: 'C:\\Program Files\\Other' }]);
});

test('a manager that updates in place gets the steps its route plans', async () => {
  const mac = { platform: 'darwin', arch: 'arm64', home: '/var/example', env: {} };
  const brewRoute = route({ os: ['macos'], manager: 'brew', owner: 'homebrew', pin: 'prefix', available: async () => '1.0.0', source: SRC, plan: () => brew('upgrade', 'example-tool') });
  const registry = createRegistry([tool('brewed', { update: [brewRoute], observation: copy('homebrew', '/opt/homebrew/Cellar/example-tool/1.0.0/bin/example-tool') })]);
  const out = await updateRoutes({ registry, profile: { tools: [{ id: 'brewed', version: '1.0.0' }] }, ctx: mac });
  assert.equal(out.tools[0].route, 'command');
  assert.deepEqual(out.tools[0].steps, [{ run: ['brew', 'upgrade', 'example-tool'], env: null }]);
});

test('update routes expose npm packages owned by explicitly selected npm tools', async () => {
  const registry = createRegistry([
    tool('managed-npm', { update: [npmRoute], install: [npmRoute], observation: copy('npm', 'C:\\Profiles\\example\\npm\\node_modules\\example-tool\\bin.js') }),
  ]);
  const out = await updateRoutes({ registry, profile: { tools: [{ id: 'managed-npm', version: '1.2.3' }] }, ctx: win });
  assert.deepEqual(out.npmPackages, [{ package: 'example-tool', tool: 'managed-npm' }]);
});

test('an install folder is the first folder below a Windows install base, one MSIX package, and none under the Windows folder', () => {
  assert.equal(installRoot('C:\\Program Files\\Git\\usr\\bin\\gpg-agent.exe', win), 'C:\\Program Files\\Git');
  assert.equal(installRoot('C:\\Program Files\\WindowsApps\\Vendor.App_1.2_x64__abc\\app.exe', win), 'C:\\Program Files\\WindowsApps\\Vendor.App_1.2_x64__abc');
  assert.equal(installRoot('C:\\Profiles\\example\\AppData\\Local\\Programs\\Tool\\bin\\tool.exe', win), 'C:\\Profiles\\example\\AppData\\Local\\Programs\\Tool');
  assert.equal(installRoot('C:\\Windows\\System32\\example.exe', win), null);
  assert.equal(installRoot('C:\\Profiles\\example\\.local\\bin\\tool.exe', win), 'C:\\Profiles\\example\\.local\\bin');
  assert.equal(installRoot('/usr/local/bin/tool', { platform: 'linux', env: {} }), '/usr/local/bin');
});

// --- maintain.ps1 scopes, in a synthetic application ----------------------------------------------

// The product manifest, maintain.ps1 and the scripts it reads, an update-routes.mjs that prints the routes a test
// gives (so no tool on this machine is read), a profile, and a wrapper that defines the fake commands
// before it runs maintain.ps1 with the given arguments.
function maintainRun(t, { profile = {}, routes = {}, fakes = '', args }) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'agenv maintain '));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const dir of ['scripts', 'profile', 'src']) mkdirSync(path.join(root, dir));
  for (const file of ['manifest.json', 'scripts/maintain.ps1', 'scripts/common.ps1', 'scripts/npm-globals.ps1', 'scripts/cli-proxy-service.ps1', 'scripts/winget-operation.ps1', 'scripts/npm-install.mjs', 'src/npm-install.mjs']) copyFileSync(path.join(app, file), path.join(root, file));
  cpSync(path.join(app, 'scripts/maintain'), path.join(root, 'scripts/maintain'), { recursive: true });
  writeFileSync(path.join(root, 'scripts', 'routes.json'), JSON.stringify({ platform: process.platform, tools: [], packages: [], failures: [], ...routes }));
  writeFileSync(path.join(root, 'scripts', 'update-routes.mjs'), "import { readFileSync } from 'node:fs';\nprocess.stdout.write(readFileSync(new URL('./routes.json', import.meta.url), 'utf8'));\n");
  writeFileSync(path.join(root, 'scripts', 'maintain-lazycodex.mjs'), "process.stdout.write(JSON.stringify({ lines: [] }));\n");
  writeFileSync(path.join(root, 'scripts', 'maintain-packages.mjs'), "console.log('package maintenance', process.argv[2], process.argv[4]);\n");
  writeFileSync(path.join(root, 'profile', 'manifest.json'), JSON.stringify(profile));
  writeFileSync(path.join(root, 'run.ps1'), lines(
    "$ErrorActionPreference = 'Stop'",
    "$calls = Join-Path $PSScriptRoot 'calls.log'",
    "function Record([string]$Line) { Add-Content -LiteralPath $calls -Value $Line }",
    "function Arg($List, [string]$Flag) { $List[[array]::IndexOf($List, $Flag) + 1] }",
    fakes,
    "& (Join-Path $PSScriptRoot 'scripts/maintain.ps1') " + args + " -DataRoot (Join-Path $PSScriptRoot 'profile')",
    'exit $LASTEXITCODE',
  ));
  const r = spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-File', path.join(root, 'run.ps1')], { encoding: 'utf8', windowsHide: true, timeout: 120_000 });
  const callsFile = path.join(root, 'calls.log');
  return { status: r.status, out: r.stdout + r.stderr, calls: existsSync(callsFile) ? readFileSync(callsFile, 'utf8').split(/\r?\n/).filter(Boolean) : [], root };
}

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

test('Npm updates only profile-listed globals and a sparse profile is a no-op', (t) => {
  const fakes = lines(
    '$global:versions = @{ selected = "1.0.0"; "machine-only" = "1.0.0"; "tool-owned" = "1.0.0" }',
    'function npm {',
    '  $global:LASTEXITCODE = 0',
    '  $joined = $args -join " "',
    '  if ($joined -eq "ls -g --depth=0 --json") { @{ dependencies = @{ selected = @{ version = $global:versions.selected }; "machine-only" = @{ version = $global:versions["machine-only"] }; "tool-owned" = @{ version = $global:versions["tool-owned"] } } } | ConvertTo-Json -Compress; return }',
    '  if ($args[0] -eq "ls" -and $args -contains "--depth=0") { $name = $args[2]; @{ dependencies = @{ $name = @{ version = $global:versions[$name] } } } | ConvertTo-Json -Compress; return }',
    '  if ($joined -eq "root -g") { $modules = Join-Path $PSScriptRoot "node_modules"; New-Item -ItemType Directory -Path $modules -Force | Out-Null; $modules; return }',
    '  if ($joined -eq "prefix -g") { $PSScriptRoot; return }',
    '  if ($joined -eq "--version") { "12.2.3"; return }',
    '  if ($args[0] -eq "view") { Record ("npm view " + ($args -join " ")); ConvertTo-Json -InputObject "2.0.0" -Compress; return }',
    '  if ($args[0] -eq "install") { $spec = [string]$args[2]; $at = $spec.LastIndexOf("@"); $global:versions[$spec.Substring(0, $at)] = $spec.Substring($at + 1) }',
    '  Record ("npm " + ($args -join " "))',
    '}',
  );
  const routes = { tools: [{ id: 'managed-tool', route: 'npm' }], npmPackages: [{ package: 'tool-owned', tool: 'managed-tool' }] };
  const profile = { npmGlobals: ['selected@1.0.0'], tools: [{ id: 'managed-tool', version: '1.0.0' }] };
  const selected = maintainRun(t, { profile, routes, fakes, args: '-Scope Npm -Mode Apply' });
  assert.equal(selected.status, 0, selected.out);
  assert.ok(selected.calls.some((c) => c.includes('selected@2.0.0')), selected.calls.join('\n'));
  assert.ok(selected.calls.some((c) => c.includes('selected@2.0.0 --dangerously-allow-all-scripts=false')), selected.calls.join('\n'));
  assert.ok(selected.calls.some((c) => c.includes('tool-owned@2.0.0')), selected.calls.join('\n'));
  assert.ok(!selected.calls.some((c) => c.includes('machine-only')), selected.calls.join('\n'));
  const empty = maintainRun(t, { profile: {}, fakes, args: '-Scope Npm -Mode Apply' });
  assert.equal(empty.status, 0, empty.out);
  assert.match(empty.out, /npm: no global packages selected by this profile/);
  assert.deepEqual(empty.calls, []);
});

test('PackageManagers audits or applies the npmupg sequence and reports a blocked Bun lifecycle', (t) => {
  const fakes = lines(
    '$env:ProgramFiles = $PSScriptRoot',
    'function npm { $global:LASTEXITCODE = 0; Record ("npm " + ($args -join " ")); "12.2.3" }',
    'function bun {',
    '  $global:LASTEXITCODE = 0; Record ("bun " + ($args -join " "))',
    '  if ($args[0] -eq "--version") { "1.5.0" }',
    '  if ($args[0] -eq "pm") { "example [postinstall]" }',
    '}',
  );
  const audit = maintainRun(t, { fakes, args: '-Scope PackageManagers -Mode Audit' });
  assert.equal(audit.status, 0, audit.out);
  assert.match(audit.out, /package maintenance Audit bunGlobals/);
  assert.ok(!audit.calls.includes('bun upgrade'));
  const apply = maintainRun(t, { fakes, args: '-Scope PackageManagers -Mode Apply' });
  assert.equal(apply.status, 1, apply.out);
  assert.match(apply.out, /package maintenance Apply bunGlobals/);
  assert.match(apply.out, /bun blockedScripts=1/);
  assert.ok(apply.calls.indexOf('npm --version') < apply.calls.indexOf('bun upgrade'));
  assert.ok(apply.calls.indexOf('bun upgrade') < apply.calls.indexOf('bun pm -g untrusted'));
  assert.ok(!apply.calls.some((call) => call.includes('trust --all')));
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

test('OpenCodex scope accepts a sparse profile without an optional opencodex section', (t) => {
  const r = maintainRun(t, { profile: {}, args: '-Scope OpenCodex -Mode Audit' });
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /opencodex: the profile does not select it/);
});


test('Tools runs a manager route in place and fails naming each pinned tool no route reaches', (t) => {
  const row = (id, route, extra = {}) => ({ id, pin: '1.0.0', version: '1.0.0', path: '/opt/' + id, owner: null, route, package: null, source: null, root: null, steps: null, reason: null, ...extra });
  const routes = { tools: [row('winget-tool', 'winget', { package: 'Example.W', source: 'winget' }), row('npm-tool', 'npm'), row('brew-tool', 'command', { steps: [{ run: ['fakebrew', 'upgrade', 'brew-tool'], env: { AGENV_FAKE_STEP: 'set' } }] }), row('kept-tool', 'none', { pin: '2.0.0', reason: 'standalone owns this copy' }), row('current-tool', 'none', { version: '2.0.0', reason: 'the existing installer owns updates' }), row('app-tool', 'self', { reason: 'the app updates itself' })] };
  const fakes = 'function fakebrew { Record ("fakebrew " + ($args -join " ") + " env=" + $env:AGENV_FAKE_STEP); $global:LASTEXITCODE = 0 }';
  const audit = maintainRun(t, { routes, fakes, args: '-Scope Tools -Mode Audit' });
  assert.equal(audit.status, 1, audit.out);
  assert.deepEqual(audit.calls, []);
  const apply = maintainRun(t, { routes, fakes, args: '-Scope Tools -Mode Apply' });
  assert.equal(apply.status, 1, apply.out);
  assert.deepEqual(apply.calls, ['fakebrew upgrade brew-tool env=set']);
  assert.match(apply.out, /kept-tool 1\.0\.0 pin=2\.0\.0 route=none: standalone owns this copy/);
  assert.match(apply.out, /current-tool 2\.0\.0 pin=1\.0\.0 route=none:[^\r\n]+\s+the detected version already meets the profile pin/);
  assert.match(apply.out, /FAILED Tools: no route here updates kept-tool; each reason is above/);
  assert.match(apply.out, /app-tool 1\.0\.0 pin=1\.0\.0 route=self: the app updates itself/);
});

test('Tools reports absent tools for load and still fails a broken detection', (t) => {
  const tools = [{ id: 'missing-tool', pin: '1.0.0', version: null, route: 'absent', reason: 'not installed here; agenv load installs it at its pin' }];
  for (const mode of ['Audit', 'Apply']) {
    const result = maintainRun(t, { routes: { tools, failures: [] }, args: `-Scope Tools -Mode ${mode}` });
    assert.equal(result.status, 0, result.out);
    assert.match(result.out, /missing-tool - pin=1\.0\.0 route=absent: not installed here; agenv load installs it at its pin/);
    assert.deepEqual(result.calls, []);
  }

  const failures = [{ id: 'missing-tool', message: 'detection failed: fixture could not read the installed version' }];
  const result = maintainRun(t, { routes: { tools, failures }, args: '-Scope Tools -Mode Audit' });
  assert.equal(result.status, 1, result.out);
  assert.match(result.out, /missing-tool: detection failed: fixture could not read the installed version/);
  assert.doesNotMatch(result.out, /not installed here/);
  assert.deepEqual(result.calls, []);
});

test('Plugins refreshes marketplaces and updates what the profile enables, leaving pinned and built-in ones', (t) => {
  const profile = {
    claudePlugins: { marketplaces: { 'market-one': 'github:example/market-one' }, enabled: ['alpha@market-one', 'beta@market-one', 'gamma@builtin'] },
    codexPlugins: { marketplaces: { 'follow-me': 'https://example.net/follow-me.git', 'local-copy': 'https://example.net/local-copy.git', pinned: 'https://example.net/pinned.git', 'bundled-one': 'bundled' }, followBranch: { 'follow-me': 'fixture', 'local-copy': 'fixture' }, enabled: ['delta@follow-me', 'epsilon@pinned', 'zeta@bundled-one'] },
    skillPackages: [{ source: 'https://example.net/skills' }],
    skillInstall: { update: 'fakeskills update --global --yes' },
  };
  const fakes = lines(
    '$env:USERPROFILE = $env:HOME = $env:CODEX_HOME = $PSScriptRoot',
    'Set-Content -LiteralPath (Join-Path $PSScriptRoot "config.toml") -Value @(\'[marketplaces.follow-me]\', \'source_type = "git"\', \'[marketplaces.local-copy]\', \'source_type = "local"\')',
    'New-Item -Path (Join-Path $PSScriptRoot ".agents") -ItemType Directory | Out-Null',
    'Set-Content -LiteralPath (Join-Path $PSScriptRoot ".agents/.skill-lock.json") -Value \'{"skills":{"fixture":{"sourceUrl":"https://example.net/skills"}}}\'',
    'function claude { $global:LASTEXITCODE = 0; switch ($args -join " ") { "plugin marketplace list --json" { "[{""name"":""market-one""}]" }; "plugin list --json" { "[{""id"":""alpha@market-one"",""version"":""1.0.0""}]" }; default { Record ("claude " + ($args -join " ")) } } }',
    'function codex { Record ("codex " + ($args -join " ")); $global:LASTEXITCODE = 0 }',
    'function fakeskills { Record ("fakeskills " + ($args -join " ")); $global:LASTEXITCODE = 0 }',
  );
  const audit = maintainRun(t, { profile, fakes, args: '-Scope Plugins -Mode Audit' });
  assert.equal(audit.status, 1, audit.out);
  assert.deepEqual(audit.calls, []);
  const r = maintainRun(t, { profile, fakes, args: '-Scope Plugins -Mode Apply' });
  assert.equal(r.status, 1, r.out);
  assert.deepEqual(r.calls, ['claude plugin marketplace update market-one', 'claude plugin update alpha@market-one', 'codex plugin marketplace upgrade follow-me', 'codex plugin add delta@follow-me', 'fakeskills update --global --yes']);
  assert.match(r.out, /claude plugin beta@market-one: not installed/);
  assert.match(r.out, /codex marketplace local-copy: registered as local/);
  assert.match(r.out, /codex marketplace pinned: not in codexPlugins\.followBranch, so its pin decides its version/);
});

// --- the desktop launcher pair ---------------------------------------------------------------------

const LAUNCHER = { windows: 'launchers/agenv-update-all.cmd', posix: 'launchers/agenv-update-all.command' };

test('the update launcher pair is a desktop launcher the package ships, named with the product prefix', () => {
  const pair = read('manifest.json').desktopLaunchers.find((p) => p.windows === LAUNCHER.windows);
  assert.deepEqual(pair, LAUNCHER);
  const shipped = read('packaging/allowlist.json').include;
  for (const file of Object.values(LAUNCHER)) {
    assert.ok(existsSync(path.join(app, file)), file + ' is missing');
    assert.ok(shipped.some((p) => (p.endsWith('/') ? file.startsWith(p) : file === p)), file + ' is outside packaging/allowlist.json');
    assert.ok(path.basename(file).startsWith(read('manifest.json').taskPrefix), file + ' lacks the product prefix');
  }
});

// What to update comes from the profile and the adapters through maintain.ps1, so neither launcher may
// name a package an adapter installs, and neither carries a path of one person's machine.
test('the update launchers name no package to update and no home path', async () => {
  const { builtinRegistry } = await import('../src/inventory.mjs');
  const registry = await builtinRegistry();
  const names = new Set();
  for (const id of registry.ids()) {
    for (const decls of Object.values(registry.get(id).operations ?? {})) {
      for (const d of decls) {
        if (!d.supported || d.kind !== 'route') continue;
        for (const platform of ['win32', 'darwin', 'linux']) {
          let steps = [];
          try { steps = d.plan({ platform, arch: 'x64', home: '/var/example', env: {}, installRoot: '/var/example/tools' }, { version: '1.0.0' }); } catch { continue; }
          for (const argv of steps.map((s) => s.run ?? [])) {
            if (argv[0] === 'winget') names.add(argv[argv.indexOf('--id') + 1]);
            if (argv[0] === 'npm' && argv[1] === 'install') for (const spec of argv.slice(3)) names.add(spec.replace(/@[^@/]*$/, ''));
          }
        }
      }
    }
  }
  assert.ok(names.size > 5, 'the adapters name winget and npm packages: ' + [...names].join(', '));
  for (const file of Object.values(LAUNCHER)) {
    const text = readFileSync(path.join(app, file), 'utf8');
    for (const name of names) assert.ok(!text.includes(name), file + ' names ' + name);
    assert.doesNotMatch(text, /[A-Za-z]:\\Users\\|\/Users\/[^/\s]|\/home\/[^/\s]/, file + ' carries a home path');
    assert.doesNotMatch(text, /--approve/, file + ' approves a save');
  }
});

// A synthetic checkout whose maintain.ps1 and agenv.mjs only record how they were called, a profile,
// and a log every fake writes to.
function launcherRoot(t, file) {
  // A hosted runner's TEMP is an 8.3 short path (RUNNER~1), and Windows PowerShell's GetFullPath hands
  // the profile on in its long form, so the fixture names every path in that long form too.
  const root = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'agenv launcher ')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const dir of ['launchers', 'scripts', 'bin', 'profile', 'desktop', 'held']) mkdirSync(path.join(root, dir));
  copyFileSync(path.join(app, 'manifest.json'), path.join(root, 'manifest.json'));
  copyFileSync(path.join(app, file), path.join(root, file));
  copyFileSync(path.join(app, 'scripts', 'winget-operation.ps1'), path.join(root, 'scripts', 'winget-operation.ps1'));
  writeFileSync(path.join(root, 'profile', 'manifest.json'), '{}');
  writeFileSync(path.join(root, 'scripts', 'maintain.ps1'), lines(
    'param([string]$Mode, [string]$DataRoot, [switch]$StopHolders, [string]$HandOff)',
    'Add-Content -LiteralPath $env:AGENV_TEST_LOG -Value ("maintain " + $Mode + " stop=" + $StopHolders + " handoff=" + [bool]$HandOff + " data=" + $DataRoot)',
    "if ($IsWindows) { [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); [Console]::WriteLine(([char]0xd55c).ToString() + [char]0xae00) }",
    "if ($Mode -eq 'Apply' -and $env:AGENV_TEST_FAIL) { exit 1 }",
    'if ($HandOff) { Set-Content -LiteralPath $HandOff -Value (@("Example.Handed", "winget", $env:AGENV_TEST_HELD, "install") -join [char]9) }',
    'exit 0',
  ));
  writeFileSync(path.join(root, 'bin', 'agenv.mjs'), "import { appendFileSync } from 'node:fs';\nappendFileSync(process.env.AGENV_TEST_LOG, 'agenv ' + process.argv.slice(2).join(' ') + '\\n');\nprocess.exitCode = 3;\n");
  const log = path.join(root, 'calls.log');
  const env = { ...process.env, LOCALAPPDATA: root, AGENV_DATA_ROOT: path.join(root, 'profile'), AGENV_TEST_LOG: log, AGENV_TEST_HELD: path.join(root, 'held') };
  return { root, log, env, calls: () => (existsSync(log) ? readFileSync(log, 'utf8').split(/\r?\n/).filter(Boolean) : []) };
}

test('the Windows batch entry reaches Audit without probing for administrator rights', { skip: !windows }, (t) => {
  const s = launcherRoot(t, LAUNCHER.windows);
  const cwd = path.join(s.root, 'launchers');
  // An old launcher transfers control to this harmless batch file before it can ask for elevation.
  writeFileSync(path.join(cwd, 'net.cmd'), '@echo net %*>>"%AGENV_TEST_LOG%"\r\n@exit /b 0\r\n');
  const r = spawnSync(process.env.ComSpec, ['/d', '/c', path.basename(LAUNCHER.windows)], {
    cwd, input: 'n\r\n\r\n', encoding: 'utf8', windowsHide: true, timeout: 120_000, env: { ...s.env, PATH: cwd + ';' + process.env.PATH },
  });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(s.calls(), ['maintain Audit stop=False handoff=False data=' + path.join(s.root, 'profile')]);
});

test('the Windows launcher finds its checkout through its hardlink, previews, asks, applies, upgrades the hand-off and previews a save', { skip: !windows }, (t) => {
  const s = launcherRoot(t, LAUNCHER.windows);
  const desktop = path.join(s.root, 'desktop', path.basename(LAUNCHER.windows));
  linkSync(path.join(s.root, LAUNCHER.windows), desktop);
  const fakeBin = path.join(s.root, 'fake-bin');
  mkdirSync(fakeBin);
  writeFileSync(path.join(fakeBin, 'winget.cmd'), '@echo winget %*>>"%AGENV_TEST_LOG%"\r\n@exit /b 0\r\n');
  const batch = readFileSync(path.join(app, LAUNCHER.windows), 'utf8');
  const command = batch.match(/^"%PS%" -NoProfile -ExecutionPolicy Bypass -Command "(.+)"\r?$/m)?.[1];
  assert.ok(command, 'the batch half starts the PowerShell half with -Command');
  assert.match(batch, /^set "PS=%SystemRoot%\\System32\\WindowsPowerShell\\v1\.0\\powershell\.exe"\r?$/m, 'the PowerShell half runs in Windows PowerShell, which no upgrade replaces');
  const ps = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const run = (input, fail = '') => spawnSync(ps, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', command], { input, encoding: 'utf8', windowsHide: true, timeout: 120_000, env: { ...s.env, AGENV_TEST_FAIL: fail, AGENV_LAUNCHER: desktop, PATH: fakeBin + ';' + process.env.PATH } });

  const refused = run('n\r\n');
  assert.equal(refused.status, 0, refused.stdout + refused.stderr);
  assert.match(refused.stdout, /Stopped without changes/);
  const data = path.join(s.root, 'profile');
  assert.deepEqual(s.calls(), ['maintain Audit stop=False handoff=False data=' + data]);

  rmSync(s.log);
  const applied = run('y\r\n');
  assert.equal(applied.status, 0, applied.stdout + applied.stderr);
  const calls = s.calls();
  assert.equal(calls[0], 'maintain Audit stop=False handoff=False data=' + data);
  assert.equal(calls[1], 'maintain Apply stop=True handoff=True data=' + data);
  assert.match(calls[2], /^winget install --id Example\.Handed --exact --source winget --silent /);
  assert.equal(calls[3], 'agenv save --data-root ' + data);
  assert.equal(calls.length, 4, calls.join('\n'));
  assert.match(applied.stdout, /Finished\./);
  const logPath = applied.stdout.match(/^Maintenance log: (.+)\r?$/m)?.[1].trim();
  assert.ok(logPath, applied.stdout);
  assert.match(readFileSync(logPath, 'utf8'), /\ud55c\uae00/);

  rmSync(s.log);
  const failed = run('y\r\n', '1');
  assert.equal(failed.status, 1, failed.stdout + failed.stderr);
  assert.match(failed.stdout, /Skipped the save preview/);
  assert.ok(!s.calls().some((call) => call.startsWith('agenv save')), s.calls().join('\n'));
});

test('the Windows handoff records a cancelled machine retry and skips the save preview', { skip: !windows }, (t) => {
  const s = launcherRoot(t, LAUNCHER.windows);
  const launcher = path.join(s.root, LAUNCHER.windows);
  const command = readFileSync(launcher, 'utf8').match(/^"%PS%" -NoProfile -ExecutionPolicy Bypass -Command "(.+)"\r?$/m)[1];
  const fakes = lines(
    'function winget { $global:LASTEXITCODE = -1978335207 }',
    'function Start-Process { throw "elevation cancelled by fixture" }',
  );
  const ps = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const r = spawnSync(ps, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', fakes + command], {
    input: 'y\r\n', encoding: 'utf8', windowsHide: true, timeout: 120_000, env: { ...s.env, AGENV_LAUNCHER: launcher },
  });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  const log = readFileSync(r.stdout.match(/^Maintenance log: (.+)\r?$/m)[1].trim(), 'utf8');
  assert.match(log, /Example\.Handed winget install exited -1978335207.*--scope machine/);
  assert.match(log, /elevation cancelled by fixture/);
  assert.match(log, /Skipped the save preview/);
  assert.ok(!s.calls().some((call) => call.startsWith('agenv save')));
});

test('the Windows launcher starts an agenv task again after the hand-off ends its process', { skip: !windows }, (t) => {
  const s = launcherRoot(t, LAUNCHER.windows);
  const desktop = path.join(s.root, 'desktop', path.basename(LAUNCHER.windows));
  linkSync(path.join(s.root, LAUNCHER.windows), desktop);
  const fakeBin = path.join(s.root, 'fake-bin');
  mkdirSync(fakeBin);
  writeFileSync(path.join(fakeBin, 'winget.cmd'), '@echo winget %*>>"%AGENV_TEST_LOG%"\r\n@exit /b 0\r\n');
  const command = readFileSync(path.join(app, LAUNCHER.windows), 'utf8').match(/^"%PS%" -NoProfile -ExecutionPolicy Bypass -Command "(.+)"\r?$/m)[1];
  // The process table, Stop-Process and Task Scheduler as functions defined before the launcher's own
  // PowerShell runs: a shell task's conhost (700) started pwsh (701) from the folder handed off.
  const fakes = lines(
    'function Log([string]$Line) { Add-Content -LiteralPath $env:AGENV_TEST_LOG -Value $Line }',
    "$global:procs = @([pscustomobject]@{ ProcessId = 701; ParentProcessId = 700; ExecutablePath = $env:AGENV_TEST_HELD + '\\pwsh.exe' }, [pscustomobject]@{ ProcessId = 700; ParentProcessId = 4; ExecutablePath = 'C:\\Windows\\System32\\conhost.exe' })",
    'function Get-CimInstance { $global:procs }',
    'function Stop-Process { $id = [int]$args[[array]::IndexOf($args, "-Id") + 1]; Log ("stop " + $id); $global:procs = @($global:procs | Where-Object { $_.ProcessId -ne $id }) }',
    '$global:service = [pscustomobject]@{}',
    '$global:service | Add-Member -MemberType ScriptMethod -Name Connect -Value { }',
    "$global:service | Add-Member -MemberType ScriptMethod -Name GetRunningTasks -Value { param($Flags) @([pscustomobject]@{ Name = 'agenv-shim'; Path = '\\agenv-shim'; EnginePID = 700 }) }",
    'function New-Object { if ($args -contains "Schedule.Service") { return $global:service }; Microsoft.PowerShell.Utility\\New-Object @args }',
    'function Start-ScheduledTask { Log ("start-task " + $args[[array]::IndexOf($args, "-TaskPath") + 1] + $args[[array]::IndexOf($args, "-TaskName") + 1]) }',
  );
  const ps = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const r = spawnSync(ps, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', fakes + command], { input: 'y\r\n', encoding: 'utf8', windowsHide: true, timeout: 120_000, env: { ...s.env, AGENV_LAUNCHER: desktop, PATH: fakeBin + ';' + process.env.PATH } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const calls = s.calls().filter((c) => !c.startsWith('maintain ') && !c.startsWith('agenv '));
  assert.equal(calls.length, 3, calls.join('\n'));
  assert.equal(calls[0], 'stop 701');
  assert.match(calls[1], /^winget install --id Example\.Handed /);
  assert.equal(calls[2], 'start-task \\agenv-shim');
});


test('a detached Windows launcher runs the current npm package launcher', { skip: !windows }, (t) => {
  const s = launcherRoot(t, LAUNCHER.windows);
  const installed = path.join(s.root, 'node_modules', 'show-me-the-env');
  mkdirSync(path.dirname(installed), { recursive: true });
  mkdirSync(installed);
  for (const folder of ['launchers', 'scripts', 'bin']) mkdirSync(path.join(installed, folder));
  copyFileSync(path.join(s.root, 'manifest.json'), path.join(installed, 'manifest.json'));
  writeFileSync(path.join(installed, 'package.json'), JSON.stringify({ name: 'show-me-the-env' }));
  copyFileSync(path.join(s.root, 'scripts', 'maintain.ps1'), path.join(installed, 'scripts', 'maintain.ps1'));
  const detached = path.join(s.root, 'desktop', 'detached');
  mkdirSync(detached);
  const desktop = path.join(detached, path.basename(LAUNCHER.windows));
  const batch = readFileSync(path.join(app, LAUNCHER.windows), 'utf8');
  writeFileSync(desktop, batch);
  writeFileSync(path.join(installed, LAUNCHER.windows), batch.replace(/#PS\r?\n/, "#PS\nWrite-Host 'Current npm launcher'\n"));
  const fakeBin = path.join(s.root, 'fake-bin');
  mkdirSync(fakeBin);
  writeFileSync(path.join(fakeBin, 'npm.cmd'), '@echo %AGENV_TEST_NPM_ROOT%\r\n@exit /b 0\r\n');
  const command = batch.match(/^"%PS%" -NoProfile -ExecutionPolicy Bypass -Command "(.+)"\r?$/m)[1];
  const ps = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const r = spawnSync(ps, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', command], {
    input: 'n\r\n', encoding: 'utf8', windowsHide: true, timeout: 120_000,
    env: { ...s.env, AGENV_LAUNCHER: desktop, AGENV_TEST_NPM_ROOT: path.dirname(installed), PATH: fakeBin + ';' + process.env.PATH },
  });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /Current npm launcher/);
  assert.match(r.stdout, /Maintenance log:/);
  assert.deepEqual(s.calls(), ['maintain Audit stop=False handoff=False data=' + path.join(s.root, 'profile')]);
});

test('the macOS and Linux launcher previews, asks, applies and previews a save from a checkout', { skip: windows }, (t) => {
  const s = launcherRoot(t, LAUNCHER.posix);
  const run = (input) => spawnSync('bash', [path.join(s.root, LAUNCHER.posix)], { input, encoding: 'utf8', timeout: 120_000, env: s.env });
  const refused = run('n\n\n');
  assert.equal(refused.status, 0, refused.stdout + refused.stderr);
  const data = path.join(s.root, 'profile');
  assert.deepEqual(s.calls(), ['maintain Audit stop=False handoff=False data=' + data]);
  rmSync(s.log);
  const applied = run('y\n\n');
  assert.equal(applied.status, 0, applied.stdout + applied.stderr);
  assert.deepEqual(s.calls(), ['maintain Audit stop=False handoff=False data=' + data, 'maintain Apply stop=False handoff=False data=' + data, 'agenv save --data-root ' + data]);
});
