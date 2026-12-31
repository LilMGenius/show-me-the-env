import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { fakeScheduler } from './helpers/scheduler.mjs';

const app = fileURLToPath(new URL('../', import.meta.url));
const windows = process.platform === 'win32';

for (const mode of ['Audit', 'Apply']) {
  for (const env of [undefined, { CLI_PROXY_API_HOME: '{HOME}/proxy' }]) {
    test(`CPA ${mode} leaves an unconfigured machine alone ${env ? 'with a release path' : 'without a release path'}`, (t) => {
      const root = mkdtempSync(path.join(os.tmpdir(), 'agenv CPA absent '));
      t.after(() => rmSync(root, { recursive: true, force: true }));
      const manifest = JSON.stringify({
        cliProxyApi: { repo: 'https://example.net/example/proxy' },
        tools: [{ id: 'cli-proxy-api', version: '8.1.8' }],
        env,
      }, null, 2);
      writeFileSync(path.join(root, 'manifest.json'), manifest);
      const launch = path.join(root, 'maintain.ps1');
      writeFileSync(launch, `
function Invoke-RestMethod { throw 'Unconfigured CPA must not query releases' }
function Invoke-WebRequest { throw 'Unconfigured CPA must not download anything' }
function Get-ScheduledTask { throw 'Unconfigured CPA must not query the scheduler' }
& '${path.join(app, 'scripts/maintain.ps1').replaceAll("'", "''")}' -Scope CliProxyApi -Mode ${mode} -DataRoot $PSScriptRoot
exit $LASTEXITCODE
`);
      const output = execFileSync('pwsh', ['-NoProfile', '-NonInteractive', '-File', launch], {
        env: { ...process.env, USERPROFILE: windows ? root : '', HOME: root, GH_TOKEN: 'fixture-token' },
        windowsHide: true, encoding: 'utf8',
      });
      assert.equal(output, '');
      assert.equal(readFileSync(path.join(root, 'manifest.json'), 'utf8'), manifest);
      assert.deepEqual(readdirSync(root).filter((name) => name.startsWith('CLIProxyAPI_')), []);
    });
  }
}

for (const [scenario, activeConfig, destinationConfig] of [
  ['keeps the destination config', 'port: 6123\n', 'port: 6124\n'],
  ['uses a configuration already provisioned in the destination release', undefined, 'port: 6124\n'],
  ['copies the active config when the destination has none', 'port: 6123\n', undefined],
]) {
  test(`CPA maintenance ${scenario} and retains the old release`, (t) => {
    checkUpgrade(t, activeConfig, destinationConfig);
  });
}

function copyMaintain(root) {
  for (const file of ['manifest.json', 'scripts/maintain.ps1', 'scripts/common.ps1', 'scripts/npm-globals.ps1', 'scripts/cli-proxy-service.ps1']) copyFileSync(path.join(app, file), path.join(root, file));
  cpSync(path.join(app, 'scripts/maintain'), path.join(root, 'scripts/maintain'), { recursive: true });
}

// The adapter's answers, one JSON object per action, and a log of what was asked.
function adapterSays(root, answers) {
  writeFileSync(path.join(root, 'scripts/cli-proxy-service.mjs'), "import { appendFileSync } from 'node:fs';\nappendFileSync(new URL('./asked.log', import.meta.url), process.argv[2] + '\\n');\nconsole.log(JSON.stringify(" + JSON.stringify(answers) + "[process.argv[2]]));\n");
}

test('CPA maintenance leaves a service the adapter runs to the adapter and moves only its pin', (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'agenv CPA adapter '));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const dir of ['scripts', 'profile', 'proxy']) mkdirSync(path.join(root, dir));
  copyMaintain(root);
  writeFileSync(path.join(root, 'scripts/repair-service.ps1'), "Write-Output 'entry repaired'\n");
  writeFileSync(path.join(root, 'proxy/config.yaml'), 'port: 6123\n');
  adapterSays(root, { state: { owner: 'adapter', version: '8.1.8', problems: ['its startup entry is not registered'] }, latest: { version: '8.1.9' }, update: { status: 'changed', version: '8.1.9' } });
  const profile = path.join(root, 'profile', 'manifest.json');
  const manifest = JSON.stringify({ cliProxyApi: { repo: 'https://example.net/example/proxy' }, tools: [{ id: 'cli-proxy-api', version: '8.1.8' }], env: { CLI_PROXY_API_HOME: '{HOME}/proxy' } }, null, 2);
  writeFileSync(profile, manifest);
  writeFileSync(path.join(root, 'run.ps1'), "function Invoke-RestMethod { throw 'the release folder route was taken' }\n& ./scripts/maintain.ps1 -Scope CliProxyApi -Mode $args[0] -DataRoot (Join-Path $PSScriptRoot 'profile')\nexit $LASTEXITCODE\n");
  const run = (mode) => execFileSync('pwsh', ['-NoProfile', '-NonInteractive', '-File', path.join(root, 'run.ps1'), mode], { cwd: root, env: { ...process.env, USERPROFILE: windows ? root : '', HOME: root }, windowsHide: true, encoding: 'utf8' });
  assert.match(run('Audit'), /latest=8\.1\.9 selected=8\.1\.8[\s\S]*not registered/);
  assert.equal(readFileSync(profile, 'utf8'), manifest);
  assert.match(run('Apply'), /entry repaired/);
  assert.equal(readFileSync(profile, 'utf8'), manifest.replace('8.1.8', '8.1.9'));
  assert.deepEqual(readFileSync(path.join(root, 'scripts/asked.log'), 'utf8').trim().split('\n'), ['state', 'latest', 'state', 'update']);
  assert.deepEqual(readdirSync(root).filter((name) => name.startsWith('CLIProxyAPI_')), []);
});

