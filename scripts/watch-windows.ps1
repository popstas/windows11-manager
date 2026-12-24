<#
.SYNOPSIS
  Record every window that appears and every focus change on the desktop, e.g.
  for the whole length of a deploy. Works from ssh (session 0) and locally.

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts\watch-windows.ps1 -Start
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts\watch-windows.ps1 -Stop
#>
param(
  [switch]$Start,
  [switch]$Stop,
  [switch]$Run,            # set by the script itself: the watching loop
  [int]$TimeoutSec = 900,  # the loop ends by itself after that
  [string]$Name = 'w11m-watch-windows'
)
$dir = Join-Path $env:TEMP $Name
. "$PSScriptRoot\desktop-task.ps1"

if ($Run) {
  Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
public static class W11mWatch {
  delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc p, IntPtr l);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassNameW(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowTextW(IntPtr h, StringBuilder s, int n);
  [DllImport("winmm.dll")] static extern uint timeBeginPeriod(uint ms);

  static string Describe(IntPtr h) {
    uint pid; GetWindowThreadProcessId(h, out pid);
    string proc = "?"; try { proc = Process.GetProcessById((int)pid).ProcessName; } catch (Exception) { }
    var c = new StringBuilder(256); GetClassNameW(h, c, 256);
    var t = new StringBuilder(256); GetWindowTextW(h, t, 256);
    return DateTime.Now.ToString("HH:mm:ss.fff") + " pid=" + pid + " proc=" + proc + " class=" + c + " title=" + t;
  }

  public static void Watch(string dir, int seconds) {
    timeBeginPeriod(1);
    var seen = new HashSet<IntPtr>();
    EnumWindows(delegate(IntPtr h, IntPtr l) { if (IsWindowVisible(h)) seen.Add(h); return true; }, IntPtr.Zero);
    string log = dir + "\\log.txt";
    IntPtr fg = GetForegroundWindow();
    File.WriteAllText(log, "start fg " + Describe(fg) + "\r\n", Encoding.UTF8);
    File.WriteAllText(dir + "\\ready", "1");
    EnumProc each = delegate(IntPtr h, IntPtr l) {
      if (IsWindowVisible(h) && seen.Add(h)) File.AppendAllText(log, "NEW " + Describe(h) + "\r\n", Encoding.UTF8);
      return true;
    };
    var sw = Stopwatch.StartNew();
    while (!File.Exists(dir + "\\stop") && sw.Elapsed.TotalSeconds < seconds) {
      EnumWindows(each, IntPtr.Zero);
      IntPtr now = GetForegroundWindow();
      if (now != fg) { fg = now; File.AppendAllText(log, "FG  " + Describe(fg) + "\r\n", Encoding.UTF8); }
      Thread.Sleep(5);
    }
    File.AppendAllText(log, "end after " + (int)sw.Elapsed.TotalSeconds + " s\r\n", Encoding.UTF8);
    File.WriteAllText(dir + "\\done", "1");
  }
}
'@
  [W11mWatch]::Watch($dir, $TimeoutSec)
  exit 0
}

[Console]::OutputEncoding = [Text.Encoding]::UTF8
if ($Start) {
  Remove-Item -Recurse -Force $dir -ErrorAction SilentlyContinue
  New-Item -ItemType Directory $dir | Out-Null
  try {
    Start-DesktopTask $Name $PSCommandPath "-Run -TimeoutSec $TimeoutSec -Name $Name"
    Wait-File "$dir\ready" 20
  } catch { Remove-DesktopTask $Name; throw }
  "watching"
  exit 0
}
if ($Stop) {
  if (-not (Test-Path $dir)) { "not watching"; exit 1 }
  try {
    Set-Content "$dir\stop" 1
    Wait-File "$dir\done" 10
  } finally {
    $log = @(Get-Content -Encoding UTF8 "$dir\log.txt" -ErrorAction SilentlyContinue)
    Remove-DesktopTask $Name
    Remove-Item -Recurse -Force $dir -ErrorAction SilentlyContinue
    $log
    $console = @($log | Where-Object { $_ -match '^(NEW|FG ).*(class=(ConsoleWindowClass|CASCADIA_HOSTING_WINDOW_CLASS|PseudoConsoleWindow)|proc=(WindowsTerminal|OpenConsole|conhost|powershell|cmd) )' })
    "console windows and focus steals by them: $($console.Count)"
  }
  exit 0
}
"usage: watch-windows.ps1 -Start | -Stop"
exit 1
