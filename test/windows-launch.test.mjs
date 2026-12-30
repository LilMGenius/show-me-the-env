// What Windows PowerShell and a fresh launch need from agenv on a Windows machine.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SCRIPT, runEncoded } from '../src/platform/windows-path.mjs';

const skip = process.platform !== 'win32' && 'Windows PowerShell exists only on Windows';
const agenv = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'agenv.mjs');

test('Windows PowerShell started by agenv loads its own modules when agenv was started from PowerShell 7', { skip }, (t) => {
  const modules = mkdtempSync(path.join(os.tmpdir(), 'agenv-modules-'));
  t.after(() => rmSync(modules, { recursive: true, force: true }));
  // PowerShell 7 puts its own folder first; its Security module refuses to load in Windows PowerShell 5.1.
  const newer = path.join(modules, 'Microsoft.PowerShell.Security');
  mkdirSync(newer);
  writeFileSync(path.join(newer, 'Microsoft.PowerShell.Security.psd1'), "@{ ModuleVersion = '7.0.0.0'; PowerShellVersion = '7.0'; CmdletsToExport = @('Get-AuthenticodeSignature') }");
  const child = "import { spawnSync } from 'node:child_process'; import { writeSync } from 'node:fs'; process.on('exit', () => { const r = spawnSync(process.env.SystemRoot + '/System32/WindowsPowerShell/v1.0/powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '(Get-AuthenticodeSignature -FilePath $env:SystemRoot/System32/notepad.exe).Status'], { encoding: 'utf8' }); writeSync(1, 'signature=' + r.stdout.trim()); });";
  const r = spawnSync(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(child), agenv, '--version'], { encoding: 'utf8', env: { ...process.env, PSModulePath: modules } });
  assert.match(r.stdout, /signature=Valid/, r.stdout + r.stderr);
});

test('a fresh launch still finds a command when Windows refuses this account a scheduled task', { skip }, () => {
  const refuse = "function Register-ScheduledTask { [CmdletBinding()] param($TaskName, $Action, $Principal, $Settings) $PSCmdlet.WriteError((New-Object Management.Automation.ErrorRecord (New-Object Exception 'Access is denied.'), 'HRESULT 0x80070005', 'PermissionDenied', $TaskName)) }";
  const launch = (command) => runEncoded(Buffer.from(refuse + '\n& {\n' + readFileSync(SCRIPT, 'utf8') + "\n} -Mode launch -Command '" + command + "' -TimeoutSeconds 5", 'utf16le').toString('base64'));
  assert.match(launch('where').matches[0], /\\where\.exe$/i);
  assert.deepEqual(launch('agenv-no-such-command').matches, []);
});
