@echo off
setlocal
title agenv-update-all
rem Updates everything the agenv profile names on this machine through scripts/maintain.ps1: every app
rem winget tracks, the tools the profile pins (each through its adapter's route), its package lists, the
rem global npm packages, CLIProxyAPI, plugins and skill packages. It shows what would change and asks
rem before it changes anything or ends a process, and it ends with an agenv save preview that approves
rem nothing. Installers that write Program Files need administrator rights, so it asks for them once, up
rem front. The PowerShell after the marker line runs from this file's own bytes in Windows PowerShell,
rem which no package this run upgrades replaces, so a Desktop hardlink needs no second file.
set "AGENV_LAUNCHER=%~f0"
set "PS=%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe"
net session >nul 2>&1
if errorlevel 1 (
    echo Asking for administrator rights...
    "%PS%" -NoProfile -Command "Start-Process -FilePath $env:AGENV_LAUNCHER -Verb RunAs" || pause & rem windowed: the person started this launcher to watch the update in its own elevated window
    exit /b
)
"%PS%" -NoProfile -ExecutionPolicy Bypass -Command "$s = [IO.File]::ReadAllText($env:AGENV_LAUNCHER); Invoke-Expression $s.Substring($s.LastIndexOf('#' + 'PS') + 3)"
set "status=%errorlevel%"
echo.
pause
exit /b %status%
#PS
# The checkout this file belongs to: the folder above its own, or, for the Desktop hardlink that
# scripts/copy-desktop-launchers.ps1 makes, the folder above another name of the same file.
$self = $env:AGENV_LAUNCHER
$drive = [IO.Path]::GetPathRoot($self).TrimEnd('\')
$names = @($self) + @(& fsutil hardlink list $self 2>$null | Where-Object { $_ } | ForEach-Object { $drive + $_.Trim() })
$root = $names | ForEach-Object { Split-Path -Parent (Split-Path -Parent $_) } | Where-Object { $_ -and (Test-Path -LiteralPath (Join-Path $_ 'scripts\maintain.ps1')) } | Select-Object -First 1
if (-not $root) {
    # npm can replace the package file while the Desktop still holds its previous inode.
    # Let the current installed launcher own the update, including its prompts and log.
    $npm = Get-Command npm.cmd -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($npm) {
        $modules = (& $npm.Source root -g 2>$null | Out-String).Trim()
        if ($LASTEXITCODE -eq 0 -and [IO.Path]::IsPathRooted($modules)) {
            $installed = Join-Path $modules 'show-me-the-env'
            $packageFile = Join-Path $installed 'package.json'
            $launcher = Join-Path $installed 'launchers\agenv-update-all.cmd'
            if ((Test-Path -LiteralPath $packageFile -PathType Leaf) -and (Test-Path -LiteralPath $launcher -PathType Leaf) -and
                (Test-Path -LiteralPath (Join-Path $installed 'scripts\maintain.ps1') -PathType Leaf) -and
                -not [string]::Equals($launcher, $self, [StringComparison]::OrdinalIgnoreCase)) {
                $package = Get-Content -LiteralPath $packageFile -Raw -Encoding UTF8 | ConvertFrom-Json
                $script = [IO.File]::ReadAllText($launcher)
                $marker = $script.LastIndexOf('#' + 'PS')
                if ($package.name -eq 'show-me-the-env' -and $marker -ge 0) {
                    Write-Host ('Using the installed agenv launcher: ' + $launcher)
                    $env:AGENV_LAUNCHER = $launcher
                    & ([scriptblock]::Create($script.Substring($marker + 3)))
                    exit $LASTEXITCODE
                }
            }
        }
    }
    Write-Host 'The Desktop launcher has lost its link to agenv. No current npm install was found. Relink it with agenv load, or from a checkout with pwsh -File scripts/copy-desktop-launchers.ps1.'
    exit 1
}
$product = Get-Content -LiteralPath (Join-Path $root 'manifest.json') -Raw -Encoding UTF8 | ConvertFrom-Json
# The profile: the folder the product's data-root variable names, else the snapshot repository agenv save makes by default.
$dataRoot = [Environment]::GetEnvironmentVariable($product.dataRootVariable)
if (-not $dataRoot) { $dataRoot = $product.snapshotDefaults.localPath.Replace('{HOME}', $HOME) }
$dataRoot = [IO.Path]::GetFullPath($dataRoot)
if (-not (Test-Path -LiteralPath (Join-Path $dataRoot 'manifest.json'))) { Write-Host ('No agenv profile at ' + $dataRoot + '; set ' + $product.dataRootVariable + ' to the checkout that holds yours.'); exit 1 }
$pwsh = Get-Command pwsh -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $pwsh) { Write-Host 'PowerShell 7 (pwsh) is not on PATH, and agenv maintenance runs in it; install it first (references/install.md).'; exit 1 }
$maintain = Join-Path $root 'scripts\maintain.ps1'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$OutputEncoding = [Console]::OutputEncoding
$logRoot = Join-Path $env:LOCALAPPDATA 'show-me-the-env\maintenance'
[IO.Directory]::CreateDirectory($logRoot) | Out-Null
$log = Join-Path $logRoot ('update-' + [DateTime]::UtcNow.ToString('yyyyMMdd-HHmmssfff') + '-' + $PID + '.log')
Start-Transcript -LiteralPath $log -NoClobber -ErrorAction Stop | Out-Null
Write-Host ('Maintenance log: ' + $log)

try {
Write-Host '=== What would change (maintain.ps1 -Mode Audit) ==='
& $pwsh.Source -NoProfile -File $maintain -Mode Audit -DataRoot $dataRoot 2>&1 | Out-Host
Write-Host ''
$answer = Read-Host 'Apply these updates, ending the processes listed as holding what they replace? [y/N]'
if ($answer -notmatch '^(y|yes)$') { Write-Host 'Stopped without changes.'; exit 0 }

Write-Host '=== Updating (maintain.ps1 -Mode Apply) ==='
$handOff = Join-Path ([IO.Path]::GetTempPath()) ('agenv-hand-off-' + [guid]::NewGuid().ToString('N') + '.txt')
& $pwsh.Source -NoProfile -File $maintain -Mode Apply -StopHolders -HandOff $handOff -DataRoot $dataRoot 2>&1 | Out-Host
$status = $LASTEXITCODE
# A package whose folder holds the PowerShell maintain.ps1 ran in is upgraded here, now that it has
# exited, after the processes left in that folder end; the 10 s wait is the one maintain.ps1 gives them.
# An agenv task one of those processes belongs to (the process Task Scheduler started for it, or one that
# process started) is started again afterwards, as maintain.ps1 does, since a task whose only trigger is
# logon otherwise stays down. This copy runs where PowerShell 7, which maintain.ps1 needs, cannot.
if (Test-Path -LiteralPath $handOff) {
    foreach ($line in @(Get-Content -LiteralPath $handOff -Encoding UTF8 | Where-Object { $_ })) {
        $id, $source, $folder, $verb = $line -split [char]9
        if ($verb -notin 'install', 'upgrade') { Write-Host ('FAILED invalid winget handoff for ' + $id); $status = 1; continue }
        Write-Host ('=== ' + $id + ', which held the PowerShell maintain.ps1 ran in ===')
        $prefix = $folder.TrimEnd('\') + '\'
        $held = { @(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase) }) }
        $service = New-Object -ComObject Schedule.Service
        $service.Connect()
        $engines = @{}
        foreach ($t in @($service.GetRunningTasks(1))) { if ($t.Name -like ($product.taskPrefix + '*')) { $engines[[int]$t.EnginePID] = [string]$t.Path } }
        $parents = @{}
        Get-CimInstance Win32_Process | ForEach-Object { $parents[[int]$_.ProcessId] = [int]$_.ParentProcessId }
        $tasks = @()
        foreach ($p in (& $held)) {
            $seen = @{}
            for ($at = [int]$p.ProcessId; -not $seen.ContainsKey($at); $at = $parents[$at]) { $seen[$at] = $true; if ($engines.ContainsKey($at)) { $tasks += $engines[$at]; break }; if (-not $parents.ContainsKey($at)) { break } }
            Write-Host ('  ending PID ' + $p.ProcessId + ' ' + $p.ExecutablePath)
            Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
        }
        for ($i = 0; $i -lt 40 -and (& $held).Count; $i++) { Start-Sleep -Milliseconds 250 }
        if ((& $held).Count) {
            Write-Host ('FAILED ' + $id + ': processes still hold ' + $folder)
            $status = 1
        } else {
            & winget $verb --id $id --exact --source $source --silent --accept-package-agreements --accept-source-agreements --disable-interactivity 2>&1 | Out-Host
            if ($LASTEXITCODE -ne 0) { Write-Host ('FAILED ' + $id + ': winget ' + $verb + ' exited ' + $LASTEXITCODE); $status = 1 }
        }
        foreach ($task in @($tasks | Select-Object -Unique)) {
            $name = Split-Path -Leaf $task
            try { Start-ScheduledTask -TaskPath $task.Substring(0, $task.Length - $name.Length) -TaskName $name; Write-Host ('  started ' + $task + ' again') }
            catch { Write-Host ('FAILED ' + $task + ': could not start it again: ' + $_.Exception.Message); $status = 1 }
        }
    }
    Remove-Item -LiteralPath $handOff
}

# A new terminal reads PATH from the registry, which the installers above may have changed.
$env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
if ($status) {
    Write-Host 'Skipped the save preview because maintenance left unresolved failures. Resolve them before capturing the profile.'
} else {
    Write-Host '=== What agenv save would record (a preview; nothing is approved) ==='
    & node (Join-Path $root 'bin\agenv.mjs') save --data-root $dataRoot 2>&1 | Out-Host
    if ($LASTEXITCODE -ne 0 -and $LASTEXITCODE -ne 3) { $status = 1 }
}
Write-Host ''
Write-Host $(if ($status) { 'Finished with failures; each is named above. Reopen the programs this run ended.' } else { 'Finished. Reopen the programs this run ended.' })
exit $status
} finally {
    Stop-Transcript | Out-Null
}
