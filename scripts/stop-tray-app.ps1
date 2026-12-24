<#
.SYNOPSIS
  Stop a tray app without leaving its icon behind: remove the icons of <exe>,
  kill the process, wait until it is gone. Exit 0 = the process is not running.

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts\stop-tray-app.ps1 ccfzf-picker.exe
#>
param(
  [Parameter(Mandatory = $true, Position = 0)][ValidatePattern('^[A-Za-z0-9_.-]+$')][string]$Exe,
  [int]$TimeoutSec = 15,
  [string]$ResultFile  # set by the script itself: only remove the icons, inside the desktop session
)
$name = $Exe -replace '\.exe$', ''
. "$PSScriptRoot\desktop-task.ps1"

# NIM_DELETE works from any process of the same desktop. tray-icon keeps each icon
# on a hidden "tray_icon_app" window with a small counter as uID, hence the range.
function Remove-TrayIcons {
  $ErrorActionPreference = 'Stop'
  Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class W11mTray {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct NID {
    public int cbSize; public IntPtr hWnd; public uint uID; public uint uFlags; public uint uCallbackMessage; public IntPtr hIcon;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string szTip;
    public uint dwState; public uint dwStateMask;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)] public string szInfo;
    public uint uVersion;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 64)] public string szInfoTitle;
    public uint dwInfoFlags; public Guid guidItem; public IntPtr hBalloonIcon;
  }
  delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("shell32.dll", CharSet = CharSet.Unicode)] static extern bool Shell_NotifyIconW(uint msg, ref NID d);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc p, IntPtr l);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassNameW(IntPtr h, StringBuilder s, int n);

  public static int Remove(int[] pids) {
    int removed = 0;
    EnumWindows(delegate(IntPtr h, IntPtr l) {
      var cls = new StringBuilder(64); GetClassNameW(h, cls, 64);
      uint pid; GetWindowThreadProcessId(h, out pid);
      if (cls.ToString() != "tray_icon_app" || Array.IndexOf(pids, (int)pid) < 0) return true;
      for (uint id = 0; id <= 256; id++) {
        NID d = new NID(); d.cbSize = Marshal.SizeOf(typeof(NID)); d.hWnd = h; d.uID = id;
        if (Shell_NotifyIconW(2, ref d)) removed++;
      }
      return true;
    }, IntPtr.Zero);
    return removed;
  }
}
'@
  $ids = @(Get-Process -Name $name -ErrorAction SilentlyContinue | ForEach-Object { $_.Id })
  "removed $([W11mTray]::Remove([int[]]$ids)) tray icon(s) of $name"
}

if ($ResultFile) {
  $out = try { Remove-TrayIcons } catch { "tray icon not removed: $_" }
  Write-Result $ResultFile $out
  exit 0
}

$procs = @(Get-Process -Name $name -ErrorAction SilentlyContinue)
if (-not $procs) { "$name is not running"; exit 0 }

# The icon is cosmetic: whatever fails here, the process is still killed below.
try {
  if ((Get-Process -Id $PID).SessionId -ne 0) { Remove-TrayIcons }
  else { Invoke-DesktopScript "w11m-stop-tray-$name" $PSCommandPath "-Exe $name" $TimeoutSec }
} catch { "tray icon not removed: $_" }

taskkill /F /IM "$name.exe"  # no /T: it would take down terminals started by the app
Wait-Process -Id $procs.Id -Timeout $TimeoutSec -ErrorAction SilentlyContinue
if (Get-Process -Id $procs.Id -ErrorAction SilentlyContinue) { "$name is still running"; exit 1 }
"$name stopped"
exit 0
