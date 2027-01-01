# Needs $release (processor name to url and sha256); sets $installedBy. Windows offers the server as an optional feature that it
# fetches from its update service, which a trimmed installation image, an update server policy or a blocked connection cannot do,
# so when the feature does not arrive the same server is installed from Microsoft's release, checked against the digest above.
function Test-SshServer { [bool](Get-Service -Name sshd -ErrorAction SilentlyContinue) }
$installedBy = 'already on this computer'
if (-not (Test-SshServer)) {
  $installedBy = 'the Windows optional feature'
  $added = $null
  try { $added = Add-WindowsCapability -Online -Name 'OpenSSH.Server~~~~0.0.1.0' }
  catch { Write-Host ('Windows could not supply its OpenSSH server: ' + $_.Exception.Message.Trim()) -ForegroundColor Yellow }
  if ($added.RestartNeeded -and -not (Test-SshServer)) { throw 'Windows added its OpenSSH server and needs a restart to finish. Restart this computer and run this again.' }
}
if (-not (Test-SshServer)) {
  $installedBy = 'the Microsoft release from github.com/PowerShell/Win32-OpenSSH'
  $wanted = $release[$env:PROCESSOR_ARCHITECTURE]
  if (-not $wanted) { throw ('No OpenSSH release is listed for this processor: ' + $env:PROCESSOR_ARCHITECTURE) }
  Write-Host ('Downloading ' + $wanted.url)
  $msi = Join-Path $env:TEMP 'agenv-openssh-server.msi'
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
  $ProgressPreference = 'SilentlyContinue'
  Invoke-WebRequest -UseBasicParsing -Uri $wanted.url -OutFile $msi
  # Hashed by .NET itself: a Windows PowerShell started from PowerShell 7 inherits module folders it cannot load, and then has no Get-FileHash.
  $digest = [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash([IO.File]::ReadAllBytes($msi))) -replace '-'
  if ($digest -ne $wanted.sha256) { Remove-Item -LiteralPath $msi; throw 'The downloaded OpenSSH installer is not the file this script names, so it was not run.' }
  $setup = Start-Process -FilePath msiexec.exe -ArgumentList ('/i "' + $msi + '" /qn /norestart') -WindowStyle Hidden -Wait -PassThru
  Remove-Item -LiteralPath $msi
  if ($setup.ExitCode -ne 0 -and $setup.ExitCode -ne 3010) { throw ('The OpenSSH installer ended with code ' + $setup.ExitCode + '.') }
}
if (-not (Test-SshServer)) { throw 'The OpenSSH server is still not installed. Restart this computer and run this again.' }
