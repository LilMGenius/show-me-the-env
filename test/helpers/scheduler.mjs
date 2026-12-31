// Task Scheduler as PowerShell reads it, over the tasks a test names. As the real one does, it answers an unfiltered list with what is
// there and a folder that holds no task with an error.
export const fakeScheduler = (tasks) => `function Get-ScheduledTask { [CmdletBinding()]param($TaskPath)
  $found = @(${tasks}) | Where-Object { -not $TaskPath -or $_.TaskPath -eq $TaskPath }
  if ($TaskPath -and -not $found) { Write-Error "No MSFT_ScheduledTask objects found with property 'TaskPath' equal to '$TaskPath'." -Category ObjectNotFound }
  $found }`;
