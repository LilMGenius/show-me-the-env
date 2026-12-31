# The processes that hold a folder an update replaces, and the agenv tasks that end with them.

# This script's process and every process that started it, which no holder stop may end.
function Get-OwnProcessIds {
    $parents = @{}
    Get-CimInstance Win32_Process | ForEach-Object { $parents[[int]$_.ProcessId] = [int]$_.ParentProcessId }
    $own = [Collections.Generic.List[int]]::new()
    $id = [int]$PID
    while ($parents.ContainsKey($id) -and -not $own.Contains($id)) { $own.Add($id); $id = $parents[$id] }
    return , $own.ToArray()
}

function Get-FolderHolders([string]$Folder) {
    $prefix = $Folder.TrimEnd('\') + '\'
    @(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($prefix, 'OrdinalIgnoreCase') })
}

# The agenv tasks a holder belongs to, kept so each is started again once the update that ended it is
# done: a task whose only trigger is logon otherwise stays down (measured 2026-12-10: ending every process
# under the Node folder ended agenv-hook-watch, and an hour later a plugin upgrade removed the versions
# open Codex sessions ran, with nothing left to restore them). A holder belongs to a task when it is the
# process Task Scheduler started for a running task named with the product's prefix, or one that process
# started (Schedule.Service GetRunningTasks, hidden tasks included, names each task's process).
$script:stoppedTasks = [Collections.Generic.List[string]]::new()
function Register-HolderTasks($Holders) {
    if (-not $IsWindows -or -not @($Holders).Count) { return }
    $prefix = (Get-ProductManifest).taskPrefix
    $service = New-Object -ComObject Schedule.Service
    $service.Connect()
    $engines = @{}
    foreach ($t in @($service.GetRunningTasks(1))) { if ($t.Name -like ($prefix + '*')) { $engines[[int]$t.EnginePID] = [string]$t.Path } }
    if (-not $engines.Count) { return }
    $parents = @{}
    Get-CimInstance Win32_Process | ForEach-Object { $parents[[int]$_.ProcessId] = [int]$_.ParentProcessId }
    foreach ($h in @($Holders)) {
        $seen = [Collections.Generic.HashSet[int]]::new()
        for ($id = [int]$h.ProcessId; $seen.Add($id); $id = $parents[$id]) {
            if ($engines.ContainsKey($id) -and -not $script:stoppedTasks.Contains($engines[$id])) { $script:stoppedTasks.Add($engines[$id]) }
            if (-not $parents.ContainsKey($id)) { break }
        }
    }
}

# Starts each kept task that is not running now; returns the tasks it could not start, with the cause.
function Restart-HolderTasks {
    $failed = @()
    foreach ($path in @($script:stoppedTasks)) {
        $name = Split-Path -Leaf $path
        $folder = $path.Substring(0, $path.Length - $name.Length)
        $task = Get-ScheduledTask -TaskPath $folder -TaskName $name -ErrorAction SilentlyContinue
        if (-not ($task -and $task.State -eq 'Running')) {
            try { Start-ScheduledTask -TaskPath $folder -TaskName $name; Write-Host "  started $path again" }
            catch { $failed += $path + ': ' + $_.Exception.Message; continue }
        }
        $null = $script:stoppedTasks.Remove($path)
    }
    return $failed
}

# Windows frees an ended process's files a moment later; the 10 s the CPA restart launcher gives an
# ended listener covers it here too.
function Stop-FolderHolders($Holders, [string]$Folder, [int[]]$Own) {
    Register-HolderTasks $Holders
    foreach ($h in $Holders) {
        Write-Output "  ending PID $($h.ProcessId) $($h.ExecutablePath)"
        Stop-Process -Id $h.ProcessId -Force -ErrorAction SilentlyContinue
    }
    for ($i = 0; $i -lt 40 -and @(Get-FolderHolders $Folder | Where-Object { $Own -notcontains [int]$_.ProcessId }).Count; $i++) { Start-Sleep -Milliseconds 250 }
}
