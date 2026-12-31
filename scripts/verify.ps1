#!/usr/bin/env pwsh
<#
.SYNOPSIS
  Verifies the show-me-the-env product and, when a profile is named, that profile.
.DESCRIPTION
  -Mode Repo   : checks what this repository owns (layout, product manifest, package boundary,
                 regressions). With -DataRoot or AGENV_DATA_ROOT it also checks that profile's
                 snapshot integrity. Works anywhere.
  -Mode Live   : previews agenv load against the named profile. Exit 3 means work is pending.
  -HostChecks (Live): also runs the checkout's extended machine diagnostics.
  -ProbeCodexApps (Live with HostChecks): also calls one read-only tool of each declared remote Codex app through
                 codex exec (runs a model) to catch an expired app authorization.
  Exit code 0 = all required checks pass.
#>
[CmdletBinding()]
param(
    [ValidateSet('Repo', 'Live')]
    [string]$Mode = 'Repo',
    [switch]$HostChecks,
    [switch]$CheckTokenization,
    [switch]$ProbeCodexApps,
    [string]$DataRoot
)

. (Join-Path $PSScriptRoot 'common.ps1')
if ($DataRoot) { Set-DataRoot $DataRoot }

$product = Get-ProductManifest
$app = Get-ApplicationRoot
$failures = @()
$checks = 0

function Test-Check {
    param([bool]$Ok, [string]$Label, [switch]$Optional)
    $script:checks++
    if ($Ok) { Write-Ok $Label }
    elseif ($Optional) { Write-Skip ($Label + ' (optional)') }
    else { Write-Fail $Label; $script:failures += $Label }
}

function Exit-WithResult([string]$Step) {
    Write-Step $Step
    if ($failures.Count -eq 0) {
        Write-Host ('PASS - ' + $checks + ' checks') -ForegroundColor Green
        exit 0
    }
    Write-Host ('FAIL - ' + $failures.Count + ' of ' + $checks + ' checks failed:') -ForegroundColor Red
    $failures | ForEach-Object { Write-Host ('  - ' + $_) -ForegroundColor Red }
    exit 1
}

if ($Mode -eq 'Repo') {
    . (Join-Path $PSScriptRoot 'verify/repo.ps1')
    . (Join-Path $PSScriptRoot 'verify/snapshot.ps1')
    Test-RepoLayout $app
    Test-NoPersonalData $app
    if ($CheckTokenization) { Exit-WithResult 'Result (tokenization only)' }
    Test-ProfileBoundary $app $product
    Test-ProductManifest $app $product
    Test-Regressions $app
    if (Test-DataRoot) {
        $manifest = Get-ProfileManifest
        $root = Get-DataRoot
        Write-Step ('Profile snapshots in ' + $root)
        Test-ProfileSnapshots $manifest $root
    } else {
        Write-Step 'Profile'
        Write-Skip ('no profile named (-DataRoot or ' + $product.dataRootVariable + '); product checks only')
    }
    Exit-WithResult 'Result'
}

if (-not (Test-DataRoot)) { Write-Fail ('Live mode compares a profile with this machine; pass -DataRoot or set ' + $product.dataRootVariable); exit 1 }
foreach ($part in 'snapshot', 'agents', 'windows', 'tooling', 'language-servers', 'proxy-services') { . (Join-Path $PSScriptRoot ('verify/' + $part + '.ps1')) }
Write-Step 'Profile load preview'
# Use the restorer's selection, version checks and file comparisons. Without a digest it cannot apply.
& (Join-Path $PSHOME $(if ($IsWindows) { 'pwsh.exe' } else { 'pwsh' })) -NoProfile -File (Join-Path $PSScriptRoot 'bootstrap.ps1') -DataRoot (Get-DataRoot)
$previewExit = $LASTEXITCODE
# 5 is a profile or a reading with a gap, which the snapshot check below names when a source is missing.
if ($previewExit -notin @(0, 3, 5)) { exit $previewExit }
$manifest = Get-ProfileManifest
$root = Get-DataRoot
Test-ProfileSnapshots $manifest $root -Live
if (-not $HostChecks -and -not $ProbeCodexApps) {
    if ($failures.Count) { exit 1 }
    exit $previewExit
}
Test-Check ($previewExit -eq 0) 'the live machine matches the profile load plan'

Write-Step ('Profile snapshots in ' + $root)
Test-SnapshotIntegrity $manifest $root
$toolIds = @(($manifest.PSObject.Properties['tools'])?.Value | Where-Object { $_ } | ForEach-Object { $_.id })
Test-OmoShims
Test-SkillTasks $manifest $root $toolIds
Test-CodexPlugins $manifest -ProbeCodexApps:$ProbeCodexApps
Test-InstalledSkillChecks
Test-SkillSources
Test-WindowsSettings
Test-ToolCommands $toolIds
Test-NpmGlobals $manifest
Test-VSCodeExtensions $manifest
if (Test-Path -LiteralPath (Join-Path $root 'configs/codex/lsp-client.json') -PathType Leaf) { Test-LanguageServers $manifest }
Test-ConsoleTasks
Test-ProxyServices $manifest
Exit-WithResult 'Result'
