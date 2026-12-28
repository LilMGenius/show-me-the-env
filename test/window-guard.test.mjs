import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { windowedReason } from '../src/hooks/window-guard.mjs';

const GUARD = fileURLToPath(new URL('../src/hooks/window-guard.mjs', import.meta.url));
const run = (payload) => spawnSync(process.execPath, [GUARD], { input: JSON.stringify(payload), encoding: 'utf8', windowsHide: true });
const enc = (s) => Buffer.from(s, 'utf16le').toString('base64');

test('window guard: a hand-typed launch that shows a console is refused with its fix', () => {
  // The 2026-12-10 form: two sheet servers restarted through WMI raised two Windows Terminal windows.
  assert.match(windowedReason("Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = 'cmd.exe /d /c node serve.mjs' }"), /ShowWindow/);
  assert.match(windowedReason('wmic process call create "node x.mjs"'), /ShowWindow/);
  assert.match(windowedReason('Start-Process node -ArgumentList serve.mjs'), /-WindowStyle Hidden/);
  assert.match(windowedReason("node -e \"require('child_process').spawn('node', ['s.mjs'], { detached: true }).unref()\""), /windowsHide/);
  assert.match(windowedReason('pwsh -NoProfile -EncodedCommand ' + enc('Start-Process pwsh -ArgumentList x')), /-WindowStyle Hidden/);
});

test('window guard: a hidden launch, a process read, an ordinary one-liner and a marked window pass', () => {
  assert.equal(windowedReason("$si = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ ShowWindow = [uint16]0 }; Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = 'x'; ProcessStartupInformation = $si }"), null);
  assert.equal(windowedReason("Get-CimInstance Win32_Process -Filter \"Name='node.exe'\""), null);
  assert.equal(windowedReason('Start-Process node -ArgumentList s.mjs -WindowStyle Hidden'), null);
  assert.equal(windowedReason("node -e \"console.log(require('child_process').execSync('git status').toString())\""), null);
  assert.equal(windowedReason("node -e \"require('child_process').spawn('node', ['s.mjs'], { detached: true, windowsHide: true }).unref()\""), null);
  assert.equal(windowedReason('Start-Process pwsh -Verb RunAs # windowed: the founder asked to watch this repair'), null);
  assert.equal(windowedReason('git log --oneline -5'), null);
  assert.equal(windowedReason('rg -n "Start-Process pwsh" skills'), null);
  assert.equal(windowedReason('git commit -m "Start-Process node now hidden"'), null);
});

test('window guard: a scratch script that starts a process with no console is refused', () => {
  // The 2026-12-29 form: a scratch launcher detached an agent CLI with windowsHide, and the CLI's own child opened a terminal.
  const dir = mkdtempSync(join(tmpdir(), 'window-guard-'));
  const launcher = "spawn(process.execPath, ['agent.js'], { detached: true, windowsHide: true, stdio: 'ignore' }).unref()";
  writeFileSync(join(dir, 'start.local.mjs'), launcher);
  writeFileSync(join(dir, 'start.mjs'), launcher);
  writeFileSync(join(dir, 'hidden.local.mjs'), "spawn('conhost.exe', ['--headless', process.execPath, 'agent.js'], { detached: true, windowsHide: true }).unref()");
  writeFileSync(join(dir, 'plain.local.mjs'), "spawn('git', ['status'])");
  assert.match(windowedReason('node start.local.mjs a=b', dir), /conhost\.exe --headless/);
  assert.match(windowedReason('cd x; node "' + join(dir, 'start.local.mjs').replaceAll('\\', '/') + '" a=b'), /conhost\.exe --headless/);
  assert.equal(windowedReason('node hidden.local.mjs', dir), null);
  assert.equal(windowedReason('node plain.local.mjs', dir), null);
  assert.equal(windowedReason('node start.mjs', dir), null, 'a repository script is judged by the repository check');
  assert.equal(windowedReason('node start.local.mjs # windowed: he asked to watch it', dir), null);
});

test('window guard: a reading command that chains a launch is still read', () => {
  assert.match(windowedReason('Get-Content a.txt; Start-Process node -ArgumentList s.mjs'), /-WindowStyle Hidden/);
  assert.match(windowedReason('git status && Start-Process pwsh'), /-WindowStyle Hidden/);
  assert.match(windowedReason('Get-Content p.json | pwsh -NoProfile -Command "Start-Process node"'), /-WindowStyle Hidden/);
  assert.equal(windowedReason('rg -n "Start-Process" skills | Select-Object -First 5'), null);
});

