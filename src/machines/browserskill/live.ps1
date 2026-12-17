# A browser can be connected while its page frames are unavailable for control. Test on a disposable loopback page.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$env:Path = "$env:USERPROFILE\.local\bin;$env:Path"
$env:BSK_HOME = Join-Path $env:USERPROFILE '.bsk'
$status = (& bsk status --json) -join [Environment]::NewLine | ConvertFrom-Json
if ($LASTEXITCODE -ne 0 -or -not $status) { throw 'BrowserSkill status could not be read for the page check.' }
$browsers = @($status.browsers | Where-Object { $_ -and $_.browser_name -eq 'chrome' })
if (-not $browsers.Count) {
  Write-Host '@@agenv-bsk page offline'
  exit 0
}

$scope = 'agenv-bsk-live-' + [Guid]::NewGuid().ToString('N')
$listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
$listener.Start()
$server = [PowerShell]::Create()
$null = $server.AddScript({
  param($listener)
  $html = '<!doctype html><title>BrowserSkill probe</title><button id="probe" onclick="this.textContent=''BrowserSkill probe complete''">Start probe</button>'
  $body = [Text.Encoding]::UTF8.GetBytes($html)
  $header = [Text.Encoding]::ASCII.GetBytes("HTTP/1.1 200 OK`r`nContent-Type: text/html; charset=UTF-8`r`nContent-Length: $($body.Length)`r`nConnection: close`r`n`r`n")
  while ($true) {
    try { $client = $listener.AcceptTcpClient() } catch { break }
    try {
      $stream = $client.GetStream()
      $stream.ReadTimeout = 1500
      $stream.WriteTimeout = 1500
      $reader = [IO.StreamReader]::new($stream)
      do { $line = $reader.ReadLine() } while ($line)
      $stream.Write($header, 0, $header.Length)
      $stream.Write($body, 0, $body.Length)
    } catch [IO.IOException] {
      # The browser may preconnect and close before sending an HTTP request.
    } finally { $client.Dispose() }
  }
}).AddArgument($listener)
$job = $server.BeginInvoke()
try {
  $url = 'http://127.0.0.1:' + $listener.LocalEndpoint.Port + '/'
  foreach ($browser in $browsers) {
    $id = [string]$browser.instance_id
    if (-not $id -or $browser.unresponsive -or $browser.version_skew) { throw 'A connected Chrome browser is missing a usable BrowserSkill connection.' }
    try {
      $opened = & bsk open --browser $id --scope $scope --timeout-ms 8000 $url
      if ($LASTEXITCODE -ne 0) { throw 'BrowserSkill could not observe the loopback page in Chrome instance ' + $id + '.' }
      $clicked = & bsk click --scope $scope '#probe'
      if ($LASTEXITCODE -ne 0) { throw 'BrowserSkill could not click the loopback probe in Chrome instance ' + $id + '.' }
      $after = (& bsk snapshot --scope $scope) -join "`n"
      if ($LASTEXITCODE -ne 0 -or $after -notmatch 'BrowserSkill probe complete') { throw 'BrowserSkill could not read back the click in Chrome instance ' + $id + '.' }
    } finally { & bsk close --scope $scope 2>&1 | Out-Null }
  }
  Write-Host ('@@agenv-bsk page ready ' + $browsers.Count)
} catch {
  Write-Host $_.Exception.Message
  exit 1
} finally {
  $listener.Stop()
  try { $null = $server.EndInvoke($job) } finally { $server.Dispose() }
}
