# What this repository owns: its layout, its product manifest, no personal data, and the regression suites.

function Test-RepoLayout([string]$App) {
    Write-Step 'Repo layout'
    foreach ($p in @('AGENTS.md', 'CLAUDE.md', 'README.md', 'manifest.json', 'support.json', 'package.json', 'package-lock.json', 'packaging/allowlist.json', 'schemas/action.schema.json', 'schemas/result.schema.json', 'schemas/profile.schema.json', 'schemas/private-save.schema.json', 'src/schema.mjs', 'src/runtime.mjs', 'src/adapters.mjs', 'src/inventory.mjs', 'src/collect.mjs', 'src/diagnostics.mjs', 'adapters/catalog.json', 'adapters/support.json', 'skills/load/SKILL.md', 'skills/save/SKILL.md', 'scripts/bootstrap.ps1', 'scripts/bootstrap.sh', 'scripts/copy-desktop-launchers.ps1', 'scripts/verify.ps1', 'scripts/common.ps1', 'scripts/package-check.mjs', 'launchers/cli-proxy-api-start.cmd', 'launchers/cli-proxy-api-start.command')) {
        Test-Check (Test-Path (Join-Path $app $p)) ('exists: ' + $p)
    }
}

# Tokenization gate. The repo must not contain an absolute home path for ANY
# account: that is what pins a "portable" snapshot to one machine. Detect the
# shape (<drive>:<sep>Users<sep><name> or /Users|/home/<name>) rather than a
# specific username, so it also fails for a username this code has never seen.
# The scope is what git would commit (tracked plus untracked-but-not-ignored),
# read from git itself: harness state that tools drop into the checkout and
# ignore (.codexclaw/ via .git/info/exclude, .omo/, .re0/) is never a snapshot.
function Test-NoPersonalData([string]$App) {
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
    $opennessOut = & node (Join-Path $PSScriptRoot '../openness-check.mjs')
    $opennessExit = $LASTEXITCODE
    Test-Check ($opennessExit -eq 0) 'openness check (shapes against the baseline, then needles when given)'
    if ($opennessExit -ne 0) { $opennessOut | ForEach-Object { Write-Info $_ } }
}

# A person's profile lives in their own data root, never here, so the product
# repository tracks no configs/ or secrets/ path at any depth and no profile key.
function Test-ProfileBoundary([string]$App, $Product) {
    Write-Step 'Application and profile boundary'
    $tracked = @(git -C $app -c core.quotepath=false ls-files)
    $profilePaths = @($tracked | Where-Object { $_ -match '(^|/)(configs|secrets)/' })
    Test-Check ($profilePaths.Count -eq 0) 'no configs/ or secrets/ path is tracked'
    $profilePaths | ForEach-Object { Write-Info $_ }
    $profileKeys = @('npmGlobals', 'env', 'pathEntries', 'git', 'files', 'dirs', 'claudePlugins', 'codexPlugins', 'skillPackages', 'skillLinks', 'vscodeExtensions', 'packageLists', 'cliProxyApi', 'opencodex') | Where-Object { $product.PSObject.Properties[$_] }
    Test-Check (@($profileKeys).Count -eq 0) ('the product manifest holds no profile key: ' + ($profileKeys -join ', '))
    & node --version
    & node (Join-Path $PSScriptRoot '../package-check.mjs') | ForEach-Object { Write-Info $_ }
    Test-Check ($LASTEXITCODE -eq 0) 'the package payload equals packaging/allowlist.json and carries no private data'
}

function Test-ProductManifest([string]$App, $Product) {
    $cpaService = $Product.tasks.cliProxyApi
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
}

function Test-Regressions([string]$App) {
    Write-Step 'Regressions'
    if ($IsWindows) {
        & (Join-Path $PSHOME 'pwsh.exe') -NoProfile -NonInteractive -File (Join-Path $PSScriptRoot '../engine-installations.test.ps1')
        Test-Check ($LASTEXITCODE -eq 0) 'game engine and launcher inventory distinguishes missing, duplicate and inconsistent installations'
    }
    & node --test (Join-Path $app 'scripts/link-skills.test.mjs') (Join-Path $app 'scripts/skill-twins.test.mjs') (Join-Path $app 'scripts/support-table.test.mjs') (Join-Path $app 'scripts/skill-meta.test.mjs') (Join-Path $app 'scripts/package-check.test.mjs') @(Get-ChildItem -LiteralPath (Join-Path $app 'test') -Filter '*.test.mjs' | Where-Object Name -ne 'qa.test.mjs' | Sort-Object Name | ForEach-Object FullName)
    Test-Check ($LASTEXITCODE -eq 0) 'source-link identity, skill twins, the support registry, the package boundary and every engine suite under test/ (needs npm ci)'
    & (Join-Path $PSHOME $(if ($IsWindows) { 'pwsh.exe' } else { 'pwsh' })) -NoProfile -File (Join-Path $PSScriptRoot '../omo-shims.test.ps1')
    Test-Check ($LASTEXITCODE -eq 0) 'omo shim repair, cache relinking, and idempotence regressions'
    & (Join-Path $PSHOME $(if ($IsWindows) { 'pwsh.exe' } else { 'pwsh' })) -NoProfile -File (Join-Path $PSScriptRoot '../restart-guard.test.ps1')
    Test-Check ($LASTEXITCODE -eq 0) 'the Windows Update restart guard fails every planted unguarded state and passes the guarded one'
    & (Join-Path $PSHOME $(if ($IsWindows) { 'pwsh.exe' } else { 'pwsh' })) -NoProfile -File (Join-Path $PSScriptRoot '../browser-priority.test.ps1')
    Test-Check ($LASTEXITCODE -eq 0) 'the automation browser priority fails every planted unset or raised state and passes the set one'
    & (Join-Path $PSHOME $(if ($IsWindows) { 'pwsh.exe' } else { 'pwsh' })) -NoProfile -File (Join-Path $PSScriptRoot '../codex-app-auth-check.test.ps1')
    Test-Check ($LASTEXITCODE -eq 0) 'the codex app authorization check tells a refusal from a pass and from an unanswered call on injected responses'
    & node (Join-Path $PSScriptRoot '../support-table.mjs') | ForEach-Object { Write-Info $_ }
    Test-Check ($LASTEXITCODE -eq 0) 'every supported program names a profile layout entry and the generated tables match support.json'

    $trackedRuntime = @(& git -C $app ls-files --cached --others --exclude-standard -- manifest.json scripts README.md skills AGENTS.md CLAUDE.md docs support.json launchers)
    $retiredCpaVersion = '7.2.' + '144'
    $staleCpa = @($trackedRuntime | Where-Object { Select-String -LiteralPath (Join-Path $app $_) -SimpleMatch $retiredCpaVersion -Quiet })
    Test-Check ($staleCpa.Count -eq 0) 'no retired cli-proxy-api path in tracked runtime/docs'
    if ($staleCpa.Count -gt 0) { $staleCpa | ForEach-Object { Write-Info $_ } }
}
