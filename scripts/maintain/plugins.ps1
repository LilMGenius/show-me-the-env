# The plugins and skill packages the profile names, through each host's own commands. Claude Code
# refreshes the profile's marketplaces and updates each enabled plugin installed from one. Codex refreshes
# each Git marketplace the profile follows (codexPlugins.followBranch) and adds its enabled plugins again,
# the refresh docs/MAINTENANCE.md describes; any other Git marketplace stays where its pin keeps it. Skill
# packages update through the profile's own skillInstall.update command.
function Update-Plugins([string]$Mode, $Manifest) {
    $failed = [Collections.Generic.List[string]]::new()
    $claude = $manifest.PSObject.Properties['claudePlugins']
    if ($claude -and $claude.Value.PSObject.Properties['marketplaces']) {
        $markets = @($claude.Value.marketplaces.PSObject.Properties | ForEach-Object { $_.Name })
        $listed = if ($claude.Value.PSObject.Properties['enabled']) { @($claude.Value.enabled) } else { @() }
        $enabled = @($listed | Where-Object { $markets -contains ($_ -split '@')[-1] })
        if ($markets.Count -and -not (Get-Command claude -ErrorAction SilentlyContinue)) { $failed.Add('claudePlugins: claude is not on PATH') }
        elseif ($markets.Count) {
            $marketJson = & claude plugin marketplace list --json | Out-String
            if ($LASTEXITCODE -ne 0) { throw 'claude plugin marketplace list --json failed' }
            $registered = @($marketJson | ConvertFrom-Json | ForEach-Object name)
            $installedJson = & claude plugin list --json | Out-String
            if ($LASTEXITCODE -ne 0) { throw 'claude plugin list --json failed' }
            $installed = @($installedJson | ConvertFrom-Json)
            foreach ($m in $markets) {
                if ($registered -notcontains $m) { $failed.Add("claude marketplace ${m}: registration is missing; review agenv load"); continue }
                Write-Output ('claude marketplace ' + $m + ': claude plugin marketplace update ' + $m)
                if ($Mode -ne 'Apply') { continue }
                & claude plugin marketplace update $m
                if ($LASTEXITCODE -ne 0) { $failed.Add('claude marketplace ' + $m + ': claude plugin marketplace update exited ' + $LASTEXITCODE) }
            }
            foreach ($id in $enabled) {
                $have = @($installed | Where-Object { $_.id -eq $id })
                if (-not $have.Count) { $failed.Add("claude plugin ${id}: not installed; review agenv load"); continue }
                Write-Output ('claude plugin ' + $id + ' ' + $have[0].version + ': claude plugin update ' + $id)
                if ($Mode -ne 'Apply') { continue }
                & claude plugin update $id
                if ($LASTEXITCODE -ne 0) { $failed.Add('claude plugin ' + $id + ': claude plugin update exited ' + $LASTEXITCODE) }
            }
        }
    }
    $lazyCodexJson = & node (Join-Path $PSScriptRoot '../maintain-lazycodex.mjs') $Mode (Get-DataRoot) | Out-String
    if ($LASTEXITCODE -ne 0) { throw 'Could not read LazyCodex maintenance state' }
    $lazyCodex = $lazyCodexJson | ConvertFrom-Json -AsHashtable
    $lazyCodex['lines'] | Write-Output
    if ($lazyCodex['failed']) { $failed.Add('LazyCodex: refresh failed (see the detail above)') }

    $codex = $manifest.PSObject.Properties['codexPlugins']
    if ($codex -and $codex.Value.PSObject.Properties['marketplaces']) {
        $follow = if ($codex.Value.PSObject.Properties['followBranch']) { @($codex.Value.followBranch.PSObject.Properties | ForEach-Object { $_.Name }) } else { @() }
        $listed = if ($codex.Value.PSObject.Properties['enabled']) { @($codex.Value.enabled) } else { @() }
        # A Git marketplace is one the profile names by a repository address; a bundled or built-in one comes with Codex.
        $git = @($codex.Value.marketplaces.PSObject.Properties | Where-Object { [string]$_.Value -match '^(https?|ssh|git)://|^git@|\.git$' })
        if ($git.Count -and -not (Get-Command codex -ErrorAction SilentlyContinue)) { $failed.Add('codexPlugins: codex is not on PATH') }
        else {
            $codexHome = if ($env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path (Get-LocalHome) '.codex' }
            $configPath = Join-Path $codexHome 'config.toml'
            $config = if (Test-Path -LiteralPath $configPath -PathType Leaf) { Get-Content -LiteralPath $configPath -Raw -Encoding UTF8 } else { '' }
            $marketTypes = @{}
            foreach ($block in [regex]::Matches($config, '(?ms)^\s*\[marketplaces\."?([^"\]]+)"?\][^\S\r\n]*\r?\n((?:(?!^\s*\[).)*)')) {
                $type = [regex]::Match($block.Groups[2].Value, '(?m)^\s*source_type\s*=\s*["'']([^"'']+)["'']')
                $marketTypes[$block.Groups[1].Value] = $type.Groups[1].Value
            }
            foreach ($m in $git) {
                if ($m.Name -eq $lazyCodex['marketplace']) { continue }
                if ($follow -notcontains $m.Name) { Write-Output ('codex marketplace ' + $m.Name + ': not in codexPlugins.followBranch, so its pin decides its version'); continue }
                if ($marketTypes[$m.Name] -ne 'git') {
                    $found = if ($marketTypes.ContainsKey($m.Name)) { "registered as $($marketTypes[$m.Name])" } else { 'registration is missing' }
                    $failed.Add("codex marketplace $($m.Name): $found; review agenv load before updating")
                    continue
                }
                $plugins = @($listed | Where-Object { $_.EndsWith('@' + $m.Name) })
                Write-Output ('codex marketplace ' + $m.Name + ': codex plugin marketplace upgrade ' + $m.Name + $(if ($plugins.Count) { ', then codex plugin add ' + ($plugins -join ', ') } else { '' }))
                if ($Mode -ne 'Apply') { continue }
                & codex plugin marketplace upgrade $m.Name
                if ($LASTEXITCODE -ne 0) { $failed.Add('codex marketplace ' + $m.Name + ': codex plugin marketplace upgrade exited ' + $LASTEXITCODE); continue }
                foreach ($p in $plugins) {
                    & codex plugin add $p
                    if ($LASTEXITCODE -ne 0) { $failed.Add('codex plugin ' + $p + ': codex plugin add exited ' + $LASTEXITCODE) }
                }
            }
        }
    }
    $skills = $manifest.PSObject.Properties['skillPackages']
    if ($skills -and @($skills.Value).Count) {
        $label = 'skillPackages (' + @($skills.Value).Count + ' listed)'
        $install = $manifest.PSObject.Properties['skillInstall']
        $command = if ($install -and $install.Value.PSObject.Properties['update']) { [string]$install.Value.update } else { '' }
        if (-not $command) { $failed.Add($label + ': the profile names no skillInstall.update command') }
        else {
            Write-Output ($label + ': ' + $command)
            $lock = Join-Path (Get-LocalHome) '.agents/.skill-lock.json'
            $tracked = if (Test-Path -LiteralPath $lock -PathType Leaf) { (Get-Content -LiteralPath $lock -Raw -Encoding UTF8 | ConvertFrom-Json -AsHashtable)['skills'] }
            if (-not $tracked -or -not $tracked.Count) { $failed.Add($label + ': no packages in the global skills lock; review agenv load') }
            elseif ($Mode -eq 'Apply') {
                $words = @($command -split '\s+' | Where-Object { $_ })
                $rest = @($words | Select-Object -Skip 1)
                & $words[0] @rest
                if ($LASTEXITCODE -ne 0) { $failed.Add($label + ': ' + $command + ' exited ' + $LASTEXITCODE) }
            }
        }
    }
    if ($failed.Count) { throw ($failed -join '; ') }
}
