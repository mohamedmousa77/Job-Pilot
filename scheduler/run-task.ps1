# Runs one scheduled job-search task headlessly with Claude Code.
# Usage: powershell -NoProfile -ExecutionPolicy Bypass -File run-task.ps1 -Task daily-discovery|daily-followup|weekly-report|nightly-backup
param([Parameter(Mandatory = $true)][string]$Task)

$ErrorActionPreference = 'Continue'
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root
$stamp = Get-Date -Format 'yyyy-MM-dd_HHmm'
$today = Get-Date -Format 'yyyy-MM-dd'
$runDir = Join-Path $Root 'logs\runs'
New-Item -ItemType Directory -Force $runDir | Out-Null
$log = Join-Path $runDir "$stamp-$Task.log"
$env:JOBSEARCH_UNATTENDED = '1'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$OutputEncoding = [Text.UTF8Encoding]::new($false)

function Write-Log($msg) { "[$(Get-Date -Format 'HH:mm:ss')] $msg" | Out-File -FilePath $log -Append -Encoding utf8 }
function Show-Toast($title, $text) {
  try {
    [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
    $xml = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02)
    $t = $xml.GetElementsByTagName('text'); $t.Item(0).InnerText = $title; $t.Item(1).InnerText = $text
    $appId = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\WindowsPowerShell\v1.0\powershell.exe'
    [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($appId).Show([Windows.UI.Notifications.ToastNotification]::new($xml))
  } catch { Write-Log "toast failed: $_" }
}

# Retry after a failure (Mohamed, 2026-12-09): a run that failed because the laptop was offline (closed lid, Wi-Fi not
# connected yet, DNS error) leaves a marker in logs\retry\. The JobSearch-RetryFailed task (at logon, and every 30 min,
# also caught up after sleep) starts the failed task again once the internet is reachable. Max 4 attempts, 8 hours.
$retryDir = Join-Path $Root 'logs\retry'
$TaskNames = @{ 'daily-discovery' = 'JobSearch-DailyDiscovery'; 'daily-followup' = 'JobSearch-DailyFollowUp'; 'weekly-report' = 'JobSearch-WeeklyReport'; 'prepare-applications' = 'JobSearch-PrepareApplications' }
function Test-Online {
  try {
    [void][System.Net.Dns]::GetHostAddresses('api.anthropic.com')
    $c = New-Object System.Net.Sockets.TcpClient
    $ok = $c.ConnectAsync('api.anthropic.com', 443).Wait(5000)
    $c.Close(); return $ok
  } catch { return $false }
}
function Set-RetryMarker($reason) {
  New-Item -ItemType Directory -Force $retryDir | Out-Null
  $f = Join-Path $retryDir "$Task.json"
  $attempts = 0; $first = (Get-Date).ToString('o')
  if (Test-Path $f) { try { $old = Get-Content $f -Raw | ConvertFrom-Json; $attempts = [int]$old.attempts; $first = $old.failed_at } catch { } }
  @{ task = $Task; failed_at = $first; last_failure = (Get-Date).ToString('o'); attempts = $attempts; reason = $reason; log = $log } | ConvertTo-Json | Out-File -FilePath $f -Encoding utf8
  Write-Log "retry marker written ($reason): JobSearch-RetryFailed will start it again when the internet is reachable"
}
function Clear-RetryMarker { $f = Join-Path $retryDir "$Task.json"; if (Test-Path $f) { Remove-Item $f -Force; Write-Log 'retry marker cleared' } }

if ($Task -eq 'retry-failed') {
  # 2026-12-11: missed runs. The laptop slept through 09:00 and Windows did not start the missed runs after waking at 13:40
  # (StartWhenAvailable did not fire). A slot counts as missed when its time is 15+ minutes past, the next slot of the same
  # task has not started yet, and no log of that task exists for today at or after the slot time. Started once; if that run
  # fails, its own retry marker takes over.
  $now = Get-Date
  $missed = @()
  $slots = @(
    @{ task = 'daily-discovery'; at = '09:00'; until = '16:00' },
    @{ task = 'daily-discovery'; at = '16:00'; until = '22:00' },
    @{ task = 'daily-followup'; at = '09:30'; until = '22:00'; weekdays = $true }
  )
  foreach ($s in $slots) {
    if ($s.weekdays -and $now.DayOfWeek -in @('Saturday', 'Sunday')) { continue }
    $at = [datetime]::ParseExact("$today $($s.at)", 'yyyy-MM-dd HH:mm', $null)
    $until = [datetime]::ParseExact("$today $($s.until)", 'yyyy-MM-dd HH:mm', $null)
    if ($now -lt $at.AddMinutes(15) -or $now -ge $until) { continue }
    $from = $s.at.Replace(':', '')
    $ran = @(Get-ChildItem $runDir -Filter "$today`_*-$($s.task).log" -ErrorAction SilentlyContinue | Where-Object { $_.Name.Substring(11, 4) -ge $from })
    if ($ran.Count -gt 0) { continue }
    if (Test-Path (Join-Path $retryDir "$($s.task).json")) { continue }   # failed run: handled by its marker below
    $missed += $s
  }
  $markers = @(Get-ChildItem $retryDir -Filter '*.json' -ErrorAction SilentlyContinue)
  if ($markers.Count -eq 0 -and $missed.Count -eq 0) { exit 0 }   # nothing failed or missed: no log file, no AI
  Write-Log "START task=retry-failed root=$Root"
  $online = Test-Online
  foreach ($s in $missed) {
    $name = $TaskNames[$s.task]
    if (-not $online) { Write-Log "$($s.task) $($s.at): missed, still offline; next check in 30 min"; continue }
    try {
      if ((Get-ScheduledTask -TaskPath '\JobSearch\' -TaskName $name).State -eq 'Running') { Write-Log "$($s.task) $($s.at): missed, but $name is running now"; continue }
      Start-ScheduledTask -TaskPath '\JobSearch\' -TaskName $name -ErrorAction Stop
      Write-Log "$($s.task) $($s.at): missed (computer off or asleep); started $name now"
    } catch { Write-Log "$($s.task) $($s.at): could not start $name : $($_.Exception.Message)" }
  }
  foreach ($m in $markers) {
    try { $r = Get-Content $m.FullName -Raw | ConvertFrom-Json } catch { Write-Log "unreadable marker $($m.Name): removed"; Remove-Item $m.FullName -Force; continue }
    $age = (Get-Date) - [datetime]::Parse($r.failed_at)
    if ($age.TotalHours -gt 8) { Write-Log "$($r.task): failed more than 8h ago; not retried (the next scheduled run will do it)"; Remove-Item $m.FullName -Force; continue }
    if ([int]$r.attempts -ge 4) { Write-Log "$($r.task): 4 retries failed; giving up"; Show-Toast "Job search: $($r.task) failed" 'Retried 4 times without success. See logs\runs.'; Remove-Item $m.FullName -Force; continue }
    if (-not $online) { Write-Log "$($r.task): still offline; next check in 30 min"; continue }
    $name = $TaskNames[$r.task]; if (-not $name) { Remove-Item $m.FullName -Force; continue }
    $r.attempts = [int]$r.attempts + 1
    $r | ConvertTo-Json | Out-File -FilePath $m.FullName -Encoding utf8
    try { Start-ScheduledTask -TaskPath '\JobSearch\' -TaskName $name -ErrorAction Stop; Write-Log "$($r.task): restarted ($name), attempt $($r.attempts) of 4" }
    catch { Write-Log "$($r.task): could not start $name : $($_.Exception.Message)" }
  }
  Write-Log 'END exit=0'
  exit 0
}

Write-Log "START task=$Task root=$Root"

if ($Task -eq 'nightly-backup') {
  # C3: timestamped, verified tracker copy + verified nightly snapshot of the project files. Backups are never deleted automatically.
  & node tools/tracker.mjs backup --reason nightly --agent scheduler 2>&1 | Out-File -FilePath $log -Append -Encoding utf8
  $trackerCode = $LASTEXITCODE
  & node tools/backup.mjs nightly 2>&1 | Out-File -FilePath $log -Append -Encoding utf8
  $snapCode = $LASTEXITCODE
  & node tools/tracker.mjs audit --agent scheduler 2>&1 | Out-File -FilePath (Join-Path $runDir "$stamp-audit.json") -Encoding utf8
  $code = [Math]::Max($trackerCode, $snapCode)
  if ($code -ne 0) { Show-Toast 'Job search: BACKUP FAILED' "See logs\runs\$stamp-nightly-backup.log" }
  elseif (Select-String -Path $log -Pattern '"low": true' -Quiet) { Show-Toast 'Job search: low disk space' 'Backups need space on C:. See logs\runs.' }
  Write-Log "END exit=$code"
  exit $code
}

# Catch-up guard (C4): if a discovery run finished successfully less than 3 hours ago (e.g. a catch-up after the PC
# was off), skip this one, so a catch-up is never followed right away by a second, duplicate search.
if ($Task -eq 'daily-discovery') {
  $recent = Get-ChildItem $runDir -Filter '*-daily-discovery.log' -ErrorAction SilentlyContinue |
    Where-Object { $_.FullName -ne $log -and $_.LastWriteTime -gt (Get-Date).AddHours(-3) -and (Select-String -Path $_.FullName -Pattern 'END exit=0' -Quiet) }
  if ($recent) { Write-Log "SKIP: a discovery run finished at $(@($recent)[-1].LastWriteTime) (less than 3h ago); no duplicate search"; Write-Log 'END exit=0'; exit 0 }
}

# Prepare applications (Mohamed, 2026-12-08): started by JobPilot after "Prepare application", plus a catch-up schedule.
# Nothing approved and unprepared = no AI run at all.
$pending = ''
$auto = 'none'
if ($Task -eq 'prepare-applications') {
  $p = (& node tools/pending-prepare.mjs) | ConvertFrom-Json
  if (-not $p -or $p.count -eq 0) { Write-Log 'SKIP: no approved vacancy waiting to be prepared'; Write-Log 'END exit=0'; exit 0 }
  $pending = ($p.ids -join ', ')
  if ($p.auto -and $p.auto.Count -gt 0) { $auto = ($p.auto -join ', ') }
  Write-Log "pending: $pending (auto, fit >= $($p.auto_min_fit): $auto)"
}

$promptFile = Join-Path $PSScriptRoot "prompts\$Task.md"
if (-not (Test-Path $promptFile)) { Write-Log "ERROR: no prompt file $promptFile"; exit 2 }
# Discovery runs twice a day (C4): slot 1 = morning run, slot 2 = afternoon run (used in task ids and summary names).
$slot = if ((Get-Date).Hour -lt 13) { '1' } else { '2' }
$prompt = (Get-Content $promptFile -Raw -Encoding UTF8).Replace('{{DATE}}', $today).Replace('{{STAMP}}', $stamp).Replace('{{SLOT}}', $slot).Replace('{{PENDING}}', $pending).Replace('{{AUTO}}', $auto)

$claude = Join-Path $env:USERPROFILE '.local\bin\claude.exe'
if (-not (Test-Path $claude)) { $claude = 'claude' }

# dontAsk: anything not in the allow-list is refused automatically (no prompts in unattended runs).
# The allow-list is passed explicitly (scheduler/allowed-tools.txt); deny rules in .claude/settings.json still apply.
$allowed = Get-Content (Join-Path $PSScriptRoot 'allowed-tools.txt') -Encoding UTF8 | Where-Object { $_ -and -not $_.StartsWith('#') }
$claudeArgs = @('-p', '--permission-mode', 'dontAsk', '--output-format', 'text', '--allowedTools') + $allowed

# Offline right after waking up (Wi-Fi still connecting): wait up to 10 minutes. Still offline: no AI run, retry later.
if (-not (Test-Online)) {
  Write-Log 'offline: waiting up to 10 minutes for the internet'
  for ($i = 0; $i -lt 10 -and -not (Test-Online); $i++) { Start-Sleep -Seconds 60 }
  if (-not (Test-Online)) { Set-RetryMarker 'offline at start'; Write-Log 'END exit=3'; exit 3 }
}

$runStart = Get-Date -Format 'yyyy-MM-dd HH:mm:ss'
$prompt | & $claude @claudeArgs 2>&1 | Out-File -FilePath $log -Append -Encoding utf8
$code = $LASTEXITCODE
Write-Log "END exit=$code"
# 2026-12-10: a failed run must not keep its claim, or the retry is refused as "already being done" and the work is skipped.
if ($code -ne 0) {
  try { $rel = (& node tools/release-claims.mjs --type $Task --since $runStart --reason "run ended with exit $code") -join ' '; Write-Log "claims released: $rel" } catch { Write-Log "could not release claims: $($_.Exception.Message)" }
}
$netFail = $code -ne 0 -and (Select-String -Path $log -Pattern "ENOTFOUND|Can't reach the API|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|getaddrinfo|socket hang up" -Quiet)
if ($code -eq 0) { Clear-RetryMarker }
elseif ($netFail) { Set-RetryMarker 'network error during the run' }

# Mohamed, 2026-12-08: vacancies with fit >= 70 are prepared directly. After a discovery run, start the
# prepare run at once when something is waiting (no AI run when nothing is).
if ($Task -eq 'daily-discovery') {
  try {
    $next = (& node tools/pending-prepare.mjs) | ConvertFrom-Json
    if ($next -and $next.count -gt 0) {
      Start-ScheduledTask -TaskPath '\JobSearch\' -TaskName 'JobSearch-PrepareApplications' -ErrorAction Stop
      Write-Log "started JobSearch-PrepareApplications for: $($next.ids -join ', ')"
    }
  } catch { Write-Log "could not start JobSearch-PrepareApplications: $($_.Exception.Message)" }
}

$summary = (Get-Content $log -Tail 6 -Encoding UTF8) -join ' '
if ($summary.Length -gt 180) { $summary = $summary.Substring(0, 180) + '...' }
if ($code -ne 0) {
  $why = if ($netFail) { 'No internet: it will be retried automatically when you are online.' } else { "See logs\runs\$stamp-$Task.log" }
  Show-Toast "Job search: $Task failed" $why
  exit $code
}
switch ($Task) {
  'daily-discovery' { Show-Toast 'Job search: daily shortlist ready' "reports\shortlists\shortlist-$today.md" }
  'daily-followup' { Show-Toast 'Job search: follow-ups' 'Drafts awaiting your approval in outbox\ (see logs\runs)' }
  'weekly-report' { Show-Toast 'Job search: weekly report' 'reports\weekly\' }
  'prepare-applications' { Show-Toast 'Job search: application prepared' "$pending - open JobPilot > Applications" }
}
exit $code
