# Read-only Windows inventory. Run pwsh -NoProfile -File scripts/engine-installations.ps1.
# Report registration and file agreement, not activation, license or ability to build.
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

function Get-EngineInventory {
    param([hashtable]$Roots, [array]$Registrations, [scriptblock]$ReadVersion = {
        param($File)
        $info = (Get-Item -LiteralPath $File).VersionInfo
        if ($info.OriginalFilename -eq 'blender.exe' -or (Split-Path -Leaf $File) -eq 'blender.exe') {
            if ($info.FileMajorPart -gt 0) { return "$($info.FileMajorPart).$($info.FileMinorPart).$($info.FileBuildPart)" }
        }
        $info.ProductVersion ?? $info.FileVersion
    })
    $ErrorActionPreference = 'Stop'
    $tools = [ordered]@{
        EpicLauncher = @('^Epic Games Launcher$', 'EpicGamesLauncher.exe', 'Install Epic Games Launcher from Epic.')
        Unreal = @('^Unreal Engine(?: \d[\w.]*)?$', 'Engine/Binaries/Win64/UnrealEditor.exe', 'Use the Unreal Engine library in Epic Games Launcher. Confirm its proposed folder.')
        UnityHub = @('^Unity Hub(?: \d[\w.]*)?$', 'Unity Hub.exe', 'Install Unity Hub from Unity.')
        Unity = @('^Unity(?: Editor)?(?: \d[\w.]*)?$', 'Editor/Unity.exe', 'Select the required editor version in Unity Hub.')
        Blender = @('^Blender(?: \d[\w.]*)?$', 'blender.exe', 'Use the Blender Foundation Windows installer.')
    }
    $epic = Join-Path $Roots.Data 'Epic'
    $userParent = Join-Path $Roots.Home 'Epic Games'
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
    foreach ($tool in $tools.Keys) {
        $pattern, $relative, $install = $tools[$tool]
        $paths = @{}
        $issues = [Collections.Generic.List[string]]::new()
        $records = [Collections.Generic.List[object]]::new()
        function Add-EngineRoot($Root, $Source, $Version, $Exe) {
            if (!$Root -or ![IO.Path]::IsPathFullyQualified($Root) -or $Root -match '^\\\\') {
                $issues.Add("Unresolved path in $Source")
                return
            }
            $path = [IO.Path]::GetFullPath((Join-Path $Root ($Exe ?? $relative)))
            if (!$paths.ContainsKey($path)) { $paths[$path] = @() }
            if ($Source) { $paths[$path] += @{ source = $Source; version = $Version } }
        }
        try {
            foreach ($base in $Roots.Programs) {
                switch ($tool) {
                    EpicLauncher {
                        foreach ($arch in 'Win64','Win32') { Add-EngineRoot "$base/Epic Games/Launcher/Portal/Binaries/$arch" }
                    }
                    UnityHub { Add-EngineRoot "$base/Unity Hub" }
                    Unity {
                        $hub = "$base/Unity/Hub/Editor"
                        if (Test-Path -LiteralPath $hub) {
                            Get-ChildItem -LiteralPath $hub -Directory | ForEach-Object { Add-EngineRoot $_.FullName }
                        }
                        if (Test-Path -LiteralPath $base) {
                            Get-ChildItem -LiteralPath $base -Directory -Filter 'Unity*' |
                                Where-Object Name -Match '^Unity(?: \d.*)?$' | ForEach-Object { Add-EngineRoot $_.FullName }
                        }
                    }
                    Blender {
                        $dir = "$base/Blender Foundation"
                        if (Test-Path -LiteralPath $dir) {
                            Get-ChildItem -LiteralPath $dir -Directory -Filter 'Blender*' | ForEach-Object { Add-EngineRoot $_.FullName }
                        }
                    }
                }
            }
            if ($tool -eq 'EpicLauncher') { Add-EngineRoot "$($Roots.Local)/Epic Games/Launcher" }
            if ($tool -eq 'Unreal') {
                if ($settingsState -eq 'unreadable') { $issues.Add('Cannot read Epic installation defaults') }
                foreach ($dir in @($proposal,$toolsDir,$userParent) + @($Roots.Programs | ForEach-Object { "$_/Epic Games" })) {
                    if (!$dir) { continue }
                    if (Test-Path -LiteralPath $dir) {
                        Get-ChildItem -LiteralPath $dir -Directory -Filter 'UE_*' | ForEach-Object { Add-EngineRoot $_.FullName }
                    }
                }
                $dat = "$epic/UnrealEngineLauncher/LauncherInstalled.dat"
                $manifests = "$epic/EpicGamesLauncher/Data/Manifests"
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
                                $issues.Add("Incomplete Epic install $($entry.artifactId)")
                                continue
                            }
                            Add-EngineRoot $entry.dir 'installations.jsonl' $Matches[1]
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
                        Add-EngineRoot $item.InstallLocation ($item.ManifestName ?? 'LauncherInstalled.dat') $Matches[1]
                        if ($item.bIsIncompleteInstall) { $issues.Add("Incomplete Epic install $($item.AppName)") }
                    }
                }
            }
        } catch { $issues.Add($_.Exception.Message) }

        $unlocated = @()
        foreach ($row in $Registrations | Where-Object DisplayName -Match $pattern) {
            $msi = $tool -eq 'EpicLauncher' -and $row.WindowsInstaller -eq 1
            $root = ([string]$row.InstallLocation).Trim('"')
            $icon = ([string]$row.DisplayIcon -replace ',\s*-?\d+$','').Trim('"')
            if ($icon -and (Split-Path -Leaf $icon) -eq (Split-Path -Leaf $relative)) {
                $source = if ($msi) { 'MSI' } elseif ($row.Source -eq 'MSIX') { 'MSIX' } else { 'DisplayIcon' }
                Add-EngineRoot (Split-Path $icon) $source $row.DisplayVersion (Split-Path -Leaf $icon)
            }
            if ($root) {
                if ($tool -eq 'EpicLauncher') {
                    # The MSI can register the Epic Games parent rather than the launcher directory.
                    foreach ($suffix in 'Launcher/Portal/Binaries/Win64','Portal/Binaries/Win64','Launcher/Portal/Binaries/Win32','Portal/Binaries/Win32','Launcher') {
                        if (Test-Path -LiteralPath "$root/$suffix/$relative" -PathType Leaf) { $root = "$root/$suffix"; break }
                    }
                }
                if ($tool -eq 'Unity' -and (Split-Path -Leaf $root) -eq 'Editor') { $root = Split-Path $root }
                Add-EngineRoot $root $(if ($msi) { 'MSI' } else { 'InstallLocation' }) $row.DisplayVersion
            } elseif (!$icon -or (Split-Path -Leaf $icon) -ne (Split-Path -Leaf $relative)) {
                $unlocated += $row
            }
        }
        foreach ($path in $paths.Keys | Sort-Object) {
            $claims = $paths[$path]
            $version = $raw = $matchesDefault = $changelist = $null
            try {
                if (!(Test-Path -LiteralPath $path -PathType Leaf)) {
                    if ($claims.Count) { $issues.Add("Registered file missing: $path") }
                    elseif ($tool -eq 'Unreal') { $issues.Add("Engine directory without an editor: $path") }
                    continue
                }
                if (!(Get-Item -LiteralPath $path).Length) { throw 'Empty executable' }
                $raw = & $ReadVersion $path
                if ($tool -eq 'Unreal') {
                    if ($proposal) {
                        $actualParent = [IO.Path]::GetFullPath((Join-Path (Split-Path $path) '../../../..'))
                        $matchesDefault = $actualParent -eq [IO.Path]::TrimEndingDirectorySeparator([IO.Path]::GetFullPath($proposal))
                    }
                    $build = Get-Content -LiteralPath (Join-Path (Split-Path $path) '../../Build/Build.version') -Raw | ConvertFrom-Json
                    $changelist = $build.Changelist
                    $version = "$($build.MajorVersion).$($build.MinorVersion).$($build.PatchVersion)"
                    if ($version -notmatch '^\d+\.\d+\.\d+$' -or $raw -notmatch ('(?:^|Release-)' + [regex]::Escape("$($build.MajorVersion).$($build.MinorVersion)") + '(?:[.-]|$)')) { throw 'Build.version conflicts with editor version' }
                    if ($raw -match '-CL-(\d+)' -and $Matches[1] -ne $build.Changelist) { throw 'Editor changelist mismatch' }
                    if ($raw -match '^(\d+\.\d+\.\d+)' -and $Matches[1] -ne $version) { throw 'Editor patch mismatch' }
                } elseif ($raw -match '^(\d+\.\d+(?:\.\d+)*(?:[abfp]\d+)?)') { $version = $Matches[1] }
                else { throw 'No executable version' }
                foreach ($row in $unlocated) {
                    if ($row.DisplayVersion -eq $version -and $tool -eq 'Unity' -and $path -match ('[\\/](?:Unity )?' + [regex]::Escape($version) + '[\\/]Editor[\\/]Unity\.exe$')) {
                        $claims += @{ source = 'DisplayVersion'; version = $version }
                    }
                }
                if (!$claims.Count) {
                    if ($tool -ne 'Unity') { throw 'No matching registration' }
                    $signature = Get-AuthenticodeSignature -LiteralPath $path
                    if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch '^CN=Unity Technologies(?:[ ,]|$)') { throw 'Unverified standalone Unity editor' }
                }
                foreach ($claim in $claims) {
                    # The launcher MSI has its own package version, independent of the self-updating binary.
                    if ($claim.source -eq 'MSI') { continue }
                    if ($claim.version -and $version -ne $claim.version -and !$version.StartsWith("$($claim.version).")) { throw "Registration version mismatch: $($claim.version)" }
                }
                $verified = $true
            } catch {
                $issues.Add("$path : $($_.Exception.Message)")
                $verified = $false
            }
            $location = if ($path.StartsWith([IO.Path]::GetFullPath($Roots.Home) + [IO.Path]::DirectorySeparatorChar, 'OrdinalIgnoreCase')) { 'per-user' }
                elseif ($Roots.Programs | Where-Object { $path.StartsWith([IO.Path]::GetFullPath($_) + [IO.Path]::DirectorySeparatorChar, 'OrdinalIgnoreCase') }) { 'program-files' }
                else { 'custom' }
            $records.Add([pscustomobject]@{ path = $path; location = $location; version = $version; binaryVersion = $raw
                verified = $verified; registered = $claims.Count -gt 0; registrations = $claims
                matchesDefault = $matchesDefault; changelist = $changelist })
        }
        foreach ($row in $unlocated) {
            if (!$row.DisplayVersion -or $row.DisplayVersion -notin $records.version) { $issues.Add("Unresolved registration: $($row.DisplayName)") }
        }
        $duplicate = @($records | Where-Object version | Group-Object version | Where-Object Count -GT 1).Count -gt 0
        $status = if ($issues.Count) { 'unknown' } elseif ($records.Count) { 'installed' } else { 'not-installed' }
        $action = if ($duplicate) { 'Compare duplicate files with the vendor installation list before changing anything.' }
            elseif ($issues.Count) { 'Inspect registration and file conflicts with the vendor installer.' }
            elseif (!$records.Count) { "If required: $install" }
        [pscustomobject]@{ tool = $tool; status = $status; files = $records.ToArray(); duplicate = $duplicate; issues = $issues.ToArray(); action = $action
            defaults = if ($tool -eq 'Unreal') { @{ settings = $settingsState; defaultInstallDir = $proposal
                toolsInstallDir = $toolsDir; legacyManifest = Test-Path -LiteralPath $dat } } }
    }
}

if ($MyInvocation.InvocationName -ne '.') {
    $ErrorActionPreference = 'Stop'
    if (!$IsWindows) { throw 'Windows registration inventory requires Windows.' }
    $roots = @{ Programs = @($env:ProgramFiles, ${env:ProgramFiles(x86)} | Where-Object { $_ } | Sort-Object -Unique)
        Home = [Environment]::GetFolderPath('UserProfile'); Local = [Environment]::GetFolderPath('LocalApplicationData')
        Data = [Environment]::GetFolderPath('CommonApplicationData') }
    $report = @(Get-EngineInventory -Roots $roots -Registrations @(Get-EngineRegistrations))
    $report | ConvertTo-Json -Depth 7
    if ($report.status -contains 'unknown' -or $report.duplicate -contains $true) { exit 1 }
}
