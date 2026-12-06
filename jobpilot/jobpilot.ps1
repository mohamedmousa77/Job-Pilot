# JobPilot: start / stop / status / open / restart / install / uninstall (localhost only: http://127.0.0.1:<port>/).
# Usage: powershell -NoProfile -ExecutionPolicy Bypass -File jobpilot\jobpilot.ps1 <command>
#   start      start JobPilot in the background (supervised: restarted automatically after a crash)
#   stop       stop JobPilot (and its supervisor). Scheduled agent tasks are NOT affected.
#   status     running or not, URL, password set
#   open       start if needed, then open it in the browser
#   install    start at Windows login (Task Scheduler \JobSearch\JobSearch-JobPilot) + desktop shortcut "JobPilot"
#   uninstall  remove the login task and the shortcut
# The dashboard is only an interface: the scheduled tasks (Task Scheduler \JobSearch\) run without it.
param([Parameter(Position = 0)][ValidateSet('start', 'stop', 'status', 'open', 'restart', 'supervise', 'install', 'uninstall')][string]$Command = 'status')
$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
$DataDir = Join-Path $Root 'data\jobpilot'
$LogDir = Join-Path $Root 'logs\jobpilot'
$Lock = Join-Path $DataDir 'server.lock'
$SupLock = Join-Path $DataDir 'supervisor.lock'
$StopFlag = Join-Path $DataDir 'stop.flag'
$Main = Join-Path $PSScriptRoot 'server\main.mjs'
$Self = $PSCommandPath
$TaskName = 'JobSearch-JobPilot'
New-Item -ItemType Directory -Force $DataDir, $LogDir | Out-Null

