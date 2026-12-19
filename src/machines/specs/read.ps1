# Reads what this computer says about itself with CIM classes (which Korean Windows does not localize the way it does performance counter
# names) and prints one line starting with the marker. It reads no serial number and no user name, so nothing in the answer
# identifies a person; the answer is a description a person can compare machines by.
$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false) } catch { }
$cs = Get-CimInstance Win32_ComputerSystem
$os = Get-CimInstance Win32_OperatingSystem
$cpu = Get-CimInstance Win32_Processor | Select-Object -First 1
$bios = Get-CimInstance Win32_BIOS
$adapters = @(Get-CimInstance Win32_VideoController)
$screen = $adapters | Where-Object { $_.CurrentHorizontalResolution } | Select-Object -First 1
$net = @(Get-NetAdapter -Physical -ErrorAction SilentlyContinue | Where-Object Status -ne 'Not Present' | Sort-Object ifIndex)
# Route lookup uses the local routing table, sends no packets and covers VPNs and split IPv4/IPv6 paths.
function SelectedLink($destination) {
  try {
    $id = (Find-NetRoute -RemoteIPAddress $destination -ErrorAction Stop | Select-Object -First 1).InterfaceIndex
    if ($null -eq $id) { return 'unknown' }
    $nic = $net | Where-Object ifIndex -eq $id | Select-Object -First 1
    if (!$nic) { return 'other' }
    return $nic.InterfaceDescription
  } catch { return 'unknown' }
}
$parts = @(Get-Partition -ErrorAction SilentlyContinue)
$devices = @(Get-Disk -ErrorAction SilentlyContinue)
$board = Get-CimInstance Win32_BaseBoard -ErrorAction SilentlyContinue | Select-Object -First 1
$video = @()
if (Get-Command nvidia-smi.exe -ErrorAction SilentlyContinue) {
  $video = @(nvidia-smi.exe --query-gpu=name,memory.total --format=csv,noheader,nounits 2>$null | ForEach-Object {
    if ($_ -match '^(.+),\s*(\d+)$') { [ordered]@{ name = $Matches[1]; mib = [int]$Matches[2] } }
  })
}
$specs = [ordered]@{
  maker = $cs.Manufacturer
  model = $cs.Model
  family = $cs.SystemFamily
  board = $board.Product
  chassis = $cs.PCSystemType
  videoMemory = $video
  routes = [ordered]@{ ipv4 = SelectedLink '1.1.1.1'; ipv6 = SelectedLink '2606:4700:4700::1111' }
  ramGB = [math]::Round($cs.TotalPhysicalMemory / 1GB, 1)
  cpu = [ordered]@{ name = ([string]$cpu.Name).Trim(); cores = $cpu.NumberOfCores; threads = $cpu.NumberOfLogicalProcessors }
  os = [ordered]@{ caption = $os.Caption; version = $os.Version }
  osInstalled = $os.InstallDate.ToString('yyyy-MM-dd')
  bios = [ordered]@{ version = $bios.SMBIOSBIOSVersion; date = $bios.ReleaseDate.ToString('yyyy-MM-dd') }
  gpus = @($adapters | ForEach-Object { [ordered]@{ name = $_.Name; driver = $_.DriverVersion } })
  disks = @(Get-CimInstance Win32_DiskDrive | ForEach-Object { [ordered]@{ model = ([string]$_.Model).Trim(); gb = [math]::Round($_.Size / 1GB, 0) } })
  volumes = @(Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | ForEach-Object {
    $v = $_
    $part = $parts | Where-Object { $_.DriveLetter -and ($_.DriveLetter.ToString() + ':') -eq $v.DeviceID } | Select-Object -First 1
    $disk = $devices | Where-Object { $part -and $_.Number -eq $part.DiskNumber } | Select-Object -First 1
    [ordered]@{ drive = $v.DeviceID; disk = $part.DiskNumber; model = $disk.FriendlyName; bus = [string]$disk.BusType; fs = $v.FileSystem; freeGB = [math]::Round($v.FreeSpace / 1GB, 1); totalGB = [math]::Round($v.Size / 1GB, 1) }
  })
  memoryModules = @(Get-CimInstance Win32_PhysicalMemory | ForEach-Object { [ordered]@{ gb = [math]::Round($_.Capacity / 1GB, 0); mhz = $_.ConfiguredClockSpeed; maker = ([string]$_.Manufacturer).Trim() } })
  display = $(if ($screen) { '' + $screen.CurrentHorizontalResolution + 'x' + $screen.CurrentVerticalResolution + '@' + $screen.CurrentRefreshRate } else { '' })
  adapters = @($net | ForEach-Object {
    [ordered]@{ name = $_.InterfaceDescription; media = [string]$_.PhysicalMediaType; status = [string]$_.Status; speed = $_.LinkSpeed; rx = $_.ReceiveLinkSpeed; tx = $_.TransmitLinkSpeed }
  })
  winget = [bool](Get-Command winget -ErrorAction SilentlyContinue)
}
'@@agenv-specs ' + ($specs | ConvertTo-Json -Compress -Depth 5)