test('CPA Audit names a task that is not registered, and fails when the scheduler refuses the read', { skip: !windows }, (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'agenv CPA tasks '));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const dir of ['scripts', 'profile', 'proxy']) mkdirSync(path.join(root, dir));
  copyMaintain(root);
  adapterSays(root, { state: { owner: 'none', problems: [] } });
  writeFileSync(path.join(root, 'proxy/config.yaml'), 'port: 6123\n');
  writeFileSync(path.join(root, 'profile', 'manifest.json'), JSON.stringify({ cliProxyApi: { repo: 'https://example.net/example/proxy' }, tools: [{ id: 'cli-proxy-api', version: '8.1.8' }], env: { CLI_PROXY_API_HOME: '{HOME}/proxy' } }));
  const audit = (tasks) => {
    writeFileSync(path.join(root, 'run.ps1'), fakeScheduler(tasks) + `
function Invoke-RestMethod { @{ tag_name = 'v8.1.9'; assets = @('amd64', 'aarch64' | ForEach-Object { @{ name = "CLIProxyAPI_8.1.9_windows_$_.zip"; digest = 'sha256:' + ('a' * 64) } }) } }
& (Join-Path $PSScriptRoot 'scripts/maintain.ps1') -Scope CliProxyApi -Mode Audit -DataRoot (Join-Path $PSScriptRoot 'profile')
exit $LASTEXITCODE
`);
    return spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-File', path.join(root, 'run.ps1')], { env: { ...process.env, USERPROFILE: root, HOME: root, GH_TOKEN: 'fixture-token' }, windowsHide: true, encoding: 'utf8' });
  };
  const task = (folder) => "[pscustomobject]@{ TaskName = 'agenv-cli-proxy-api'; TaskPath = '" + folder + "'; Actions = @([pscustomobject]@{ Execute = 'planted.exe'; Arguments = '/b' }) }";
  const empty = audit(task('\\Vendor\\'));
  assert.equal(empty.status, 0, empty.stdout + empty.stderr);
  assert.match(empty.stdout, /CLIProxyAPI task is missing: agenv-cli-proxy-api/);
  assert.equal(empty.stderr, '');
  assert.match(audit(task('\\')).stdout, /agenv-cli-proxy-api starts planted\.exe \/b/);
  const refused = audit("(Write-Error 'Access is denied.' -Category PermissionDenied)");
  assert.equal(refused.status, 1);
  assert.match(refused.stdout, /FAILED CliProxyApi: Access is denied/);
});

