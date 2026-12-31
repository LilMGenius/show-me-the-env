import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fakeScheduler } from './helpers/scheduler.mjs';

const app = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => JSON.parse(readFileSync(path.join(app, p), 'utf8'));

// The scheduled CPA task runs a launcher that repair-service.ps1 copies into place and verify.ps1
// checks. It is product code: a profile never carries it (adapters/profile-files.json classes the
// old profile path derived, so agenv save skips it), so a source inside the profile leaves a fresh
// machine with nothing to copy. The source must be a file this package ships.
test('the CPA service launcher source is a file the product package ships, not a profile path', () => {
  const source = read('manifest.json').tasks.cliProxyApi.launcherSource;
  assert.doesNotMatch(source, /^(configs|secrets)\//, 'launcherSource names a profile path: ' + source);
  assert.ok(existsSync(path.join(app, source)), 'launcherSource is missing from the product: ' + source);
  const shipped = read('packaging/allowlist.json').include;
  assert.ok(shipped.some((p) => (p.endsWith('/') ? source.startsWith(p) : source === p)), source + ' is outside packaging/allowlist.json');
});

test('the Windows CPA service launcher runs from the release home, reads its config, and returns the process exit', { skip: process.platform !== 'win32' }, (t) => {
  const system = process.env.SystemRoot;
  const pwsh = path.join(system, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const checkHome = execFileSync(pwsh, ['-NoProfile', '-NonInteractive', '-Command',
    '[bool][Environment]::GetEnvironmentVariable("CLI_PROXY_API_HOME", "User")'],
  { encoding: 'utf8', windowsHide: true, timeout: 15_000 }).trim();
  if (checkHome === 'True') return t.skip('a persisted CPA home takes precedence; do not launch the installed service');
  assert.equal(checkHome, 'False', 'could not establish isolation from the installed service');
  // A hosted runner's TEMP is an 8.3 short path (RUNNER~1); the fixture compares the working
  // directory with its own long-name base directory, so the home is passed in its long form.
  const home = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'agenv CPA launcher ')));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const source = path.join(home, 'fixture.cs');
  writeFileSync(source, `using System;
using System.IO;
class Fixture {
    static int Main(string[] args) {
        if (args.Length != 2 || args[0] != "-config") return 81;
        if (Environment.CurrentDirectory != AppDomain.CurrentDomain.BaseDirectory.TrimEnd(Path.DirectorySeparatorChar)) return 82;
        if (!Path.IsPathRooted(args[1]) || !File.Exists(args[1]) || File.ReadAllText(args[1]) != "fixture config") return 83;
        return 37;
    }
}`);
  writeFileSync(path.join(home, 'config.yaml'), 'fixture config');
  const compiler = path.join(system, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  execFileSync(compiler, ['/nologo', '/out:' + path.join(home, 'cli-proxy-api.exe'), source], { windowsHide: true, timeout: 30_000 });
  const launcher = path.join(app, read('manifest.json').tasks.cliProxyApi.launcherSource);
  const result = spawnSync(path.join(system, 'System32', 'cscript.exe'), ['//nologo', launcher], {
    cwd: os.tmpdir(), env: { ...process.env, CLI_PROXY_API_HOME: home }, windowsHide: true, encoding: 'utf8', timeout: 30_000,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 37, result.stderr);
});

// The restart launcher runs the PowerShell after its #PS marker from its own bytes, so a Desktop hardlink works without a second file.
// That PowerShell runs here on an invented home with every command that reads or changes the machine replaced by an alias, which
// PowerShell takes before the real one. A process is a row of a table: Stop-Process drops it, and running the task adds what it starts.
function restart(t, { task = '', scheduler = null, home = null, files = {}, running = [], starts = null }) {
  const root = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'agenv CPA restart ')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const at = (p) => p.replace('~', root).replaceAll('/', '\\');
  for (const [file, body] of Object.entries(files)) { mkdirSync(path.dirname(at(file)), { recursive: true }); writeFileSync(at(file), body.replaceAll('~/', root + '/')); }
  const q = (s) => "'" + s.replaceAll("'", "''") + "'";
  const row = ([pid, exe, port]) => '[pscustomobject]@{ ProcessId = ' + pid + '; ExecutablePath = ' + q(at(exe)) + '; Name = ' + q(exe.split('/').at(-1)) + '; Port = ' + (port ?? 0) + ' }';
  const text = readFileSync(path.join(app, read('manifest.json').desktopLaunchers.find((p) => p.windows.endsWith('cli-proxy-api-restart.cmd')).windows), 'utf8');
  assert.equal(text.split('#PS').length, 2, 'the cmd half finds the PowerShell by its one marker');
  const own = "[Environment]::GetEnvironmentVariable('CLI_PROXY_API_HOME', 'User')";
  const body = text.slice(text.lastIndexOf('#PS') + 3);
  assert.equal(body.split(own).length, 2, "the person's own variable is read once");
  const script = path.join(root, 'restart.ps1');
  writeFileSync(script, [
    '$global:table = [Collections.Generic.List[object]]::new(); $global:did = @()',
    ...running.map((r) => '$global:table.Add((' + row(r) + '))'),
    'function Read-Listeners { param($LocalPort, $State, $ErrorAction) $global:table | Where-Object { $_.Port -eq $LocalPort } | ForEach-Object { [pscustomobject]@{ OwningProcess = $_.ProcessId } } }',
    "function Read-Processes { param($ClassName, $Filter) if ($Filter -match '^ProcessId=(\\d+)$') { $id = [int]$Matches[1]; @($global:table) | Where-Object { $_.ProcessId -eq $id } } else { @($global:table) | Where-Object { $_.Name -eq 'cli-proxy-api.exe' } } }",
    'function Stop-Row { param($Id, [switch]$Force, $ErrorAction) $global:did += "stop $Id"; foreach ($row in @($global:table | Where-Object { $_.ProcessId -eq $Id })) { $null = $global:table.Remove($row) } }',
    'function Invoke-Tasks { $global:did += ($args -join " "); $global:LASTEXITCODE = 0; if ($args[0] -eq "/Run") { ' + (starts ? '$global:table.Add((' + row(starts) + '))' : '') + ' } }',
    fakeScheduler(scheduler ?? "[pscustomobject]@{ TaskName = 'agenv-cli-proxy-api'; TaskPath = '\\'; Actions = @([pscustomobject]@{ Arguments = " + q(at(task)) + ' }) }').replace('Get-ScheduledTask', 'Read-Tasks'),
    'function Skip-Wait { }',
    'Set-Alias Get-NetTCPConnection Read-Listeners; Set-Alias Get-CimInstance Read-Processes; Set-Alias Stop-Process Stop-Row; Set-Alias schtasks Invoke-Tasks; Set-Alias Get-ScheduledTask Read-Tasks; Set-Alias Start-Sleep Skip-Wait',
    'try {', body.replace(own, '$null'), '} finally { [Console]::Out.WriteLine("DID " + ($global:did -join "; ")) }',
  ].join('\r\n'));
  const env = { ...process.env, USERPROFILE: root };
  delete env.CLI_PROXY_API_HOME;
  if (home) env.CLI_PROXY_API_HOME = at(home);
  const r = spawnSync(path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script], { env, windowsHide: true, encoding: 'utf8', timeout: 60_000 });
  return { status: r.status, out: r.stdout + r.stderr, did: r.stdout.match(/^DID (.*?)\r?$/m)?.[1] };
}
const windowsOnly = { skip: process.platform !== 'win32' };
const TASK = '\\agenv-cli-proxy-api';
const RELEASE = { task: '"~/cli-proxy-api-service-launcher.vbs"', home: '~/CLIProxyAPI_8.1.9_windows_amd64', files: { '~/CLIProxyAPI_8.1.9_windows_amd64/config.yaml': 'port: 6123\n' } };
const OWNED = '~/.local/share/agenv/tools/cli-proxy-api';
const ADAPTER = { task: '"' + OWNED + '/agenv-cli-proxy-api.cmd"', files: {
  [OWNED + '/versions/current']: '8.1.9\n', [OWNED + '/versions/8.1.9/cli-proxy-api.exe']: '', [OWNED + '/versions/8.1.9/app.cmd']: '@echo off\r\n"%~dp0cli-proxy-api.exe" -config "~/.cli-proxy-api/config.yaml"\r\n', '~/.cli-proxy-api/config.yaml': 'server:\n  host: ""\n  port: 6124\n' } };

