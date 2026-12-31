# The profile a machine is restored from: every file it names is there, and what it holds agrees with its own manifest.
. (Join-Path $PSScriptRoot '../cli-proxy-service.ps1')

function Test-ProfileSnapshots($Profile, [string]$Root, [switch]$Live) {
    foreach ($kind in @('files', 'dirs')) {
        $entries = $Profile.PSObject.Properties[$kind]
        if (-not $entries) { continue }
        $type = if ($kind -eq 'files') { 'Leaf' } else { 'Container' }
        foreach ($entry in $entries.Value) {
            if ($Live -and ($entry.repo.StartsWith('secrets/') -or
                (-not $IsWindows -and $entry.PSObject.Properties['windowsOnly'] -and $entry.windowsOnly))) { continue }
            $optional = $entry.PSObject.Properties['optional'] -and $entry.optional
            Test-Check (Test-Path -LiteralPath (Join-Path $Root $entry.repo) -PathType $type) ('snapshot: ' + $entry.repo) -Optional:$optional
        }
    }
}

function Test-SnapshotIntegrity($Manifest, [string]$Root) {
    Write-Step 'Snapshot integrity'
    $cliProxyApi = ($Manifest.PSObject.Properties['cliProxyApi'])?.Value
    Test-CodexSnapshot $Manifest $Root
    Test-LanguageServerSnapshot $Root
    Test-ClaudeSnapshot $Manifest $Root
    Test-SigningKeySnapshot $Manifest $Root
    if ($cliProxyApi) { Test-CliProxyConfig $Root }
    Test-EnvironmentSnapshot $Manifest
    if ($cliProxyApi) { Test-CliProxyEntry $Manifest $cliProxyApi }
    Test-OpenCodexSnapshot $Manifest $Root
}

function Test-CodexSnapshot($Manifest, [string]$Root) {
    $codexToml = Join-Path $root 'configs/codex/config.toml'
    if (Test-Path $codexToml) {
        $text = Get-Content $codexToml -Raw -Encoding UTF8
        Test-Check ($text -match '\{\{HOME[_}]') 'codex/config.toml uses portable {{HOME*}} tokens'
        foreach ($id in $manifest.codexPlugins.enabled) {
            Test-Check ($text -like ('*plugins."' + $id + '"*')) ('codex plugin recorded: ' + $id)
        }
        # The mirror above only catches a plugin the snapshot dropped. One enabled on
        # the machine but absent from the manifest is the same drift running the other
        # way, and it stayed invisible until unified-computer-use replaced sites.
        $snapshotPlugins = @([regex]::Matches($text, '(?m)^\[plugins\."([^"]+)"\]') | ForEach-Object { $_.Groups[1].Value } | Select-Object -Unique)
        $undeclared = @($snapshotPlugins | Where-Object { $manifest.codexPlugins.enabled -notcontains $_ })
        Test-Check ($undeclared.Count -eq 0) 'every codex plugin in the snapshot is declared'
        if ($undeclared.Count -gt 0) { $undeclared | ForEach-Object { Write-Info $_ } }
        # Codex re-syncs a Git marketplace at every session start and follows its default
        # branch unless the block carries a ref. Following latest upstream is the profile's
        # choice, so each follower is declared with its reason: a new version replaces the
        # cache under live sessions and its hooks need approving again at the next start.
        $unpinned = @([regex]::Matches($text, '(?ms)^\[marketplaces\.([^\]]+)\]\r?\n((?:(?!^\[).)*)') |
            Where-Object { $_.Groups[2].Value -match '(?m)^source_type = "git"' -and $_.Groups[2].Value -notmatch '(?m)^ref = ' } |
            ForEach-Object { $_.Groups[1].Value } |
            Where-Object { -not $manifest.codexPlugins.followBranch.PSObject.Properties[$_] })
        Test-Check ($unpinned.Count -eq 0) 'every codex Git marketplace pins a ref or is named in codexPlugins.followBranch with a reason'
        $unpinned | ForEach-Object { Write-Info $_ }
    }
}

