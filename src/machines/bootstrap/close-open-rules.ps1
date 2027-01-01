# The server's own installer can open port 22 to every address. Such a rule is turned off, so the port answers only the networks a
# rule names: this script's rule and any narrower one a person made.
$reachSsh = @(Get-NetFirewallPortFilter -Protocol TCP | Where-Object { $_.LocalPort -contains '22' } | Get-NetFirewallRule) + @(Get-NetFirewallApplicationFilter | Where-Object { $_.Program -like '*\sshd.exe' } | Get-NetFirewallRule)
$reachSsh | Sort-Object -Property Name -Unique | Where-Object { $_.Name -ne '__RULE__' -and $_.Direction -eq 'Inbound' -and $_.Action -eq 'Allow' -and $_.Enabled -eq 'True' -and ($_ | Get-NetFirewallAddressFilter).RemoteAddress -contains 'Any' } | ForEach-Object {
  Disable-NetFirewallRule -Name $_.Name
  Write-Host ('Turned off a firewall rule that let any address reach SSH: ' + $_.Name)
}
