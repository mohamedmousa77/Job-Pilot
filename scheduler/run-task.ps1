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

$promptFile = Join-Path $PSScriptRoot "prompts\$Task.md"
if (-not (Test-Path $promptFile)) { Write-Log "ERROR: no prompt file $promptFile"; exit 2 }
# Discovery runs twice a day (C4): slot 1 = morning run, slot 2 = afternoon run (used in task ids and summary names).
$slot = if ((Get-Date).Hour -lt 13) { '1' } else { '2' }
$prompt = (Get-Content $promptFile -Raw -Encoding UTF8).Replace('{{DATE}}', $today).Replace('{{STAMP}}', $stamp).Replace('{{SLOT}}', $slot)

$claude = Join-Path $env:USERPROFILE '.local\bin\claude.exe'
if (-not (Test-Path $claude)) { $claude = 'claude' }

# dontAsk: anything not in the allow-list is refused automatically (no prompts in unattended runs).
# The allow-list is passed explicitly (scheduler/allowed-tools.txt); deny rules in .claude/settings.json still apply.
$allowed = Get-Content (Join-Path $PSScriptRoot 'allowed-tools.txt') -Encoding UTF8 | Where-Object { $_ -and -not $_.StartsWith('#') }
$claudeArgs = @('-p', '--permission-mode', 'dontAsk', '--output-format', 'text', '--allowedTools') + $allowed
$prompt | & $claude @claudeArgs 2>&1 | Out-File -FilePath $log -Append -Encoding utf8
$code = $LASTEXITCODE
Write-Log "END exit=$code"

$summary = (Get-Content $log -Tail 6 -Encoding UTF8) -join ' '
if ($summary.Length -gt 180) { $summary = $summary.Substring(0, 180) + '...' }
switch ($Task) {
  'daily-discovery' { Show-Toast 'Job search: daily shortlist ready' "reports\shortlists\shortlist-$today.md" }
  'daily-followup' { Show-Toast 'Job search: follow-ups' 'Drafts awaiting your approval in outbox\ (see logs\runs)' }
  'weekly-report' { Show-Toast 'Job search: weekly report' 'reports\weekly\' }
}
exit $code
