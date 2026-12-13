# JobPilot <-> classic Outlook bridge (COM). Prints ONE JSON object on stdout.
# Privacy rule (Mohamed, 2026-12-05/06): JobPilot reads ONLY the "Job Search" folders. The only other folders touched:
#  - [Gmail]/Sent Mail (Posta inviata): searched ONLY by the exact subject + JobPilot id of a message JobPilot just sent,
#    to confirm the send (evidence) and to copy it into Job Search/Sent Applications;
#  - Outbox (2026-12-09): ONLY a message carrying a JobPilot id, removed on Mohamed's request when Outlook never sent it;
#  - Inbox: ONLY when Mohamed enables "inbox filter" in Settings, and ONLY with an Outlook-side filter on the sender
#    addresses of employers he applied to / replies to JobPilot's subjects; matches are MOVED to Job Search/Employer Replies.
#  - Inbox (2026-12-13): READ-ONLY, ONLY Indeed job-alert mails (sender *@jobalert.indeed.com), to turn them into job leads.
# COM can technically reach the whole mailbox: this restriction is enforced by this script, not by Outlook.
param(
  [Parameter(Mandatory = $true)][ValidateSet('status', 'ensure-folders', 'list', 'send', 'confirm-sent', 'withdraw-outbox', 'inbox-filter', 'find-test', 'indeed-alerts')][string]$Command,
  [string]$JsonFile = ''
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$ROOT_NAME = 'Job Search'
$SUBFOLDERS = @('Inbox', 'Sent Applications', 'Employer Replies', 'Drafts', 'Archived')
$PR_MSGID = 'http://schemas.microsoft.com/mapi/proptag/0x1035001F'
$PR_INREPLY = 'http://schemas.microsoft.com/mapi/proptag/0x1042001F'
$PR_HEADERS = 'http://schemas.microsoft.com/mapi/proptag/0x007D001F'
$HDR_JOBPILOT = 'http://schemas.microsoft.com/mapi/string/{00020386-0000-0000-C000-000000000046}/X-JobPilot-Id'

function Out-Json($o) { $o | ConvertTo-Json -Depth 6 -Compress; exit 0 }
function Fail($code, $msg) { @{ ok = $false; error = $code; message = $msg } | ConvertTo-Json -Compress; exit 0 }
function Get-Input { if (-not $JsonFile) { return @{} }; return (Get-Content -Raw -Encoding UTF8 $JsonFile | ConvertFrom-Json) }

$running = [bool](Get-Process OUTLOOK -ErrorAction SilentlyContinue)
if (-not (Test-Path 'HKLM:\SOFTWARE\Classes\Outlook.Application') -and -not (Test-Path 'Registry::HKEY_CLASSES_ROOT\Outlook.Application')) { Fail 'not_installed' 'Classic Outlook is not installed (the new Outlook has no COM interface).' }
if (-not $running -and $Command -ne 'status') { Fail 'not_running' 'Classic Outlook is not running. Open Outlook and try again.' }
try { $ol = New-Object -ComObject Outlook.Application; $ns = $ol.GetNamespace('MAPI') } catch { Fail 'com_error' "Outlook could not be reached: $($_.Exception.Message)" }

function Get-Account {
  $acc = $null
  foreach ($a in $ns.Accounts) { if ($a.SmtpAddress -match '@gmail\.com$') { $acc = $a; break } }
  if (-not $acc) { foreach ($a in $ns.Accounts) { $acc = $a; break } }
  return $acc
}
function Get-Store($acc) { return $acc.DeliveryStore }
function Get-JobRoot($store, [bool]$create) {
  $root = $store.GetRootFolder()
  $jr = $null; foreach ($f in $root.Folders) { if ($f.Name -eq $ROOT_NAME) { $jr = $f } }
  if (-not $jr -and $create) { $jr = $root.Folders.Add($ROOT_NAME) }
  return $jr
}
function Get-Sub($jr, $name, [bool]$create) {
  foreach ($f in $jr.Folders) { if ($f.Name -eq $name) { return $f } }
  if ($create) { return $jr.Folders.Add($name) }
  return $null
}
function Get-SentFolder($store) {
  # Gmail over IMAP: [Gmail]/Sent Mail, localised (Italian: "Posta inviata"). Identified by name, never by scanning content.
  $root = $store.GetRootFolder()
  foreach ($f in $root.Folders) { if ($f.Name -eq '[Gmail]' -or $f.Name -eq '[Google Mail]') { foreach ($g in $f.Folders) { if ($g.Name -in @('Sent Mail', 'Posta inviata', 'Gesendet', 'Messages envoyés', 'Enviados')) { return $g } } } }
  try { return $store.GetDefaultFolder(5) } catch { return $null }
}
function Prop($item, $p) { try { return [string]$item.PropertyAccessor.GetProperty($p) } catch { return '' } }
function Sender($m) { try { if ($m.SenderEmailType -eq 'EX') { return $m.Sender.GetExchangeUser().PrimarySmtpAddress } else { return $m.SenderEmailAddress } } catch { return '' } }
function Item-Json($m, $folderName) {
  $body = ''; try { $body = [string]$m.Body } catch {}
  if ($body.Length -gt 4000) { $body = $body.Substring(0, 4000) }
  return [ordered]@{ entry_id = $m.EntryID; message_id = (Prop $m $PR_MSGID); in_reply_to = (Prop $m $PR_INREPLY); folder = $folderName; subject = $m.Subject; from = (Sender $m); from_name = [string]$m.SenderName; to = $m.To; received = $m.ReceivedTime.ToString('s'); preview = $body }
}

$acc = Get-Account
if (-not $acc) { Fail 'no_account' 'No e-mail account is configured in Outlook.' }
$store = Get-Store $acc

switch ($Command) {
  'status' {
    $jr = Get-JobRoot $store $false
    $subs = @(); if ($jr) { foreach ($s in $SUBFOLDERS) { $subs += [ordered]@{ name = $s; exists = [bool](Get-Sub $jr $s $false) } } }
    $sent = Get-SentFolder $store
    Out-Json ([ordered]@{ ok = $true; running = $running; version = $ol.Version; account = $acc.SmtpAddress; account_type = $(switch ($acc.AccountType) { 0 { 'Exchange' } 1 { 'IMAP' } 2 { 'POP3' } default { "$($acc.AccountType)" } }); store = $store.DisplayName; job_root = [bool]$jr; subfolders = $subs; sent_folder = $(if ($sent) { $sent.FolderPath } else { $null }) })
  }
  'ensure-folders' {
    $jr = Get-JobRoot $store $true
    $created = @(); foreach ($s in $SUBFOLDERS) { if (-not (Get-Sub $jr $s $false)) { [void](Get-Sub $jr $s $true); $created += $s } }
    Out-Json ([ordered]@{ ok = $true; root = $jr.FolderPath; created = $created })
  }
  'list' {
    $in = Get-Input; $since = if ($in.since) { [datetime]$in.since } else { (Get-Date).AddDays(-60) }
    $jr = Get-JobRoot $store $false
    if (-not $jr) { Fail 'no_folders' 'The "Job Search" folders do not exist yet. Create them in Settings > Outlook.' }
    $items = @()
    foreach ($s in $SUBFOLDERS) {
      $f = Get-Sub $jr $s $false; if (-not $f) { continue }
      $filter = "[ReceivedTime] >= '" + $since.ToString('g') + "'"
      foreach ($m in $f.Items.Restrict($filter)) { if ($m.Class -eq 43) { $items += (Item-Json $m $s) } }
    }
    Out-Json ([ordered]@{ ok = $true; items = $items })
  }
  'send' {
    $in = Get-Input
    if (-not $in.to -or -not $in.subject -or -not $in.body -or -not $in.jobpilot_id) { Fail 'bad_input' 'to, subject, body and jobpilot_id are required' }
    $m = $ol.CreateItem(0)
    $m.To = [string]$in.to; $m.Subject = [string]$in.subject; $m.Body = [string]$in.body
    foreach ($a in @($in.attachments)) { if ($a) { if (-not (Test-Path $a)) { Fail 'attachment_missing' "Attachment not found: $a" }; [void]$m.Attachments.Add([string]$a) } }
    $m.SendUsingAccount = $acc
    # UTF-8: with Outlook's default Western European (ISO-8859-1) encoding, characters such as the en dash were replaced
    # by "-" on the way out (2026-12-07), so the sent text differed from the approved text.
    try { $m.InternetCodepage = 65001 } catch {}
    try { $m.PropertyAccessor.SetProperty($HDR_JOBPILOT, [string]$in.jobpilot_id) } catch {}
    try { $m.Send() } catch { Fail 'send_failed' "Outlook refused to send: $($_.Exception.Message)" }
    Out-Json ([ordered]@{ ok = $true; queued_at = (Get-Date).ToString('s'); account = $acc.SmtpAddress })
  }
  'confirm-sent' {
    # Find the message JobPilot just sent: in the Sent folder, sent after queued_at, carrying our id (X-JobPilot-Id header).
    # Matching is by the id, not by the exact subject: the mail system may alter characters of the subject
    # (2026-12-07: en dash sent as "-"). Without an id, a subject that matches after normalising dashes/spaces is accepted.
    # Only the most recent items (sent after queued_at - 2 min) are looked at; nothing is printed except the match.
    $in = Get-Input
    $sent = Get-SentFolder $store; if (-not $sent) { Fail 'no_sent_folder' 'Sent folder not found' }
    try { $ns.SendAndReceive($false) } catch {}
    $dashes = "[" + [string][char]0x2010 + "-" + [string][char]0x2015 + [string][char]0x2212 + "]"; $nbsp = [string][char]0x00A0
    $norm = { param($x) ((([string]$x) -replace $dashes, '-') -replace ('[\s' + $nbsp + ']+'), ' ').Trim().ToLowerInvariant() }
    $want = & $norm $in.subject
    $cutoff = if ($in.queued_at) { ([datetime]$in.queued_at).AddMinutes(-2) } else { (Get-Date).AddDays(-2) }
    $items = $sent.Items; $items.Sort('[SentOn]', $true)
    $found = $null; $n = 0
    foreach ($m in $items) {
      $n++; if ($n -gt 200) { break }
      if ($m.Class -ne 43) { continue }
      if ($m.SentOn -lt $cutoff) { break }
      $hdr = Prop $m $PR_HEADERS
      $idOk = [bool]$in.jobpilot_id -and (($hdr -match [regex]::Escape([string]$in.jobpilot_id)) -or ((Prop $m $HDR_JOBPILOT) -eq [string]$in.jobpilot_id))
      if ($idOk) { $found = $m; break }
      if (-not $found -and -not $hdr -and (& $norm $m.Subject) -eq $want) { $found = $m }
    }
    if (-not $found) { Out-Json ([ordered]@{ ok = $true; confirmed = $false }) }
    $copied = $false
    if ($in.copy_to_sent_applications) { try { $jr = Get-JobRoot $store $true; $dest = Get-Sub $jr 'Sent Applications' $true; [void]$found.Copy().Move($dest); $copied = $true } catch {} }
    Out-Json ([ordered]@{ ok = $true; confirmed = $true; sent_on = $found.SentOn.ToString('s'); message_id = (Prop $found $PR_MSGID); to = $found.To; subject = $found.Subject; folder = $sent.FolderPath; copied_to_sent_applications = $copied; header_id_matched = ((Prop $found $PR_HEADERS) -match [regex]::Escape([string]$in.jobpilot_id)) })
  }
  'inbox-filter' {
    # Opt-in only. Outlook filters the Inbox by the given sender addresses / exact reply subjects; JobPilot sees only the matches.
    $in = Get-Input
    $jr = Get-JobRoot $store $true; $dest = Get-Sub $jr 'Employer Replies' $true
    $inbox = $store.GetDefaultFolder(6)
    $since = if ($in.since) { [datetime]$in.since } else { (Get-Date).AddDays(-30) }
    $moved = @()
    $conds = @()
    foreach ($a in @($in.senders)) { if ($a) { $conds += """urn:schemas:httpmail:fromemail"" = '" + ([string]$a).Replace("'", "''") + "'" } }
    foreach ($s in @($in.subjects)) { if ($s) { $conds += """urn:schemas:httpmail:subject"" LIKE '%" + ([string]$s).Replace("'", "''").Replace('%', '') + "%'" } }
    # Confirmations after a submission (Mohamed, 2026-12-08): the subject names a company he applied to AND reads like an
    # application message (candidatura, application, ...); or the sender is on the company's own domain.
    $kw = @(foreach ($w in @($in.confirmation_words)) { if ($w) { """urn:schemas:httpmail:subject"" LIKE '%" + ([string]$w).Replace("'", "''").Replace('%', '') + "%'" } })
    if ($kw.Count) { foreach ($c in @($in.companies)) { if ($c) { $conds += "(""urn:schemas:httpmail:subject"" LIKE '%" + ([string]$c).Replace("'", "''").Replace('%', '') + "%' AND (" + ($kw -join ' OR ') + "))" } } }
    foreach ($d in @($in.domains)) { if ($d) { $conds += """urn:schemas:httpmail:fromemail"" LIKE '%@" + ([string]$d).Replace("'", "''").Replace('%', '') + "'" } }
    if ($conds.Count -eq 0) { Out-Json ([ordered]@{ ok = $true; moved = @() }) }
    for ($i = 0; $i -lt $conds.Count; $i += 8) {
      $chunk = $conds[$i..([Math]::Min($i + 7, $conds.Count - 1))]
      $q = "@SQL=(" + ($chunk -join ' OR ') + ") AND ""urn:schemas:httpmail:datereceived"" >= '" + $since.ToString('yyyy-MM-dd') + "'"
      $matches = @(); foreach ($m in $inbox.Items.Restrict($q)) { if ($m.Class -eq 43) { $matches += $m } }
      foreach ($m in $matches) { $j = Item-Json $m 'Employer Replies'; [void]$m.Move($dest); $moved += $j }
    }
    Out-Json ([ordered]@{ ok = $true; moved = $moved })
  }
  'indeed-alerts' {
    # Mohamed, 2026-12-13: "trigger Indeed emails that I receive and find those jobs". READ-ONLY: Outlook filters the
    # Inbox by the job-alert sender (*@jobalert.indeed.com); only those matches are read, nothing is moved or changed.
    $in = Get-Input
    $inbox = $store.GetDefaultFolder(6)
    $since = if ($in.since) { [datetime]$in.since } else { (Get-Date).AddDays(-14) }
    $q = "@SQL=""urn:schemas:httpmail:fromemail"" LIKE '%@jobalert.indeed.com' AND ""urn:schemas:httpmail:datereceived"" >= '" + $since.ToString('yyyy-MM-dd') + "'"
    $out = @()
    foreach ($m in $inbox.Items.Restrict($q)) {
      if ($m.Class -ne 43) { continue }
      $html = ''; try { $html = [string]$m.HTMLBody } catch {}
      if ($html.Length -gt 400000) { $html = $html.Substring(0, 400000) }
      $out += [ordered]@{ message_id = (Prop $m $PR_MSGID); entry_id = $m.EntryID; subject = $m.Subject; from = (Sender $m); received = $m.ReceivedTime.ToString('s'); html = $html }
      if ($out.Count -ge 60) { break }
    }
    Out-Json ([ordered]@{ ok = $true; items = $out })
  }
  'withdraw-outbox' {
    # Mohamed, 2026-12-09: "Remove them from outlook". Removes ONE message JobPilot queued that Outlook never sent.
    # Looks ONLY at items carrying the given X-JobPilot-Id: first in the Sent folder (if it is there it WAS sent: nothing is
    # removed), then in the Outbox. Only an Outbox item not yet handed to the mail server (Submitted = false) is deleted.
    $in = Get-Input
    if (-not ([string]$in.jobpilot_id).StartsWith('JP-')) { Fail 'bad_input' 'jobpilot_id is required' }
    $want = [string]$in.jobpilot_id
    $sent = Get-SentFolder $store
    if ($sent) {
      $items = $sent.Items; $items.Sort('[SentOn]', $true); $n = 0
      foreach ($m in $items) { $n++; if ($n -gt 300) { break }; if ($m.Class -ne 43) { continue }; if ((Prop $m $HDR_JOBPILOT) -eq $want -or (Prop $m $PR_HEADERS) -match [regex]::Escape($want)) { Out-Json ([ordered]@{ ok = $true; removed = $false; in_sent = $true; sent_on = $m.SentOn.ToString('s') }) } }
    }
    $outbox = $null; try { $outbox = $store.GetDefaultFolder(4) } catch {}
    if (-not $outbox) { Fail 'no_outbox' 'Outbox folder not found' }
    $hit = $null; foreach ($m in $outbox.Items) { if ((Prop $m $HDR_JOBPILOT) -eq $want) { $hit = $m; break } }
    if (-not $hit) { Out-Json ([ordered]@{ ok = $true; removed = $false; in_sent = $false; in_outbox = $false }) }
    $sub = $false; try { $sub = [bool]$hit.Submitted } catch {}
    if ($sub) { Fail 'being_sent' 'Outlook is sending this message right now; it cannot be removed.' }
    $created = $hit.CreationTime.ToString('s')
    try { $hit.Delete() } catch { Fail 'delete_failed' "Outlook refused to remove it: $($_.Exception.Message)" }
    Out-Json ([ordered]@{ ok = $true; removed = $true; in_sent = $false; created = $created })
  }
  'find-test' {
    # Self-test only: find the test message JobPilot sent to Mohamed's own address (exact unique subject) in the Inbox
    # and move it into Job Search/Inbox, to prove the receive path.
    $in = Get-Input
    if (-not ([string]$in.subject).StartsWith('[JobPilot self-test]')) { Fail 'bad_input' 'Only JobPilot self-test messages can be looked up here.' }
    try { $ns.SendAndReceive($false) } catch {}
    $jr = Get-JobRoot $store $true; $dest = Get-Sub $jr 'Inbox' $true
    $subj = ([string]$in.subject).Replace("'", "''")
    $hit = $null
    foreach ($m in $store.GetDefaultFolder(6).Items.Restrict("[Subject] = '$subj'")) { if ($m.Class -eq 43) { $hit = $m; break } }
    if (-not $hit) { foreach ($m in $dest.Items.Restrict("[Subject] = '$subj'")) { if ($m.Class -eq 43) { Out-Json ([ordered]@{ ok = $true; found = $true; already_in_job_search = $true; item = (Item-Json $m 'Inbox') }) } } }
    if (-not $hit) { Out-Json ([ordered]@{ ok = $true; found = $false }) }
    $j = Item-Json $hit 'Inbox'; [void]$hit.Move($dest)
    Out-Json ([ordered]@{ ok = $true; found = $true; moved_to = $dest.FolderPath; item = $j })
  }
}
