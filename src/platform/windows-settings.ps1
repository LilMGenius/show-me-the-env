# The Windows side of a profile's windowsSettings list (src/list-windows-settings.mjs), run by src/platform/windows-settings.mjs
# under Windows PowerShell. -Mode read reads without administrator rights, -Names being the features to look up. -Mode apply
# makes every change -Names lists in one elevated process, so a load shows one administrator prompt for all of them. The WSL
# adapter (adapters/wsl/adapter.mjs) runs wsl-install and wsl-update through it in a process of their own.
# Elevation follows scripts/winget-operation.ps1: the elevated command is passed whole, no user-writable file supplies it, only
# data crosses, and another account's approval is refused. An elevated process gives its starter no output, so it answers
# through a named pipe: per change, why it failed and whether Windows has to restart for it.
param(
    [Parameter(Mandatory)][ValidateSet('read', 'apply')][string]$Mode,
    [Parameter(Mandatory)][string]$Names
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding $false
$list = @($Names -split ',')

function Read-Settings {
    $features = @{}
    $filter = ($list | ForEach-Object { "Name='$_'" }) -join ' OR '
    foreach ($feature in Get-CimInstance -ClassName Win32_OptionalFeature -Filter $filter) { $features[$feature.Name] = [int]$feature.InstallState }
    $control = 'HKLM:\SYSTEM\CurrentControlSet\Control'
    # Win32_EncryptableVolume needs administrator rights; the shell shows the same protection to everyone. A drive it cannot
    # describe leaves null, which the list reports as unreadable.
    $bitlocker = $null
    $drive = (New-Object -ComObject Shell.Application).NameSpace([string]($env:SystemDrive + '\'))
    if ($drive) { $bitlocker = $drive.Self.ExtendedProperty('System.Volume.BitLockerProtection') }
    $pending = Get-Item -LiteralPath 'HKLM:\SOFTWARE\agenv-restart-pending' -ErrorAction SilentlyContinue
    @{
        features = $features
        hypervisor = (Get-CimInstance -ClassName Win32_ComputerSystem).HypervisorPresent
        virtualization = @(Get-CimInstance -ClassName Win32_Processor)[0].VirtualizationFirmwareEnabled
        startOptions = (Get-ItemProperty -LiteralPath $control).SystemStartOptions
        longPaths = (Get-ItemProperty -LiteralPath "$control\FileSystem").LongPathsEnabled
        bitlocker = $bitlocker
        pending = @(if ($pending) { $pending.GetValueNames() })
    } | ConvertTo-Json -Compress
}

function Invoke-Elevated {
    $pipeName = 'agenv-' + [guid]::NewGuid().ToString('N')
    $request = @{ sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value; pipe = $pipeName; names = $list } | ConvertTo-Json -Compress
    $payload = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($request))
    $child = {
        $ErrorActionPreference = 'Stop'
        $ProgressPreference = 'SilentlyContinue'
        $env:PSModulePath = "$PSHOME\Modules"
        [Console]::OutputEncoding = New-Object Text.UTF8Encoding $false
        $request = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('PAYLOAD')) | ConvertFrom-Json
        $pipe = New-Object IO.Pipes.NamedPipeClientStream('.', $request.pipe, [IO.Pipes.PipeDirection]::Out)
        $pipe.Connect(30000)
        $answer = @{}
        try {
            if ([Security.Principal.WindowsIdentity]::GetCurrent().User.Value -ne $request.sid) { throw 'Elevation changed account' }
            $system = [Environment]::SystemDirectory
            foreach ($name in $request.names) {
                $reason = $null
                $restart = $false
                $waits = $name
                try {
                    switch ($name) {
                        'long-paths' {
                            New-ItemProperty -LiteralPath 'HKLM:\SYSTEM\CurrentControlSet\Control\FileSystem' -Name LongPathsEnabled -Value 1 -PropertyType DWord -Force | Out-Null
                        }
                        'hypervisor-at-boot' {
                            $said = & "$system\bcdedit.exe" /set hypervisorlaunchtype auto
                            if ($LASTEXITCODE) { throw "bcdedit exited $LASTEXITCODE. $said" }
                            $restart = $true
                        }
                        { $_ -in 'wsl-install', 'wsl-update' } {
                            $env:WSL_UTF8 = '1'
                            $arguments = @(if ($name -eq 'wsl-install') { '--install', '--no-distribution' } else { '--update' })
                            $said = (& "$system\wsl.exe" @arguments) -join ' ' -replace "`0", ''
                            if ($LASTEXITCODE) { $reason = "wsl.exe exited $LASTEXITCODE. $said" }
                            if ($name -eq 'wsl-install') {
                                # wsl --install turns this feature on itself.
                                $waits = 'VirtualMachinePlatform'
                                $restart = (Get-WindowsOptionalFeature -Online -FeatureName $waits).State -eq 'EnablePending'
                            }
                        }
                        default {
                            $restart = [bool](Enable-WindowsOptionalFeature -Online -FeatureName $name -All -NoRestart -WarningAction SilentlyContinue).RestartNeeded
                        }
                    }
                    if ($restart) {
                        # A volatile key lives in memory only, so Windows drops it when it restarts.
                        $key = [Microsoft.Win32.Registry]::LocalMachine.CreateSubKey('SOFTWARE\agenv-restart-pending', [Microsoft.Win32.RegistryKeyPermissionCheck]::ReadWriteSubTree, [Microsoft.Win32.RegistryOptions]::Volatile)
                        $key.SetValue($waits, 1)
                        $key.Close()
                    }
                } catch { $reason = $_.Exception.Message }
                $answer[$name] = @{ reason = $reason; restart = $restart }
            }
        } catch { $answer = @{ error = $_.Exception.Message } }
        $bytes = [Text.Encoding]::UTF8.GetBytes(($answer | ConvertTo-Json -Compress))
        $pipe.Write($bytes, 0, $bytes.Length)
        $pipe.Dispose()
    }
    $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($child.ToString().Replace('PAYLOAD', $payload)))
    $system = [Environment]::SystemDirectory
    $shell = Join-Path $system 'WindowsPowerShell\v1.0\powershell.exe'
    $pipe = New-Object IO.Pipes.NamedPipeServerStream($pipeName, [IO.Pipes.PipeDirection]::In, 1, [IO.Pipes.PipeTransmissionMode]::Byte, [IO.Pipes.PipeOptions]::Asynchronous)
    $connected = $pipe.WaitForConnectionAsync()
    $process = Start-Process -FilePath $shell -Verb RunAs -WorkingDirectory $system -WindowStyle Hidden -PassThru -ArgumentList @(
        '-NoProfile', '-NonInteractive', '-EncodedCommand', $encoded
    )
    while (-not $connected.Wait(200)) {
        if ($process.HasExited) { throw "The elevated process ended without an answer (exit $($process.ExitCode))" }
    }
    $answer = (New-Object IO.StreamReader($pipe, [Text.Encoding]::UTF8)).ReadToEnd()
    if (-not $answer) { throw 'The elevated process ended before it answered' }
    $answer
}

try {
    if ($Mode -eq 'read') { Read-Settings } else { Invoke-Elevated }
} catch {
    [Console]::Error.WriteLine($_.Exception.Message)
    exit 1
}
