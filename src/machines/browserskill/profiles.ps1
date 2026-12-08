# Read only the agent profiles named in the target Windows user's agenv settings. Never emit Chrome preference contents.
$ErrorActionPreference = 'Stop'
function Read-Json($file) {
  $json = [IO.File]::ReadAllText($file) | ConvertFrom-Json
  if ($json -isnot [pscustomobject]) { throw 'Expected a JSON object.' }
  return $json
}

if (-not $env:LOCALAPPDATA) { Write-Host 'LOCALAPPDATA is not set for this user.'; exit 1 }
$settings = Join-Path $env:LOCALAPPDATA 'agenv\browser-skill.json'
try { $profiles = (Read-Json $settings).chromeProfiles } catch {
  Write-Host 'Set chromeProfiles in %LOCALAPPDATA%\agenv\browser-skill.json on the target machine; the settings file is missing or unreadable.'
  exit 1
}
if ($profiles -isnot [array] -or -not $profiles.Length) {
  Write-Host 'chromeProfiles must be a non-empty array of Chrome profile directory names.'; exit 1
}
foreach ($dir in $profiles) {
  if ($dir -isnot [string] -or $dir -match '[\\/:*?"<>|\p{C}]|[ .]$|^$') {
    Write-Host 'chromeProfiles must contain directory names, not paths.'; exit 1
  }
}

$root = Join-Path $env:LOCALAPPDATA 'Google\Chrome\User Data'
# Local State supplies optional display names, not the set of profiles to check.
try { $names = (Read-Json (Join-Path $root 'Local State')).profile.info_cache } catch { $names = $null }
$id = '__EXTENSION__'
function Extension-State($profile) {
  if (-not (Test-Path -LiteralPath $profile -PathType Container)) { return 'missing-profile' }
  foreach ($pref in 'Secure Preferences', 'Preferences') {
    $file = Join-Path $profile $pref
    try { $data = Read-Json $file } catch [IO.FileNotFoundException] { continue } catch { return 'unverified' }
    $entries = $data.extensions.settings
    if ($null -eq $entries) { continue }
    if ($entries -isnot [pscustomobject]) { return 'unverified' }
    $entry = $entries.PSObject.Properties[$id]
    if (-not $entry) { continue }
    $ext = $entry.Value
    if ($ext -isnot [pscustomobject]) { return 'unverified' }
    # Chrome uses an array now; older versions used a bitmask and a state (0 disabled, 1 enabled).
    if ($ext.blacklist -or $ext.blacklist_state -eq 1 -or ($ext.omaha_blocklist_state -band 1) -or $ext.extension_telemetry_service_blocklist_state -eq 1) { return 'blocked' }
    if ($ext.state -eq 0 -or @($ext.disable_reasons | Where-Object { $_ -ne 0 -and $null -ne $_ }).Count) { return 'disabled' }
    if (($null -ne $ext.state -and $ext.state -ne 1) -or $ext.location -isnot [int] -or -not $ext.path) { return 'unverified' }
    return 'enabled'
  }
  # A leftover version directory does not show whether Chrome enables it.
  if (Test-Path -LiteralPath (Join-Path $profile ('Extensions\' + $id)) -PathType Container) { return 'unverified' }
  return 'missing'
}

$rows = @(foreach ($dir in ($profiles | Select-Object -Unique)) {
  $name = if ($names) { $names.PSObject.Properties[$dir].Value.name }
  $state = try { Extension-State (Join-Path $root $dir) } catch { 'unverified' }
  @{ directory = $dir; name = $name; status = $state }
})
# Keep names intact through both Windows PowerShell and the SSH console's code page.
$json = ConvertTo-Json -InputObject $rows -Compress
Write-Host ('@@agenv-bsk profiles ' + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($json)))
