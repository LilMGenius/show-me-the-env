import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const app = fileURLToPath(new URL('../', import.meta.url));
const windows = process.platform === 'win32';

for (const [scenario, destinationConfig] of [
  ['keeps the destination config', 'port: 6124\n'],
  // Windows reads the active home from the real user environment, so only POSIX exercises migration.
  ...(!windows ? [['copies the active config when the destination has none', undefined]] : []),
]) {
  test(`CPA maintenance ${scenario} and retains the old release`, (t) => {
    checkUpgrade(t, destinationConfig);
  });
}

function checkUpgrade(t, destinationConfig) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'agenv CPA upgrade '));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const platform = { win32: 'windows', darwin: 'darwin', linux: 'linux' }[process.platform];
  const arch = { x64: 'amd64', arm64: 'aarch64' }[os.machine() === 'aarch64' || os.machine() === 'arm64' ? 'arm64' : process.arch];
  const bin = windows ? 'cli-proxy-api.exe' : 'cli-proxy-api';
  const release = (version) => `CLIProxyAPI_${version}_${platform}_${arch}`;
  const old = release('8.1.8'), next = release('8.1.9');
  for (const dir of ['scripts', 'profile', 'stage', old]) mkdirSync(path.join(root, dir));
  for (const file of ['manifest.json', 'scripts/maintain.ps1', 'scripts/common.ps1']) {
    copyFileSync(path.join(app, file), path.join(root, file));
  }
  // Keep the Windows task and persisted user environment outside the synthetic application.
  writeFileSync(path.join(root, 'scripts/repair-service.ps1'), 'New-Item (Join-Path $env:USERPROFILE repair-called) -ItemType File | Out-Null\n');
  const oldFiles = { [bin]: 'previous executable\n', 'config.yaml': 'port: 6123\n', 'rollback.txt': 'previous release\n' };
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
