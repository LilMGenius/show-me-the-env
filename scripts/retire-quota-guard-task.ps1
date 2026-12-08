#!/usr/bin/env pwsh
<#
.SYNOPSIS
  Removes the hidden agenv-quota-guard task this product used to register, once machinekit's quota guard task has taken over.
.DESCRIPTION
  The Claude quota guard moved to the machinekit skill, whose repair script registers machinekit-quota-guard. A machine upgraded from
  an earlier agenv still has the old task, and two tasks reading the same accounts would double every alert. This script stops and
  unregisters the old task, but only while its replacement is registered: removing it first would leave the queue without a reading.
  It leaves the guard's folder, its log and the quota launcher alone, since the new task reads them. -Check writes nothing and fails
  while the old task remains.
#>
[CmdletBinding()]
param([switch]$Check, [string]$DataRoot)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'common.ps1')
if ($DataRoot) { Set-DataRoot $DataRoot }
$spec = (Get-ProductManifest).tasks.retiredQuotaGuard
if (-not $IsWindows) { Write-Output 'PASS: this product registered no quota guard task off Windows'; return }
if (-not $Check -and -not (Test-UserEnvWrite (Expand-Token $spec.installedUnder (Get-ProfileManifest)))) { throw 'refusing to remove a user task for another home or a temporary action' }
$old = Get-ScheduledTask -TaskName $spec.taskName -TaskPath $spec.taskPath -ErrorAction SilentlyContinue
if (-not $old) { Write-Output ('PASS: no ' + $spec.taskName + ' task; ' + $spec.replacedBy + ' is the quota guard task'); return }
$new = Get-ScheduledTask -TaskName $spec.replacedBy -TaskPath $spec.taskPath -ErrorAction SilentlyContinue
if ($Check) { throw ('the retired ' + $spec.taskName + ' task is still registered; run scripts/retire-quota-guard-task.ps1' + $(if (-not $new) { ' after the machinekit quota guard repair script has registered ' + $spec.replacedBy } else { '' })) }
if (-not $new) {
    Write-Output ('KEPT: ' + $spec.taskName + ' stays until ' + $spec.replacedBy + ' is registered; run the machinekit quota guard repair script, then this one')
    return
}
Stop-ScheduledTask -TaskName $spec.taskName -TaskPath $spec.taskPath -ErrorAction SilentlyContinue
Unregister-ScheduledTask -TaskName $spec.taskName -TaskPath $spec.taskPath -Confirm:$false
Write-Output ('PASS: removed the retired ' + $spec.taskName + ' task; ' + $spec.replacedBy + ' reads the accounts')
