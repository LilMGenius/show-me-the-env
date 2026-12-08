import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

const SENTINEL = 'invented-token-value-7f3a91c2';
const slash = (p) => p.replaceAll('\\', '/');

// The real repair script and the real common.ps1, with only the scheduler replaced by a fake that keeps one JSON file per task and
// records every registration and start. The fake mirrors the property names and values Get-ScheduledTask returns on Windows.
function world(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'agenv-ping-admin-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const scripts = path.join(root, 'scripts');
  const dataRoot = path.join(root, 'profile');
  const tree = path.join(root, 'ping-admin');
  const state = path.join(root, 'ping-admin-state');
  const secrets = path.join(root, 'discord-ping.local.json');
  for (const dir of [scripts, dataRoot, path.join(tree, 'scripts')]) mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(tree, 'scripts', 'ping-admin.ts'), '// stand-in for the watcher\n');
  writeFileSync(secrets, JSON.stringify({ bot_token: SENTINEL, admin_channel_id: '1', founder_id: '2' }));
  copyFileSync(path.resolve(import.meta.dirname, '../manifest.json'), path.join(root, 'manifest.json'));
  copyFileSync(path.resolve(import.meta.dirname, '../scripts/common.ps1'), path.join(scripts, 'product-common.ps1'));
  copyFileSync(path.resolve(import.meta.dirname, '../scripts/repair-ping-admin-watch-task.ps1'), path.join(scripts, 'repair-ping-admin-watch-task.ps1'));
  writeFileSync(path.join(scripts, 'common.ps1'), `
. (Join-Path $PSScriptRoot 'product-common.ps1')
function Test-UserEnvWrite($value) { return $true }
function Get-Store($TaskName) { Join-Path $script:ApplicationRoot ($TaskName + '.json') }
function Get-ScheduledTask($TaskName, $TaskPath) {
    if (Test-Path -LiteralPath (Get-Store $TaskName)) { Get-Content -Raw -LiteralPath (Get-Store $TaskName) | ConvertFrom-Json }
}
function New-ScheduledTaskPrincipal($UserId, $LogonType, $RunLevel) { @{ UserId = $UserId.Split('\\')[-1]; LogonType = $LogonType; RunLevel = $RunLevel } }
function New-ScheduledTaskTrigger {
    param([switch]$AtStartup, [switch]$AtLogOn, [string]$User)
    if ($AtStartup) { return @{ CimClass = @{ CimClassName = 'MSFT_TaskBootTrigger' }; Enabled = $true } }
    return @{ CimClass = @{ CimClassName = 'MSFT_TaskLogonTrigger' }; Enabled = $true; UserId = $User }
}
function New-ScheduledTaskSettingsSet {
    param([switch]$Hidden, [switch]$AllowStartIfOnBatteries, [switch]$DontStopIfGoingOnBatteries, [timespan]$ExecutionTimeLimit, [int]$RestartCount, [timespan]$RestartInterval, [string]$MultipleInstances)
    @{ Hidden = [bool]$Hidden; DisallowStartIfOnBatteries = -not $AllowStartIfOnBatteries; StopIfGoingOnBatteries = -not $DontStopIfGoingOnBatteries
       ExecutionTimeLimit = [Xml.XmlConvert]::ToString($ExecutionTimeLimit); RestartCount = $RestartCount; RestartInterval = [Xml.XmlConvert]::ToString($RestartInterval); MultipleInstances = $MultipleInstances }
}
function New-ScheduledTaskAction($Execute, $Argument) { @{ Execute = $Execute; Arguments = $Argument } }
function Register-ScheduledTask {
    param($TaskName, $TaskPath, $Action, $Principal, $Trigger, $Settings, [switch]$Force)
    @{ TaskName = $TaskName; TaskPath = $TaskPath; State = 'Ready'; Actions = @($Action); Triggers = @($Trigger); Settings = $Settings; Principal = $Principal } | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath (Get-Store $TaskName)
    Add-Content -LiteralPath (Join-Path $script:ApplicationRoot 'registrations.log') -Value $TaskName
}
function Start-ScheduledTask($TaskName, $TaskPath) { Add-Content -LiteralPath (Join-Path $script:ApplicationRoot 'starts.log') -Value $TaskName }
function Stop-ScheduledTask { param($TaskName, $TaskPath) Add-Content -LiteralPath (Join-Path $script:ApplicationRoot 'stops.log') -Value $TaskName }
function Unregister-ScheduledTask { throw 'REMOVAL WAS REACHED' }
`);
  const profile = { pingAdmin: { tree: slash(tree), state: slash(state) } };
  const writeProfile = () => writeFileSync(path.join(dataRoot, 'manifest.json'), JSON.stringify(profile));
  writeProfile();
  const lines = (name) => (existsSync(path.join(root, name)) ? readFileSync(path.join(root, name), 'utf8').trim().split(/\r?\n/) : []);
  const run = (...args) => {
    const r = spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-File', path.join(scripts, 'repair-ping-admin-watch-task.ps1'), '-DataRoot', dataRoot, ...args],
      { encoding: 'utf8', windowsHide: true, env: { ...process.env, PING_ADMIN_SECRETS: secrets } });
    return { status: r.status, text: (r.stdout ?? '') + (r.stderr ?? '') };
  };
  return { root, profile, writeProfile, tree, state, secrets, run, registrations: () => lines('registrations.log'), stops: () => lines('stops.log'), starts: () => lines('starts.log'), stored: () => JSON.parse(readFileSync(path.join(root, 'agenv-ping-admin-watch.json'), 'utf8')) };
}