function Test-LanguageServerSnapshot([string]$Root) {
    $lspClient = Join-Path $root 'configs/codex/lsp-client.json'
    if (Test-Path $lspClient) {
        # A global language-server setting that names one TypeScript overrides every project's own
        # copy, so the TypeScript entry may only name a fallback, and astro-ls, which accepts a single
        # fixed tsdk, reaches TypeScript through the workspace-first shim in ~/.codex/lsp-runtime/tsdk.
        $lsp = (Get-Content $lspClient -Raw -Encoding UTF8 | ConvertFrom-Json -AsHashtable)['lsp']
        $tsInit = if ($lsp['typescript']) { $lsp['typescript']['initialization'] }
        $tsserver = if ($tsInit) { $tsInit['tsserver'] }
        Test-Check ($tsserver -is [System.Collections.IDictionary] -and -not $tsserver.Contains('path') -and $tsserver.Contains('fallbackPath')) 'typescript LSP resolves the workspace TypeScript before its fallback'
        $astroInit = if ($lsp['astro']) { $lsp['astro']['initialization'] }
        $tsdk = if ($astroInit -and $astroInit['typescript']) { $astroInit['typescript']['tsdk'] }
        Test-Check (-not $lsp.Contains('astro') -or "$tsdk" -match '[\\/]lsp-runtime[\\/]tsdk$') 'astro LSP resolves TypeScript through the workspace-first tsdk shim'
    }
}

function Test-ClaudeSnapshot($Manifest, [string]$Root) {
    $claudeSettings = Join-Path $root 'configs/claude/settings.json'
    if (Test-Path $claudeSettings) {
        $cfg = Get-Content $claudeSettings -Raw -Encoding UTF8 | ConvertFrom-Json
        foreach ($id in $manifest.claudePlugins.enabled) {
            $known = $cfg.enabledPlugins.PSObject.Properties.Name -contains $id
            $installed = (Get-Content (Join-Path $root 'configs/claude/plugins/installed_plugins.json') -Raw -Encoding UTF8 | ConvertFrom-Json).plugins.PSObject.Properties.Name -contains $id
            Test-Check ($known -or $installed) ('claude plugin recorded: ' + $id)
        }
        foreach ($m in $manifest.claudePlugins.marketplaces.PSObject.Properties.Name) {
            $mk = Get-Content (Join-Path $root 'configs/claude/plugins/known_marketplaces.json') -Raw -Encoding UTF8 | ConvertFrom-Json
            Test-Check ($mk.PSObject.Properties.Name -contains $m) ('claude marketplace recorded: ' + $m)
        }
    }
}

# signingKeys carries public keys, owner trust and the secret key files (src/signing.mjs); an older
# profile carries one armored secret key export.
function Test-SigningKeySnapshot($Manifest, [string]$Root) {
    $gitProfile = ($Manifest.PSObject.Properties['git'])?.Value
    if ($manifest.PSObject.Properties['signingKeys']) {
        $keyDir = Join-Path $root $manifest.signingKeys.repo
        foreach ($n in @('public-keys.asc', 'ownertrust.txt')) { Test-Check (Test-Path (Join-Path $keyDir $n)) ('signing key part: ' + $manifest.signingKeys.repo + '/' + $n) }
        Test-Check (@(Get-ChildItem -LiteralPath (Join-Path $keyDir 'private-keys-v1.d') -Filter '*.key' -File -ErrorAction SilentlyContinue).Count -gt 0) ('signing key part: ' + $manifest.signingKeys.repo + '/private-keys-v1.d')
    } elseif ($gitProfile -and ($gitProfile.PSObject.Properties['keyDir'])?.Value) {
        $keyDir = Join-Path $root $gitProfile.keyDir
        foreach ($n in @('public-key.asc', 'signing-key.asc', 'ownertrust.txt')) {
            Test-Check (Test-Path (Join-Path $keyDir $n)) ('signing key part: ' + $gitProfile.keyDir + '/' + $n)
        }
    }
}

function Test-CliProxyConfig([string]$Root) {
    $cpa = Join-Path $root 'configs/cli-proxy-api/config.yaml'
    if (Test-Path $cpa) {
        $y = Get-Content $cpa -Raw -Encoding UTF8
        Test-Check ($y -match 'port:\s*8317') 'cli-proxy-api config keeps port 8317'
        Test-Check ($y -match 'auth-dir:') 'cli-proxy-api config keeps auth-dir'
        $capViolations = @(Get-CpaOutputCapViolations $y)
        Test-Check ($capViolations.Count -eq 0) 'cli-proxy-api payload override raises, never lowers, the output cap'
        $capViolations | ForEach-Object { Write-Info $_ }
    } else { Test-Check $false 'cli-proxy-api/config.yaml present' }
}

