# Run once per explicitly requested provider. Without -OpenLogin only the caller is checked.
# Example: .\scripts\provider-login.ps1 -Provider gh -OpenLogin
# A successful sign-in makes no claim about repository or project permissions.
param(
  [Parameter(Mandatory)][ValidateSet('gh','vercel')][string]$Provider,
  [switch]$OpenLogin
)
$ErrorActionPreference = 'Stop'
$Provider = $Provider.ToLowerInvariant()
$node = (Get-Command node.exe -CommandType Application).Source
$worker = Join-Path $PSScriptRoot 'provider-login.mjs'
$results = @{ 0='signed-in'; 2='invalid-session'; 3='missing-cli'; 4='needs-auth'; 5='check-failed'; 6='login-failed'; 7='unverified' }
function Write-LoginStatus([string]$Context, [int]$Code) {
  $state = $results[$Code]
  if (-not $state) { $state = 'task-failed' }
  Write-Output "$Provider $Context $state"
}

$context = if ($env:SSH_CONNECTION) { 'ssh' } else { 'caller' }
& $node $worker $Provider --check
$caller = $LASTEXITCODE
Write-LoginStatus $context $caller
if (-not $OpenLogin -or ($context -eq 'caller' -and $caller -ne 4)) { exit $caller }

# Like windows-path.ps1, use a non-elevated interactive task. Refuse ambiguous desktop sessions.
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$sessions = @(Get-CimInstance Win32_Process -Filter "Name='explorer.exe'" |
  Where-Object { $_.SessionId -gt 0 -and (Invoke-CimMethod -InputObject $_ -MethodName GetOwnerSid).Sid -eq $sid } |
  Select-Object -ExpandProperty SessionId -Unique)
if ($sessions.Count -ne 1) { Write-LoginStatus desktop 2; exit 2 }

$name = 'agenv-provider-login-' + $Provider + '-' + $sid
if (Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue) {
  throw 'A login task already exists for this provider and user'
}
$action = New-ScheduledTaskAction -Execute $node -Argument ('"' + $worker + '" ' + $Provider + ' --open-login') -WorkingDirectory ([Environment]::GetFolderPath('UserProfile')) # windowed: provider device approval needs a user-visible terminal
$principal = New-ScheduledTaskPrincipal -UserId $sid -LogonType Interactive -RunLevel Limited
# Allow time for the device approval and both 30-second probes. No trigger or recurring schedule.
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 20)
Register-ScheduledTask -TaskName $name -Action $action -Principal $principal -Settings $settings | Out-Null
try {
  $before = (Get-ScheduledTaskInfo -TaskName $name).LastRunTime
  Start-ScheduledTask -TaskName $name
  $deadline = (Get-Date).AddMinutes(21)
  do {
    Start-Sleep -Seconds 1
    $state = (Get-ScheduledTask -TaskName $name).State
    $info = Get-ScheduledTaskInfo -TaskName $name
    if ((Get-Date) -ge $deadline) { throw 'Desktop task did not finish' }
  } until ($state -eq 'Ready' -and $info.LastRunTime -gt $before -and $info.LastTaskResult -ne 267009)
  $code = [int]$info.LastTaskResult
  Write-LoginStatus desktop $code
} finally {
  Unregister-ScheduledTask -TaskName $name -Confirm:$false
}
if ($code -eq 0) {
  & $node $worker $Provider --check
  $caller = $LASTEXITCODE
  Write-LoginStatus $context $caller
  if ($caller -ne 0) { exit $caller }
}
exit $code
