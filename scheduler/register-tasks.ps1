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
  # Prepare applications (Mohamed, 2026-12-08): JobPilot starts it right after "Prepare application"; these two triggers are
  # only a catch-up (the run exits at once, without AI, when nothing is waiting).
  @{ Name = 'PrepareApplications'; Task = 'prepare-applications'; Trigger = @((New-ScheduledTaskTrigger -Daily -At '10:30'), (New-ScheduledTaskTrigger -Daily -At '17:30')); Desc = 'Prepare the applications Mohamed approved in JobPilot (drafts only)' },
  # Retry after a failure (Mohamed, 2026-12-09): at logon and every 30 minutes (caught up after sleep). It does nothing
  # (no log, no AI) unless a run failed offline and left a marker in logs\retry\.
  @{ Name = 'RetryFailed'; Task = 'retry-failed'; Trigger = @((New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"), (New-ScheduledTaskTrigger -Once -At (Get-Date).Date -RepetitionInterval (New-TimeSpan -Minutes 30) -RepetitionDuration (New-TimeSpan -Days 3650))); Desc = 'Retry a job-search run that failed because the PC was offline (no AI when nothing failed)' },
  @{ Name = 'NightlyBackup'; Task = 'nightly-backup'; Trigger = (New-ScheduledTaskTrigger -Daily -At '22:00'); Desc = 'Tracker backup + data-quality audit (no AI)' }
)
foreach ($t in $tasks) {
  $full = "JobSearch-$($t.Name)"
  if ($Remove) { Unregister-ScheduledTask -TaskName $full -TaskPath $folder -Confirm:$false -ErrorAction SilentlyContinue; "removed $full"; continue }
  $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$runner`" -Task $($t.Task)" -WorkingDirectory $Root
  $settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Hours 2) -MultipleInstances IgnoreNew -RunOnlyIfNetworkAvailable
  if ($t.Task -eq 'retry-failed') { $settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 10) -MultipleInstances IgnoreNew }
  $principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited
  Register-ScheduledTask -TaskName $full -TaskPath $folder -Action $action -Trigger $t.Trigger -Settings $settings -Principal $principal -Description $t.Desc -Force | Out-Null
  "registered $folder$full"
}
if (-not $Remove) { Get-ScheduledTask -TaskPath $folder | Get-ScheduledTaskInfo | Select-Object TaskName, NextRunTime | Format-Table -AutoSize }
