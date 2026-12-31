# What the agent hosts on this machine run: the omo shims, the hidden skill tasks and the links they keep, the plugins, and the
# checks the installed skills bring.

function Test-OmoShims {
    Write-Step 'Live omo command shims'
    . (Join-Path $PSScriptRoot '../omo-shims.ps1')
    $omoShims = @(Get-OmoShims)
    $omoShimFailures = @()
    foreach ($shim in $omoShims) {
        if ($shim.Targets.Count -eq 0) { $omoShimFailures += ($shim.Name + ' -> <unparseable target>') }
        foreach ($target in $shim.MissingTargets) { $omoShimFailures += ($shim.Name + ' -> ' + $target) }
        if ($shim.BrokenComparisons) { $omoShimFailures += ($shim.Name + ' -> broken quote comparisons') }
    }
    $omoRepair = 'maintain.ps1 -Scope OmoShims -Mode Apply'
    Test-Check ($omoShimFailures.Count -eq 0) "every installer-marked omo command shim has valid syntax and targets; repair: $omoRepair"
    $omoShimFailures | ForEach-Object { Write-Info $_ }
    if ($IsWindows -and $omoShims.Count -gt 0) {
        $representative = $omoShims | Where-Object Name -eq 'ulw-loop.cmd' | Select-Object -First 1
        if (-not $representative) { $representative = $omoShims | Where-Object Name -eq 'omo-agent-toolkit.cmd' | Select-Object -First 1 }
        $omoRuns = $false
        if ($representative) {
            try {
                $result = Invoke-OmoShim -Path $representative.Path
                $omoRuns = -not $result.TimedOut -and $result.ExitCode -eq 0
                if (-not $omoRuns) { Write-Info "$($representative.Name): exit=$($result.ExitCode) timeout=$($result.TimedOut) $($result.Error)" }
            } catch { Write-Info $_.Exception.Message }
        } else { Write-Info 'No marked ulw-loop.cmd or omo-agent-toolkit.cmd representative found' }
        Test-Check $omoRuns "omo shim help exits 0 within 20s with NUL stdin; repair: $omoRepair"
    }
}

