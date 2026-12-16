<#
.SYNOPSIS
  Send text (and Enter) to a WezTerm window found by its title, after an optional delay.

.EXAMPLE
  .\wezterm-send.ps1 codex-mail-quiet-head continue 90
  .\wezterm-send.ps1 -Title codex-mail-quiet-head -Text ' ' -NoEnter
  .\wezterm-send.ps1 codex-mail-quiet-head continue -DryRun
#>
param(
  [Parameter(Mandatory = $true, Position = 0)][string]$Title,
  [Parameter(Mandatory = $true, Position = 1)][AllowEmptyString()][string]$Text,
  [Parameter(Position = 2)][double]$Minutes = 0,
  [switch]$NoEnter,  # do not press Enter after the text
  [switch]$Keys,     # send the text as key presses (--no-paste) instead of a paste
  [switch]$DryRun    # find the window and print it, send nothing
)

$ErrorActionPreference = 'Stop'

$wez = Join-Path $env:ProgramFiles 'WezTerm\wezterm.exe'
if (-not (Test-Path $wez)) { $wez = 'wezterm.exe' }
$sockDir = Join-Path $env:USERPROFILE '.local\share\wezterm'

# One `wezterm cli` call against one window's socket. Text goes through stdin
# as UTF-8 bytes: no argument quoting, no trailing newline added by PowerShell.
function Invoke-WezCli([string]$socket, [string]$arguments, [string]$stdin = $null) {
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = $wez
  $psi.Arguments = "cli --no-auto-start $arguments"
  $psi.UseShellExecute = $false
  $psi.CreateNoWindow = $true
  $psi.RedirectStandardInput = $true
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $psi.StandardOutputEncoding = [System.Text.Encoding]::UTF8
  $psi.StandardErrorEncoding = [System.Text.Encoding]::UTF8
  $psi.EnvironmentVariables['WEZTERM_UNIX_SOCKET'] = $socket
  $p = [System.Diagnostics.Process]::Start($psi)
  if ($stdin) {
    $bytes = (New-Object System.Text.UTF8Encoding($false)).GetBytes($stdin)
    $p.StandardInput.BaseStream.Write($bytes, 0, $bytes.Length)
  }
  $p.StandardInput.Close()
  $outTask = $p.StandardOutput.ReadToEndAsync()
  $errTask = $p.StandardError.ReadToEndAsync()
  if (-not $p.WaitForExit(5000)) {
    try { $p.Kill() } catch {}
    return @{ ok = $false; out = ''; err = 'timeout' }
  }
  return @{ ok = ($p.ExitCode -eq 0); out = $outTask.Result; err = $errTask.Result.Trim() }
}

# Every live WezTerm window: one wezterm-gui process, one socket gui-sock-<pid>.
function Get-WezPanes {
  $panes = @()
  foreach ($sock in Get-ChildItem $sockDir -Filter 'gui-sock-*' -ErrorAction SilentlyContinue) {
    $r = Invoke-WezCli $sock.FullName 'list --format json'
    if (-not $r.ok -or -not $r.out) { continue }  # stale socket of a closed window
    foreach ($pane in ($r.out | ConvertFrom-Json)) {
      $panes += [pscustomobject]@{ Socket = $sock.FullName; Pane = $pane.pane_id; Title = $pane.title }
    }
  }
  return $panes
}

if ($Minutes -gt 0) {
  $at = (Get-Date).AddMinutes($Minutes)
  Write-Host ("Waiting {0} min, until {1:HH:mm:ss}" -f $Minutes, $at)
  Start-Sleep -Seconds ([int][math]::Round($Minutes * 60))
}

# Looked up after the delay: the window may have been restarted meanwhile.
$all = Get-WezPanes
$found = @($all | Where-Object { $_.Title -eq $Title })
if ($found.Count -eq 0) {
  $similar = @($all | Where-Object { $_.Title -like "*$Title*" } | ForEach-Object { $_.Title })
  $hint = if ($similar.Count) { " Similar: " + ($similar -join ', ') } else { '' }
  throw "No WezTerm window titled '$Title'.$hint"
}
if ($found.Count -gt 1) {
  throw "Several WezTerm panes titled '$Title': " + (($found | ForEach-Object { "$($_.Socket) pane $($_.Pane)" }) -join '; ')
}
$target = $found[0]

if ($DryRun) {
  Write-Host "Found '$($target.Title)': $($target.Socket) pane $($target.Pane). Nothing sent (-DryRun)."
  exit 0
}

$paneArg = "send-text --pane-id $($target.Pane)"
if ($Text -ne '') {
  $mode = if ($Keys) { ' --no-paste' } else { '' }
  $r = Invoke-WezCli $target.Socket ($paneArg + $mode) $Text
  if (-not $r.ok) { throw "send-text failed: $($r.err)" }
}
if (-not $NoEnter) {
  # Enter separately and as a key press: sent together with a paste, a TUI may
  # take it for a newline inside the paste.
  if ($Text -ne '') { Start-Sleep -Milliseconds 300 }
  $r = Invoke-WezCli $target.Socket ($paneArg + ' --no-paste') "`r"
  if (-not $r.ok) { throw "send-text (Enter) failed: $($r.err)" }
}
Write-Host ("Sent to '{0}' at {1:HH:mm:ss}" -f $target.Title, (Get-Date))