test('the CPA restart launcher stops an earlier release folder and starts the one the home names through the task', windowsOnly, (t) => {
  const r = restart(t, { ...RELEASE, running: [[11, '~/CLIProxyAPI_8.1.8_windows_amd64/cli-proxy-api.exe', 6123], [12, '~/elsewhere/CLIProxyAPI_8.1.8/cli-proxy-api.exe']], starts: [21, '~/CLIProxyAPI_8.1.9_windows_amd64/cli-proxy-api.exe', 6123] });
  assert.equal(r.status, 0, r.out);
  assert.equal(r.did, '/End /TN ' + TASK + '; stop 11; /Run /TN ' + TASK);
  assert.match(r.out, /listens on 6123 again \(pid 21\)/);
});

test('the CPA restart launcher restarts the version the adapter selected, on the port of its own config, without CLI_PROXY_API_HOME', windowsOnly, (t) => {
  const running = [[11, OWNED + '/versions/8.1.8/cli-proxy-api.exe', 6124], [12, '~/downloads/8.1.8/cli-proxy-api.exe']];
  const r = restart(t, { ...ADAPTER, running, starts: [21, OWNED + '/versions/8.1.9/cli-proxy-api.exe', 6124] });
  assert.equal(r.status, 0, r.out);
  assert.equal(r.did, '/End /TN ' + TASK + '; stop 11; /Run /TN ' + TASK);
  assert.match(r.out, /listens on 6124 again \(pid 21\)/);
  const earlier = restart(t, { ...ADAPTER, running, starts: [21, OWNED + '/versions/8.1.8/cli-proxy-api.exe', 6124] });
  assert.equal(earlier.status, 1, 'the process that came back has to be the selected version');
});