function Test-SkillTasks($Manifest, [string]$Root, [string[]]$ToolIds) {
    if ($IsWindows) {
        if ($toolIds -contains 'lazycodex') {
        $taskOk = $true
        try { & (Join-Path $PSScriptRoot '../repair-omo-shim-task.ps1') -Check | ForEach-Object { Write-Info $_ } } catch { $taskOk = $false; Write-Info $_.Exception.Message }
        Test-Check $taskOk 'the hidden omo shim repair task runs the installed runner at logon and hourly at minute 0; repair: scripts/repair-omo-shim-task.ps1'
        }
        $linkOk = $true
        try { & (Join-Path $PSScriptRoot '../repair-skill-links-task.ps1') -Check | ForEach-Object { Write-Info $_ } } catch { $linkOk = $false; Write-Info $_.Exception.Message }
        Test-Check $linkOk 'the hidden skill link task junctions checkout skills into every agent home at logon and hourly at minute 0; repair: scripts/repair-skill-links-task.ps1'
        $runnerOk = $true
        try { & (Join-Path $PSScriptRoot '../repair-runner-skills-task.ps1') -Check | ForEach-Object { Write-Info $_ } } catch { $runnerOk = $false; Write-Info $_.Exception.Message }
        Test-Check $runnerOk 'the hidden runner skill task links the same sources on every runner the profile names, hourly at minute 5; repair: scripts/repair-runner-skills-task.ps1'
        # A registered task proves nothing about its runs: a runner the run never reached, or whose install script failed there, shows
        # only in the task's log, so the check reads the last run against the runners and installs the profile names. The run also
        # installs on this machine, which loads the profile, and logs it as the host local, so this machine's install is read here too.
        & node (Join-Path $PSScriptRoot '../runner-skills.mjs') --log-check (Expand-Token (Get-ProductManifest).tasks.runnerSkills.log $manifest) --data-root $root 2>&1 | ForEach-Object { Write-Info "$_" }
        Test-Check ($LASTEXITCODE -eq 0) 'the last runner skill run ended within two hours with a PASS line on every runner skillLinks.runners names, for its skill folder and for each skillLinks.runners.install script, and on this machine (local) for each install script; repair: the FAIL or missing line it names, then the agenv-runner-skills task again'
        $ignoredOk = $true
        try { & (Join-Path $PSScriptRoot '../repair-ignored-sync-task.ps1') -Check | ForEach-Object { Write-Info $_ } } catch { $ignoredOk = $false; Write-Info $_.Exception.Message }
        Test-Check $ignoredOk 'the hidden ignored file sync task collects the profile ignoredSync files and sends them to its runners, hourly at minute 10; repair: scripts/repair-ignored-sync-task.ps1'
        $quotaOk = $true
        try { & (Join-Path $PSScriptRoot '../retire-quota-guard-task.ps1') -Check | ForEach-Object { Write-Info $_ } } catch { $quotaOk = $false; Write-Info $_.Exception.Message }
        Test-Check $quotaOk 'the retired agenv-quota-guard task is gone and machinekit-quota-guard reads the proxy accounts; repair: scripts/retire-quota-guard-task.ps1'
        $pingOk = $true
        try { & (Join-Path $PSScriptRoot '../repair-ping-admin-watch-task.ps1') -Check | ForEach-Object { Write-Info $_ } } catch { $pingOk = $false; Write-Info $_.Exception.Message }
        Test-Check $pingOk 'the hidden ping-admin watch task runs the watcher at startup and logon when the profile names pingAdmin; repair: scripts/repair-ping-admin-watch-task.ps1'
    }
    # The skill link pass without --apply finds the sources as the hourly task does (skillLinks.discover, or the sources a profile
    # still lists) and fails on an alert or on a skill of a source that has no link; its status names the sources checked next.
    $skillStatus = Join-Path ([IO.Path]::GetTempPath()) ('agenv-skill-links-' + [guid]::NewGuid().ToString('N') + '.json')
    & node (Join-Path $PSScriptRoot '../link-skills.mjs') --data-root $root --status $skillStatus 2>&1 | ForEach-Object { Write-Info "$_" }
    Test-Check ($LASTEXITCODE -eq 0) 'every repository skillLinks.discover finds is linked or excluded with a reason, no alert stands (a skill two sources ship, checkouts of one repository with none preferred, a checkout GitHub would not describe, a repository skillLinks.repositories records with no checkout here, an exclusion without a reason) and every skill of every source has its link; repair: the prefer or exclude entry the alert names, or agenv load for a repository to clone, then scripts/link-skills.mjs --data-root <profile> --apply'
    $skillSources = @(if (Test-Path -LiteralPath $skillStatus) { (Get-Content -Raw -LiteralPath $skillStatus | ConvertFrom-Json).linked | ForEach-Object sources })
    Remove-Item -LiteralPath $skillStatus -ErrorAction SilentlyContinue
    if ($skillSources.Count -gt 0) {
        & node (Join-Path $PSScriptRoot '../verify-skill-sources.mjs') @skillSources 2>&1 | ForEach-Object { Write-Info "$_" }
        Test-Check ($LASTEXITCODE -eq 0) 'skill sources sit on a branch and contain every skill of their fetched default branch as it stands there'
    }
    if ($manifest.PSObject.Properties['keepRunning']) {
        & node (Join-Path $PSScriptRoot '../keep-running-check.mjs') --data-root $root 2>&1 | ForEach-Object { Write-Info "$_" }
        Test-Check ($LASTEXITCODE -eq 0) 'every keepRunning program is registered as its hidden agenv- logon task or kept by its named owner, and answers its health command; repair: agenv load'
    }
}

# Codex prints one row per plugin, "<name>@<marketplace>  installed, enabled  ...";
# the ids installed for the signed-in account are what verify compares
# with manifest.codexPlugins.remote. Returns $null when codex is not on PATH.
function Get-CodexInstalledPlugins {
    if (-not (Get-Command 'codex' -ErrorAction SilentlyContinue)) { return $null }
    $list = & codex plugin list 2>&1 | Out-String
    return ,@([regex]::Matches($list, '(?m)^(\S+@\S+)\s+installed') | ForEach-Object { $_.Groups[1].Value })
}

