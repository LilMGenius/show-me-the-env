#!/usr/bin/env pwsh
<#
.SYNOPSIS
  Verifies the show-me-the-env product and, when a profile is named, that profile.
.DESCRIPTION
  -Mode Repo   : checks what this repository owns (layout, product manifest, package boundary,
                 regressions). With -DataRoot or AGENV_DATA_ROOT it also checks that profile's
                 snapshot integrity. Works anywhere.
  -Mode Live   : previews agenv load against the named profile. Exit 3 means work is pending.
  -HostChecks (Live): also runs the checkout's extended machine diagnostics.
  -ProbeCodexApps (Live with HostChecks): also calls one read-only tool of each declared remote Codex app through
                 codex exec (runs a model) to catch an expired app authorization.
  Exit code 0 = all required checks pass.
#>
[CmdletBinding()]
param(
    [ValidateSet('Repo', 'Live')]
    [string]$Mode = 'Repo',
    [switch]$HostChecks,
    [switch]$CheckTokenization,
    [switch]$ProbeCodexApps,
    [string]$DataRoot
)

. (Join-Path $PSScriptRoot 'common.ps1')
if ($DataRoot) { Set-DataRoot $DataRoot }

$product = Get-ProductManifest
$app = Get-ApplicationRoot
$cpaService = $product.tasks.cliProxyApi
$failures = @()
$checks = 0

function Test-Check {
    param([bool]$Ok, [string]$Label, [switch]$Optional)
    $script:checks++
    if ($Ok) { Write-Ok $Label }
    elseif ($Optional) { Write-Skip ($Label + ' (optional)') }
    else { Write-Fail $Label; $script:failures += $Label }
}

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

if ($Mode -eq 'Live') {
    if (-not (Test-DataRoot)) { Write-Fail ('Live mode compares a profile with this machine; pass -DataRoot or set ' + $product.dataRootVariable); exit 1 }
    Write-Step 'Profile load preview'
    # Use the restorer's selection, version checks and file comparisons. Without a digest it cannot apply.
    & (Join-Path $PSHOME $(if ($IsWindows) { 'pwsh.exe' } else { 'pwsh' })) -NoProfile -File (Join-Path $PSScriptRoot 'bootstrap.ps1') -DataRoot (Get-DataRoot)
    $previewExit = $LASTEXITCODE
    # 5 is a profile or a reading with a gap, which the snapshot check below names when a source is missing.
    if ($previewExit -notin @(0, 3, 5)) { exit $previewExit }
    Test-ProfileSnapshots (Get-ProfileManifest) (Get-DataRoot) -Live
    if (-not $HostChecks -and -not $ProbeCodexApps) {
        if ($failures.Count) { exit 1 }
        exit $previewExit
    }
    Test-Check ($previewExit -eq 0) 'the live machine matches the profile load plan'
}