test('window guard: an interactive scheduled task needs a windowless action', () => {
  const task = [
    "$action = New-ScheduledTaskAction -Execute 'C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe' -Argument '-WindowStyle Hidden -File check.ps1'",
    '$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive',
    'Register-ScheduledTask -TaskName Probe -Action $action -Principal $principal',
  ].join('\n');
  assert.match(windowedReason(task), /wscript|conhost/);
  assert.match(windowedReason('pwsh -EncodedCommand ' + enc(task)), /wscript|conhost/);
  assert.equal(windowedReason(task.replace('-LogonType Interactive', '-LogonType ServiceAccount')), null);
  assert.equal(windowedReason(task.replace('powershell.exe\'', 'wscript.exe\'')), null);
  assert.equal(windowedReason(task.replace('\n', ' # windowed: inspect this installer console\n')), null);
});

test('window guard hook: input it cannot read is refused when it names a launch and let through otherwise', () => {
  const feed = (input) => spawnSync(process.execPath, [GUARD], { input, encoding: 'utf8', windowsHide: true });
  const risky = feed('{"tool_input":{"command":"Start-Process node -ArgumentList s.mjs"');
  assert.equal(risky.status, 0);
  assert.equal(JSON.parse(risky.stdout).hookSpecificOutput.permissionDecision, 'deny');
  const plain = feed('{"tool_input":{"command":"git status"');
  assert.equal(plain.status, 0);
  assert.equal(plain.stdout, '');
});

test('window guard: a script handed to pwsh -File is read too', () => {
  const dir = mkdtempSync(join(tmpdir(), 'window-guard-'));
  const file = join(dir, 'start.ps1');
  writeFileSync(file, "Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = 'x' }\n");
  assert.match(windowedReason('pwsh -NoProfile -File "' + file + '"'), /ShowWindow/);
});

test('window guard hook: PreToolUse denies through hookSpecificOutput and stays silent otherwise', () => {
  const denied = run({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'Start-Process node -ArgumentList s.mjs' } });
  assert.equal(denied.status, 0);
  const out = JSON.parse(denied.stdout);
  assert.equal(out.hookSpecificOutput.permissionDecision, 'deny');
  assert.match(out.hookSpecificOutput.permissionDecisionReason, /-WindowStyle Hidden/);
  const shellArray = run({ hook_event_name: 'PreToolUse', tool_name: 'shell', tool_input: { command: ['pwsh', '-Command', 'Start-Process node'] } });
  assert.equal(JSON.parse(shellArray.stdout).hookSpecificOutput.permissionDecision, 'deny');
  const allowed = run({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'git status' } });
  assert.equal(allowed.status, 0);
  assert.equal(allowed.stdout, '');
  const broken = spawnSync(process.execPath, [GUARD], { input: 'not json', encoding: 'utf8', windowsHide: true });
  assert.equal(broken.status, 0);
  assert.equal(broken.stdout, '');
});

test('interactive desktop tasks check the Windows action even when PowerShell resolves its path', () => {
  const task = (setup, target) => [
    setup,
    "$action = New-ScheduledTaskAction -Execute " + target + " -Argument '-WindowStyle Hidden -File check.ps1'",
    '$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited',
  ].join('; ');
  const probe = task("$exe = Join-Path $PSHOME 'powershell.exe'", '$Exe');
  assert.match(windowedReason(probe), /headless/);
  assert.match(windowedReason('ssh runner powershell -EncodedCommand ' + enc(probe)), /headless/);
  assert.match(windowedReason(task('$bin = (Get-Command pwsh.exe).Source', '"$bin"')), /headless/);
  assert.match(windowedReason(task('', 'node.exe')), /headless/);
  assert.match(windowedReason(task('$bin = (Get-Command node.exe -CommandType Application).Source', '$bin')), /headless/);
  assert.match(windowedReason(task('', '$unknown')), /headless/);
  assert.equal(windowedReason(task("$exe = Join-Path $env:SystemRoot 'System32\\conhost.exe'", '$exe').replace('-WindowStyle', '--headless pwsh -WindowStyle')), null);
  assert.equal(windowedReason(task("$exe = 'wscript.exe'", '$exe')), null);
  assert.equal(windowedReason(task("$exe = 'powershell.exe'; $exe = 'wscript.exe'", '$exe')), null);
  assert.equal(windowedReason(task('', 'notepad.exe')), null);
  const viaHost = task("$exe='conhost.exe'; $flags='--headless pwsh.exe -File test.ps1'", '$exe').replace("'-WindowStyle Hidden -File check.ps1'", '$flags');
  assert.equal(windowedReason(viaHost), null);
  assert.match(windowedReason(viaHost.replace('--headless ', '')), /headless/);
  assert.match(windowedReason(viaHost.replace('--headless ', '').replace('$flags;', '$flags # --headless;')), /headless/);
  assert.equal(windowedReason(probe.replace('Interactive', 'ServiceAccount')), null);
  assert.equal(windowedReason(probe.replace('; $principal', ' # windowed: user sign-in\n$principal')), null);
});
