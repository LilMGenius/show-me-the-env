# What this profile selects for an update: its own lists, and the route each pinned tool is updated by.
# Every function here reads the $manifest maintain.ps1 loaded.

# Sparse profiles are valid. Read optional profile lists through their properties so StrictMode
# cannot turn an omitted section into a failed maintenance scope.
function Get-ProfileValue([string]$Name) {
    $property = $manifest.PSObject.Properties[$Name]
    if ($property) { return $property.Value }
    return $null
}

function Get-ProfileItems([string]$Name) {
    $value = Get-ProfileValue $Name
    if ($null -eq $value) { return @() }
    return @($value)
}

# Which update route reaches each tool the profile pins, and the folder each adapter's winget package
# installs into, read from the tool adapters by update-routes.mjs and kept for the run. The release the
# CliProxyApi scope updates is passed as covered.
function Get-UpdateRoutes {
    if ($script:updateRoutes) { return $script:updateRoutes }
    $json = & node (Join-Path $PSScriptRoot '../update-routes.mjs') --data-root (Get-DataRoot) --covered 'cli-proxy-api' | Out-String
    if ($LASTEXITCODE -ne 0) { throw 'update-routes.mjs could not read the tool adapters' }
    $script:updateRoutes = $json | ConvertFrom-Json
    return $script:updateRoutes
}
$script:updateRoutes = $null

# An update can change which copy of a tool is installed, so the routes are read again after one.
function Clear-UpdateRoutes { $script:updateRoutes = $null }