function checkUpgrade(t, activeConfig, destinationConfig) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'agenv CPA upgrade '));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const platform = { win32: 'windows', darwin: 'darwin', linux: 'linux' }[process.platform];
  const arch = { x64: 'amd64', arm64: 'aarch64' }[os.machine() === 'aarch64' || os.machine() === 'arm64' ? 'arm64' : process.arch];
  const bin = windows ? 'cli-proxy-api.exe' : 'cli-proxy-api';
  const release = (version) => `CLIProxyAPI_${version}_${platform}_${arch}`;
  const old = release('8.1.8'), next = release('8.1.9');
  for (const dir of ['scripts', 'profile', 'stage', old]) mkdirSync(path.join(root, dir));
  copyMaintain(root);
  // Keep the Windows task and persisted user environment outside the synthetic application.
  writeFileSync(path.join(root, 'scripts/repair-service.ps1'), 'New-Item (Join-Path $env:USERPROFILE repair-called) -ItemType File | Out-Null\n');
  adapterSays(root, { state: { owner: 'none', problems: [] } });
  const oldFiles = { [bin]: 'previous executable\n', 'rollback.txt': 'previous release\n' };
  if (activeConfig !== undefined) oldFiles['config.yaml'] = activeConfig;
  for (const [file, contents] of Object.entries(oldFiles)) writeFileSync(path.join(root, old, file), contents);
  if (destinationConfig !== undefined) {
    mkdirSync(path.join(root, next));
    writeFileSync(path.join(root, next, 'config.yaml'), destinationConfig);
  }
  const profile = path.join(root, 'profile', 'manifest.json');
  const homeKey = windows ? 'CLI_PROXY_API_HOME' : 'CLI_PROXY_API_HOME_POSIX';
  writeFileSync(profile, JSON.stringify({
    cliProxyApi: { repo: 'https://example.net/example/proxy' }, tools: [{ id: 'cli-proxy-api', version: '8.1.8' }],
    env: { [homeKey]: '{HOME}/' + old },
  }, null, 2));
  writeFileSync(path.join(root, 'upgrade.ps1'), `
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
if ([IO.Path]::GetTempPath().TrimEnd([IO.Path]::DirectorySeparatorChar) -ne $PSScriptRoot) { throw 'Fixture temp root was not inherited' }
$binary = Join-Path $PSScriptRoot 'stage/${bin}'
if ($IsWindows) {
    $source = Join-Path $PSScriptRoot 'stage/proxy.cs'
    Set-Content -LiteralPath $source -Value 'class Proxy { static void Main() { System.Console.WriteLine("Version: 8.1.9"); } }'
    $csc = Join-Path $env:WINDIR 'Microsoft.NET/Framework/v4.0.30319/csc.exe'
    & $csc /nologo /target:exe "/out:$binary" $source
    if ($LASTEXITCODE -ne 0) { throw 'Could not build the fixture executable' }
} else {
    Set-Content -LiteralPath $binary -Value ('#!/bin/sh' + [char]10 + 'printf "Version: 8.1.9\\n"')
}
$assetName = '${next}.${windows ? 'zip' : 'tar.gz'}'
$assetPath = Join-Path $PSScriptRoot $assetName
if ($IsWindows) { Compress-Archive -LiteralPath $binary -DestinationPath $assetPath }
else { & tar -czf $assetPath -C (Split-Path -Parent $binary) '${bin}'; if ($LASTEXITCODE -ne 0) { throw 'Could not pack fixture' } }
function Invoke-RestMethod($Uri, $Headers, $TimeoutSec) {
    Set-Content -LiteralPath (Join-Path $PSScriptRoot 'auth-header.txt') -Value ([string]$Headers.Authorization) -NoNewline
    @{ tag_name = 'v8.1.9'; assets = @(@{ name = $assetName; digest = 'sha256:' + (Get-FileHash $assetPath).Hash; browser_download_url = 'https://example.net/asset' }) }
}
function Invoke-WebRequest($Uri, $OutFile, $TimeoutSec) { Copy-Item -LiteralPath $assetPath -Destination $OutFile }
& ./scripts/maintain.ps1 -Scope CliProxyApi -Mode Apply -DataRoot (Join-Path $PSScriptRoot 'profile')
exit $LASTEXITCODE
`);

  execFileSync('pwsh', ['-NoProfile', '-NonInteractive', '-File', path.join(root, 'upgrade.ps1')], {
    env: { ...process.env, USERPROFILE: windows ? root : '', HOME: root, TEMP: root, TMP: root, TMPDIR: root, CLI_PROXY_API_HOME: path.join(root, old), GH_TOKEN: 'fixture-token', GITHUB_TOKEN: '' },
    timeout: 60_000, windowsHide: true, stdio: 'pipe',
  });

  assert.equal(readFileSync(path.join(root, 'auth-header.txt'), 'utf8'), 'Bearer fixture-token', 'the release lookup reads GitHub as the signed-in account');
  const manifest = JSON.parse(readFileSync(profile, 'utf8'));
  assert.equal(manifest.tools[0].version, '8.1.9');
  assert.equal(manifest.env[homeKey], '{HOME}/' + next);
  assert.deepEqual(readFileSync(path.join(root, next, bin)), readFileSync(path.join(root, 'stage', bin)));
  assert.deepEqual(readFileSync(path.join(root, next, 'config.yaml')), Buffer.from(destinationConfig ?? oldFiles['config.yaml']));
  if (windows) assert.equal(readFileSync(path.join(root, 'repair-called'), 'utf8'), '');
  const contents = Object.fromEntries(readdirSync(path.join(root, old)).map((file) => [file, readFileSync(path.join(root, old, file), 'utf8')]));
  assert.deepEqual(contents, oldFiles);
}
