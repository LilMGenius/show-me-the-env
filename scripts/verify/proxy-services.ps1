# cli-proxy-api and opencodex on this machine: what the next sign-in starts, and what answers on their ports now.
. (Join-Path $PSScriptRoot '../cli-proxy-service.ps1')

function Test-ProxyServices($Manifest) {
    $cliProxyApi = ($Manifest.PSObject.Properties['cliProxyApi'])?.Value
    $openCodex = ($Manifest.PSObject.Properties['opencodex'])?.Value
    $healthChecks = @()
    if ($cliProxyApi) {
        Test-CliProxyService $Manifest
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

function Test-CliProxyService($Manifest) {
    $cpaService = (Get-ProductManifest).tasks.cliProxyApi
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
}
