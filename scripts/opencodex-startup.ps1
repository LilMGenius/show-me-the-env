# What keeps Codex reaching the OpenCodex proxy after a reboot, checked where OpenCodex itself cannot.
#
# OpenCodex credits a reboot path only for routing it owns, and it owns a top-level openai_base_url
# only when its marker line sits directly above it (MIT: lidge-jun/opencodex,
# src/codex/injected-marker.ts, OCX_ROUTING_MARKER_LINE and hasInjectedOpenaiBaseUrl). A rewrite of
# config.toml that keeps the URL but drops that comment turns the same route into a "custom local
# gateway": `ocx doctor` reports AT RISK and recommends `ocx restore`, and its own injection keeps an
# unmarked line as the user's and never re-adopts it. On Windows OpenCodex also never verifies the
# desktop app's Start at Login (src/service/desktop-startup.ts, diagnoseWindowsDesktopStartup), so the
# login registration is read here from the Run key and its StartupApproved flag.

$script:OpenCodexMarkerLine = '# Auto-injected by opencodex (undo: ocx restore)'
$script:OpenCodexMarkers = @('# Auto-injected by opencodex', $script:OpenCodexMarkerLine)

function Get-OpenCodexConfigPath {
    $codexHome = if ($env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path $HOME '.codex' }
    Join-Path $codexHome 'config.toml'
}

# The index of a root-level openai_base_url naming this port's loopback proxy with no marker directly
# above it, or -1. Lines before the first table header are the root table.
function Find-UnmarkedOpenCodexRoute {
    param([string[]]$Lines, [int]$Port)
    $pattern = '^\s*openai_base_url\s*=\s*"http://(127\.0\.0\.1|localhost):' + $Port + '/v1/?"\s*(#.*)?$'
    for ($i = 0; $i -lt $Lines.Count; $i++) {
        if ($Lines[$i] -match '^\s*\[') { break }
        if ($Lines[$i] -notmatch $pattern) { continue }
        if ($i -gt 0 -and $script:OpenCodexMarkers -contains $Lines[$i - 1].Trim()) { return -1 }
        return $i
    }
    return -1
}

# The config text with OpenCodex's marker restored above its route, or the same text when nothing is
# missing. Line endings and every other byte are kept.
function Restore-OpenCodexRouteMarker {
    param([string]$Text, [int]$Port)
    $eol = if ($Text -match "`r`n") { "`r`n" } else { "`n" }
    $lines = $Text -split '\r?\n'
    $at = Find-UnmarkedOpenCodexRoute -Lines $lines -Port $Port
    if ($at -lt 0) { return $Text }
    $before = if ($at -gt 0) { ($lines[0..($at - 1)] -join $eol) + $eol } else { '' }
    $after = $lines[$at..($lines.Count - 1)] -join $eol
    return $before + $script:OpenCodexMarkerLine + $eol + $after
}

# Windows only: the desktop app's login entry, whether it names an executable that exists, and whether
# Task Manager leaves it enabled (StartupApproved byte 0 even = enabled, odd = disabled by the user; an
# entry with no StartupApproved value runs, as Windows treats it).
function Get-OpenCodexDesktopLogin {
    param([string]$Executable = 'opencodex-desktop.exe')
    $run = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
    $approved = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run'
    $entry = @((Get-Item -LiteralPath $run).Property | Where-Object {
            ((Get-ItemPropertyValue -LiteralPath $run -Name $_) -as [string]) -match [regex]::Escape($Executable)
        }) | Select-Object -First 1
    if (-not $entry) { return [pscustomobject]@{ Registered = $false; Name = $null; TargetExists = $false; Enabled = $false; Command = $null } }
    $command = [string](Get-ItemPropertyValue -LiteralPath $run -Name $entry)
    $target = if ($command -match '^\s*"([^"]+)"') { $Matches[1] } else { ($command -split '\s+')[0] }
    $flag = (Get-ItemProperty -LiteralPath $approved -ErrorAction SilentlyContinue).$entry
    [pscustomobject]@{
        Registered = $true; Name = $entry; Command = $command
        TargetExists = Test-Path -LiteralPath $target -PathType Leaf
        Enabled = ($null -eq $flag) -or (($flag[0] % 2) -eq 0)
    }
}

# Every task is listed and filtered, so a missing task and a scheduler error are distinct: asked for one folder,
# Get-ScheduledTask answers a root folder that holds no task with an error (src/commands/hook-watch-state.mjs).
function Get-OpenCodexLegacyTask {
    Get-ScheduledTask -ErrorAction Stop | Where-Object {
        $_.TaskPath -eq '\' -and $_.TaskName -eq 'opencodex-proxy' -and @($_.Actions | Where-Object {
            [IO.Path]::GetFileName([string]$_.Execute) -ieq 'wscript.exe' -and
                ([string]$_.Arguments).IndexOf('opencodex-service-launcher.vbs', [StringComparison]::OrdinalIgnoreCase) -ge 0
        }).Count
    }
}

# Audit reports both; Apply restores the marker. The login entry is the desktop app's own setting, so a
# missing or disabled one is reported with where to turn it on, never written here.
function Repair-OpenCodexStartup {
    param([ValidateSet('Audit', 'Apply')][string]$Mode, [int]$Port, [string]$DesktopExecutable, [switch]$DesktopOwnsRuntime)
    $problems = [Collections.Generic.List[string]]::new()
    $config = Get-OpenCodexConfigPath
    if (Test-Path -LiteralPath $config) {
        $text = [IO.File]::ReadAllText($config)
        $fixed = Restore-OpenCodexRouteMarker -Text $text -Port $Port
        if ($fixed -ceq $text) { Write-Output ('opencodex route marker: present or no OpenCodex route in ' + $config) }
        elseif ($Mode -eq 'Apply') {
            Copy-Item -LiteralPath $config -Destination ($config + '.bak-agenv-ocx-marker') -Force
            [IO.File]::WriteAllText($config, $fixed, [Text.UTF8Encoding]::new($false))
            Write-Output ('opencodex route marker: restored in ' + $config + ' (backup .bak-agenv-ocx-marker)')
        } else { $problems.Add('openai_base_url to port ' + $Port + ' lacks the OpenCodex marker, so ocx reads it as a foreign gateway; repair: maintain.ps1 -Scope OpenCodex -Mode Apply') }
    }
    if ($IsWindows -and $DesktopOwnsRuntime) {
        $login = Get-OpenCodexDesktopLogin -Executable $DesktopExecutable
        if ($login.Registered -and $login.TargetExists -and $login.Enabled) { Write-Output ('opencodex desktop starts at login: ' + $login.Command) }
        else { $problems.Add('OpenCodex Desktop does not start at login (registered=' + $login.Registered + ', target=' + $login.TargetExists + ', enabled=' + $login.Enabled + '); turn on Start at Login in the OpenCodex menu') }
        if (Get-OpenCodexLegacyTask) {
            $problems.Add('The OpenCodex CLI task \opencodex-proxy is still registered alongside Desktop startup. Remove the legacy task before starting Desktop.')
        }
    }
    if ($problems.Count) { throw ($problems -join '; ') }
}
