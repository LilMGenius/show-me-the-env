# Where Windows, Epic, Unity and Blender record or keep an installation. A record is @{ Root; Source; Version }, a folder one
# without a source, and @{ Issue } a record that says the installation is not complete.

function Get-EngineRegistrations {
    foreach ($package in Get-AppxPackage -Name UnityTechnologies.UnityHub) {
        $manifest = Get-AppxPackageManifest -Package $package.PackageFullName
        $app = @($manifest.Package.Applications.Application | Where-Object Executable -Match '(^|[\\/])Unity Hub\.exe$')
        if ($package.Status -ne 'Ok' -or $app.Count -ne 1) {
            @{ DisplayName = 'Unity Hub'; Source = 'MSIX' }
            continue
        }
        @{ DisplayName = 'Unity Hub'; Source = 'MSIX'; DisplayVersion = ([version]$package.Version).ToString(3)
            DisplayIcon = Join-Path $package.InstallLocation $app[0].Executable }
    }
    foreach ($base in 'HKLM:\Software','HKLM:\Software\WOW6432Node','HKCU:\Software') {
        $key = "$base\Microsoft\Windows\CurrentVersion\Uninstall"
        if (Test-Path -LiteralPath $key) {
            Get-ChildItem -LiteralPath $key | ForEach-Object {
                if ($_.GetValue('DisplayName') -match '^(Epic Games Launcher|Unreal Engine|Unity|Blender)') {
                    Get-ItemProperty -LiteralPath $_.PSPath |
                        Select-Object DisplayName,DisplayVersion,InstallLocation,DisplayIcon,WindowsInstaller
                }
            }
        }
        $key = "$base\EpicGames\Unreal Engine"
        if (Test-Path -LiteralPath $key) {
            foreach ($item in Get-ChildItem -LiteralPath $key) {
                $root = $item.GetValue('InstalledDirectory')
                if ($root) { @{ DisplayName = 'Unreal Engine'; InstallLocation = $root; DisplayVersion = $item.PSChildName } }
            }
        }
    }
    $key = 'HKCU:\Software\Epic Games\Unreal Engine\Builds'
    if (Test-Path -LiteralPath $key) {
        $builds = Get-Item -LiteralPath $key
        foreach ($id in $builds.GetValueNames()) {
            @{ DisplayName = 'Unreal Engine'; InstallLocation = $builds.GetValue($id) }
        }
    }
}

function Get-EpicSettings($Roots) {
    $settingsFile = Join-Path $Roots.Local 'com.epicgames.eglv2/settings/app-settings.json'
    $proposal = $toolsDir = $null
    $settingsState = 'absent'
    try {
        if (Test-Path -LiteralPath $settingsFile) {
            $settings = Get-Content -LiteralPath $settingsFile -Raw | ConvertFrom-Json -AsHashtable
            $proposal = $settings.defaultInstallDir
            $toolsDir = $settings.toolsInstallDir
            foreach ($dir in $proposal,$toolsDir) {
                if ($dir -and (![IO.Path]::IsPathFullyQualified($dir) -or $dir -match '^\\\\')) { throw 'Invalid install folder' }
            }
            $settingsState = 'read'
        }
    } catch {
        $settingsState = 'unreadable'
        $proposal = $toolsDir = $null
    }
    @{ State = $settingsState; DefaultInstallDir = $proposal; ToolsInstallDir = $toolsDir }
}

function Get-EpicManifestFile($Roots) { Join-Path $Roots.Data 'Epic/UnrealEngineLauncher/LauncherInstalled.dat' }

