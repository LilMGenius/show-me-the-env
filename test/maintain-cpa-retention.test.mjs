import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('..', import.meta.url));
const fixture = String.raw`
param([string]$Root)
$ErrorActionPreference = 'Stop'
$env:HOME = $env:USERPROFILE = Join-Path $Root 'home'
$os = if ($IsWindows) { 'windows' } elseif ($IsMacOS) { 'darwin' } else { 'linux' }
$arch = switch ([Runtime.InteropServices.RuntimeInformation]::OSArchitecture) { 'X64' { 'amd64' } 'Arm64' { 'arm64' } default { throw 'unsupported fixture architecture' } }
# Use the same release naming as the publisher and distinct old and new payloads.
$binary = if ($IsWindows) { 'cli-proxy-api.exe' } else { 'cli-proxy-api' }
$oldName = 'CLIProxyAPI_8.1.8_{0}_{1}' -f $os, $arch
$newName = 'CLIProxyAPI_8.1.9_{0}_{1}' -f $os, $arch
$old = Join-Path $env:HOME $oldName
$new = Join-Path $env:HOME $newName
$payload = Join-Path $Root 'payload'
New-Item -ItemType Directory -Path $old,$new,$payload | Out-Null
Set-Content -LiteralPath (Join-Path $old $binary) -Value 'old executable' -NoNewline
Set-Content -LiteralPath (Join-Path $old 'config.yaml') -Value '# old config' -NoNewline
# Pre-provision a different synthetic config; Windows reads the active home at user scope.
Set-Content -LiteralPath (Join-Path $new 'config.yaml') -Value '# new config' -NoNewline
$profile = Join-Path $Root 'profile/manifest.json'
@{ tools = @([ordered]@{ id = 'cli-proxy-api'; version = '8.1.8' }); env = @{ CLI_PROXY_API_HOME = "{HOME}/$oldName"; CLI_PROXY_API_HOME_POSIX = "{HOME}/$oldName" }; cliProxyApi = @{ repo = 'https://example.invalid/example/fixture' } } |
    ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $profile

$exe = Join-Path $payload $binary
if ($IsWindows) {
    $source = Join-Path $Root 'Fixture.cs'
    Set-Content -LiteralPath $source -Value 'public static class Fixture { public static void Main() { System.Console.WriteLine("Version: 8.1.9"); } }'
    & (Join-Path $env:SystemRoot 'Microsoft.NET/Framework/v4.0.30319/csc.exe') /nologo "/out:$exe" $source
    if ($LASTEXITCODE -ne 0) { throw 'fixture compiler failed' }
    $fixtureArchive = Join-Path $Root "$newName.zip"
    Compress-Archive -LiteralPath $exe -DestinationPath $fixtureArchive
} else {
    Set-Content -LiteralPath $exe -Value @('#!/bin/sh', 'printf "Version: 8.1.9\n"')
    $fixtureArchive = Join-Path $Root "$newName.tar.gz"
    & tar -czf $fixtureArchive -C $payload $binary
    if ($LASTEXITCODE -ne 0) { throw 'fixture archive failed' }
}
function Invoke-RestMethod($Uri, $TimeoutSec) {
    if ($Uri -ne 'https://api.github.com/repos/example/fixture/releases/latest') { throw 'unexpected release URL' }
    @{ tag_name = 'v8.1.9'; assets = @(@{ name = Split-Path -Leaf $fixtureArchive; digest = 'sha256:' + (Get-FileHash -LiteralPath $fixtureArchive).Hash; browser_download_url = 'https://example.invalid/asset' }) }
}
function Invoke-WebRequest($Uri, $OutFile, $TimeoutSec) {
    if ($Uri -ne 'https://example.invalid/asset') { throw 'unexpected asset URL' }
    Copy-Item -LiteralPath $fixtureArchive -Destination $OutFile
}
function Get-ReleaseFiles([string]$Directory) {
    Get-ChildItem -LiteralPath $Directory -File -Recurse -Force | Sort-Object FullName | ForEach-Object {
        [IO.Path]::GetRelativePath($Directory, $_.FullName) + ':' + (Get-FileHash -LiteralPath $_.FullName).Hash
    }
}
$before = @(Get-ReleaseFiles $old)
& (Join-Path $Root 'scripts/maintain.ps1') -Scope CliProxyApi -Mode Apply -DataRoot (Split-Path -Parent $profile)
if (-not (Test-Path -LiteralPath $old -PathType Container)) { throw 'old CPA release directory was deleted' }
if (Compare-Object $before @(Get-ReleaseFiles $old) -CaseSensitive) { throw 'old CPA release files changed' }
if ((Get-FileHash -LiteralPath (Join-Path $new $binary)).Hash -ne (Get-FileHash -LiteralPath $exe).Hash) { throw 'new CPA executable differs from release' }
if ((Get-Content -LiteralPath (Join-Path $new 'config.yaml') -Raw) -ne '# new config') { throw 'new CPA config was replaced' }
$manifest = Get-Content -LiteralPath $profile -Raw | ConvertFrom-Json
if ($manifest.tools[0].version -ne '8.1.9' -or $manifest.env.CLI_PROXY_API_HOME -ne "{HOME}/$newName" -or
    (!$IsWindows -and $manifest.env.CLI_PROXY_API_HOME_POSIX -ne "{HOME}/$newName")) { throw 'CPA profile pin or selected home was not moved' }
if ($IsWindows -and -not (Test-Path -LiteralPath (Join-Path $Root 'activated'))) { throw 'CPA task repair was not reached' }
`;

test('CPA Apply installs and selects a verified release without touching the previous release', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'agenv-cpa-retention-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const dir of ['profile', 'scripts', 'temp']) mkdirSync(path.join(root, dir));
  for (const file of ['manifest.json', 'scripts/common.ps1', 'scripts/maintain.ps1']) {
    cpSync(path.join(repo, file), path.join(root, file));
  }
  // The only substituted script is the system task boundary; never register a real task.
  writeFileSync(path.join(root, 'scripts/repair-service.ps1'), "New-Item -ItemType File -Path (Join-Path (Split-Path -Parent $PSScriptRoot) 'activated') | Out-Null\n");
  const script = path.join(root, 'fixture.ps1');
  writeFileSync(script, fixture);
  const temp = path.join(root, 'temp');
  const result = spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-File', script, root], {
    cwd: root, env: { ...process.env, TEMP: temp, TMP: temp, TMPDIR: temp }, encoding: 'utf8', windowsHide: true, timeout: 90_000,
  });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, result.stdout + result.stderr);
});
