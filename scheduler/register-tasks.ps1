# Registers (or updates) the job-search scheduled tasks for the current user.
# Run: powershell -NoProfile -ExecutionPolicy Bypass -File scheduler\register-tasks.ps1
# Remove: powershell -NoProfile -ExecutionPolicy Bypass -File scheduler\register-tasks.ps1 -Remove
param([switch]$Remove)
$Root = Split-Path -Parent $PSScriptRoot
$runner = Join-Path $PSScriptRoot 'run-task.ps1'
$folder = '\JobSearch\'
$tasks = @(
  # C4 (approved by Mohamed 2026-12-05): every day at 09:00 and 16:00 (local time = Europe/Rome). One task, two triggers.
  # A run missed while the PC was off starts ONCE at the next start (StartWhenAvailable + IgnoreNew), not once per missed slot.
  @{ Name = 'DailyDiscovery'; Task = 'daily-discovery'; Trigger = @((New-ScheduledTaskTrigger -Daily -At '09:00'), (New-ScheduledTaskTrigger -Daily -At '16:00')); Desc = 'Find + verify new vacancies, build shortlist (09:00 and 16:00 daily)' },
  @{ Name = 'DailyFollowUp'; Task = 'daily-followup'; Trigger = (New-ScheduledTaskTrigger -Weekly -DaysOfWeek Monday, Tuesday, Wednesday, Thursday, Friday -At '09:30'); Desc = 'Follow-up drafts and status upkeep (drafts only)' },
  @{ Name = 'WeeklyReport'; Task = 'weekly-report'; Trigger = (New-ScheduledTaskTrigger -Weekly -DaysOfWeek Friday -At '17:30'); Desc = 'Weekly funnel report and gap review' },
  @{ Name = 'NightlyBackup'; Task = 'nightly-backup'; Trigger = (New-ScheduledTaskTrigger -Daily -At '22:00'); Desc = 'Tracker backup + data-quality audit (no AI)' }
)
foreach ($t in $tasks) {
  $full = "JobSearch-$($t.Name)"
  if ($Remove) { Unregister-ScheduledTask -TaskName $full -TaskPath $folder -Confirm:$false -ErrorAction SilentlyContinue; "removed $full"; continue }
  $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$runner`" -Task $($t.Task)" -WorkingDirectory $Root
  $settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Hours 2) -MultipleInstances IgnoreNew -RunOnlyIfNetworkAvailable
  $principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited
  Register-ScheduledTask -TaskName $full -TaskPath $folder -Action $action -Trigger $t.Trigger -Settings $settings -Principal $principal -Description $t.Desc -Force | Out-Null
  "registered $folder$full"
}
if (-not $Remove) { Get-ScheduledTask -TaskPath $folder | Get-ScheduledTaskInfo | Select-Object TaskName, NextRunTime | Format-Table -AutoSize }