function Test-CodexPlugins($Manifest, [switch]$ProbeCodexApps) {
    Write-Step 'Live Codex plugins'
    $haveCodex = Get-CodexInstalledPlugins
    if ($null -ne $haveCodex) {
        foreach ($id in $manifest.codexPlugins.remote) { Test-Check ($haveCodex -contains $id) ('codex remote plugin installed for this account: ' + $id) }
        $undeclaredRemote = @($haveCodex | Where-Object { $_ -like '*@openai-curated-remote' -and $manifest.codexPlugins.remote -notcontains $_ })
        Test-Check ($undeclaredRemote.Count -eq 0) 'every installed codex remote plugin is declared in codexPlugins.remote'
        $undeclaredRemote | ForEach-Object { Write-Info $_ }
        # The install list above also names an app whose authorization expired at the provider.
        if ($ProbeCodexApps) {
            . (Join-Path $PSScriptRoot '../codex-app-auth-check.ps1')
            $responses = [ordered]@{}
            foreach ($id in $manifest.codexPlugins.remote) { if ($haveCodex -contains $id) { $responses[$id] = Invoke-CodexAppProbe -PluginId $id } }
            foreach ($r in @(Get-CodexAppAuthFindings -Responses $responses)) {
                Test-Check ($r.Status -eq 'pass') ('codex remote app authorization holds: ' + $r.Id + $(if ($r.Guidance) { '; ' + $r.Guidance } else { '' })) -Optional:($r.Status -eq 'unknown')
            }
        } else { Write-Skip 'codex remote app authorization (pass -ProbeCodexApps; it runs a model)' }
    }
}

function Test-InstalledSkillChecks {
    if (Test-Path -LiteralPath (Join-Path (Get-LocalHome) '.agents/skills/vercel2git/scripts/audit.mjs') -PathType Leaf) {
        Write-Step 'Live Vercel projects (every project connected to git)'
        & node (Join-Path (Get-LocalHome) '.agents/skills/vercel2git/scripts/audit.mjs') | ForEach-Object { Write-Info $_ }
        Test-Check ($LASTEXITCODE -eq 0) 'every Vercel project in a team we can write to is connected to a git repository (vercel2git skill); repair: vercel git connect, or delete the project'
    }

    if (Test-Path -LiteralPath (Join-Path (Get-LocalHome) '.agents/skills/machinekit/scripts/reap.ps1') -PathType Leaf) {
        Write-Step 'Live Aside updater (no orphaned installer)'
        & pwsh -NoProfile -File (Join-Path (Get-LocalHome) '.agents/skills/machinekit/scripts/reap.ps1') | ForEach-Object { Write-Info $_ }
        Test-Check ($LASTEXITCODE -eq 0) 'no Aside UpdaterSetup.exe outlives its launcher (an orphan holds a Windows Installer transaction and every .msi returns 1603); repair: the machinekit skill updater reap module, scripts/reap.ps1 -Apply, elevated'
    }

    if (Test-Path -LiteralPath (Join-Path (Get-LocalHome) '.agents/skills/repokit/scripts/global-contract.mjs') -PathType Leaf) {
        Write-Step 'Live global agent contract (router budget, one record under two names, a file per principle)'
        & node (Join-Path (Get-LocalHome) '.agents/skills/repokit/scripts/global-contract.mjs') | ForEach-Object { Write-Info $_ }
        Test-Check ($LASTEXITCODE -eq 0) 'the global agent contract fits 12,288 bytes, ~/.claude/CLAUDE.md and ~/.codex/AGENTS.md are one file, and every principle the router names has its file (repokit skill); repair: move the lesson into ~/.claude/principles/<name>.md and keep one rule line in the router'
    }
}

function Test-SkillSources {
    Write-Step 'Live skill twins (one entry per skill)'
    & node (Join-Path $PSScriptRoot '../skill-twins.mjs') | ForEach-Object { Write-Info $_ }
    Test-Check ($LASTEXITCODE -eq 0) 'no global skill folder or trusted project link shares a name with a skill an installed plugin ships; repair: delete the global copy, exclude in skillLinks.exclude with its reason a repository whose plugin is installed, or for a checkout developed here uninstall the plugin'

    Write-Step 'Live skill links (none points at a folder that is gone)'
    & node (Join-Path $PSScriptRoot '../broken-skill-links.mjs') | ForEach-Object { Write-Info $_ }
    Test-Check ($LASTEXITCODE -eq 0) 'every link in the skill folders of ~/.agents, ~/.claude and ~/.codex points at a folder that exists; repair: relink it to its checkout or delete the link'

    Write-Step 'Live local marketplaces (no local plugin checkout behind its source release)'
    & node (Join-Path $PSScriptRoot '../local-marketplace-drift.mjs') --home (Get-LocalHome) | ForEach-Object { Write-Info $_ }
    Test-Check ($LASTEXITCODE -eq 0) 'every plugin marketplace that reads a local git checkout is at its source repository''s latest release and a fork among them has an upstream remote; repair: add the upstream remote and pull the checkout to the release'
}