function Test-EnvironmentSnapshot($Manifest) {
    $winShaped = @($manifest.env.PSObject.Properties | Where-Object { $_.Name -notmatch '_POSIX\z' -and $_.Value -match '\.(cmd|exe|bat)\z' })
    $noSibling = @($winShaped | Where-Object { -not $manifest.env.PSObject.Properties[$_.Name + '_POSIX'] })
    Test-Check ($noSibling.Count -eq 0) 'every windows-shaped env value has a _POSIX sibling'
    if ($noSibling.Count -gt 0) { $noSibling | ForEach-Object { Write-Info $_.Name } }
    # The declaration gate above only proves the sibling exists. This one drives the
    # resolver the way a POSIX host would and rejects a windows-shaped result.
    $badPosix = @(Get-ManifestEnvNames $manifest | Where-Object { (Get-ManifestEnvValue $manifest $_ -Posix:$true) -match '\.(cmd|exe|bat)\z' })
    Test-Check ($badPosix.Count -eq 0) 'posix resolution of every manifest env var is platform-clean'
    if ($badPosix.Count -gt 0) { $badPosix | ForEach-Object { Write-Info $_ } }
    # pathEntries was declared and restored nowhere. A token that survives expansion
    # would be written into PATH literally, so the gate is on the expanded form.
    $unexpanded = @($manifest.pathEntries | Where-Object { (Expand-Token $_ $manifest) -match '[{}]' })
    Test-Check ($unexpanded.Count -eq 0) 'every pathEntries item expands to a concrete path'
    if ($unexpanded.Count -gt 0) { $unexpanded | ForEach-Object { Write-Info $_ } }
}

function Test-CliProxyEntry($Manifest, $CliProxyApi) {
    # The run hint is printed to a human on whichever platform bootstrapped, so the
    # posix form must not carry PowerShell's $env: prefix or a backslash separator.
    Test-Check ($cliProxyApi.PSObject.Properties['runPosix'] -and $cliProxyApi.runPosix -notmatch '\$env:|\\') 'cli-proxy-api run hint has a posix form free of windows syntax'
    $homeRelease = [regex]::Match($manifest.env.CLI_PROXY_API_HOME, 'CLIProxyAPI_(.+)_windows_amd64$').Groups[1].Value
    $cpaPin = @($manifest.tools | Where-Object id -eq 'cli-proxy-api')[0].version
    Test-Check ($cpaPin -and $cpaPin -eq $homeRelease) 'cli-proxy-api pin matches the release folder CLI_PROXY_API_HOME names'
    # The product task runs the launcher this package ships, copied to the product's own location.
    $cpaService = (Get-ProductManifest).tasks.cliProxyApi
    $cpaLauncherRepo = Join-Path (Get-ApplicationRoot) $cpaService.launcherSource
    if (Test-Path $cpaLauncherRepo) {
        $launcherText = Get-Content $cpaLauncherRepo -Raw -Encoding UTF8
        Test-Check ($launcherText -match 'ExpandEnvironmentStrings\("%CLI_PROXY_API_HOME%"\)') 'cli-proxy-api launcher expands CLI_PROXY_API_HOME'
        Test-Check ($launcherText -match 'cli-proxy-api\.exe' -and $launcherText -match 'config\.yaml' -and $launcherText -match ', 0, True') 'cli-proxy-api launcher runs hidden and waits for exit'
    } else { Test-Check $false ('cli-proxy-api service launcher present: ' + $cpaService.launcherSource) }
}

function Test-OpenCodexSnapshot($Manifest, [string]$Root) {
    $openCodex = ($Manifest.PSObject.Properties['opencodex'])?.Value
    $ocx = Join-Path $root 'configs/opencodex/config.json'
    if ($openCodex -and (Test-Path $ocx)) {
        $o = Get-Content $ocx -Raw -Encoding UTF8 | ConvertFrom-Json
        Test-Check ($o.port -eq $openCodex.port) 'opencodex port matches manifest'
        Test-Check ($o.defaultProvider -eq $openCodex.defaultProvider) 'opencodex defaultProvider matches manifest'
        # The provider key has been spelled both cpa and claude-proxy across upstream
        # renames, so the name is read from the manifest instead of being hardcoded here.
        $proxy = $o.providers.PSObject.Properties[$openCodex.proxyProvider]
        Test-Check ($null -ne $proxy -and $proxy.Value.baseUrl -eq $openCodex.cpaBaseUrl) ('opencodex ' + $openCodex.proxyProvider + ' provider points at cli-proxy-api')
    }
}
