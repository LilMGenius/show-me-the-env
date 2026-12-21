# Used by both PowerShell 7 maintenance and the Windows PowerShell handoff.
function Invoke-WingetOperation([ValidateSet('install','upgrade')][string]$Verb, [string]$Id, [string]$Source) {
    $arguments = @($Verb, '--id', $Id, '--exact', '--source', $Source, '--silent',
        '--accept-package-agreements', '--accept-source-agreements', '--disable-interactivity')
    $lines = @(& winget @arguments 2>&1 | ForEach-Object {
        $line = ("$_" -split [char]13)[-1].Trim()
        if ($line) { Write-Host "  $line"; $line }
    })
    $code = $LASTEXITCODE
    $last = if ($lines.Count) { $lines[-1] } else { '' }
    # APPINSTALLER_CLI_ERROR_COMMAND_REQUIRES_ADMIN. User-scope portable upgrades reject elevation.
    $retry = $code -eq -1978335207
    if ($retry) {
        Write-Host "$Id winget $Verb exited $code, requesting administrator rights for --scope machine"
        try {
            # Only data crosses the privilege boundary. Neither PATH nor a user-writable script or log
            # file supplies the elevated command. Refuse option injection and legacy native quoting.
            foreach ($value in @($Id, $Source)) {
                if ($value -notmatch '^[\p{L}\p{N}][\p{L}\p{N} ._+-]*\z') { throw 'Invalid WinGet package ID or source' }
            }
            $request = @{
                sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
                argv = $arguments + @('--scope', 'machine')
            } | ConvertTo-Json -Compress
            $payload = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($request))
            $child = {
                $ErrorActionPreference = 'Stop'
                $env:PSModulePath = "$PSHOME\Modules"
                $request = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('PAYLOAD')) | ConvertFrom-Json
                if ([Security.Principal.WindowsIdentity]::GetCurrent().User.Value -ne $request.sid) { throw 'Elevation changed account' }
                $package = @(Get-AppxPackage -Name Microsoft.DesktopAppInstaller | Where-Object {
                    $_.PackageFamilyName -eq 'Microsoft.DesktopAppInstaller_8wekyb3d8bbwe' -and
                    $_.SignatureKind -in 'Store','System' -and $_.Status -eq 'Ok'
                })
                if ($package.Count -ne 1) { throw 'A trusted App Installer registration is required' }
                $exe = Join-Path $package[0].InstallLocation 'winget.exe'
                $argv = $request.argv
                & $exe @argv
                exit $LASTEXITCODE
            }
            $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($child.ToString().Replace('PAYLOAD', $payload)))
            $system = [Environment]::SystemDirectory
            $shell = Join-Path $system 'WindowsPowerShell\v1.0\powershell.exe'
            $process = Start-Process -FilePath $shell -Verb RunAs -WorkingDirectory $system -WindowStyle Hidden -Wait -PassThru -ErrorAction Stop -ArgumentList @(
                '-NoProfile', '-NonInteractive', '-EncodedCommand', $encoded
            )
            if ($null -eq $process.ExitCode) { throw 'The elevated process returned no exit code' }
            $code = $process.ExitCode
            $last = "winget $Verb --id $Id --exact --source $Source --scope machine exited $code"
        } catch {
            $last = "administrator retry failed: $($_.Exception.Message)"
        }
        Write-Host "$Id $last"
    }
    [pscustomobject]@{ ExitCode = $code; LastLine = $last; Retried = $retry }
}
