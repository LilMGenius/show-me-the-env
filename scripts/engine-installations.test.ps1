$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'engine-installations.ps1')

function Assert-Check($Condition, $Label) {
    if (!$Condition) { throw "FAIL $Label" }
    Write-Output "PASS $Label"
}

$fixture = [IO.Directory]::CreateTempSubdirectory('engine-inventory-').FullName
try {
    $roots = @{ Programs = @("$fixture/apps"); Home = "$fixture/user-files"; Local = "$fixture/local"; Data = "$fixture/data" }
    $entries = @()
    $metadata = { param($File) Get-Content -LiteralPath $File -Raw }
    function Inspect { Get-EngineInventory -Roots $roots -Registrations $entries -ReadVersion $metadata }
    function Plant($Path, $Value) {
        [IO.Directory]::CreateDirectory((Split-Path $Path)) | Out-Null
        [IO.File]::WriteAllText($Path, $Value)
    }
    function Plant-Unreal($Root) {
        Plant "$Root/Engine/Binaries/Win64/UnrealEditor.exe" '++UE5+Release-5.9-CL-765'
        Plant "$Root/Engine/Build/Build.version" '{"MajorVersion":5,"MinorVersion":9,"PatchVersion":1,"Changelist":765}'
    }

    $empty = Inspect
    Assert-Check (@($empty | Where-Object { $_.status -eq 'not-installed' -and $_.action }).Count -eq 5) 'each missing tool has a next step'
    $machine = "$fixture/apps/Epic Games/UE_5.9"
    $user = "$($roots.Home)/Epic Games/UE_5.9"
    $dat = "$fixture/data/Epic/UnrealEngineLauncher/LauncherInstalled.dat"
    $settings = "$fixture/local/com.epicgames.eglv2/settings/app-settings.json"
    Plant $settings (@{defaultInstallDir = "$($roots.Home)/Epic Games"; toolsInstallDir = $null; unrelated = 'do-not-export'} | ConvertTo-Json)
    $proposal = Inspect | Where-Object tool -eq Unreal
    Assert-Check ($proposal.status -eq 'not-installed' -and $proposal.defaults.settings -eq 'read' -and ($proposal | ConvertTo-Json -Depth 5) -notmatch 'do-not-export') 'settings are a proposal only and unrelated keys stay private'
    Plant "$user/Engine/Build/placeholder" 'in progress'
    Assert-Check ((Inspect | Where-Object tool -eq Unreal).status -eq 'unknown') 'an unfinished download is not absence or a verified installation'
    [IO.Directory]::Delete($user, $true)
    $journal = "$fixture/local/com.epicgames.eglv2/installations.jsonl"
    $custom = "$fixture/Elsewhere/Editor"
    Plant-Unreal $custom
    $record = @{ installationId = 'editor'; artifactId = 'UE_5.9'; dir = "$fixture/old"; complete = $false }
    Plant $journal ('{"version":1,"entries":0}' + "`n" + ($record | ConvertTo-Json -Compress))
    $record.dir = $custom
    $record.complete = $true
    Add-Content -LiteralPath $journal -Value ("`n" + ($record | ConvertTo-Json -Compress))
    Add-Content -LiteralPath $journal -Value '{"installationId":"plugin","artifactId":"FabPlugin_5.9","complete":false}'
    $registered = Inspect | Where-Object tool -eq Unreal
    Assert-Check ($registered.status -eq 'installed' -and $registered.files.Count -eq 1 -and $registered.files[0].path -eq [IO.Path]::GetFullPath("$custom/Engine/Binaries/Win64/UnrealEditor.exe")) 'latest Epic registration locates a custom editor without a registry or legacy manifest'
    $record.complete = $false
    Add-Content -LiteralPath $journal -Value ($record | ConvertTo-Json -Compress)
    Assert-Check ((Inspect | Where-Object tool -eq Unreal).status -eq 'unknown') 'a newer incomplete Epic entry invalidates the earlier installation'
    [IO.File]::Delete($journal)
    $entries = @(
        @{ DisplayName = 'Unity 6000.7.0f1'; DisplayVersion = '6000.7.0f1' }
        @{ DisplayName = 'Unity Hub'; InstallLocation = "$fixture/apps/Unity Hub"; DisplayVersion = '3.2.1' }
        @{ DisplayName = 'Blender 5.3'; InstallLocation = "$fixture/tools/Blender"; DisplayVersion = '5.3.1' }
        @{ DisplayName = 'Epic Games Launcher'; DisplayIcon = ('"{0}",0' -f "$fixture/local/Epic Games/Launcher/EpicGamesLauncher.exe") }
    )
    Plant "$fixture/local/Epic Games/Launcher/EpicGamesLauncher.exe" '0.139.0+g4a988bb'
    Plant "$fixture/apps/Unity/Hub/Editor/6000.7.0f1/Editor/Unity.exe" '6000.7.0f1_abcdef'
    Plant "$fixture/tools/Blender/blender.exe" '5.3.1'
    Plant "$fixture/apps/Unity Hub/Unity Hub.exe" '3.2.1'
    Plant-Unreal $machine
    $entries += @{ DisplayName = 'Unreal Engine'; InstallLocation = $machine }
    $moved = Inspect | Where-Object tool -eq Unreal
    Assert-Check ($moved.status -eq 'installed' -and !$moved.defaults.legacyManifest -and $moved.files[0].matchesDefault -eq $false -and $moved.files[0].changelist -eq 765) 'registered machine engine survives a different per-user default without legacy manifest'
    $entries += @{ DisplayName = 'Unity Hub'; Source = 'MSIX'; DisplayIcon = "$fixture/apps/Packages/Hub/app/Unity Hub.exe"; DisplayVersion = '4.0.3' }
    Plant "$fixture/apps/Packages/Hub/app/Unity Hub.exe" '4.0.3'
    $hub = Inspect | Where-Object tool -eq UnityHub
    Assert-Check ($hub.files.Count -eq 2 -and $hub.status -eq 'installed' -and !$hub.duplicate) 'MSIX manifest file and a separate desktop Hub are both visible'
    Plant $dat (@{ InstallationList = @(@{ AppName = 'UE_5.9'; InstallLocation = $machine }) } | ConvertTo-Json -Depth 4)
    $all = Inspect
    Assert-Check (@($all | Where-Object status -eq installed).Count -eq 5) 'registered launcher, Unity, Hub, Blender and engine resolve to verified files'
    $ue = $all | Where-Object tool -eq Unreal
    Assert-Check ($ue.files.Count -eq 1 -and $ue.files[0].location -eq 'program-files' -and $ue.files[0].version -eq '5.9.1') 'a proposed default is not a second install'
    $legacy = "$fixture/apps/Epic Games"
    Plant "$legacy/Launcher/Portal/Binaries/Win64/EpicGamesLauncher.exe" '20.3.3-0+UE5'
    $entries += @{ DisplayName = 'Epic Games Launcher'; InstallLocation = $legacy; DisplayVersion = '1.3.210.0'; WindowsInstaller = 1 }
    $launcher = Inspect | Where-Object tool -eq EpicLauncher
    Assert-Check ($launcher.status -eq 'installed' -and $launcher.files.Count -eq 2 -and '20.3.3' -in $launcher.files.version -and '0.139.0+g4a988bb' -in $launcher.files.binaryVersion) 'MSI package version is distinct from launcher binary and the user launcher keeps its build suffix'
    $entries[-1].WindowsInstaller = 0
    Assert-Check ((Inspect | Where-Object tool -eq EpicLauncher).status -eq 'unknown') 'other launcher version mismatches remain visible'
    $entries[-1].WindowsInstaller = 1
    Plant-Unreal $user
    Plant "$fixture/data/Epic/EpicGamesLauncher/Data/Manifests/editor.item" (@{ AppName = 'UE_5.9'; InstallLocation = $user } | ConvertTo-Json)
    $ue = Inspect | Where-Object tool -eq Unreal
    Assert-Check ($ue.duplicate -and $ue.files.Count -eq 2 -and 'per-user' -in $ue.files.location -and $ue.status -eq 'installed') 'coexisting engine trees are reported separately'
    Assert-Check (@($ue.files | Where-Object matchesDefault).Count -eq 1) 'only one engine actually uses the proposed default'
    Plant "$fixture/apps/Unity 6000.6.0f1/Editor/Unity.exe" '6000.6.0f1'
    $unity = Inspect | Where-Object tool -eq Unity
    Assert-Check (!$unity.duplicate -and $unity.files.Count -eq 2) 'distinct editor versions are not duplicates'
    Plant "$user/Engine/Build/Build.version" '{"MajorVersion":5,"MinorVersion":8,"PatchVersion":0}'
    Assert-Check ((Inspect | Where-Object tool -eq Unreal).status -eq 'unknown') 'Build.version must match the editor'
    Plant-Unreal $user
    Plant $dat '{'
    $entries[1].InstallLocation = "$fixture/stale"
    $entries[2].DisplayVersion = '5.4.0'
    $bad = Inspect
    Assert-Check (($bad | Where-Object tool -eq Unreal).status -eq 'unknown') 'a broken manifest is inconclusive'
    Assert-Check (($bad | Where-Object tool -eq UnityHub).status -eq 'unknown') 'another file cannot cover a stale registration'
    Assert-Check (($bad | Where-Object tool -eq Blender).status -eq 'unknown') 'registration version conflicts are visible'
    $entries = @()
    Assert-Check ((Inspect | Where-Object tool -eq UnityHub).status -eq 'unknown') 'an unregistered Hub is not silently accepted'
} finally {
    [IO.Directory]::Delete($fixture, $true)
}
