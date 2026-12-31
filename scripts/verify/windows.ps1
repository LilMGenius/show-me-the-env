# Settings of Windows and WSL that end, slow or cut off agent sessions.

function Test-WindowsSettings {
    if ($IsWindows) {
        Write-Step 'Live Windows Update restart guard (no unattended restart while signed in)'
        . (Join-Path $PSScriptRoot '../restart-guard.ps1')
        $restartState = Get-RestartGuardState
        $restartFindings = @(Get-RestartGuardFindings -State $restartState)
        Test-Check ($restartFindings.Count -eq 0) ('Windows Update cannot restart this machine while a user is signed in; repair: ' + $script:RestartGuardRepair)
        $restartFindings | ForEach-Object { Write-Info $_ }
        $restartPending = @(Get-RestartGuardPending -State $restartState)
        Test-Check ($restartPending.Count -eq 0) ('no reboot is pending; one that is waits for a restart the person times: ' + ($restartPending -join ', ')) -Optional
    }

    if ($IsWindows) {
        Write-Step 'Live automation browser priority (headless shells start below normal)'
        . (Join-Path $PSScriptRoot '../browser-priority.ps1')
        $priorityFindings = @(Get-BrowserPriorityFindings -State (Get-BrowserPriorityState))
        Test-Check ($priorityFindings.Count -eq 0) ('chrome-headless-shell.exe starts at below-normal CPU and low I/O priority; repair: ' + $script:BrowserPriorityRepair)
        $priorityFindings | ForEach-Object { Write-Info $_ }
    }

    $wslConfig = Join-Path (Get-LocalHome) '.wslconfig'
    if ($IsWindows -and (Test-Path -LiteralPath $wslConfig) -and (Select-String -LiteralPath $wslConfig -Pattern '^\s*networkingMode\s*=\s*mirrored' -Quiet)) {
        Write-Step 'Live WSL network (mirrored mode came up)'
        # A failed mirrored start falls back to networkingMode=None silently: the guest keeps only loopback.
        $default = (& wsl.exe --list --quiet 2>$null | ForEach-Object { ($_ -replace "`0", '').Trim() } | Where-Object { $_ -and $_ -notmatch '^docker-desktop' } | Select-Object -First 1)
        $route = if ($default) { & wsl.exe -d $default --exec /bin/sh -c 'ip route show default' 2>$null } else { '' }
        Write-Info "distribution=$default route=$route"
        Test-Check ([bool]$route) 'the WSL guest has a default route under mirrored networking; when it has only loopback, read docs/RUNTIME-PREFLIGHT.md#windows-hosted-provider-from-wsl for the 4095-port reservation'
    }
}

# A task that starts a console program opens its console in the default terminal, and Windows
# Terminal shows it as an empty window whatever -WindowStyle says. Measured 2026-10-04: four
# user tasks put windows on screen at logon and on their schedules; conhost.exe --headless or
# wscript.exe start the same command with no window.
function Test-ConsoleTasks {
    if (-not $IsWindows) { return }
    $tasksRead = $true
    try { $rootTasks = @(Get-ScheduledTask -ErrorAction Stop | Where-Object TaskPath -eq '\') } catch { $tasksRead = $false; Write-Info $_.Exception.Message }
    $consoleTasks = @($rootTasks | Where-Object {
        $_.State -ne 'Disabled' -and $_.Principal.LogonType -eq 'Interactive'
    } | Where-Object {
        @($_.Actions | Where-Object { $_.Execute -match '(?i)(^|[\\/])(powershell|pwsh|cmd|node|python|bash)(\.exe)?"?$|\.(cmd|bat|ps1)"?$' }).Count -gt 0
    } | ForEach-Object { $_.TaskName })
    Test-Check ($tasksRead -and $consoleTasks.Count -eq 0) 'no user scheduled task opens a console window'
    $consoleTasks | ForEach-Object { Write-Info ('starts a console directly; run it under conhost.exe --headless: ' + $_) }
}
