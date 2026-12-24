# Dot-sourced helpers: run a .ps1 in the user's desktop session without any window.
# An ssh logon lands in session 0, which has no desktop; a one-off scheduled task
# with an interactive logon gets there, and "conhost --headless" keeps it windowless.
function Start-DesktopTask([string]$Task, [string]$Script, [string]$Arguments) {
  $action = New-ScheduledTaskAction -Execute 'conhost.exe' -Argument "--headless powershell.exe -NoProfile -ExecutionPolicy Bypass -File `"$Script`" $Arguments"
  $principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive
  # Defaults would not start the task on battery, which a laptop often is.
  $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero)
  Register-ScheduledTask -TaskName $Task -Action $action -Principal $principal -Settings $settings -Force -ErrorAction Stop | Out-Null
  Start-ScheduledTask -TaskName $Task -ErrorAction Stop
}

function Remove-DesktopTask([string]$Task) {
  Stop-ScheduledTask -TaskName $Task -ErrorAction SilentlyContinue
  Unregister-ScheduledTask -TaskName $Task -Confirm:$false -ErrorAction SilentlyContinue
}

function Wait-File([string]$Path, [int]$Seconds) {
  $end = (Get-Date).AddSeconds($Seconds)
  while (-not (Test-Path $Path)) {
    if ((Get-Date) -gt $end) { throw "the desktop task did not answer in $Seconds s" }
    Start-Sleep -Milliseconds 200
  }
}

# Written aside and renamed, so the waiting side never reads half a file.
function Write-Result([string]$Path, $Lines) {
  Set-Content -Encoding UTF8 -Path "$Path.tmp" -Value $Lines
  Move-Item -Force "$Path.tmp" $Path
}

# Runs the script with "-ResultFile <file>" and returns what it wrote there.
function Invoke-DesktopScript([string]$Name, [string]$Script, [string]$Arguments, [int]$Seconds) {
  $task = "$Name-$PID"
  $result = Join-Path $env:TEMP "$task.txt"
  try {
    Start-DesktopTask $task $Script "$Arguments -ResultFile `"$result`""
    Wait-File $result $Seconds
    Get-Content -Encoding UTF8 $result
  } finally {
    Remove-DesktopTask $task
    Remove-Item $result, "$result.tmp" -ErrorAction SilentlyContinue
  }
}