test('the CPA restart launcher stops nothing when another program holds the port, the scheduler refuses or the selected version is gone', windowsOnly, (t) => {
  const foreign = restart(t, { ...RELEASE, running: [[13, '~/other/server.exe', 6123]] });
  assert.deepEqual([foreign.status, foreign.did], [1, ''], foreign.out);
  assert.match(foreign.out, /Port 6123 is held by pid 13 .*server\.exe; left running/);
  const refused = restart(t, { ...RELEASE, scheduler: "(Write-Error 'Access is denied.' -Category PermissionDenied)", running: [[11, '~/CLIProxyAPI_8.1.8_windows_amd64/cli-proxy-api.exe', 6123]] });
  assert.deepEqual([refused.status, refused.did], [1, ''], refused.out);
  assert.match(refused.out, /Access is denied/);
  const gone = restart(t, { ...ADAPTER, files: { [OWNED + '/versions/current']: '9.0.0\n' }, running: [[11, OWNED + '/versions/8.1.8/cli-proxy-api.exe', 6124]] });
  assert.deepEqual([gone.status, gone.did], [1, ''], gone.out);
});

// The quota launcher only reads: it sends each auth file's token to Anthropic's usage endpoint and
// token count (which generates nothing) and prints limits, reset tickets and an account hold, so it
// must never print a token, write a file, stop or start CPA, or send any other POST.
test('the CPA quota launcher only reads and never prints a token', () => {
  const pair = read('manifest.json').desktopLaunchers.find((p) => p.windows.endsWith('cli-proxy-api-quota.cmd'));
  assert.ok(pair, 'manifest.json desktopLaunchers lacks the quota launcher');
  for (const file of [pair.windows, pair.posix]) {
    const text = readFileSync(path.join(app, file), 'utf8');
    assert.match(text, /api\/oauth\/usage\?cedar_ember=1/, file + ' must read the usage endpoint with reset grants');
    assert.doesNotMatch(text, /(Write-Host|console\.(log|table))\([^)\n]*access_token/, file + ' prints a token');
    const reads = text.replace(/-Method Post -Uri 'https:\/\/api\.anthropic\.com\/v1\/messages\/count_tokens'/, '');
    assert.doesNotMatch(reads, /Stop-Process|schtasks|Set-Content|Out-File|writeFileSync|\bkill\b|-Method\s+Post|method:\s*'POST'/i, file + ' must only read');
  }
});