test('the check is red until the task is registered, then green, and a matching task is left untouched', { skip: process.platform !== 'win32' }, (t) => {
  const w = world(t);
  const red = w.run('-Check');
  assert.notEqual(red.status, 0, red.text);
  assert.match(red.text, /ping-admin watch task is not registered; run scripts\/repair-ping-admin-watch-task\.ps1/);
  assert.deepEqual(w.registrations(), [], '-Check writes nothing');

  const repaired = w.run();
  assert.equal(repaired.status, 0, repaired.text);
  assert.deepEqual(w.registrations(), ['agenv-ping-admin-watch']);
  assert.deepEqual(w.starts(), ['agenv-ping-admin-watch'], 'a fresh registration starts the watcher now');
  const task = w.stored();
  assert.equal(task.Principal.LogonType, 'S4U');
  assert.equal(task.Principal.RunLevel, 'Limited');
  assert.deepEqual(task.Triggers.map((x) => x.CimClass.CimClassName).sort(), ['MSFT_TaskBootTrigger', 'MSFT_TaskLogonTrigger']);
  assert.deepEqual([task.Settings.Hidden, task.Settings.RestartCount, task.Settings.RestartInterval, task.Settings.ExecutionTimeLimit, task.Settings.MultipleInstances], [true, 999, 'PT1M', 'PT0S', 'IgnoreNew']);
  const [action] = task.Actions;
  assert.match(action.Execute, /conhost\.exe$/i);
  const tree = slash(w.tree), state = slash(w.state);
  assert.match(action.Arguments, /^--headless "[^"]*pwsh(\.exe)?" -NoProfile -NonInteractive -Command "& '[^']*node(\.exe)?' /);
  assert.ok(action.Arguments.endsWith(`'${tree}/scripts/ping-admin.ts' watch --every 60 --out '${state}/answers.jsonl' *>> '${state}/watch.log'"`), action.Arguments);

  const green = w.run('-Check');
  assert.equal(green.status, 0, green.text);
  assert.match(green.text, /PASS/);

  const again = w.run();
  assert.equal(again.status, 0, again.text);
  assert.deepEqual(w.registrations(), ['agenv-ping-admin-watch'], 'an identical task is not registered a second time');
  assert.deepEqual(w.starts(), ['agenv-ping-admin-watch'], 'and not started a second time');
});

test('a task that differs from the profile is red in the check and re-registered by the repair', { skip: process.platform !== 'win32' }, (t) => {
  const w = world(t);
  assert.equal(w.run().status, 0);
  w.profile.pingAdmin.every = 30;
  w.writeProfile();
  const red = w.run('-Check');
  assert.notEqual(red.status, 0);
  assert.match(red.text, /differs from its contract/);
  assert.equal(w.registrations().length, 1, '-Check never re-registers');
  assert.equal(w.run().status, 0);
  assert.equal(w.registrations().length, 2);
  assert.deepEqual(w.stops(), ['agenv-ping-admin-watch'], 'a running copy with the old command is stopped before the new start');
  assert.match(w.stored().Actions[0].Arguments, /watch --every 30 /);
  assert.equal(w.run('-Check').status, 0);
});

test('the token file is named by path only and its value is never read into any output or the task', { skip: process.platform !== 'win32' }, (t) => {
  const w = world(t);
  const before = [readFileSync(w.secrets, 'utf8'), statSync(w.secrets).mtimeMs];
  const outputs = [w.run('-Check'), w.run(), w.run('-Check')].map((r) => r.text);
  assert.ok(!outputs.some((text) => text.includes(SENTINEL)), 'no output carries the token');
  assert.ok(!readFileSync(path.join(w.root, 'agenv-ping-admin-watch.json'), 'utf8').includes(SENTINEL), 'the task carries no token');
  assert.ok(!w.stored().Actions[0].Arguments.includes(w.secrets), 'the watcher finds its file by its own default or PING_ADMIN_SECRETS, not by an argument');
  assert.deepEqual([readFileSync(w.secrets, 'utf8'), statSync(w.secrets).mtimeMs], before, 'the file is untouched');

  rmSync(w.secrets);
  rmSync(path.join(w.root, 'agenv-ping-admin-watch.json'));
  const missing = w.run('-Check');
  assert.notEqual(missing.status, 0);
  assert.ok(missing.text.includes(w.secrets), 'the failure names the path it looked at');
  const refused = w.run();
  assert.notEqual(refused.status, 0, 'the repair does not register a watcher that would fail every minute');
  assert.equal(w.registrations().length, 1, 'only the first registration exists');
});

test('a missing watcher checkout fails the check and the repair', { skip: process.platform !== 'win32' }, (t) => {
  const w = world(t);
  rmSync(path.join(w.tree, 'scripts', 'ping-admin.ts'));
  for (const args of [['-Check'], []]) {
    const r = w.run(...args);
    assert.notEqual(r.status, 0);
    assert.match(r.text, /ping-admin\.ts/);
  }
  assert.deepEqual(w.registrations(), []);
});

test('a profile without a pingAdmin section needs no task', { skip: process.platform !== 'win32' }, (t) => {
  const w = world(t);
  delete w.profile.pingAdmin;
  w.writeProfile();
  for (const args of [['-Check'], []]) {
    const r = w.run(...args);
    assert.equal(r.status, 0, r.text);
    assert.match(r.text, /PASS: the profile names no ping-admin watcher/);
  }
  assert.deepEqual(w.registrations(), []);
});
