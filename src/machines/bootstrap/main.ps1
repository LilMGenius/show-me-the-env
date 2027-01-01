# agenv machine bootstrap: lets one other computer reach this one over SSH with one dedicated key.
# It turns on the OpenSSH server, lets only the networks named below reach its port, adds the public key below, turns password
# sign-in off, makes PowerShell the SSH shell and keeps this computer awake on mains power. It holds no secret.
$ErrorActionPreference = 'Stop'
if (-not ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { Write-Host 'Open PowerShell as Administrator and paste the line again.' -ForegroundColor Red; return }
$release = __RELEASE__
#@install-server
Set-Service sshd -StartupType Automatic; Start-Service sshd
Remove-NetFirewallRule -Name '__RULE__' -ErrorAction SilentlyContinue
New-NetFirewallRule -Name '__RULE__' -DisplayName 'agenv runner SSH (named networks only)' -Direction Inbound -Protocol TCP -LocalPort 22 -Action Allow -RemoteAddress __REMOTE__ | Out-Null
#@close-open-rules
$key = '__KEY__'
$f = "$env:ProgramData\ssh\administrators_authorized_keys"
#@add-key
icacls $f /inheritance:r /grant '*S-1-5-32-544:F' /grant '*S-1-5-18:F' | Out-Null
$cfg = "$env:ProgramData\ssh\sshd_config"
#@passwords-off
if ($changed) { Restart-Service sshd }
if (-not (Test-Path 'HKLM:\SOFTWARE\OpenSSH')) { New-Item -Path 'HKLM:\SOFTWARE\OpenSSH' -Force | Out-Null }
New-ItemProperty -Path 'HKLM:\SOFTWARE\OpenSSH' -Name DefaultShell -Value 'C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe' -PropertyType String -Force | Out-Null
powercfg /change standby-timeout-ac 0; powercfg /change hibernate-timeout-ac 0
# A service that reports running can still have failed to open its port, so success is said only once the port is listened on.
$listening = 0
foreach ($turn in 1..20) {
  $listening = @(Get-NetTCPConnection -LocalPort 22 -State Listen -ErrorAction SilentlyContinue).Count
  if ($listening) { break }
  Start-Sleep -Milliseconds 500
}
if (-not $listening) { throw 'The OpenSSH server was started but nothing is listening on port 22. Its log is in Event Viewer under OpenSSH.' }
$ip = (Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.IPAddress -match '^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)' -and $_.InterfaceAlias -notmatch 'vEthernet|WSL|Docker|VirtualBox|vmnet' } | Select-Object -First 1).IPAddress
Write-Host ''
Write-Host ('Done. This computer can now be reached over SSH as ' + $env:USERNAME + ' at ' + $ip + '. Allowed from: __REMOTE__. Server: ' + $installedBy + '.') -ForegroundColor Green