if ($Mode -eq 'Repo') {
Write-Step 'Repo layout'
foreach ($p in @('AGENTS.md', 'CLAUDE.md', 'README.md', 'manifest.json', 'support.json', 'package.json', 'package-lock.json', 'packaging/allowlist.json', 'schemas/action.schema.json', 'schemas/result.schema.json', 'schemas/profile.schema.json', 'schemas/private-save.schema.json', 'src/schema.mjs', 'src/runtime.mjs', 'src/adapters.mjs', 'src/inventory.mjs', 'src/collect.mjs', 'src/diagnostics.mjs', 'adapters/catalog.json', 'adapters/support.json', 'skills/load/SKILL.md', 'skills/save/SKILL.md', 'scripts/bootstrap.ps1', 'scripts/bootstrap.sh', 'scripts/copy-desktop-launchers.ps1', 'scripts/verify.ps1', 'scripts/common.ps1', 'scripts/package-check.mjs', 'launchers/cli-proxy-api-start.cmd', 'launchers/cli-proxy-api-start.command')) {
    Test-Check (Test-Path (Join-Path $app $p)) ('exists: ' + $p)
}

# Tokenization gate. The repo must not contain an absolute home path for ANY
# account: that is what pins a "portable" snapshot to one machine. Detect the
# shape (<drive>:<sep>Users<sep><name> or /Users|/home/<name>) rather than a
# specific username, so it also fails for a username this code has never seen.
# The scope is what git would commit (tracked plus untracked-but-not-ignored),
# read from git itself: harness state that tools drop into the checkout and
# ignore (.codexclaw/ via .git/info/exclude, .omo/, .re0/) is never a snapshot.
Write-Step 'Tokenization (no machine-specific home paths)'
$homeShapes = @(
    '[A-Za-z]:(?:\\{1,4}|/{1,2})Users(?:\\{1,4}|/{1,2})[A-Za-z0-9._-]+',
    '/(?:Users|home)/[A-Za-z0-9._-]+'
)
$scanned = 0
$leaks = @()
git -C $app -c core.quotepath=false ls-files -z --cached --others --exclude-standard |
    ForEach-Object { $_ -split [char]0 } |
    Where-Object { $_ -and (Test-Path -LiteralPath (Join-Path $app $_) -PathType Leaf) } |
    ForEach-Object { Get-Item -LiteralPath (Join-Path $app $_) -Force } |
    ForEach-Object {
        $scanned++
        $text = [System.IO.File]::ReadAllText($_.FullName)
        foreach ($shape in $homeShapes) {
            foreach ($m in [regex]::Matches($text, $shape)) {
                # Program Files / shared roots are not per-user paths.
                if ($m.Value -match 'Users(?:\\{1,4}|/{1,2})(Public|Default|All Users)') { continue }
                $leaks += ('{0}: {1}' -f $_.FullName.Substring($app.Length + 1), $m.Value)
            }
        }
    }
Test-Check ($leaks.Count -eq 0) ('no absolute home path in any of ' + $scanned + ' files')
if ($leaks.Count -gt 0) { $leaks | Select-Object -Unique | ForEach-Object { Write-Info $_ } }
# The product is for strangers' machines: no private-network address or local evidence path beyond the baseline, and no value from the owner's own needle file (AGENV_DEID_NEEDLES, set on the owner's machine only).
Write-Step 'Openness (no one person or household in a tracked file)'
$opennessOut = & node (Join-Path $PSScriptRoot 'openness-check.mjs')
$opennessExit = $LASTEXITCODE
Test-Check ($opennessExit -eq 0) 'openness check (shapes against the baseline, then needles when given)'
if ($opennessExit -ne 0) { $opennessOut | ForEach-Object { Write-Info $_ } }
if ($CheckTokenization) {
    Write-Step 'Result (tokenization only)'
    if ($failures.Count -eq 0) { Write-Host ('PASS - ' + $checks + ' checks') -ForegroundColor Green; exit 0 }
    Write-Host ('FAIL - ' + $failures.Count + ' of ' + $checks + ' checks failed:') -ForegroundColor Red
    $failures | ForEach-Object { Write-Host ('  - ' + $_) -ForegroundColor Red }
    exit 1
}

# A person's profile lives in their own data root, never here, so the product
# repository tracks no configs/ or secrets/ path at any depth and no profile key.
Write-Step 'Application and profile boundary'
$tracked = @(git -C $app -c core.quotepath=false ls-files)
$profilePaths = @($tracked | Where-Object { $_ -match '(^|/)(configs|secrets)/' })
Test-Check ($profilePaths.Count -eq 0) 'no configs/ or secrets/ path is tracked'
$profilePaths | ForEach-Object { Write-Info $_ }
$profileKeys = @('npmGlobals', 'env', 'pathEntries', 'git', 'files', 'dirs', 'claudePlugins', 'codexPlugins', 'skillPackages', 'skillLinks', 'vscodeExtensions', 'packageLists', 'cliProxyApi', 'opencodex') | Where-Object { $product.PSObject.Properties[$_] }
Test-Check (@($profileKeys).Count -eq 0) ('the product manifest holds no profile key: ' + ($profileKeys -join ', '))
& node --version
& node (Join-Path $PSScriptRoot 'package-check.mjs') | ForEach-Object { Write-Info $_ }
Test-Check ($LASTEXITCODE -eq 0) 'the package payload equals packaging/allowlist.json and carries no private data'

Write-Step 'Product manifest'
# Everything the product registers is named with its prefix, so one query lists all of it.
$tasks = @($product.tasks.PSObject.Properties.Value | Where-Object { $_.PSObject.Properties['taskName'] })
$badNames = @($tasks | Where-Object { $_.taskName -notlike ($product.taskPrefix + '*') -or $_.taskPath -ne '\' } | ForEach-Object { $_.taskName })
Test-Check ($product.taskPrefix -eq 'agenv-' -and $tasks.Count -gt 0 -and $badNames.Count -eq 0) ('every product task is \' + $product.taskPrefix + '*: ' + (($tasks | ForEach-Object taskName) -join ', '))
Test-Check ($cpaService.trigger -eq 'logon') 'cli-proxy-api task uses a logon trigger'
Test-Check ($cpaService.launcher -notmatch 'CLIProxyAPI_|\{CLI_PROXY_API_HOME\}') 'scheduled launcher location is independent of release'
Test-Check ($cpaService.hidden -eq $true) 'cli-proxy-api task is hidden'
Test-Check ($cpaService.restartCount -eq 999 -and $cpaService.restartInterval -eq 'PT1M') 'cli-proxy-api task keeps restart 999/PT1M'
Test-Check ($cpaService.runOnBattery -eq $true -and $cpaService.executionTimeLimit -eq 'PT0S') 'cli-proxy-api task runs on battery without a time limit'
$launchers = @($product.desktopLaunchers)
$missing = @($launchers | ForEach-Object { $_.windows, $_.posix } | Where-Object { -not (Test-Path (Join-Path $app $_)) })
Test-Check ($missing.Count -eq 0) 'every declared desktop launcher exists'
if ($missing.Count -gt 0) { $missing | ForEach-Object { Write-Info $_ } }
$starter = $launchers | Where-Object { $_.windows -eq 'launchers/cli-proxy-api-start.cmd' -and $_.posix -eq 'launchers/cli-proxy-api-start.command' } | Select-Object -First 1
Test-Check ($null -ne $starter) 'cli-proxy-api desktop launchers are declared'
$windowsStarter = Get-Content (Join-Path $app 'launchers/cli-proxy-api-start.cmd') -Raw -Encoding UTF8
$posixStarter = Get-Content (Join-Path $app 'launchers/cli-proxy-api-start.command') -Raw -Encoding UTF8
Test-Check ($windowsStarter -match '(?im)^\s*title\s+cli-proxy-api-start\b' -and $windowsStarter -match ('(?i)schtasks\s+/Run\s+/TN\s+"\\' + [regex]::Escape($cpaService.taskName) + '"') -and $posixStarter -match 'CLI_PROXY_API_HOME') 'cli-proxy-api desktop launchers start the product task and keep the platform startup contract'
$layoutRoots = @(@($product.profileLayout.files) + @($product.profileLayout.dirs) | Where-Object { $_.repo -notmatch '^(configs|secrets)/' -or $_.repo -match '\.\.' })
Test-Check ($layoutRoots.Count -eq 0) 'every profile layout entry stays under configs/ or secrets/ of the data root'

Write-Step 'Regressions'
if ($IsWindows) {
    & (Join-Path $PSHOME 'pwsh.exe') -NoProfile -NonInteractive -File (Join-Path $PSScriptRoot 'engine-installations.test.ps1')
    Test-Check ($LASTEXITCODE -eq 0) 'game engine and launcher inventory distinguishes missing, duplicate and inconsistent installations'
}
& node --test (Join-Path $app 'scripts/link-skills.test.mjs') (Join-Path $app 'scripts/skill-twins.test.mjs') (Join-Path $app 'scripts/support-table.test.mjs') (Join-Path $app 'scripts/skill-meta.test.mjs') (Join-Path $app 'scripts/package-check.test.mjs') @(Get-ChildItem -LiteralPath (Join-Path $app 'test') -Filter '*.test.mjs' | Where-Object Name -ne 'qa.test.mjs' | Sort-Object Name | ForEach-Object FullName)
Test-Check ($LASTEXITCODE -eq 0) 'source-link identity, skill twins, the support registry, the package boundary and every engine suite under test/ (needs npm ci)'
& (Join-Path $PSHOME $(if ($IsWindows) { 'pwsh.exe' } else { 'pwsh' })) -NoProfile -File (Join-Path $PSScriptRoot 'omo-shims.test.ps1')
Test-Check ($LASTEXITCODE -eq 0) 'omo shim repair, cache relinking, and idempotence regressions'
& (Join-Path $PSHOME $(if ($IsWindows) { 'pwsh.exe' } else { 'pwsh' })) -NoProfile -File (Join-Path $PSScriptRoot 'restart-guard.test.ps1')
Test-Check ($LASTEXITCODE -eq 0) 'the Windows Update restart guard fails every planted unguarded state and passes the guarded one'
& (Join-Path $PSHOME $(if ($IsWindows) { 'pwsh.exe' } else { 'pwsh' })) -NoProfile -File (Join-Path $PSScriptRoot 'browser-priority.test.ps1')
Test-Check ($LASTEXITCODE -eq 0) 'the automation browser priority fails every planted unset or raised state and passes the set one'
& (Join-Path $PSHOME $(if ($IsWindows) { 'pwsh.exe' } else { 'pwsh' })) -NoProfile -File (Join-Path $PSScriptRoot 'codex-app-auth-check.test.ps1')
Test-Check ($LASTEXITCODE -eq 0) 'the codex app authorization check tells a refusal from a pass and from an unanswered call on injected responses'
& node (Join-Path $PSScriptRoot 'support-table.mjs') | ForEach-Object { Write-Info $_ }
Test-Check ($LASTEXITCODE -eq 0) 'every supported program names a profile layout entry and the generated tables match support.json'

$trackedRuntime = @(& git -C $app ls-files --cached --others --exclude-standard -- manifest.json scripts README.md skills AGENTS.md CLAUDE.md docs support.json launchers)
$retiredCpaVersion = '7.2.' + '144'
$staleCpa = @($trackedRuntime | Where-Object { Select-String -LiteralPath (Join-Path $app $_) -SimpleMatch $retiredCpaVersion -Quiet })
Test-Check ($staleCpa.Count -eq 0) 'no retired cli-proxy-api path in tracked runtime/docs'
if ($staleCpa.Count -gt 0) { $staleCpa | ForEach-Object { Write-Info $_ } }

}

if (-not (Test-DataRoot)) {
    Write-Step 'Profile'
    Write-Skip ('no profile named (-DataRoot or ' + $product.dataRootVariable + '); product checks only')
} else {
$manifest = Get-ProfileManifest
$root = Get-DataRoot
Write-Step ('Profile snapshots in ' + $root)
if ($Mode -eq 'Repo') { Test-ProfileSnapshots $manifest $root }
}

if ($Mode -eq 'Live') {
$cliProxyApi = ($manifest.PSObject.Properties['cliProxyApi'])?.Value
$openCodex = ($manifest.PSObject.Properties['opencodex'])?.Value
$gitProfile = ($manifest.PSObject.Properties['git'])?.Value
$toolIds = @(($manifest.PSObject.Properties['tools'])?.Value | Where-Object { $_ } | ForEach-Object { $_.id })
Write-Step 'Snapshot integrity'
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

# signingKeys carries public keys, owner trust and the secret key files (src/signing.mjs); an older
# profile carries one armored secret key export.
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

if ($cliProxyApi) {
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
if ($cliProxyApi) {
# The run hint is printed to a human on whichever platform bootstrapped, so the
# posix form must not carry PowerShell's $env: prefix or a backslash separator.
Test-Check ($cliProxyApi.PSObject.Properties['runPosix'] -and $cliProxyApi.runPosix -notmatch '\$env:|\\') 'cli-proxy-api run hint has a posix form free of windows syntax'
$homeRelease = [regex]::Match($manifest.env.CLI_PROXY_API_HOME, 'CLIProxyAPI_(.+)_windows_amd64$').Groups[1].Value
$cpaPin = @($manifest.tools | Where-Object id -eq 'cli-proxy-api')[0].version
Test-Check ($cpaPin -and $cpaPin -eq $homeRelease) 'cli-proxy-api pin matches the release folder CLI_PROXY_API_HOME names'
# The product task runs the launcher this package ships, copied to the product's own location.
$cpaLauncherRepo = Join-Path $app $cpaService.launcherSource
if (Test-Path $cpaLauncherRepo) {
    $launcherText = Get-Content $cpaLauncherRepo -Raw -Encoding UTF8
    Test-Check ($launcherText -match 'ExpandEnvironmentStrings\("%CLI_PROXY_API_HOME%"\)') 'cli-proxy-api launcher expands CLI_PROXY_API_HOME'
    Test-Check ($launcherText -match 'cli-proxy-api\.exe' -and $launcherText -match 'config\.yaml' -and $launcherText -match ', 0, True') 'cli-proxy-api launcher runs hidden and waits for exit'
} else { Test-Check $false ('cli-proxy-api service launcher present: ' + $cpaService.launcherSource) }
}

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

if ($Mode -eq 'Live') {
    Write-Step 'Live omo command shims'
    . (Join-Path $PSScriptRoot 'omo-shims.ps1')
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
    if ($IsWindows) {
        if ($toolIds -contains 'lazycodex') {
        $taskOk = $true
        try { & (Join-Path $PSScriptRoot 'repair-omo-shim-task.ps1') -Check | ForEach-Object { Write-Info $_ } } catch { $taskOk = $false; Write-Info $_.Exception.Message }
        Test-Check $taskOk 'the hidden omo shim repair task runs the installed runner at logon and hourly at minute 0; repair: scripts/repair-omo-shim-task.ps1'
        }
        $linkOk = $true
        try { & (Join-Path $PSScriptRoot 'repair-skill-links-task.ps1') -Check | ForEach-Object { Write-Info $_ } } catch { $linkOk = $false; Write-Info $_.Exception.Message }
        Test-Check $linkOk 'the hidden skill link task junctions checkout skills into every agent home at logon and hourly at minute 0; repair: scripts/repair-skill-links-task.ps1'
        $runnerOk = $true
        try { & (Join-Path $PSScriptRoot 'repair-runner-skills-task.ps1') -Check | ForEach-Object { Write-Info $_ } } catch { $runnerOk = $false; Write-Info $_.Exception.Message }
        Test-Check $runnerOk 'the hidden runner skill task links the same sources on every runner the profile names, hourly at minute 5; repair: scripts/repair-runner-skills-task.ps1'
        # A registered task proves nothing about its runs: a runner the run never reached, or whose install script failed there, shows
        # only in the task's log, so the check reads the last run against the runners and installs the profile names. The run also
        # installs on this machine, which loads the profile, and logs it as the host local, so this machine's install is read here too.
        & node (Join-Path $PSScriptRoot 'runner-skills.mjs') --log-check (Expand-Token $product.tasks.runnerSkills.log $manifest) --data-root $root 2>&1 | ForEach-Object { Write-Info "$_" }
        Test-Check ($LASTEXITCODE -eq 0) 'the last runner skill run ended within two hours with a PASS line on every runner skillLinks.runners names, for its skill folder and for each skillLinks.runners.install script, and on this machine (local) for each install script; repair: the FAIL or missing line it names, then the agenv-runner-skills task again'
        $ignoredOk = $true
        try { & (Join-Path $PSScriptRoot 'repair-ignored-sync-task.ps1') -Check | ForEach-Object { Write-Info $_ } } catch { $ignoredOk = $false; Write-Info $_.Exception.Message }
        Test-Check $ignoredOk 'the hidden ignored file sync task collects the profile ignoredSync files and sends them to its runners, hourly at minute 10; repair: scripts/repair-ignored-sync-task.ps1'
        $quotaOk = $true
        try { & (Join-Path $PSScriptRoot 'retire-quota-guard-task.ps1') -Check | ForEach-Object { Write-Info $_ } } catch { $quotaOk = $false; Write-Info $_.Exception.Message }
        Test-Check $quotaOk 'the retired agenv-quota-guard task is gone and machinekit-quota-guard reads the proxy accounts; repair: scripts/retire-quota-guard-task.ps1'
        $pingOk = $true
        try { & (Join-Path $PSScriptRoot 'repair-ping-admin-watch-task.ps1') -Check | ForEach-Object { Write-Info $_ } } catch { $pingOk = $false; Write-Info $_.Exception.Message }
        Test-Check $pingOk 'the hidden ping-admin watch task runs the watcher at startup and logon when the profile names pingAdmin; repair: scripts/repair-ping-admin-watch-task.ps1'
    }
    # The skill link pass without --apply finds the sources as the hourly task does (skillLinks.discover, or the sources a profile
    # still lists) and fails on an alert or on a skill of a source that has no link; its status names the sources checked next.
    $skillStatus = Join-Path ([IO.Path]::GetTempPath()) ('agenv-skill-links-' + [guid]::NewGuid().ToString('N') + '.json')
    & node (Join-Path $PSScriptRoot 'link-skills.mjs') --data-root $root --status $skillStatus 2>&1 | ForEach-Object { Write-Info "$_" }
    Test-Check ($LASTEXITCODE -eq 0) 'every repository skillLinks.discover finds is linked or excluded with a reason, no alert stands (a skill two sources ship, checkouts of one repository with none preferred, a checkout GitHub would not describe, a repository skillLinks.repositories records with no checkout here, an exclusion without a reason) and every skill of every source has its link; repair: the prefer or exclude entry the alert names, or agenv load for a repository to clone, then scripts/link-skills.mjs --data-root <profile> --apply'
    $skillSources = @(if (Test-Path -LiteralPath $skillStatus) { (Get-Content -Raw -LiteralPath $skillStatus | ConvertFrom-Json).linked | ForEach-Object sources })
    Remove-Item -LiteralPath $skillStatus -ErrorAction SilentlyContinue
    if ($skillSources.Count -gt 0) {
        & node (Join-Path $PSScriptRoot 'verify-skill-sources.mjs') @skillSources 2>&1 | ForEach-Object { Write-Info "$_" }
        Test-Check ($LASTEXITCODE -eq 0) 'skill sources sit on a branch and contain every skill of their fetched default branch as it stands there'
    }
    if ($manifest.PSObject.Properties['keepRunning']) {
        & node (Join-Path $PSScriptRoot 'keep-running-check.mjs') --data-root $root 2>&1 | ForEach-Object { Write-Info "$_" }
        Test-Check ($LASTEXITCODE -eq 0) 'every keepRunning program is registered as its hidden agenv- logon task or kept by its named owner, and answers its health command; repair: agenv load'
    }

    Write-Step 'Live Codex plugins'
    $haveCodex = Get-CodexInstalledPlugins
    if ($null -ne $haveCodex) {
        foreach ($id in $manifest.codexPlugins.remote) { Test-Check ($haveCodex -contains $id) ('codex remote plugin installed for this account: ' + $id) }
        $undeclaredRemote = @($haveCodex | Where-Object { $_ -like '*@openai-curated-remote' -and $manifest.codexPlugins.remote -notcontains $_ })
        Test-Check ($undeclaredRemote.Count -eq 0) 'every installed codex remote plugin is declared in codexPlugins.remote'
        $undeclaredRemote | ForEach-Object { Write-Info $_ }
        # The install list above also names an app whose authorization expired at the provider.
        if ($ProbeCodexApps) {
            . (Join-Path $PSScriptRoot 'codex-app-auth-check.ps1')
            $responses = [ordered]@{}
            foreach ($id in $manifest.codexPlugins.remote) { if ($haveCodex -contains $id) { $responses[$id] = Invoke-CodexAppProbe -PluginId $id } }
            foreach ($r in @(Get-CodexAppAuthFindings -Responses $responses)) {
                Test-Check ($r.Status -eq 'pass') ('codex remote app authorization holds: ' + $r.Id + $(if ($r.Guidance) { '; ' + $r.Guidance } else { '' })) -Optional:($r.Status -eq 'unknown')
            }
        } else { Write-Skip 'codex remote app authorization (pass -ProbeCodexApps; it runs a model)' }
    }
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

    Write-Step 'Live skill twins (one entry per skill)'
    & node (Join-Path $PSScriptRoot 'skill-twins.mjs') | ForEach-Object { Write-Info $_ }
    Test-Check ($LASTEXITCODE -eq 0) 'no global skill folder or trusted project link shares a name with a skill an installed plugin ships; repair: delete the global copy, exclude in skillLinks.exclude with its reason a repository whose plugin is installed, or for a checkout developed here uninstall the plugin'

    Write-Step 'Live skill links (none points at a folder that is gone)'
    & node (Join-Path $PSScriptRoot 'broken-skill-links.mjs') | ForEach-Object { Write-Info $_ }
    Test-Check ($LASTEXITCODE -eq 0) 'every link in the skill folders of ~/.agents, ~/.claude and ~/.codex points at a folder that exists; repair: relink it to its checkout or delete the link'

    Write-Step 'Live local marketplaces (no local plugin checkout behind its source release)'
    & node (Join-Path $PSScriptRoot 'local-marketplace-drift.mjs') --home (Get-LocalHome) | ForEach-Object { Write-Info $_ }
    Test-Check ($LASTEXITCODE -eq 0) 'every plugin marketplace that reads a local git checkout is at its source repository''s latest release and a fork among them has an upstream remote; repair: add the upstream remote and pull the checkout to the release'

    if ($IsWindows) {
        Write-Step 'Live Windows Update restart guard (no unattended restart while signed in)'
        . (Join-Path $PSScriptRoot 'restart-guard.ps1')
        $restartState = Get-RestartGuardState
        $restartFindings = @(Get-RestartGuardFindings -State $restartState)
        Test-Check ($restartFindings.Count -eq 0) ('Windows Update cannot restart this machine while a user is signed in; repair: ' + $script:RestartGuardRepair)
        $restartFindings | ForEach-Object { Write-Info $_ }
        $restartPending = @(Get-RestartGuardPending -State $restartState)
        Test-Check ($restartPending.Count -eq 0) ('no reboot is pending; one that is waits for a restart the person times: ' + ($restartPending -join ', ')) -Optional
    }

    if ($IsWindows) {
        Write-Step 'Live automation browser priority (headless shells start below normal)'
        . (Join-Path $PSScriptRoot 'browser-priority.ps1')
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

    Write-Step 'Live tooling'
    if ($IsWindows) {
        # A folder in the temp directory on the user PATH is a test or sandbox run that wrote the
        # real registry; it outlives the folder and can shadow a real install (measured 2026-11-09:
        # nine such entries, one putting an old claude.exe ahead of the upgraded one). The temp
        # folder is the profile's and the registry's, which an overridden TEMP or USERPROFILE cannot move.
        $profileDir = [Environment]::GetFolderPath('UserProfile')
        $envKey = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment')
        $raw = { param($n) [string]$envKey.GetValue($n, '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames) -ireplace '%USERPROFILE%', $profileDir }
        $tempRoots = @(Get-UserTempRoots)
        $tempEntries = @((& $raw 'Path') -split ';' | Where-Object { $_.Trim() } | Where-Object {
            $entry = [IO.Path]::GetFullPath([Environment]::ExpandEnvironmentVariables($_.Trim())).TrimEnd('\') + '\'
            @($tempRoots | Where-Object { $entry.StartsWith($_, [StringComparison]::OrdinalIgnoreCase) }).Count -gt 0
        })
        $envKey.Close()
        Test-Check ($tempEntries.Count -eq 0) ('user PATH holds no temp folder (' + ($tempRoots -join ', ') + '); repair: remove each entry named below from HKCU\Environment Path')
        $tempEntries | ForEach-Object { Write-Info $_ }
    }
    foreach ($command in @{ codex = 'codex'; 'claude-code' = 'claude'; opencodex = 'ocx'; git = 'git' }.GetEnumerator() | Sort-Object Key) {
        if ($toolIds -contains $command.Key) {
            Test-Check ([bool](Get-Command $command.Value -ErrorAction SilentlyContinue)) ('on PATH: ' + $command.Value)
        }
    }
    $nodeRuns = $false
    if (Get-Command node -ErrorAction SilentlyContinue) {
        $nodeVersion = & node --version 2>$null
        $nodeRuns = $LASTEXITCODE -eq 0 -and "$nodeVersion" -match '^v\d+\.\d+\.\d+$'
    }
    Test-Check $nodeRuns 'Node executes from the verification runtime (local MCP prerequisite)'

    Write-Step 'Live npm globals'
    $installed = @{}
    if (Get-Command npm -ErrorAction SilentlyContinue) {
        $deps = (npm ls -g --depth=0 --json 2>$null | ConvertFrom-Json).dependencies
        if ($deps) { $deps.PSObject.Properties | ForEach-Object { $installed[$_.Name] = $_.Value.version } }
    }
    foreach ($pkg in $manifest.npmGlobals) {
        $name = $pkg.Substring(0, $pkg.LastIndexOf('@'))
        $want = $pkg.Substring($pkg.LastIndexOf('@') + 1)
        Test-Check ($installed.ContainsKey($name) -and $installed[$name] -eq $want) ('npm -g version: ' + $name + '@' + $want)
    }
    # OpenCodex reads an unmarked route as a foreign gateway and never verifies Windows Start at Login,
    # so the reboot path it reports as at risk is checked here (scripts/opencodex-startup.ps1).
    if ($openCodex) {
        Write-Step 'Live opencodex reboot path'
        . (Join-Path $PSScriptRoot 'opencodex-startup.ps1')
        $ocxConfig = Get-OpenCodexConfigPath
        if (Test-Path -LiteralPath $ocxConfig) {
            $ocxText = [IO.File]::ReadAllText($ocxConfig)
            Test-Check ((Restore-OpenCodexRouteMarker -Text $ocxText -Port $openCodex.port) -ceq $ocxText) 'Codex route to opencodex carries its marker, so ocx credits its reboot protection; repair: maintain.ps1 -Scope OpenCodex -Mode Apply'
        }
        if ($IsWindows -and $openCodex.desktopOwnsRuntime) {
            $ocxLogin = Get-OpenCodexDesktopLogin -Executable $openCodex.desktopExecutable
            Test-Check ($ocxLogin.Registered -and $ocxLogin.TargetExists -and $ocxLogin.Enabled) 'OpenCodex Desktop starts at login and runs the proxy after a reboot; repair: Start at Login in the OpenCodex menu'
        }
    }
    # A second install of one tool drifts unseen: the command resolves to one copy while updates land in the other.
    if ($installed.Count) {
        $desktopOcx = if ($IsWindows) { Join-Path $env:ProgramFiles 'OpenCodex\ocx.exe' }
        if ($openCodex -and $openCodex.desktopOwnsRuntime -and $installed.ContainsKey($openCodex.package) -and $desktopOcx -and (Test-Path -LiteralPath $desktopOcx)) {
            $desktopVersion = ((& $desktopOcx --version) -split ' ')[-1]
            Test-Check ($installed[$openCodex.package] -eq $desktopVersion) ('opencodex npm copy matches the desktop runtime ' + $desktopVersion + '; repair: maintain.ps1 -Scope Npm -Mode Apply')
        }
        $shadowed = @(Get-ShadowedNpmCommands -Names @($installed.Keys) -UpdatedDirs @(Get-UpdatedInstallDirs $manifest))
        Test-Check ($shadowed.Count -eq 0) 'every command a global npm package declares runs that npm copy, or an install the same update keeps current; repair: keep one copy'
        $shadowed | ForEach-Object { Write-Info ('shadowed: ' + $_.Command + ' (' + $_.Package + ') runs ' + $_.Runs) }
        $modules = Join-Path (& npm prefix -g) 'node_modules'
        $retired = @(Get-ChildItem -LiteralPath $modules -Directory -Force -Filter '.*-*') + @(Get-ChildItem -LiteralPath $modules -Directory -Filter '@*' | ForEach-Object { Get-ChildItem -LiteralPath $_.FullName -Directory -Force -Filter '.*-*' })
        Test-Check ($retired.Count -eq 0) 'no retired npm folder holding a stopped update; repair: maintain.ps1 -Scope Npm -Mode Apply'
        $retired | ForEach-Object { Write-Info ('retired: ' + $_.FullName) }
        # Two packages can publish one command name; uninstalling either deletes the shared shim
        # (2026-11-22: removing pyright deleted pyright-langserver, which basedpyright also ships).
        $binDir = if ($IsWindows) { & npm prefix -g } else { Join-Path (& npm prefix -g) 'bin' }
        $missingBins = @(foreach ($name in $installed.Keys) {
            $pkgJson = Join-Path $modules (Join-Path $name 'package.json')
            if (-not (Test-Path -LiteralPath $pkgJson)) { continue }
            $bin = (Get-Content -LiteralPath $pkgJson -Raw | ConvertFrom-Json).bin
            $cmds = if ($bin -is [string]) { @(($name -split '/')[-1]) } elseif ($bin) { @($bin.PSObject.Properties.Name) } else { @() }
            foreach ($cmd in $cmds) { if (-not (Test-Path -LiteralPath (Join-Path $binDir $cmd))) { "$name -> $cmd" } }
        })
        Test-Check ($missingBins.Count -eq 0) 'every command a global npm package declares has its shim; repair: npm install -g <package> again'
        $missingBins | ForEach-Object { Write-Info ('missing: ' + $_) }
    }

    Write-Step 'Live VS Code extensions'
    if (Get-Command code -ErrorAction SilentlyContinue) {
        $haveExtensions = @(& code --list-extensions 2>$null | ForEach-Object { $_.ToLowerInvariant() })
        $missingExtensions = @($manifest.vscodeExtensions | Where-Object { $haveExtensions -notcontains $_ })
        $unlistedExtensions = @($haveExtensions | Where-Object { $manifest.vscodeExtensions -notcontains $_ })
        Test-Check ($missingExtensions.Count -eq 0) ('every listed VS Code extension is installed (' + @($manifest.vscodeExtensions).Count + ')')
        $missingExtensions | ForEach-Object { Write-Info ('missing: ' + $_) }
        Test-Check ($unlistedExtensions.Count -eq 0) 'every installed VS Code extension is listed in vscodeExtensions; repair: agenv save'
        $unlistedExtensions | ForEach-Object { Write-Info ('unlisted: ' + $_) }
    } else { Write-Skip 'VS Code extensions (VS Code not installed)' }

    if (Test-Path -LiteralPath $lspClient -PathType Leaf) {
    Write-Step 'Live language servers (post-edit hook roundtrip)'
    # Every configured language must turn a known error into a blocking diagnostic through the same
    # hook Codex runs after an edit, and a file without an extension must stay silent. A server that
    # is missing, hangs in initialize, ships without its LSP, or reports only a first empty publish
    # still reads as installed in lsp status; only the roundtrip tells them apart.
    $lspHook = Get-ChildItem -LiteralPath (Expand-Token '{HOME}/.codex/plugins/cache/sisyphuslabs/omo' $manifest) -Directory -ErrorAction SilentlyContinue |
        Sort-Object LastWriteTime -Descending |
        ForEach-Object { Join-Path $_.FullName 'components/lsp/dist/cli.js' } |
        Where-Object { Test-Path $_ } |
        Select-Object -First 1
    if (-not $lspHook) {
        Test-Check $false 'omo post-edit LSP hook is installed'
    } else {
        $probes = @(
            @{ File = 'probe.ts'; Source = 'typescript'; Text = "const n: number = 'x';`nexport { n };`n" }
            @{ File = 'probe.py'; Source = 'basedpyright'; Text = "x: int = 'x'`n" }
            @{ File = 'main.go'; Source = 'compiler'; Text = "package main`n`nfunc main() {`n`tvar n int = `"three`"`n`t_ = n`n}`n" }
            @{ File = 'Dockerfile'; Source = 'dockerfile-utils'; Text = "FROMM ubuntu:24.04`n" }
            @{ File = 'probe.astro'; Source = 'ts'; Text = "---`nconst count: number = 'three';`n---`n<p>{count}</p>`n" }
            @{ File = 'probe.toml'; Source = 'Even Better TOML'; Text = "name = `n" }
            @{ File = 'probe.ps1'; Source = 'PowerShell'; Text = "function Test-Probe {`n    Write-Output 'x'`n" }
            @{ File = 'probe.sh'; Source = 'shellcheck'; Text = "if [ 1 ]; then`n  echo x`n" }
            @{ File = 'probe.yaml'; Source = 'YAML'; Text = "a: [1, 2`n" }
            @{ File = 'probe.json'; Source = 'biome'; Text = "{ `"a`": 1,, }`n" }
            @{ File = '.gitignore'; Source = $null; Text = "node_modules/`n" }
        )
        # One fixed workspace: the daemon keeps each server running in its root for minutes, so a
        # fresh directory per run stays locked past the run and piles up, while this one is reused warm.
        $probeDir = Join-Path ([IO.Path]::GetTempPath()) 'agenv-lsp-probe'
        $probeSession = 'agenv-lsp-probe-' + [guid]::NewGuid().ToString('N')
        New-Item -ItemType Directory -Force -Path $probeDir | Out-Null
        [IO.File]::WriteAllText((Join-Path $probeDir 'go.mod'), "module probe`n`ngo 1.22`n")
        foreach ($p in $probes) { [IO.File]::WriteAllText((Join-Path $probeDir $p.File), $p.Text) }
        $blocks = @{}
        $runHook = {
            param([object[]]$Batch)
            $patch = "*** Begin Patch`n" + (($Batch | ForEach-Object { '*** Update File: ' + (Join-Path $probeDir $_.File) + "`n@@`n+probe`n" }) -join '') + "*** End Patch`n"
            $payload = @{ session_id = $probeSession; hook_event_name = 'PostToolUse'; tool_name = 'apply_patch'; tool_input = @{ command = $patch }; tool_response = 'Success.' } | ConvertTo-Json -Depth 4 -Compress
            Push-Location -LiteralPath $probeDir
            try { $raw = ($payload | & node $lspHook hook post-tool-use) -join "`n" } finally { Pop-Location }
            if ([string]::IsNullOrWhiteSpace($raw)) { return }
            $reason = ($raw | ConvertFrom-Json).reason
            foreach ($m in [regex]::Matches($reason, '(?s)LSP diagnostics after editing (?<path>[^\r\n]+?):\r?\n\r?\n(?<body>.*?)(?=\r?\n\r?\nLSP diagnostics after editing |\z)')) {
                $blocks[[IO.Path]::GetFileName($m.Groups['path'].Value)] = $m.Groups['body'].Value
            }
        }
        $reports = { param($p) $blocks[$p.File] -match ('error\[' + [regex]::Escape($p.Source) + '\]') }
        & $runHook $probes
        # A server still indexing its workspace can miss the freshness window once, so only a probe
        # that fails a second call counts.
        $retry = @($probes | Where-Object { $_.Source -and -not (& $reports $_) })
        if ($retry.Count -gt 0) { & $runHook $retry }
        foreach ($p in $probes) {
            if ($p.Source) {
                $ok = & $reports $p
                Test-Check $ok ('lsp: ' + $p.File + ' reports its error through ' + $p.Source)
                if (-not $ok) { Write-Info ($blocks[$p.File] ?? 'no diagnostics returned') }
            } else {
                Test-Check (-not $blocks.ContainsKey($p.File)) ('lsp: ' + $p.File + ' without an extension stays silent')
                if ($blocks.ContainsKey($p.File)) { Write-Info $blocks[$p.File] }
            }
        }
        Remove-Item -LiteralPath (Join-Path $HOME ('.codex/codex-lsp/sessions/' + $probeSession + '.json')) -Force -ErrorAction SilentlyContinue
    }

    }

    if ($IsWindows) {
    # A task that starts a console program opens its console in the default terminal, and Windows
    # Terminal shows it as an empty window whatever -WindowStyle says. Measured 2026-10-04: four
    # user tasks put windows on screen at logon and on their schedules; conhost.exe --headless or
    # wscript.exe start the same command with no window.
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

    $healthChecks = @()
    if ($cliProxyApi) {
    Write-Step 'Live cli-proxy-api service'
    $expectedCpaHome = Get-CliProxyHome $manifest
    # The live file is checked on its own: cli-proxy-api hot-reloads it, so a bad
    # cap takes effect before any snapshot or parity check sees it.
    $liveCpaConfig = Join-Path $expectedCpaHome 'config.yaml'
    if (Test-Path $liveCpaConfig) {
        $liveCapViolations = @(Get-CpaOutputCapViolations (Get-Content $liveCpaConfig -Raw -Encoding UTF8))
        Test-Check ($liveCapViolations.Count -eq 0) 'live cli-proxy-api payload override raises, never lowers, the output cap'
        $liveCapViolations | ForEach-Object { Write-Info $_ }
    } else { Test-Check $false ('live cli-proxy-api config present: ' + $liveCpaConfig) }
    # What answers on the port now is the HTTP check below; this is what the next sign-in starts.
    $cpaState = try { Invoke-CpaService 'state' $manifest } catch { [pscustomobject]@{ owner = 'unread'; problems = @($_.Exception.Message) } }
    if ($cpaState.owner -in 'adapter', 'unread') {
        Test-Check ($cpaState.problems.Count -eq 0) 'the cli-proxy-api adapter entry starts its selected version at the next sign-in; repair: scripts/repair-service.ps1'
        $cpaState.problems | ForEach-Object { Write-Info $_ }
    } elseif ($IsWindows) {
    $userCpaHome = [Environment]::GetEnvironmentVariable('CLI_PROXY_API_HOME', 'User')
    $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
    Test-Check ($userCpaHome -eq $expectedCpaHome) 'user CLI_PROXY_API_HOME matches manifest'
    Test-Check (@($userPath -split ';' | Where-Object { $_.TrimEnd('\', '/') -eq $expectedCpaHome }).Count -gt 0) 'user PATH contains canonical CLI_PROXY_API_HOME'
    Test-Check (Test-Path (Join-Path $expectedCpaHome 'cli-proxy-api.exe')) 'cli-proxy-api executable exists at manifest home'
    try {
        $task = Get-RegisteredTask $cpaService.taskName $cpaService.taskPath
        if (-not $task) { throw 'it is not registered' }
        Test-Check (Test-TaskEnabled $task) 'cli-proxy-api task and its trigger are switched on'
        $expectedLauncher = Expand-Token $cpaService.launcher $manifest
        $action = @($task.Actions)[0]
        Test-Check ($action.Execute -match '(?i)[\\/]wscript\.exe$') 'cli-proxy-api task executes wscript.exe'
        Test-Check ($action.Arguments -eq ('/b /nologo "' + $expectedLauncher + '"')) 'cli-proxy-api task points at manifest launcher'
        Test-Check (@($task.Triggers | Where-Object { $_.CimClass.CimClassName -eq 'MSFT_TaskLogonTrigger' }).Count -gt 0) 'cli-proxy-api task has logon trigger'
        Test-Check ($task.Settings.Hidden -eq $cpaService.hidden) 'cli-proxy-api live task is hidden'
        Test-Check ($task.Settings.RestartCount -eq $cpaService.restartCount -and $task.Settings.RestartInterval -eq $cpaService.restartInterval) 'cli-proxy-api live task keeps restart contract'
        Test-Check (Test-ServicePower $task.Settings $cpaService) 'cli-proxy-api live task keeps power contract'
    } catch { Test-Check $false ('cli-proxy-api scheduled task ' + $cpaService.taskPath + $cpaService.taskName + ': ' + $_.Exception.Message) }
    } else {
        $runtimeHome = $env:CLI_PROXY_API_HOME
        $runtimePath = $env:PATH
        Test-Check ($runtimeHome -eq $expectedCpaHome) 'CLI_PROXY_API_HOME matches manifest'
        Test-Check (@($runtimePath -split ':' | Where-Object { $_.TrimEnd('/', '\') -eq $expectedCpaHome }).Count -gt 0) 'PATH contains canonical CLI_PROXY_API_HOME'
        Test-Check (Test-Path (Join-Path $expectedCpaHome 'cli-proxy-api')) 'cli-proxy-api executable exists at manifest home'
    }
    $healthChecks += @{ Name = 'cli-proxy-api'; Uri = 'http://' + $cliProxyApi.listen + '/v1/models' }
    }
    if ($openCodex) {
        $healthChecks += @{ Name = 'opencodex'; Uri = 'http://127.0.0.1:' + $openCodex.port + '/v1/models' }
    }
    foreach ($health in $healthChecks) {
        try {
            $response = Invoke-WebRequest -Uri $health.Uri -Method Get -TimeoutSec 5 -SkipHttpErrorCheck
            Test-Check ([int]$response.StatusCode -in @(200, 401)) ($health.Name + ' health endpoint responds')
        } catch { Test-Check $false ($health.Name + ' health endpoint responds') }
    }
}

Write-Step 'Result'
if ($failures.Count -eq 0) {
    Write-Host ('PASS - ' + $checks + ' checks') -ForegroundColor Green
    exit 0
}
Write-Host ('FAIL - ' + $failures.Count + ' of ' + $checks + ' checks failed:') -ForegroundColor Red
$failures | ForEach-Object { Write-Host ('  - ' + $_) -ForegroundColor Red }
exit 1