# The folders each vendor installs into by default, whether or not anything registered them.
function Get-EngineFolders([string]$Tool, $Roots, $EpicSettings) {
    foreach ($base in $Roots.Programs) {
        switch ($tool) {
            EpicLauncher {
                foreach ($arch in 'Win64','Win32') { @{ Root = "$base/Epic Games/Launcher/Portal/Binaries/$arch" } }
            }
            UnityHub { @{ Root = "$base/Unity Hub" } }
            Unity {
                $hub = "$base/Unity/Hub/Editor"
                if (Test-Path -LiteralPath $hub) {
                    Get-ChildItem -LiteralPath $hub -Directory | ForEach-Object { @{ Root = $_.FullName } }
                }
                if (Test-Path -LiteralPath $base) {
                    Get-ChildItem -LiteralPath $base -Directory -Filter 'Unity*' |
                        Where-Object Name -Match '^Unity(?: \d.*)?$' | ForEach-Object { @{ Root = $_.FullName } }
                }
            }
            Blender {
                $dir = "$base/Blender Foundation"
                if (Test-Path -LiteralPath $dir) {
                    Get-ChildItem -LiteralPath $dir -Directory -Filter 'Blender*' | ForEach-Object { @{ Root = $_.FullName } }
                }
            }
        }
    }
    if ($tool -eq 'EpicLauncher') { @{ Root = "$($Roots.Local)/Epic Games/Launcher" } }
    if ($tool -eq 'Unreal') {
        foreach ($dir in @($EpicSettings.DefaultInstallDir, $EpicSettings.ToolsInstallDir, (Join-Path $Roots.Home 'Epic Games')) + @($Roots.Programs | ForEach-Object { "$_/Epic Games" })) {
            if (!$dir) { continue }
            if (Test-Path -LiteralPath $dir) {
                Get-ChildItem -LiteralPath $dir -Directory -Filter 'UE_*' | ForEach-Object { @{ Root = $_.FullName } }
            }
        }
    }
}

# What Epic's launchers wrote about each Unreal Engine: the current launcher's journal, then the earlier one's list and manifests.
function Get-UnrealRecords($Roots) {
    $dat = Get-EpicManifestFile $Roots
    $manifests = Join-Path $Roots.Data 'Epic/EpicGamesLauncher/Data/Manifests'
    $items = @()
    $journal = Join-Path $Roots.Local 'com.epicgames.eglv2/installations.jsonl'
    if (Test-Path -LiteralPath $journal) {
        # A download and its later completion share one installation ID.
        $latest = @{}
        foreach ($entry in Get-Content -LiteralPath $journal | ConvertFrom-Json) {
            if ($entry.installationId) { $latest[$entry.installationId] = $entry }
        }
        foreach ($entry in $latest.Values) {
            if ($entry.artifactId -match '^UE_(\d+\.\d+(?:\.\d+)?)$') {
                if ($entry.complete -isnot [bool] -or !$entry.complete) {
                    @{ Issue = "Incomplete Epic install $($entry.artifactId)" }
                    continue
                }
                @{ Root = $entry.dir; Source = 'installations.jsonl'; Version = $Matches[1] }
            }
        }
    }
    if (Test-Path -LiteralPath $dat) {
        $data = Get-Content -LiteralPath $dat -Raw | ConvertFrom-Json
        if ($data.InstallationList -isnot [array]) { throw "Missing InstallationList in $dat" }
        $items += $data.InstallationList
    }
    if (Test-Path -LiteralPath $manifests) {
        foreach ($item in Get-ChildItem -LiteralPath $manifests -File -Filter '*.item') {
            $entry = Get-Content -LiteralPath $item.FullName -Raw | ConvertFrom-Json
            $entry | Add-Member -NotePropertyName ManifestName -NotePropertyValue $item.Name
            $items += $entry
        }
    }
    foreach ($item in $items) {
        if ($item.AppName -match '^UE_(\d+\.\d+(?:\.\d+)?)$') {
            @{ Root = $item.InstallLocation; Source = $item.ManifestName ?? 'LauncherInstalled.dat'; Version = $Matches[1] }
            if ($item.bIsIncompleteInstall) { @{ Issue = "Incomplete Epic install $($item.AppName)" } }
        }
    }
}
