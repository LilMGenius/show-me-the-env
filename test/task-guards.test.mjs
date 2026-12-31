import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { listAdapter, planLists } from '../src/profiles/lists.mjs';

const skillTasks = ['skill-links', 'runner-skills'];

// The scheduler cmdlets a repair script calls, answered from JSON files under the test's application root,
// with every other helper taken from the real common.ps1 copied beside it as product-common.ps1.
const FAKE_COMMON = `
. (Join-Path $PSScriptRoot 'product-common.ps1')
function Test-UserEnvWrite($value) { return $true }
function Get-ScheduledTask($TaskName, $TaskPath) {
    $file = Join-Path $script:ApplicationRoot ($TaskName + '.json')
    if (Test-Path -LiteralPath $file) { Get-Content -Raw -LiteralPath $file | ConvertFrom-Json }
}
function New-ScheduledTaskPrincipal($UserId, $LogonType, $RunLevel) { @{ UserId = $UserId } }
function New-ScheduledTaskTrigger {
    param([switch]$AtLogOn, [string]$User, [switch]$Once, [datetime]$At, [timespan]$RepetitionInterval)
    if ($AtLogOn) { return @{ Enabled = $true; CimClass = @{ CimClassName = 'MSFT_TaskLogonTrigger' } } }
    return @{ Enabled = $true; CimClass = @{ CimClassName = 'MSFT_TaskTimeTrigger' }; StartBoundary = $At.ToString('s'); Repetition = @{ Interval = 'PT1H' } }
}
function New-ScheduledTaskSettingsSet {
    param([switch]$Hidden, $MultipleInstances, [switch]$StartWhenAvailable, [switch]$AllowStartIfOnBatteries, [switch]$DontStopIfGoingOnBatteries, [timespan]$ExecutionTimeLimit)
    # The real settings object reports its time limit as an ISO 8601 duration, which the skill link contract compares.
    @{ Hidden = $true; ExecutionTimeLimit = $(if ($ExecutionTimeLimit) { [System.Xml.XmlConvert]::ToString($ExecutionTimeLimit) }) }
}
function New-ScheduledTaskAction($Execute, $Argument) { @{ Execute = $Execute; Arguments = $Argument } }
function Register-ScheduledTask {
    param($TaskName, $TaskPath, $Action, $Principal, $Trigger, $Settings, [switch]$Force)
    @{ State = 'Ready'; Actions = @($Action); Triggers = @($Trigger); Settings = $Settings } | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath (Join-Path $script:ApplicationRoot ($TaskName + '.json'))
    Add-Content -LiteralPath (Join-Path $script:ApplicationRoot 'registrations.log') -Value $TaskName
}
function Unregister-ScheduledTask {
    param($TaskName, $TaskPath, [switch]$Confirm)
    Remove-Item -LiteralPath (Join-Path $script:ApplicationRoot ($TaskName + '.json'))
}
`;

