#!/usr/bin/env pwsh
<#
.SYNOPSIS
  Restores a profile on this machine through agenv load, from a checkout of this repository.
.DESCRIPTION
  agenv load is the one restore: it plans every tool, file, list, task and launcher the profile
  names, prints the plan with its digest and applies it only when given that digest. This script
  only finds the profile and Node, then runs bin/agenv.mjs load; bootstrap.sh reaches it on macOS
  and Linux. Without -Approve it shows the plan; run it again with the digest the plan prints.
.EXAMPLE
  pwsh -NoProfile -File .\scripts\bootstrap.ps1 -DryRun -DataRoot <profile>
  pwsh -NoProfile -File .\scripts\bootstrap.ps1 -DataRoot <profile> -Approve <digest>
.PARAMETER DryRun
  Shows the plan and changes nothing; exits 0 when the plan was made, even with changes to approve.
.PARAMETER Approve
  The digest the plan printed; agenv load applies that exact plan.
.PARAMETER IncludeSecrets
  Also restores the profile's secrets/ entries and signing keys (agenv load --include-secrets).
.PARAMETER DataRoot
  The checkout holding the profile. Defaults to the AGENV_DATA_ROOT environment variable; without
  either the run stops.
#>
[CmdletBinding()]
param(
    [switch]$DryRun,
    [string]$Approve,
    [switch]$IncludeSecrets,
    [string]$DataRoot
)

$ErrorActionPreference = 'Stop'
if (-not $DataRoot) { $DataRoot = $env:AGENV_DATA_ROOT }
if (-not $DataRoot) { [Console]::Error.WriteLine('no profile data root: pass -DataRoot <checkout> or set AGENV_DATA_ROOT'); exit 1 }
if ($DryRun -and $Approve) { [Console]::Error.WriteLine('-DryRun shows the plan; drop it to apply -Approve'); exit 2 }
$node = Get-Command node -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $node) { [Console]::Error.WriteLine('node is not on PATH; install Node.js 22 or newer (references/install.md), then run this again'); exit 1 }

$agenvArgs = @((Join-Path $PSScriptRoot '..' 'bin' 'agenv.mjs'), 'load', '--data-root', (Resolve-Path -LiteralPath $DataRoot).Path)
if ($IncludeSecrets) { $agenvArgs += '--include-secrets' }
if ($Approve) { $agenvArgs += @('--approve', $Approve) }
& $node.Source @agenvArgs
$code = $LASTEXITCODE
# Exit 3 is agenv asking for approval of the plan it printed, which is what a dry run is for.
if ($DryRun -and $code -eq 3) { exit 0 }
exit $code

