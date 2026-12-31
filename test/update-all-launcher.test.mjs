// The desktop launcher pair that runs maintain.ps1.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { app, lines, windows } from './helpers/maintain.mjs';

const read = (p) => JSON.parse(readFileSync(path.join(app, p), 'utf8'));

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