test('task repairs refuse a foreign home before any OS or filesystem write', { skip: process.platform !== 'win32' }, (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'agenv-task-guard-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const common = `
. (Join-Path $PSScriptRoot 'product-common.ps1')
function Get-ProductManifest { [pscustomobject]@{ tasks = [pscustomobject]@{ cliProxyApi = [pscustomobject]@{ launcherSource='launcher'; launcher='runner'; taskName='agenv-test'; taskPath='\\' }; omoShims = [pscustomobject]@{ runner='runner'; log='log'; taskName='agenv-test'; taskPath='\\' }; skillLinks = [pscustomobject]@{ runner='runner'; log='log'; taskName='agenv-test'; taskPath='\\' }; runnerSkills = [pscustomobject]@{ runner='runner'; log='log'; taskName='agenv-test'; taskPath='\\'; minute=5 }; ignoredSync = [pscustomobject]@{ runner='runner'; log='log'; taskName='agenv-test'; taskPath='\\'; minute=10 }; retiredQuotaGuard = [pscustomobject]@{ taskName='agenv-test'; taskPath='\\'; replacedBy='machinekit-test'; installedUnder='home' }; pingAdminWatch = [pscustomobject]@{ taskName='agenv-test'; taskPath=''; every=60; restartCount=999 } } } }
function Get-ProfileManifest { [pscustomobject]@{ skillLinks = [pscustomobject]@{ sources = @() } } }
function Get-ApplicationRoot { $PSScriptRoot }
function Get-CliProxyHome($manifest) { 'install' }
function Expand-Token($value, $manifest) { Join-Path $PSScriptRoot $value }
function Test-UserEnvWrite($value) { return $false }
function Get-ScheduledTask { return $null }
function Test-Path { return $true }
function New-Item { throw 'WRITE WAS REACHED' }
function Register-ScheduledTask { throw 'REGISTRATION WAS REACHED' }
function Set-ScheduledTask { throw 'REGISTRATION WAS REACHED' }
function Unregister-ScheduledTask { throw 'REMOVAL WAS REACHED' }
`;
  writeFileSync(path.join(dir, 'common.ps1'), common);
  copyFileSync(path.resolve(import.meta.dirname, '../scripts/common.ps1'), path.join(dir, 'product-common.ps1'));
  copyFileSync(path.resolve(import.meta.dirname, '../scripts/user-env.ps1'), path.join(dir, 'user-env.ps1'));
  writeFileSync(path.join(dir, 'cli-proxy-service.ps1'), "function Invoke-CpaService { [pscustomobject]@{ owner = 'none' } }\n");
  const failures = [];
  for (const name of ['repair-service.ps1', 'repair-omo-shim-task.ps1', 'repair-skill-links-task.ps1', 'repair-runner-skills-task.ps1', 'repair-ignored-sync-task.ps1', 'retire-quota-guard-task.ps1', 'repair-ping-admin-watch-task.ps1']) {
    copyFileSync(path.resolve(import.meta.dirname, '../scripts', name), path.join(dir, name));
    const result = spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-File', path.join(dir, name)], { encoding: 'utf8', windowsHide: true });
    if (result.status === 0 || !/refusing to (register|remove) a user task/.test(result.stderr)) failures.push(name + ': ' + result.stderr);
  }
  assert.deepEqual(failures, []);
});

// The retire script against a scheduler it can ask and tell: which tasks exist is the test's input, what it stops and removes is its output.
function retireRun(t, { old, replacement, check = false }) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'agenv-retire-guard-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const calls = path.join(dir, 'calls.txt');
  copyFileSync(path.resolve(import.meta.dirname, '../scripts/common.ps1'), path.join(dir, 'product-common.ps1'));
  writeFileSync(path.join(dir, 'common.ps1'), `
. (Join-Path $PSScriptRoot 'product-common.ps1')
function Get-ProductManifest { [pscustomobject]@{ tasks = [pscustomobject]@{ retiredQuotaGuard = [pscustomobject]@{ taskName='agenv-quota-guard'; taskPath='\\'; replacedBy='machinekit-quota-guard'; installedUnder='home' } } } }
function Get-ProfileManifest { [pscustomobject]@{} }
function Expand-Token($value, $manifest) { $value }
function Test-UserEnvWrite($value) { return $true }
function Get-ScheduledTask { param($TaskName, $TaskPath) if (($TaskName -eq 'agenv-quota-guard' -and ${old ? '$true' : '$false'}) -or ($TaskName -eq 'machinekit-quota-guard' -and ${replacement ? '$true' : '$false'})) { return [pscustomobject]@{ TaskName = $TaskName } } }
function Stop-ScheduledTask { param($TaskName, $TaskPath) Add-Content -LiteralPath '${calls}' -Value ('stop ' + $TaskName) }
function Unregister-ScheduledTask { param($TaskName, $TaskPath, $Confirm) Add-Content -LiteralPath '${calls}' -Value ('unregister ' + $TaskName) }
`);
  copyFileSync(path.resolve(import.meta.dirname, '../scripts/retire-quota-guard-task.ps1'), path.join(dir, 'retire-quota-guard-task.ps1'));
  const result = spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-File', path.join(dir, 'retire-quota-guard-task.ps1'), ...(check ? ['-Check'] : [])], { encoding: 'utf8', windowsHide: true });
  return { result, calls: existsSync(calls) ? readFileSync(calls, 'utf8').trim().split(/\r?\n/) : [] };
}

test('the retired quota guard task is removed only while its replacement is registered', { skip: process.platform !== 'win32' }, (t) => {
  const both = retireRun(t, { old: true, replacement: true });
  assert.equal(both.result.status, 0, both.result.stderr);
  assert.deepEqual(both.calls, ['stop agenv-quota-guard', 'unregister agenv-quota-guard']);
  assert.match(both.result.stdout, /machinekit-quota-guard reads the accounts/);

  const alone = retireRun(t, { old: true, replacement: false });
  assert.equal(alone.result.status, 0, alone.result.stderr);
  assert.deepEqual(alone.calls, [], 'the only guard task stays until another one reads the accounts');
  assert.match(alone.result.stdout, /KEPT: agenv-quota-guard stays until machinekit-quota-guard is registered/);

  const clean = retireRun(t, { old: false, replacement: true });
  assert.equal(clean.result.status, 0, clean.result.stderr);
  assert.deepEqual(clean.calls, []);
  assert.match(clean.result.stdout, /PASS/);
});

test('the retired quota guard check writes nothing and fails while the old task remains', { skip: process.platform !== 'win32' }, (t) => {
  const present = retireRun(t, { old: true, replacement: true, check: true });
  assert.notEqual(present.result.status, 0);
  assert.match(present.result.stderr, /agenv-quota-guard task is still registered/);
  assert.deepEqual(present.calls, []);
  const gone = retireRun(t, { old: false, replacement: true, check: true });
  assert.equal(gone.result.status, 0, gone.result.stderr);
});

test('fresh Windows launch refuses a foreign home before creating a probe task', { skip: process.platform !== 'win32' }, (t) => {
  const parent = mkdtempSync(path.join(os.tmpdir(), 'agenv-foreign-'));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  const foreign = path.join(parent, 'foreign-home');
  const script = path.resolve(import.meta.dirname, '../src/platform/windows-path.ps1').replaceAll("'", "''");
  const command = `function global:New-Item { throw 'WRITE WAS REACHED' }; & '${script}' -Mode launch -Command node`;
  const result = spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-Command', command], { env: { ...process.env, USERPROFILE: foreign }, encoding: 'utf8', windowsHide: true });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /refusing to register a user task/);
});

test('recurring actions reject staging directories, including a profile nested beneath one', { skip: process.platform !== 'win32' }, (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'agenv-task-profile-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const common = path.resolve(import.meta.dirname, '../scripts/common.ps1').replaceAll("'", "''");
  for (const [folder, expected] of [['profile', 0], ['agenv-secrets.local', 1], ['restore.local/profile', 1]]) {
    const profile = path.join(root, folder);
    mkdirSync(profile, { recursive: true });
    writeFileSync(path.join(profile, 'manifest.json'), '{}');
    const script = `$ErrorActionPreference='Stop'; . '${common}'; function Test-UserEnvWrite { $true }; Set-DataRoot $env:TEST_PROFILE; Get-ScheduledDataRoot`;
    const result = spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-Command', script], {
      env: { ...process.env, TEST_PROFILE: profile }, windowsHide: true, encoding: 'utf8',
    });
    assert.equal(result.status, expected, result.stderr);
    if (expected) assert.match(result.stderr, /durable profile/);
    else assert.equal(result.stdout.trim(), profile);
  }
});

// Run the actual load list and repair scripts, substituting only the scheduler and the installed paths.
test('Windows load refreshes both skill task actions when the profile drops a source', { skip: process.platform !== 'win32' }, async (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'agenv-task-refresh-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const scripts = path.join(root, 'scripts');
  const dataRoot = path.join(root, 'test profile');
  const retained = path.join(root, 'kept checkout');
  const dropped = path.join(root, 'retired checkout');
  for (const dir of [scripts, dataRoot, retained, dropped, path.join(root, 'launchers')]) mkdirSync(dir);
  copyFileSync(path.resolve(import.meta.dirname, '../launchers/keep-running.vbs'), path.join(root, 'launchers/keep-running.vbs'));
  const product = JSON.parse(readFileSync(path.resolve(import.meta.dirname, '../manifest.json'), 'utf8'));
  for (const key of ['skillLinks', 'runnerSkills']) {
    for (const field of ['runner', 'log']) product.tasks[key][field] = path.join(root, 'installed', path.basename(product.tasks[key][field]));
  }
  writeFileSync(path.join(root, 'manifest.json'), JSON.stringify(product));
  for (const name of skillTasks) copyFileSync(path.resolve(import.meta.dirname, `../scripts/repair-${name}-task.ps1`), path.join(scripts, `repair-${name}-task.ps1`));
  for (const name of ['runner-plan.mjs', 'runner-deploy.mjs', 'runner-log.mjs', 'skill-link-plan.mjs', 'skill-link-plugins.mjs', 'skill-link-apply.mjs', 'skill-link-status.mjs', 'runner-roots.mjs', 'plugin-skills.mjs', 'runner-sources.mjs', 'checkouts.mjs', 'task-alarms.mjs']) copyFileSync(path.resolve(import.meta.dirname, '../scripts', name), path.join(scripts, name));
  copyFileSync(path.resolve(import.meta.dirname, '../scripts/common.ps1'), path.join(scripts, 'product-common.ps1'));
  writeFileSync(path.join(scripts, 'link-skills.mjs'), "console.log('0 repairs');\n");
  writeFileSync(path.join(scripts, 'runner-skills.mjs'), "console.log('설치 완료'); process.exitCode = 37;\n");
  writeFileSync(path.join(scripts, 'common.ps1'), FAKE_COMMON);
  const ctx = { home: os.userInfo().homedir, platform: 'win32', applicationRoot: root, dataRoot };
  const profile = { skillLinks: { sources: [retained, dropped], runners: { hosts: ['runner-a'], root: 'C:/runner', exclude: [], plugins: ['tool/helper'] } } };
  const taskFiles = [product.tasks.skillLinks, product.tasks.runnerSkills].map(({ taskName }) => path.join(root, taskName + '.json'));
  const registrations = () => readFileSync(path.join(root, 'registrations.log'), 'utf8').trim().split(/\r?\n/);
  const command = (file) => {
    const args = JSON.parse(readFileSync(file, 'utf8')).Actions[0].Arguments;
    return Buffer.from(args.match(/-EncodedCommand (\S+)$/)[1], 'base64').toString('utf16le');
  };
  const actions = () => taskFiles.map(command);
  const plan = async () => {
    writeFileSync(path.join(dataRoot, 'manifest.json'), JSON.stringify(profile));
    return (await planLists({ profile, ctx })).desired;
  };
  const apply = async (desired) => {
    assert.deepEqual(desired.map((a) => a.inputs.list), ['skillLinks.tasks'], 'task drift is planned even when each checkout link already passes');
    const [action] = desired;
    const result = await listAdapter({ profile, ctx }).apply({ ...action, resourceKeys: action.writes });
    assert.equal(result.status, 'changed', result.summary);
  };

  const initial = await plan();
  assert.equal(taskFiles.some(existsSync), false, 'preview does not create tasks');
  await apply(initial);
  for (const args of actions()) assert.ok(args.includes(dropped));
  for (const args of actions()) assert.match(args, /; exit \$LASTEXITCODE$/, 'the scheduler must see a failed sync');
  assert.equal(registrations().length, 2);
  for (const [index, file] of taskFiles.entries()) {
    const action = JSON.parse(readFileSync(file, 'utf8')).Actions[0];
    assert.match(action.Execute, /wscript\.exe$/i);
    const args = action.Arguments.match(/"[^"]*"|\S+/g).map((s) => s.replace(/^"|"$/g, ''));
    const run = spawnSync(action.Execute, args, { windowsHide: true });
    assert.equal(run.status, index === 0 ? 0 : 37, run.error?.message);
  }
  assert.equal(readFileSync(product.tasks.runnerSkills.log, 'utf8').trim(), '설치 완료');

  profile.skillLinks.sources = [retained];
  const refresh = await plan();
  assert.notEqual(refresh[0].inputs.settings, initial[0].inputs.settings, 'approval names the selected profile settings');
  for (const args of actions()) assert.ok(args.includes(dropped), 'preview leaves the stale actions untouched');
  await apply(refresh);
  for (const args of actions()) {
    assert.ok(args.includes(retained));
    assert.ok(!args.includes(dropped));
  }
  assert.ok(actions()[1].includes('tool/helper'));
  assert.equal(registrations().length, 4, 'each task is registered again once');
  assert.deepEqual(await plan(), [], 'a matching action and runner need no second repair');
  assert.equal(registrations().length, 4);

  profile.skillLinks.sources = [];
  await apply(await plan());
  assert.equal(existsSync(taskFiles[0]), false, 'no local source leaves no local task');
  assert.match(command(taskFiles[1]), /--plugin 'tool\/helper' --no-sources/);
  assert.equal(registrations().length, 5, 'only the plugin-only runner task is registered again');

  delete profile.skillLinks.runners;
  await apply(await plan());
  assert.equal(taskFiles.some(existsSync), false, 'no sources or runners leaves no obsolete task actions');
  assert.deepEqual(await plan(), []);
});

// The real list and repair script again, with only the scheduler and the installed runner path substituted.
test('Windows load registers the omo shim task for a profile that installs LazyCodex', { skip: process.platform !== 'win32' }, async (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'agenv-omo-task-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const scripts = path.join(root, 'scripts');
  mkdirSync(scripts);
  const product = JSON.parse(readFileSync(path.resolve(import.meta.dirname, '../manifest.json'), 'utf8'));
  for (const field of ['runner', 'log']) product.tasks.omoShims[field] = path.join(root, 'installed', path.basename(product.tasks.omoShims[field]));
  writeFileSync(path.join(root, 'manifest.json'), JSON.stringify(product));
  for (const name of ['repair-omo-shim-task.ps1', 'omo-shims.ps1']) copyFileSync(path.resolve(import.meta.dirname, '../scripts', name), path.join(scripts, name));
  copyFileSync(path.resolve(import.meta.dirname, '../scripts/common.ps1'), path.join(scripts, 'product-common.ps1'));
  writeFileSync(path.join(scripts, 'common.ps1'), FAKE_COMMON);
  const ctx = { home: os.userInfo().homedir, platform: 'win32', applicationRoot: root, dataRoot: path.join(root, 'profile') };
  const taskFile = path.join(root, product.tasks.omoShims.taskName + '.json');
  const plan = async (profile) => (await planLists({ profile, ctx })).desired;

  assert.deepEqual(await plan({ tools: [{ id: 'codex', version: '1.0.0' }] }), [], 'a profile without LazyCodex gets no omo task');
  const profile = { tools: [{ id: 'codex', version: '1.0.0' }, { id: 'lazycodex', version: '1.0.0' }] };
  const desired = await plan(profile);
  assert.deepEqual(desired.map((a) => a.inputs.list), ['omoShims.task']);
  assert.equal(existsSync(taskFile), false, 'preview does not create the task');
  const result = await listAdapter({ profile, ctx }).apply({ ...desired[0], resourceKeys: desired[0].writes });
  assert.equal(result.status, 'changed', result.summary);
  assert.match(JSON.parse(readFileSync(taskFile, 'utf8')).Actions[0].Arguments, /Repair-OmoShims -Mode Apply/);
  assert.equal(readFileSync(path.join(root, 'installed', 'omo-shims.ps1'), 'utf8'), readFileSync(path.join(scripts, 'omo-shims.ps1'), 'utf8'), 'the task runs an installed copy of the checkout runner');
  assert.deepEqual(await plan(profile), [], 'a matching task needs no second registration');
  assert.deepEqual(readFileSync(path.join(root, 'registrations.log'), 'utf8').trim().split(/\r?\n/), [product.tasks.omoShims.taskName]);
});

// The real check scripts again: load registers neither task, so it names the section, what its check found and the command.
test('load names the ignoredSync and pingAdmin sections it leaves to their own scripts until each task is there', { skip: process.platform !== 'win32' }, async (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'agenv separate-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const scripts = path.join(root, 'scripts');
  const dataRoot = path.join(root, 'profile');
  for (const dir of [scripts, dataRoot, path.join(root, 'launchers')]) mkdirSync(dir);
  copyFileSync(path.resolve(import.meta.dirname, '../launchers/keep-running.vbs'), path.join(root, 'launchers/keep-running.vbs'));
  const product = JSON.parse(readFileSync(path.resolve(import.meta.dirname, '../manifest.json'), 'utf8'));
  for (const field of ['runner', 'log']) product.tasks.ignoredSync[field] = path.join(root, 'installed', path.basename(product.tasks.ignoredSync[field]));
  writeFileSync(path.join(root, 'manifest.json'), JSON.stringify(product));
  for (const name of ['repair-ignored-sync-task.ps1', 'repair-ping-admin-watch-task.ps1', 'ignored-sync.mjs', 'runner-roots.mjs', 'checkouts.mjs', 'task-alarms.mjs']) copyFileSync(path.resolve(import.meta.dirname, '../scripts', name), path.join(scripts, name));
  copyFileSync(path.resolve(import.meta.dirname, '../scripts/common.ps1'), path.join(scripts, 'product-common.ps1'));
  writeFileSync(path.join(scripts, 'common.ps1'), FAKE_COMMON);
  const profile = { ignoredSync: { roots: ['{HOME}/ledgers'], runners: { hosts: [] } }, pingAdmin: { tree: path.join(root, 'nowhere'), state: path.join(root, 'state') } };
  writeFileSync(path.join(dataRoot, 'manifest.json'), JSON.stringify(profile));
  const ctx = { home: os.userInfo().homedir, platform: 'win32', applicationRoot: root, dataRoot };
  const { separate, desired } = await planLists({ profile, ctx });
  assert.deepEqual([desired, separate.map((s) => s.target)], [[], ['ignoredSync', 'pingAdmin']]);
  assert.match(separate[0].reason, /^hidden sync launcher is missing .*; run pwsh .*repair-ignored-sync-task\.ps1/);
  assert.match(separate[1].reason, /the watcher is not checked out: .*nowhere/);
  assert.equal(existsSync(path.join(root, 'registrations.log')), false, 'naming it registers nothing');
  // The command it names is the one that settles it.
  const [, file, , dir] = separate[0].reason.match(/-File ("?)(.+?)\1 -DataRoot ("?)(.+?)\3$/).slice(1);
  const ran = spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-File', file, '-DataRoot', dir], { encoding: 'utf8', windowsHide: true });
  assert.equal(ran.status, 0, ran.stderr);
  assert.deepEqual((await planLists({ profile, ctx })).separate.map((s) => s.target), ['pingAdmin']);
  assert.deepEqual((await planLists({ profile: {}, ctx })).separate, [], 'a profile without the sections asks nothing');
  assert.deepEqual((await planLists({ profile, ctx, only: new Map() })).separate, [], 'a scoped load names only what its scope holds');
});

// Retain detailed collect errors from the last run, including failures recorded by older launchers.
function ignoredSyncCheck(t, log) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'agenv-ignored-check-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  copyFileSync(path.resolve(import.meta.dirname, '../scripts/common.ps1'), path.join(dir, 'product-common.ps1'));
  writeFileSync(path.join(dir, 'common.ps1'), `
. (Join-Path $PSScriptRoot 'product-common.ps1')
function Get-ProductManifest { [pscustomobject]@{ tasks = [pscustomobject]@{ ignoredSync = [pscustomobject]@{ runner='ignored-sync.mjs'; log='sync.log'; taskName='agenv-ignored-sync'; taskPath='\\'; minute=10 } } } }
function Get-ProfileManifest { [pscustomobject]@{ ignoredSync = [pscustomobject]@{ roots = @('ledgers') } } }
function Get-ScheduledDataRoot { 'profile' }
function Expand-Token($value, $manifest) { Join-Path $PSScriptRoot $value }
function Test-UserEnvWrite($value) { return $true }
function ConvertTo-PowerShellLiteral([string]$Value) { "'" + $Value + "'" }
function New-HiddenPowerShellArguments([string]$Command) { 'hidden' }
function Get-ScheduledTask {
  [pscustomobject]@{
    State = 'Ready'
    Actions = @([pscustomobject]@{ Execute = (Join-Path $env:WINDIR 'System32\\wscript.exe'); Arguments = 'hidden' })
    Triggers = @([pscustomobject]@{ Enabled = $true; CimClass = [pscustomobject]@{ CimClassName = 'MSFT_TaskTimeTrigger' }; Repetition = [pscustomobject]@{ Interval = 'PT1H' }; StartBoundary = '2026-12-17T10:10:00' })
    Settings = [pscustomobject]@{ Hidden = $true }
  }
}
`);
  for (const name of ['repair-ignored-sync-task.ps1', 'ignored-sync.mjs', 'runner-roots.mjs', 'checkouts.mjs', 'task-alarms.mjs']) copyFileSync(path.resolve(import.meta.dirname, '../scripts', name), path.join(dir, name));
  if (log) writeFileSync(path.join(dir, 'sync.log'), log);
  return spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-File', path.join(dir, 'repair-ignored-sync-task.ps1'), '-Check'], { encoding: 'utf8', windowsHide: true });
}

test('the ignored sync check fails on a FAIL line in the last run log', { skip: process.platform !== 'win32' }, (t) => {
  const failed = ignoredSyncCheck(t, '2026-12-15 09:10:01 FAIL collect: the files kept changing under three previews\n2026-12-15 09:10:05 DESKTOP-X PASS 3 file(s) match the manifest at 0123456789ab\n');
  assert.notEqual(failed.status, 0);
  assert.match(failed.stderr, /the last ignored file sync run failed: .*FAIL collect: the files kept changing/);
  const clean = ignoredSyncCheck(t, '2026-12-15 11:10:01 collect: copied 2 and dropped 0 file(s)\n');
  assert.equal(clean.status, 0, clean.stderr);
  assert.match(clean.stdout, /PASS: ignored file sync task/);
});

// Each repair script against a scheduler that refuses the read: whether the task exists is unknown, so nothing is written or claimed.
test('a repair script whose task lookup is refused stops with the reason and claims nothing', { skip: process.platform !== 'win32' }, (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'agenv-task-refused-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const scripts = path.join(dir, 'scripts');
  const profile = path.join(dir, 'profile');
  for (const d of [scripts, profile, path.join(dir, 'home')]) mkdirSync(d);
  copyFileSync(path.resolve(import.meta.dirname, '../manifest.json'), path.join(dir, 'manifest.json'));
  writeFileSync(path.join(profile, 'manifest.json'), '{}');
  copyFileSync(path.resolve(import.meta.dirname, '../scripts/common.ps1'), path.join(scripts, 'product-common.ps1'));
  writeFileSync(path.join(scripts, 'common.ps1'), `
. (Join-Path $PSScriptRoot 'product-common.ps1')
function Test-UserEnvWrite($value) { return $true }
function Get-LocalHome { Join-Path $script:ApplicationRoot 'home' }
function Get-ScheduledTask { [CmdletBinding()]param($TaskName, $TaskPath) Write-Error 'Access is denied.' -Category PermissionDenied }
function Register-ScheduledTask { throw 'REGISTRATION WAS REACHED' }
function Unregister-ScheduledTask { throw 'REMOVAL WAS REACHED' }
`);
  const wrong = [];
  for (const name of ['repair-omo-shim-task', 'repair-skill-links-task', 'repair-runner-skills-task', 'repair-ignored-sync-task', 'retire-quota-guard-task']) {
    copyFileSync(path.resolve(import.meta.dirname, '../scripts', name + '.ps1'), path.join(scripts, name + '.ps1'));
    const args = name === 'repair-omo-shim-task' ? [] : ['-DataRoot', profile];
    const r = spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-File', path.join(scripts, name + '.ps1'), ...args], { encoding: 'utf8', windowsHide: true });
    if (r.status === 0 || !/Access is denied/.test(r.stderr) || /WAS REACHED/.test(r.stderr) || /PASS/.test(r.stdout)) wrong.push(name + ': ' + r.status + ' ' + r.stdout + r.stderr.slice(0, 300));
  }
  assert.deepEqual(wrong, []);
});

test('the service repair hands an entry of the adapter to the adapter and never points it at the launcher', { skip: process.platform !== 'win32' }, (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'agenv-cpa-owner-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const scripts = path.join(dir, 'scripts');
  const profile = path.join(dir, 'profile');
  for (const d of [scripts, profile]) mkdirSync(d);
  copyFileSync(path.resolve(import.meta.dirname, '../manifest.json'), path.join(dir, 'manifest.json'));
  writeFileSync(path.join(profile, 'manifest.json'), JSON.stringify({ cliProxyApi: {}, env: { CLI_PROXY_API_HOME: '{HOME}/proxy' } }));
  for (const name of ['repair-service.ps1', 'cli-proxy-service.ps1', 'user-env.ps1']) copyFileSync(path.resolve(import.meta.dirname, '../scripts', name), path.join(scripts, name));
  copyFileSync(path.resolve(import.meta.dirname, '../scripts/common.ps1'), path.join(scripts, 'product-common.ps1'));
  writeFileSync(path.join(scripts, 'common.ps1'), ". (Join-Path $PSScriptRoot 'product-common.ps1')\nfunction Test-UserEnvWrite($value) { return $true }\n"
    + ['Get-ScheduledTask', 'Set-ScheduledTask', 'Register-ScheduledTask'].map((n) => 'function ' + n + " { throw 'THE LAUNCHER TASK WAS REACHED' }\n").join(''));
  // An adapter whose entry is broken until it repairs it.
  writeFileSync(path.join(scripts, 'cli-proxy-service.mjs'), "import { existsSync, writeFileSync } from 'node:fs';\nconst done = new URL('./repaired', import.meta.url);\nif (process.argv[2] === 'repair') writeFileSync(done, '');\nconsole.log(JSON.stringify(process.argv[2] === 'state' ? { owner: 'adapter', version: '8.1.9', problems: existsSync(done) ? [] : ['its startup entry is switched off'] } : { status: 'changed' }));\n");
  const repair = (...args) => spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-File', path.join(scripts, 'repair-service.ps1'), '-DataRoot', profile, ...args], { encoding: 'utf8', windowsHide: true });
  const broken = repair('-Check');
  assert.notEqual(broken.status, 0);
  assert.match(broken.stderr, /its startup entry is switched off/);
  assert.equal(existsSync(path.join(scripts, 'repaired')), false, '-Check repairs nothing');
  const fixed = repair();
  assert.equal(fixed.status, 0, fixed.stderr);
  assert.match(fixed.stdout, /starts version 8\.1\.9 at the next sign-in/);
});

test('a task that is switched off, or whose trigger is, is not enabled', { skip: process.platform !== 'win32' }, () => {
  const common = path.resolve(import.meta.dirname, '../scripts/common.ps1').replaceAll("'", "''");
  const task = (state, ...triggers) => "[pscustomobject]@{ State = '" + state + "'; Triggers = @(" + triggers.map((on) => '[pscustomobject]@{ Enabled = $' + on + ' }').join(', ') + ') }';
  const script = ". '" + common + "'; " + [task('Ready', true, true), task('Disabled', true), task('Ready', true, false)].map((x) => 'Test-TaskEnabled (' + x + ')').join('; ');
  const r = spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', windowsHide: true });
  assert.deepEqual(r.stdout.trim().split(/\r?\n/), ['True', 'False', 'False'], r.stderr);
});