function Write-Sup($m) { "[$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')] $m" | Out-File -FilePath (Join-Path $LogDir 'supervisor.log') -Append -Encoding utf8 }
function Get-Node { $c = Get-Command node -ErrorAction SilentlyContinue; if ($c) { return $c.Source }; return 'node' }
function Get-JobPilot {
  if (-not (Test-Path $Lock)) { return $null }
  try { $l = Get-Content $Lock -Raw | ConvertFrom-Json } catch { return $null }
  $p = Get-Process -Id $l.pid -ErrorAction SilentlyContinue
  if ($p -and $p.ProcessName -eq 'node') { return $l } else { return $null }
}
function Get-Supervisor {
  if (-not (Test-Path $SupLock)) { return $null }
  $id = [int](Get-Content $SupLock -Raw)
  $p = Get-Process -Id $id -ErrorAction SilentlyContinue
  if ($p -and $p.ProcessName -match 'powershell') { return $id } else { return $null }
}
function Show-Toast($title, $text) {
  try {
    [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
    $xml = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02)
    $t = $xml.GetElementsByTagName('text'); $t.Item(0).InnerText = $title; $t.Item(1).InnerText = $text
    [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\WindowsPowerShell\v1.0\powershell.exe').Show([Windows.UI.Notifications.ToastNotification]::new($xml))
  } catch {}
}
function Start-JobPilot {
  $r = Get-JobPilot
  if ($r) { "JobPilot already running: http://127.0.0.1:$($r.port)/ (pid $($r.pid))"; return }
  if (-not (Test-Path (Join-Path $PSScriptRoot 'web\dist\web\browser\index.html'))) { 'Web build missing: run "npm run build" in jobpilot\web first.'; exit 1 }
  Remove-Item $StopFlag -Force -ErrorAction SilentlyContinue
  if (-not (Get-Supervisor)) { Start-Process -FilePath 'powershell.exe' -ArgumentList @('-NoProfile', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-File', "`"$Self`"", 'supervise') -WindowStyle Hidden | Out-Null }
  for ($i = 0; $i -lt 60; $i++) { Start-Sleep -Milliseconds 250; $r = Get-JobPilot; if ($r) { break } }
  if ($r) { "JobPilot started: http://127.0.0.1:$($r.port)/ (pid $($r.pid))" } else { 'JobPilot did not start: see logs\jobpilot\supervisor.log'; exit 1 }
}
function Stop-JobPilot {
  'stop' | Out-File $StopFlag -Encoding ascii
  $r = Get-JobPilot
  if ($r) { Stop-Process -Id $r.pid -Force -Confirm:$false -ErrorAction SilentlyContinue; Remove-Item $Lock -Force -ErrorAction SilentlyContinue }
  $s = Get-Supervisor; if ($s) { Start-Sleep -Milliseconds 800; if (Get-Process -Id $s -ErrorAction SilentlyContinue) { Stop-Process -Id $s -Force -ErrorAction SilentlyContinue } }
  Remove-Item $SupLock -Force -ErrorAction SilentlyContinue
  if ($r) { "JobPilot stopped (pid $($r.pid)). Scheduled tasks are not affected." } else { 'JobPilot is not running.' }
}
# Keeps JobPilot running: restarts it after a crash (at most 5 times in 10 minutes), never after "stop".
function Invoke-Supervisor {
  if (Get-Supervisor) { return }
  "$PID" | Out-File $SupLock -Encoding ascii
  Remove-Item $StopFlag -Force -ErrorAction SilentlyContinue
  $starts = New-Object System.Collections.Generic.List[datetime]
  Write-Sup "supervisor started (pid $PID)"
  try {
    while ($true) {
      if (Get-JobPilot) { Write-Sup 'JobPilot already running; supervisor exits'; break }
      $p = Start-Process -FilePath (Get-Node) -ArgumentList "`"$Main`"" -WorkingDirectory $Root -WindowStyle Hidden -PassThru `
        -RedirectStandardError (Join-Path $LogDir 'server-stderr.log') -RedirectStandardOutput (Join-Path $LogDir 'server-stdout.log')
      $null = $p.Handle   # keep the handle so ExitCode is available after the exit
      $starts.Add((Get-Date)); Write-Sup "server started (pid $($p.Id))"
      $p.WaitForExit()
      $code = $p.ExitCode
      if (Test-Path $StopFlag) { Write-Sup "server stopped by request (exit $code)"; break }
      if ($null -ne $code -and ($code -eq 0 -or $code -eq 3)) { Write-Sup "server exited (code $code); not restarting"; break }
      $recent = @($starts | Where-Object { $_ -gt (Get-Date).AddMinutes(-10) })
      if ($recent.Count -ge 5) { Write-Sup "server crashed $($recent.Count) times in 10 minutes (last exit $code); giving up"; Show-Toast 'JobPilot stopped' 'It crashed repeatedly. See logs\jobpilot\supervisor.log'; break }
      Write-Sup "server exited with code $code; restarting in 5 s"
      Start-Sleep -Seconds 5
    }
  } finally { Remove-Item $SupLock -Force -ErrorAction SilentlyContinue }
}
function Install-JobPilot {
  $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$Self`" supervise" -WorkingDirectory $Root
  $trigger = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
  $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) -StartWhenAvailable
  $principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited
  Register-ScheduledTask -TaskName $TaskName -TaskPath '\JobSearch\' -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Description 'JobPilot dashboard (localhost only), started at login and restarted after a crash. Not needed by the job-search tasks.' -Force | Out-Null
  $lnk = Join-Path ([Environment]::GetFolderPath('Desktop')) 'JobPilot.lnk'
  $ws = New-Object -ComObject WScript.Shell; $s = $ws.CreateShortcut($lnk)
  $s.TargetPath = 'powershell.exe'; $s.Arguments = "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$Self`" open"; $s.WorkingDirectory = $Root
  $s.IconLocation = "$env:SystemRoot\System32\shell32.dll,13"; $s.Description = 'Open JobPilot'; $s.WindowStyle = 7; $s.Save()
  "Installed: JobPilot starts at Windows login (\JobSearch\$TaskName) and the desktop shortcut 'JobPilot' opens it."
}
function Uninstall-JobPilot {
  Unregister-ScheduledTask -TaskName $TaskName -TaskPath '\JobSearch\' -Confirm:$false -ErrorAction SilentlyContinue
  Remove-Item (Join-Path ([Environment]::GetFolderPath('Desktop')) 'JobPilot.lnk') -Force -ErrorAction SilentlyContinue
  'Removed the login task and the desktop shortcut. JobPilot itself and its data are untouched.'
}
switch ($Command) {
  'start' { Start-JobPilot }
  'stop' { Stop-JobPilot }
  'restart' { Stop-JobPilot; Start-Sleep -Seconds 1; Start-JobPilot }
  'supervise' { Invoke-Supervisor }
  'install' { Install-JobPilot }
  'uninstall' { Uninstall-JobPilot }
  'status' { $r = Get-JobPilot; if ($r) { "running: http://127.0.0.1:$($r.port)/ (pid $($r.pid), since $($r.started))$(if (Get-Supervisor) { ', supervised' })" } else { 'not running' }; & node (Join-Path $PSScriptRoot 'server\cli.mjs') status }
  'open' { Start-JobPilot | Out-Null; $r = Get-JobPilot; if ($r) { Start-Process "http://127.0.0.1:$($r.port)/" } }
}
